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
    Campaign, CampaignStep, Contact, ScheduledSend, SendStatus,
    Enrollment, EnrollmentStatus, ContactStage, Event, EventType, CampaignStatus,
)
from ..crm.stages import auto_advance_on_event
from .render import render_email, render_subject
from .enroll import enqueue_next_step
from ..gmail.send import send_email
from ..gmail.replies import poll_replies, poll_replies_if_stale
from ..gmail.sheets import enqueue_campaign_sheet_sync
from ..backup import backup_job
from .window import is_in_window, next_in_window
from ..models import RecipientStage
from ..settings_store import resolve_base_url, resolve_scheduling, resolve_daily_send_cap
from ..tracking.unsubscribe import build_unsubscribe_url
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
SKIP_FOLLOWUP_CONTACT_STAGES = {
    ContactStage.replied,
    ContactStage.interested,
    ContactStage.registered,
    ContactStage.lost,
}


def has_recipient_replied_for_followup(
    db: Session, enrollment: Enrollment
) -> tuple[bool, str]:
    """Strictly verify whether a recipient (or any alternate email on the same spreadsheet row
    in this campaign) has already replied before dispatching any follow-up step."""
    contact = enrollment.contact
    if enrollment.stage in SKIP_RECIPIENT_STAGES:
        return True, f"recipient stage={enrollment.stage.value}"
    if contact and contact.stage in SKIP_FOLLOWUP_CONTACT_STAGES:
        return True, f"contact stage={contact.stage.value}"

    # Direct reply event on any send of this enrollment
    enr_reply = db.scalar(
        select(Event.id)
        .join(ScheduledSend, Event.send_id == ScheduledSend.id)
        .where(
            ScheduledSend.enrollment_id == enrollment.id,
            Event.type == EventType.replied,
        )
        .limit(1)
    )
    if enr_reply is not None:
        return True, "reply event recorded on campaign thread"

    # Any reply event from this contact since enrollment began
    if contact is not None:
        contact_reply_q = select(Event.id).where(
            Event.contact_id == contact.id,
            Event.type == EventType.replied,
        )
        if enrollment.enrolled_at is not None:
            contact_reply_q = contact_reply_q.where(
                Event.created_at >= enrollment.enrolled_at
            )
        if db.scalar(contact_reply_q.limit(1)) is not None:
            return True, "contact replied after enrollment"

    # Multi-email row check: if same person replied on an alternate email in this campaign, skip follow-ups
    person_group = (contact.custom_fields or {}).get("_person_group") if contact else None
    if person_group:
        siblings = db.scalars(
            select(Enrollment).where(
                Enrollment.campaign_id == enrollment.campaign_id,
                Enrollment.id != enrollment.id,
            )
        ).all()
        for sib in siblings:
            sib_contact = sib.contact
            sib_cf = (sib_contact.custom_fields or {}) if sib_contact else {}
            if sib_cf.get("_person_group") != person_group:
                continue
            if sib.stage in SKIP_RECIPIENT_STAGES or sib.stopped_reason == "replied":
                return True, "recipient replied via alternate email on same row"
            if sib_contact and sib_contact.stage in SKIP_FOLLOWUP_CONTACT_STAGES:
                return True, f"alternate email stage={sib_contact.stage.value}"
            sib_ev = db.scalar(
                select(Event.id)
                .join(ScheduledSend, Event.send_id == ScheduledSend.id)
                .where(
                    ScheduledSend.enrollment_id == sib.id,
                    Event.type == EventType.replied,
                )
                .limit(1)
            )
            if sib_ev is not None:
                return True, "reply event recorded on alternate email"

    return False, ""


def end_of_local_day_utc(db: Session, now_utc: datetime | None = None) -> datetime:
    """Return naive UTC timestamp corresponding to 23:59:59.999999 of the current local day."""
    sched = resolve_scheduling(db)
    tz = ZoneInfo(sched["timezone"])
    base = now_utc or datetime.utcnow()
    aware = base.replace(tzinfo=timezone.utc) if base.tzinfo is None else base.astimezone(timezone.utc)
    local_end = aware.astimezone(tz).replace(hour=23, minute=59, second=59, microsecond=999999)
    return local_end.astimezone(timezone.utc).replace(tzinfo=None)


