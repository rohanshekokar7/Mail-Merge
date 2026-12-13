from __future__ import annotations

import logging
import random
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from apscheduler.schedulers.background import BackgroundScheduler
from sqlalchemy import select, func
from sqlalchemy.orm import Session

from ..db import SessionLocal
from ..config import settings
from ..models import (
    ScheduledSend, SendStatus, Enrollment, EnrollmentStatus, ContactStage,
    Event, EventType, CampaignStatus,
)
from ..crm.stages import auto_advance_on_event
from .render import render_email, render_subject
from .enroll import enqueue_next_step
from ..gmail.send import send_email
from ..gmail.replies import poll_replies
from ..backup import backup_job
from .window import is_in_window, next_in_window
from ..models import RecipientStage
from ..settings_store import resolve_scheduling, resolve_daily_send_cap
from ..auth_utils import resolve_user_sending_creds
from ..cache import (
    acquire_distributed_lock,
    invalidate_analytics_cache,
    record_hourly_send_timestamp,
    release_distributed_lock,
)
from ..maturing import (
    evaluate_user_maturity,
    user_sends_last_hour,
    user_sends_today,
)


logger = logging.getLogger(__name__)


SKIP_RECIPIENT_STAGES = {RecipientStage.replied}
SKIP_CONTACT_STAGES = {ContactStage.registered, ContactStage.lost}


def _thread_context(db: Session, enrollment: Enrollment) -> tuple[str | None, str | None, str | None]:
    """Threading info for the next send in this enrollment.

    Returns (in_reply_to, references, subject_override). When the campaign has
    thread_emails enabled and at least one message has already gone out for this
    enrollment, this chains the new send onto that thread: In-Reply-To points at
    the most recent sent message, References is the full ordered chain, and the
    subject is forced to the thread root's "Re:"-prefixed subject (Gmail keys on
    both the headers and a matching subject). Returns all None for thread-disabled
    campaigns or the first send (which becomes the thread root).
    """
    if not enrollment.campaign.thread_emails:
        return None, None, None

    prior = db.scalars(
        select(ScheduledSend)
        .where(
            ScheduledSend.enrollment_id == enrollment.id,
            ScheduledSend.status == SendStatus.sent,
            ScheduledSend.gmail_message_id.isnot(None),
        )
        .order_by(ScheduledSend.sent_at.asc())
    ).all()
    ids = [p.gmail_message_id for p in prior if p.gmail_message_id]
    if not ids:
        return None, None, None

    # Reuse the subject Gmail actually indexed on the thread root. Read back the
    # stored sent subject; only fall back to re-rendering for rows sent before the
    # sent_subject column existed (where a since-edited template could diverge).
    root = prior[0]
    root_subject = root.sent_subject or render_subject(root.step.template, enrollment.contact)
    if not root_subject.lstrip().lower().startswith("re:"):
        root_subject = f"Re: {root_subject}"
    return ids[-1], " ".join(ids), root_subject


def _sends_today(db: Session) -> int:
    start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    return db.scalar(
        select(func.count(ScheduledSend.id)).where(
            ScheduledSend.status == SendStatus.sent,
            ScheduledSend.sent_at >= start,
        )
    ) or 0


def tick_send_queue() -> None:
    # Respect the business-hours sending window. Pending sends are left untouched
    # and will be picked up on the next in-window tick.
    sched = resolve_scheduling()
    if sched["enabled"]:
        tz = ZoneInfo(sched["timezone"])
        now_local = datetime.now(tz)
        if sched["weekdays_only"] and now_local.weekday() >= 5:
            logger.debug("send tick skipped: weekend in %s", sched["timezone"])
            return
        if now_local.hour < sched["hour_start"] or now_local.hour >= sched["hour_end"]:
            logger.debug(
                "send tick skipped: %s outside %d-%d in %s",
                now_local.isoformat(), sched["hour_start"], sched["hour_end"],
                sched["timezone"],
            )
            return

    db: Session = SessionLocal()
    try:
        now = datetime.utcnow()
        hourly_cap = max(1, settings.HOURLY_SEND_CAP)

        # Fetch due pending sends; evaluate per-user daily maturity & hourly 25/hr cap
        candidates = db.scalars(
            select(ScheduledSend)
            .where(ScheduledSend.send_at <= now, ScheduledSend.status == SendStatus.pending)
            .order_by(ScheduledSend.send_at.asc())
            .limit(max(25, settings.MAX_SENDS_PER_TICK * 5))
        ).all()
        if not candidates:
            return

        user_budget_cache: dict[int | None, list[int]] = {}  # uid -> [rem_today, rem_hour]

        def _get_budget(camp_user) -> list[int]:
            uid = camp_user.id if camp_user else None
            if uid not in user_budget_cache:
                d_cap = (
                    evaluate_user_maturity(db, camp_user)
                    if camp_user is not None
                    else resolve_daily_send_cap(db)
                )
                s_today = user_sends_today(db, uid)
                s_hour = user_sends_last_hour(db, uid)
                rem_day = max(0, d_cap - s_today)
                rem_hr = max(0, min(rem_day, hourly_cap - s_hour))
                user_budget_cache[uid] = [rem_day, rem_hr]
            return user_budget_cache[uid]

        pending: list[ScheduledSend] = []
        deferred_any = False
        for cand in candidates:
            camp = cand.enrollment.campaign
            budget = _get_budget(camp.user)
            if budget[0] <= 0:
                # Daily matured limit reached: defer to next day's office window
                cand.send_at = next_in_window(now + timedelta(hours=16), db=db)
                deferred_any = True
                continue
            if budget[1] <= 0:
                # Hourly safe limit (25/hr) reached: defer by 60 minutes
                cand.send_at = next_in_window(now + timedelta(minutes=60), db=db)
                deferred_any = True
                continue
            if len(pending) < settings.MAX_SENDS_PER_TICK:
                pending.append(cand)
                budget[0] -= 1
                budget[1] -= 1

        if deferred_any:
            db.commit()
        if not pending:
            return

        jitter_min = settings.SEND_JITTER_MIN_SECONDS
        jitter_max = settings.SEND_JITTER_MAX_SECONDS
        total = len(pending)

        for idx, s in enumerate(pending):
            lock_tok = acquire_distributed_lock(f"send:{s.id}", ttl_seconds=60)
            if not lock_tok:
                continue
            try:
                enrollment = s.enrollment
                contact = enrollment.contact
                campaign = enrollment.campaign

                reasons = []
                if contact.unsubscribed:
                    reasons.append("contact unsubscribed")
                if enrollment.stage in SKIP_RECIPIENT_STAGES:
                    reasons.append(f"recipient stage={enrollment.stage.value}")
                if contact.stage in SKIP_CONTACT_STAGES:
                    reasons.append(f"contact stage={contact.stage.value}")
                if enrollment.status == EnrollmentStatus.stopped:
                    reasons.append(f"enrollment status={enrollment.status.value}")
                if campaign.status != CampaignStatus.active:
                    reasons.append(f"campaign status={campaign.status.value}")
                if reasons:
                    s.status = SendStatus.skipped
                    s.error = "skipped: " + "; ".join(reasons)
                    db.commit()
                    continue

                step = s.step
                template = step.template
                subject, body, fmt = render_email(db, template, contact, s)
                in_reply_to, references, subject_override = _thread_context(db, enrollment)
                if subject_override is not None:
                    subject = subject_override
                db.flush()

                user_creds = resolve_user_sending_creds(db, campaign.user) if campaign.user else None
                cf = contact.custom_fields or {}
                msg_id, thread_id = send_email(
                    contact.email, subject, body, fmt,
                    in_reply_to=in_reply_to, references=references,
                    creds=user_creds,
                    cc=cf.get("_cc"),
                    bcc=cf.get("_bcc"),
                    attachments=campaign.attachments or None,
                )
                s.gmail_message_id = msg_id
                s.gmail_thread_id = thread_id
                s.sent_subject = subject
                s.status = SendStatus.sent
                s.sent_at = datetime.utcnow()

                db.add(Event(
                    contact_id=contact.id,
                    send_id=s.id,
                    type=EventType.sent,
                    data={"gmail_message_id": msg_id, "thread_id": thread_id},
                ))

                auto_advance_on_event(db, contact, EventType.sent, enrollment=enrollment)
                enqueue_next_step(db, enrollment, step)

                db.commit()
                record_hourly_send_timestamp(
                    campaign.user_id, member_id=f"send:{s.id}"
                )
                record_hourly_send_timestamp(None, member_id=f"send:{s.id}")
                invalidate_analytics_cache()
            except Exception as e:
                db.rollback()
                s2 = db.get(ScheduledSend, s.id)
                if s2:
                    s2.status = SendStatus.failed
                    s2.error = str(e)[:1000]
                    db.commit()
                invalidate_analytics_cache()
            finally:
                release_distributed_lock(f"send:{s.id}", lock_tok)

            # Jitter between sends to look less automated. NOTE: APScheduler tick is single-threaded,
            # so sleeping here blocks the next tick. With max=120s and batch of 5 that's up to ~10 min
            # of tick time -- intentional, spreads sends across the day rather than firing the batch instantly.
            if idx < total - 1 and (jitter_min > 0 or jitter_max > 0):
                lo, hi = sorted((jitter_min, jitter_max))
                time.sleep(random.uniform(lo, hi))
    finally:
        db.close()