def count_due_today_followups(
    db: Session,
    user_id: int | None,
    end_today_utc: datetime | None = None,
) -> int:
    """Count eligible pending follow-up sends (step.order >= 1) scheduled on or before the end
    of today so Step-1 cold queue batches never starve Day-N follow-ups out of today's daily quota."""
    cutoff = end_today_utc or end_of_local_day_utc(db)
    q = (
        select(func.count(ScheduledSend.id))
        .join(CampaignStep, ScheduledSend.step_id == CampaignStep.id)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .join(Contact, Enrollment.contact_id == Contact.id)
        .where(
            ScheduledSend.status == SendStatus.pending,
            CampaignStep.order >= 1,
            ScheduledSend.send_at <= cutoff,
            Campaign.status == CampaignStatus.active,
            Enrollment.status == EnrollmentStatus.active,
            Enrollment.stage.not_in(list(SKIP_RECIPIENT_STAGES)),
            Contact.unsubscribed.is_(False),
            Contact.stage.not_in(list(SKIP_FOLLOWUP_CONTACT_STAGES)),
        )
    )
    if user_id is None:
        q = q.where(Campaign.user_id.is_(None))
    else:
        q = q.where(Campaign.user_id == user_id)
    return int(db.scalar(q) or 0)


def _thread_context(
    db: Session,
    enrollment: Enrollment,
    current_step: CampaignStep | None = None,
) -> tuple[str | None, str | None, str | None, str | None]:
    """Threading info for the next send in this enrollment.

    Returns (in_reply_to, references, subject_override, gmail_thread_id).
    Preserves custom personalized follow-up subject templates when explicitly differed
    from the auto-generated `Re: <step_0_subject_template>`.
    """
    if not enrollment.campaign.thread_emails:
        return None, None, None, None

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
        return None, None, None, None

    root = prior[0]
    root_thread_id = next((p.gmail_thread_id for p in prior if p.gmail_thread_id), None)

    use_root_subject = True
    if current_step is not None and current_step.order > 0 and current_step.template is not None:
        cur_raw = (current_step.template.subject_template or "").strip()
        root_raw = (root.step.template.subject_template or "").strip() if root.step and root.step.template else ""
        default_re = f"re: {root_raw}".lower()
        if cur_raw and cur_raw.lower() != default_re and cur_raw.lower() != root_raw.lower():
            use_root_subject = False

    subject_override: str | None = None
    if use_root_subject:
        root_subject = root.sent_subject or render_subject(root.step.template, enrollment.contact)
        if not root_subject.lstrip().lower().startswith("re:"):
            root_subject = f"Re: {root_subject}"
        subject_override = root_subject

    return ids[-1], " ".join(ids), subject_override, root_thread_id


def _sends_today(db: Session) -> int:
    start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    return db.scalar(
        select(func.count(ScheduledSend.id)).where(
            ScheduledSend.status == SendStatus.sent,
            ScheduledSend.sent_at >= start,
        )
    ) or 0