def send_one_now(db: Session, send_id: int) -> ScheduledSend:
    """Immediately send a pending scheduled email, bypassing window/cap/jitter.

    Eligibility checks (unsubscribed / stage / enrollment / campaign status)
    still apply; the send is marked 'skipped' if any fail.
    Protected by a distributed Redis lock so concurrent workers never double-send.
    """
    lock_tok = acquire_distributed_lock(f"send:{send_id}", ttl_seconds=60)
    if not lock_tok:
        s_existing = db.get(ScheduledSend, send_id)
        if s_existing is None:
            raise ValueError("send not found")
        return s_existing

    try:
        s = db.get(ScheduledSend, send_id)
        if s is None:
            raise ValueError("send not found")
        if s.status != SendStatus.pending:
            raise ValueError(f"send is already {s.status.value}")

        enrollment = s.enrollment
        contact = enrollment.contact
        campaign = enrollment.campaign

        reasons = []
        if contact.unsubscribed:
            reasons.append("contact unsubscribed")
        if enrollment.stage in SKIP_RECIPIENT_STAGES:
            reasons.append(f"recipient stage={enrollment.stage.value}")
        if contact.stage in SKIP_CONTACT_STAGES:
            reasons.append(f"contact stage={contact.stage.value}")
        if enrollment.status == EnrollmentStatus.stopped:
            reasons.append(f"enrollment status={enrollment.status.value}")
        if campaign.status != CampaignStatus.active:
            reasons.append(f"campaign status={campaign.status.value}")
        if reasons:
            s.status = SendStatus.skipped
            s.error = "skipped: " + "; ".join(reasons)
            db.commit()
            invalidate_analytics_cache()
            return s

        try:
            step = s.step
            template = step.template
            subject, body, fmt = render_email(db, template, contact, s)
            in_reply_to, references, subject_override = _thread_context(db, enrollment)
            if subject_override is not None:
                subject = subject_override
            db.flush()

            user_creds = resolve_user_sending_creds(db, campaign.user) if campaign.user else None
            cf = contact.custom_fields or {}
            msg_id, thread_id = send_email(
                contact.email, subject, body, fmt,
                in_reply_to=in_reply_to, references=references,
                creds=user_creds,
                cc=cf.get("_cc"),
                bcc=cf.get("_bcc"),
                attachments=campaign.attachments or None,
            )
            s.gmail_message_id = msg_id
            s.gmail_thread_id = thread_id
            s.sent_subject = subject
            s.status = SendStatus.sent
            s.sent_at = datetime.utcnow()

            db.add(Event(
                contact_id=contact.id,
                send_id=s.id,
                type=EventType.sent,
                data={"gmail_message_id": msg_id, "thread_id": thread_id},
            ))

            auto_advance_on_event(db, contact, EventType.sent, enrollment=enrollment)
            enqueue_next_step(db, enrollment, step)

            db.commit()
            record_hourly_send_timestamp(campaign.user_id, member_id=f"send:{s.id}")
            record_hourly_send_timestamp(None, member_id=f"send:{s.id}")
            invalidate_analytics_cache()
            return s
        except Exception as e:
            db.rollback()
            s2 = db.get(ScheduledSend, send_id)
            if s2:
                s2.status = SendStatus.failed
                s2.error = str(e)[:1000]
                db.commit()
            invalidate_analytics_cache()
            raise
    finally:
        release_distributed_lock(f"send:{send_id}", lock_tok)