def tick_send_queue(now_override: datetime | None = None) -> None:
    # Respect the business-hours sending window. Pending sends are left untouched
    # and will be picked up on the next in-window tick.
    sched = resolve_scheduling()
    if sched["enabled"]:
        tz = ZoneInfo(sched["timezone"])
        if now_override is not None:
            aware_now = (
                now_override.replace(tzinfo=timezone.utc)
                if now_override.tzinfo is None
                else now_override.astimezone(timezone.utc)
            )
            now_local = aware_now.astimezone(tz)
        else:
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
        now = (
            now_override.astimezone(timezone.utc).replace(tzinfo=None)
            if (now_override is not None and now_override.tzinfo is not None)
            else (now_override or datetime.utcnow())
        )
        hourly_cap = max(1, settings.HOURLY_SEND_CAP)
        end_today_utc = end_of_local_day_utc(db, now_utc=now)
        tomorrow_window_seed = end_today_utc + timedelta(minutes=1)

        # Only fetch active campaigns, active enrollments, and subscribed contacts so pausing
        # a campaign never permanently skips due sends or starves other active campaigns.
        stale_claim_cutoff = now - timedelta(minutes=5)
        candidates = db.scalars(
            select(ScheduledSend)
            .join(CampaignStep, ScheduledSend.step_id == CampaignStep.id)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .join(Campaign, Enrollment.campaign_id == Campaign.id)
            .join(Contact, Enrollment.contact_id == Contact.id)
            .where(
                ScheduledSend.send_at <= now,
                ScheduledSend.status == SendStatus.pending,
                Campaign.status == CampaignStatus.active,
                Enrollment.status == EnrollmentStatus.active,
                Contact.unsubscribed == False,  # noqa: E712
                (ScheduledSend.claimed_at.is_(None)) | (ScheduledSend.claimed_at < stale_claim_cutoff),
            )
            .order_by(CampaignStep.order.desc(), ScheduledSend.send_at.asc())
            .limit(max(50, settings.MAX_SENDS_PER_TICK * 10))
        ).all()
        if not candidates:
            return

        # Fresh reply sync before evaluating follow-ups so recent replies are never missed
        if any(cand.step and cand.step.order > 0 for cand in candidates) and now_override is None:
            try:
                poll_replies_if_stale(db, min_interval_seconds=20)
            except Exception as exc:
                logger.debug("Pre-followup reply poll check warning: %s", exc)

        # uid -> [rem_day, rem_hr, reserved_followups_due_today]
        user_budget_cache: dict[int | None, list[int]] = {}
        aware_ref = now.replace(tzinfo=timezone.utc)

        def _get_budget(camp_user) -> list[int]:
            uid = camp_user.id if camp_user else None
            if uid not in user_budget_cache:
                d_cap = (
                    evaluate_user_maturity(db, camp_user, now_utc=aware_ref)
                    if camp_user is not None
                    else resolve_daily_send_cap(db)
                )
                s_today = user_sends_today(db, uid, now_utc=aware_ref)
                s_hour = user_sends_last_hour(db, uid, now_utc=aware_ref)
                rem_day = max(0, d_cap - s_today)
                rem_hr = max(0, min(rem_day, hourly_cap - s_hour))
                reserved_fu = count_due_today_followups(db, uid, end_today_utc=end_today_utc)
                user_budget_cache[uid] = [rem_day, rem_hr, reserved_fu]
            return user_budget_cache[uid]

        pending: list[ScheduledSend] = []
        mutated_any = False
        for cand in candidates:
            enrollment = cand.enrollment
            camp = enrollment.campaign
            step = cand.step
            is_followup = bool(step and step.order > 0)
            budget = _get_budget(camp.user)

            # Fast pre-filter for follow-ups whose recipient already replied (frees reserved quota!)
            if is_followup:
                replied_flag, rep_reason = has_recipient_replied_for_followup(db, enrollment)
                if replied_flag:
                    cand.status = SendStatus.skipped
                    cand.error = f"skipped: {rep_reason}"
                    if enrollment.status == EnrollmentStatus.active:
                        enrollment.status = EnrollmentStatus.stopped
                        enrollment.stopped_reason = "replied"
                    budget[2] = max(0, budget[2] - 1)
                    mutated_any = True
                    continue

            # For Step-1 cold sends, protect daily quota reserved for follow-ups due later today!
            effective_rem_day = budget[0] if is_followup else max(0, budget[0] - budget[2])
            if effective_rem_day <= 0:
                cand.send_at = next_in_window(tomorrow_window_seed, db=db)
                mutated_any = True
                continue
            if budget[1] <= 0:
                # Hourly safe limit (25/hr) reached: defer by 60 minutes within office hours
                cand.send_at = next_in_window(now + timedelta(minutes=60), db=db)
                mutated_any = True
                continue
            if len(pending) < settings.MAX_SENDS_PER_TICK:
                pending.append(cand)
                budget[0] -= 1
                budget[1] -= 1
                if is_followup:
                    budget[2] = max(0, budget[2] - 1)

        if mutated_any:
            db.commit()
        if not pending:
            return

        jitter_min = settings.SEND_JITTER_MIN_SECONDS
        jitter_max = settings.SEND_JITTER_MAX_SECONDS
        total = len(pending)

        for idx, s in enumerate(pending):
            if now_override is None and not is_in_window(db=db):
                break
            lock_tok = acquire_distributed_lock(f"send:{s.id}", ttl_seconds=150)
            if not lock_tok:
                continue
            did_send = False
            try:
                # Atomic DB claim prevents duplicate sends across processes even if Redis fails
                from sqlalchemy import update as sa_update
                import secrets as _sec
                claim_now = datetime.utcnow()
                stale_cut = claim_now - timedelta(minutes=5)
                attempt_tok = _sec.token_hex(12)
                claim_res = db.execute(
                    sa_update(ScheduledSend)
                    .where(
                        ScheduledSend.id == s.id,
                        ScheduledSend.status == SendStatus.pending,
                        (ScheduledSend.claimed_at.is_(None)) | (ScheduledSend.claimed_at < stale_cut),
                    )
                    .values(claimed_at=claim_now, attempt_token=attempt_tok)
                )
                db.commit()
                if claim_res.rowcount != 1:
                    continue

                db.refresh(s)
                enrollment = s.enrollment
                contact = enrollment.contact
                campaign = enrollment.campaign

                step = s.step
                reasons = []
                if contact.unsubscribed:
                    reasons.append("contact unsubscribed")
                if step and step.order > 0:
                    rep_flag, rep_reason = has_recipient_replied_for_followup(db, enrollment)
                    if rep_flag:
                        reasons.append(rep_reason)
                        if enrollment.status == EnrollmentStatus.active:
                            enrollment.status = EnrollmentStatus.stopped
                            enrollment.stopped_reason = "replied"
                else:
                    if enrollment.stage in SKIP_RECIPIENT_STAGES:
                        reasons.append(f"recipient stage={enrollment.stage.value}")
                    if contact.stage in SKIP_CONTACT_STAGES:
                        reasons.append(f"contact stage={contact.stage.value}")
                if enrollment.status == EnrollmentStatus.stopped and not reasons:
                    reasons.append(f"enrollment status={enrollment.status.value}")
                if campaign.status != CampaignStatus.active:
                    reasons.append(f"campaign status={campaign.status.value}")
                if reasons:
                    s.status = SendStatus.skipped
                    s.error = "skipped: " + "; ".join(reasons)
                    db.commit()
                    continue

                if (
                    step.order > 0
                    and getattr(step, "condition", "no_reply") == "not_opened"
                    and enrollment.stage == RecipientStage.opened
                ):
                    s.status = SendStatus.skipped
                    s.error = "skipped: recipient already opened (condition=not_opened)"
                    enqueue_next_step(db, enrollment, step, anchor_time=now)
                    db.commit()
                    continue
                template = step.template
                subject, body, fmt = render_email(db, template, contact, s)
                in_reply_to, references, subject_override, prior_thread_id = _thread_context(
                    db, enrollment, current_step=step
                )
                if subject_override is not None:
                    subject = subject_override
                db.flush()

                user_creds = resolve_user_sending_creds(db, campaign.user) if campaign.user else None
                cf = contact.custom_fields or {}
                unsub_url = build_unsubscribe_url(
                    resolve_base_url(db),
                    contact_id=contact.id,
                    send_id=s.id,
                    email=contact.email,
                )
                msg_id, thread_id = send_email(
                    contact.email, subject, body, fmt,
                    in_reply_to=in_reply_to, references=references,
                    creds=user_creds,
                    cc=cf.get("_cc"),
                    bcc=cf.get("_bcc"),
                    attachments=campaign.attachments or None,
                    unsubscribe_url=unsub_url,
                    gmail_thread_id=prior_thread_id,
                )
                sent_ts = datetime.utcnow()
                s.gmail_message_id = msg_id
                s.gmail_thread_id = thread_id
                s.sent_subject = subject
                s.status = SendStatus.sent
                s.sent_at = sent_ts
                s.claimed_at = None
                did_send = True

                db.add(Event(
                    contact_id=contact.id,
                    send_id=s.id,
                    type=EventType.sent,
                    data={"gmail_message_id": msg_id, "thread_id": thread_id},
                ))
                # Commit sent status BEFORE downstream auto-advance/enqueue so a follow-up error
                # never rolls back a delivered email to 'failed' (preventing retry double-sends).
                db.commit()

                try:
                    auto_advance_on_event(db, contact, EventType.sent, enrollment=enrollment)
                    enqueue_next_step(db, enrollment, step, anchor_time=sent_ts)
                    db.commit()
                except Exception as post_exc:
                    db.rollback()
                    logger.warning("Post-send follow-up error for send_id=%s: %s", s.id, post_exc)

                record_hourly_send_timestamp(
                    campaign.user_id, member_id=f"send:{s.id}"
                )
                record_hourly_send_timestamp(None, member_id=f"send:{s.id}")
                invalidate_analytics_cache()
                if campaign.sheet_sync_enabled and campaign.sheet_id:
                    enqueue_campaign_sheet_sync(campaign.id)
            except Exception as e:
                db.rollback()
                s2 = db.get(ScheduledSend, s.id)
                if s2 and not did_send:
                    s2.status = SendStatus.failed
                    s2.claimed_at = None
                    s2.error = str(e)[:1000]
                    db.commit()
                    camp2 = s2.enrollment.campaign if s2.enrollment else None
                    if camp2 and camp2.sheet_sync_enabled and camp2.sheet_id:
                        enqueue_campaign_sheet_sync(camp2.id)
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
    lock_tok = acquire_distributed_lock(f"send:{send_id}", ttl_seconds=150)
    if not lock_tok:
        s_existing = db.get(ScheduledSend, send_id)
        if s_existing is None:
            raise ValueError("send not found")
        return s_existing

    did_send = False
    try:
        from sqlalchemy import update as sa_update
        import secrets as _sec
        s = db.get(ScheduledSend, send_id)
        if s is None:
            raise ValueError("send not found")
        if s.status != SendStatus.pending:
            raise ValueError(f"send is already {s.status.value}")

        claim_now = datetime.utcnow()
        stale_cut = claim_now - timedelta(minutes=5)
        attempt_tok = _sec.token_hex(12)
        claim_res = db.execute(
            sa_update(ScheduledSend)
            .where(
                ScheduledSend.id == send_id,
                ScheduledSend.status == SendStatus.pending,
                (ScheduledSend.claimed_at.is_(None)) | (ScheduledSend.claimed_at < stale_cut),
            )
            .values(claimed_at=claim_now, attempt_token=attempt_tok)
        )
        db.commit()
        if claim_res.rowcount != 1:
            return db.get(ScheduledSend, send_id)

        db.refresh(s)
        enrollment = s.enrollment
        contact = enrollment.contact
        campaign = enrollment.campaign
        step = s.step

        reasons = []
        if contact.unsubscribed:
            reasons.append("contact unsubscribed")
        if step and step.order > 0:
            rep_flag, rep_reason = has_recipient_replied_for_followup(db, enrollment)
            if rep_flag:
                reasons.append(rep_reason)
                if enrollment.status == EnrollmentStatus.active:
                    enrollment.status = EnrollmentStatus.stopped
                    enrollment.stopped_reason = "replied"
        else:
            if enrollment.stage in SKIP_RECIPIENT_STAGES:
                reasons.append(f"recipient stage={enrollment.stage.value}")
            if contact.stage in SKIP_CONTACT_STAGES:
                reasons.append(f"contact stage={contact.stage.value}")
        if enrollment.status == EnrollmentStatus.stopped and not reasons:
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
            if (
                step.order > 0
                and getattr(step, "condition", "no_reply") == "not_opened"
                and enrollment.stage == RecipientStage.opened
            ):
                s.status = SendStatus.skipped
                s.error = "skipped: recipient already opened (condition=not_opened)"
                enqueue_next_step(db, enrollment, step, anchor_time=datetime.utcnow())
                db.commit()
                return s
            template = step.template
            subject, body, fmt = render_email(db, template, contact, s)
            in_reply_to, references, subject_override, prior_thread_id = _thread_context(
                db, enrollment, current_step=step
            )
            if subject_override is not None:
                subject = subject_override
            db.flush()

            user_creds = resolve_user_sending_creds(db, campaign.user) if campaign.user else None
            cf = contact.custom_fields or {}
            unsub_url = build_unsubscribe_url(
                resolve_base_url(db),
                contact_id=contact.id,
                send_id=s.id,
                email=contact.email,
            )
            msg_id, thread_id = send_email(
                contact.email, subject, body, fmt,
                in_reply_to=in_reply_to, references=references,
                creds=user_creds,
                cc=cf.get("_cc"),
                bcc=cf.get("_bcc"),
                attachments=campaign.attachments or None,
                unsubscribe_url=unsub_url,
                gmail_thread_id=prior_thread_id,
            )
            sent_ts = datetime.utcnow()
            s.gmail_message_id = msg_id
            s.gmail_thread_id = thread_id
            s.sent_subject = subject
            s.status = SendStatus.sent
            s.sent_at = sent_ts
            s.claimed_at = None
            did_send = True

            db.add(Event(
                contact_id=contact.id,
                send_id=s.id,
                type=EventType.sent,
                data={"gmail_message_id": msg_id, "thread_id": thread_id},
            ))
            db.commit()

            try:
                auto_advance_on_event(db, contact, EventType.sent, enrollment=enrollment)
                enqueue_next_step(db, enrollment, step, anchor_time=sent_ts)
                db.commit()
            except Exception as post_exc:
                db.rollback()
                logger.warning("Post-send follow-up error for send_id=%s: %s", send_id, post_exc)

            record_hourly_send_timestamp(campaign.user_id, member_id=f"send:{s.id}")
            record_hourly_send_timestamp(None, member_id=f"send:{s.id}")
            invalidate_analytics_cache()
            if campaign.sheet_sync_enabled and campaign.sheet_id:
                enqueue_campaign_sheet_sync(campaign.id)
            return s
        except Exception as e:
            db.rollback()
            s2 = db.get(ScheduledSend, send_id)
            if s2 and not did_send:
                s2.status = SendStatus.failed
                s2.claimed_at = None
                s2.error = str(e)[:1000]
                db.commit()
                camp2 = s2.enrollment.campaign if s2.enrollment else None
                if camp2 and camp2.sheet_sync_enabled and camp2.sheet_id:
                    enqueue_campaign_sheet_sync(camp2.id)
            invalidate_analytics_cache()
            raise
    finally:
        release_distributed_lock(f"send:{send_id}", lock_tok)


def blast_pending_sends(send_ids: list[int], enforce_rate_limits: bool = True) -> None:
    """Dispatch a batch of pending sends asynchronously via the ARQ + Redis task queue
    (or managed graceful-shutdown executor fallback when no external worker is active).

    Eliminates raw unmanaged daemon threads while preserving human-like jitter spacing,
    matured daily caps, and 25/hour safe-sending enforcement.
    """
    from ..task_queue import enqueue_send_batch

    enqueue_send_batch(send_ids, enforce_rate_limits=enforce_rate_limits)


def poll_replies_job() -> None:
    db: Session = SessionLocal()
    try:
        poll_replies(db)
    except Exception:
        logger.exception("poll_replies_job failed")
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