def blast_pending_sends(send_ids: list[int], enforce_rate_limits: bool = True) -> None:
    """Fire a list of pending sends back-to-back with human-like pacing.

    Spaces sends by random.uniform(SEND_JITTER_MIN_SECONDS, SEND_JITTER_MAX_SECONDS)
    so it doesn't look mechanical. When `enforce_rate_limits` is True, enforces
    both the user's matured daily quota and the 25/hour safe-sending cap,
    rescheduling any overflow into upcoming office-hours slots.
    """
    import threading

    def _worker() -> None:
        lo = max(5, settings.SEND_JITTER_MIN_SECONDS)
        hi = max(12, settings.SEND_JITTER_MAX_SECONDS)
        hourly_cap = max(1, settings.HOURLY_SEND_CAP)
        total = len(send_ids)
        logger.info("send-all: starting blast of %d sends", total)
        for idx, sid in enumerate(send_ids):
            sent_this_iter = False
            db = SessionLocal()
            try:
                if enforce_rate_limits:
                    s_row = db.get(ScheduledSend, sid)
                    if s_row and s_row.status == SendStatus.pending:
                        camp_user = s_row.enrollment.campaign.user
                        uid = camp_user.id if camp_user else None
                        d_cap = (
                            evaluate_user_maturity(db, camp_user)
                            if camp_user is not None
                            else resolve_daily_send_cap(db)
                        )
                        if user_sends_today(db, uid) >= d_cap:
                            s_row.send_at = next_in_window(
                                datetime.utcnow() + timedelta(hours=16), db=db
                            )
                            db.commit()
                            continue
                        if user_sends_last_hour(db, uid) >= hourly_cap:
                            s_row.send_at = next_in_window(
                                datetime.utcnow() + timedelta(minutes=60), db=db
                            )
                            db.commit()
                            continue
                send_one_now(db, sid)
                sent_this_iter = True
            except Exception:
                logger.exception("send-all: failed send_id=%s", sid)
            finally:
                db.close()
            if sent_this_iter and idx < total - 1 and (lo > 0 or hi > 0):
                a, b = sorted((lo, hi))
                time.sleep(random.uniform(a, b))
        logger.info("send-all: completed blast of %d sends", total)

    t = threading.Thread(target=_worker, daemon=True, name="send-all-blast")
    t.start()


def poll_replies_job() -> None:
    db: Session = SessionLocal()
    try:
        poll_replies(db)
    except Exception:
        db.rollback()
    finally:
        db.close()


def build_scheduler() -> BackgroundScheduler:
    scheduler = BackgroundScheduler(timezone="UTC")
    scheduler.add_job(tick_send_queue, "interval", minutes=1, id="tick_send_queue", max_instances=1, coalesce=True)
    scheduler.add_job(poll_replies_job, "interval", minutes=1, id="poll_replies", max_instances=1, coalesce=True)
    scheduler.add_job(
        backup_job,
        "cron",
        hour=settings.BACKUP_HOUR_UTC,
        minute=0,
        id="nightly_backup",
        max_instances=1,
        coalesce=True,
    )
    return scheduler
