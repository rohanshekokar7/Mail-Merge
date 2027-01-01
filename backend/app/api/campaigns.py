from __future__ import annotations

from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, func, distinct, case
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import (
    Campaign, CampaignStep, CampaignStatus, Enrollment, EnrollmentStatus,
    ScheduledSend, SendStatus, Event, EventType, Contact, ContactStage,
    RecipientStage, Template, TrackingToken, User,
)
from sqlalchemy import delete as sa_delete
from pydantic import BaseModel

from ..schemas import (
    CampaignCreate, CampaignUpdate, CampaignOut, CampaignSummaryOut, CampaignStepIn,
    EnrollRequest,
)
from ..campaigns.enroll import enroll_contacts, schedule_first_step_for_unscheduled
from ..campaigns.scheduler import send_one_now, blast_pending_sends
from ..gmail.replies import poll_replies_if_stale
from ..gmail.sheets import sync_campaign_to_google_sheet
from ..auth_utils import (
    contact_visibility_clause,
    get_current_user,
    require_campaign_access,
)
from ..cache import invalidate_analytics_cache
from ..models import UserRole


class StepsPayload(BaseModel):
    steps: list[CampaignStepIn]


class DuplicatePayload(BaseModel):
    name: Optional[str] = None
    copy_recipients: bool = False


router = APIRouter(prefix="/api/campaigns", tags=["campaigns"])


@router.post("", response_model=CampaignOut)
def create_campaign(
    payload: CampaignCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = Campaign(
        name=payload.name,
        status=payload.status,
        thread_emails=payload.thread_emails,
        user_id=current_user.id,
    )
    db.add(c)
    db.commit()
    db.refresh(c)
    invalidate_analytics_cache()
    return c


def _compute_campaign_summaries(db: Session, campaign_ids: list[int]) -> dict[int, CampaignSummaryOut]:
    if not campaign_ids:
        return {}

    # 1. Enrollment counts + registered counts per campaign
    enr_rows = db.execute(
        select(
            Enrollment.campaign_id,
            func.count(Enrollment.id),
            func.sum(case((Contact.stage == ContactStage.registered, 1), else_=0)),
        )
        .join(Contact, Enrollment.contact_id == Contact.id)
        .where(Enrollment.campaign_id.in_(campaign_ids))
        .group_by(Enrollment.campaign_id)
    ).all()
    enr_map: dict[int, tuple[int, int]] = {
        cid: (int(total or 0), int(reg or 0)) for cid, total, reg in enr_rows
    }

    # 2. ScheduledSend status breakdown + distinct sent recipients + next pending send_at
    send_rows = db.execute(
        select(
            Enrollment.campaign_id,
            func.count(ScheduledSend.id),
            func.sum(case((ScheduledSend.status == SendStatus.sent, 1), else_=0)),
            func.sum(case((ScheduledSend.status == SendStatus.pending, 1), else_=0)),
            func.sum(case((ScheduledSend.status == SendStatus.failed, 1), else_=0)),
            func.sum(case((ScheduledSend.status == SendStatus.skipped, 1), else_=0)),
            func.count(
                distinct(
                    case(
                        (ScheduledSend.status == SendStatus.sent, Enrollment.contact_id),
                        else_=None,
                    )
                )
            ),
            func.min(
                case(
                    (ScheduledSend.status == SendStatus.pending, ScheduledSend.send_at),
                    else_=None,
                )
            ),
        )
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .where(Enrollment.campaign_id.in_(campaign_ids))
        .group_by(Enrollment.campaign_id)
    ).all()
    send_map: dict[int, tuple[int, int, int, int, int, int, Optional[object]]] = {
        cid: (
            int(tot or 0),
            int(sent or 0),
            int(pend or 0),
            int(fail or 0),
            int(skip or 0),
            int(sent_recips or 0),
            next_at,
        )
        for cid, tot, sent, pend, fail, skip, sent_recips, next_at in send_rows
    }

    # 3. Unique contact engagement counts per event type
    ev_rows = db.execute(
        select(
            Enrollment.campaign_id,
            Event.type,
            func.count(distinct(Event.contact_id)),
        )
        .join(ScheduledSend, Event.send_id == ScheduledSend.id)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .where(
            Enrollment.campaign_id.in_(campaign_ids),
            Event.type.in_([EventType.opened, EventType.clicked, EventType.replied, EventType.bounced]),
        )
        .group_by(Enrollment.campaign_id, Event.type)
    ).all()
    ev_map: dict[tuple[int, EventType], int] = {
        (cid, etype): int(cnt or 0) for cid, etype, cnt in ev_rows
    }

    out: dict[int, CampaignSummaryOut] = {}
    for cid in campaign_ids:
        enrolled, registered = enr_map.get(cid, (0, 0))
        tot_sends, sent, pending, failed, skipped, sent_recips, next_at = send_map.get(
            cid, (0, 0, 0, 0, 0, 0, None)
        )
        opens = ev_map.get((cid, EventType.opened), 0)
        clicks = ev_map.get((cid, EventType.clicked), 0)
        replies = ev_map.get((cid, EventType.replied), 0)
        bounces = ev_map.get((cid, EventType.bounced), 0) + failed
        denom = sent_recips or sent
        display_recipients = max(enrolled, tot_sends, sent_recips)

        def _r(num: int, d: int) -> float:
            return round(num / d, 4) if d > 0 else 0.0

        out[cid] = CampaignSummaryOut(
            enrolled=enrolled,
            recipients=display_recipients,
            total_sends=tot_sends,
            sent=sent,
            pending=pending,
            failed=failed,
            skipped=skipped,
            opens=opens,
            clicks=clicks,
            replies=replies,
            bounces=bounces,
            open_rate=_r(opens, denom),
            click_rate=_r(clicks, denom),
            reply_rate=_r(replies, denom),
            registered_rate=_r(registered, enrolled),
            next_send_at=next_at,
        )
    return out


def _serialize_campaign(c: Campaign, summary: Optional[CampaignSummaryOut] = None) -> CampaignOut:
    dto = CampaignOut.model_validate(c)
    dto.summary = summary
    return dto


@router.get("", response_model=list[CampaignOut])
def list_campaigns(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    q = select(Campaign).order_by(Campaign.created_at.desc())
    if current_user.role != UserRole.admin:
        q = q.where(Campaign.user_id == current_user.id)
    campaigns = list(db.scalars(q).all())
    summaries = _compute_campaign_summaries(db, [c.id for c in campaigns])
    return [_serialize_campaign(c, summaries.get(c.id)) for c in campaigns]


@router.get("/{campaign_id}", response_model=CampaignOut)
def get_campaign(
    campaign_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    summaries = _compute_campaign_summaries(db, [c.id])
    return _serialize_campaign(c, summaries.get(c.id))


@router.patch("/{campaign_id}", response_model=CampaignOut)
def update_campaign(
    campaign_id: int,
    payload: CampaignUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    if payload.name is not None:
        c.name = payload.name
    activating = (
        payload.status is not None
        and payload.status == CampaignStatus.active
        and c.status != CampaignStatus.active
    )
    if payload.status is not None:
        c.status = payload.status
    if payload.thread_emails is not None:
        c.thread_emails = payload.thread_emails
    if payload.sheet_sync_enabled is not None:
        c.sheet_sync_enabled = payload.sheet_sync_enabled
    db.commit()
    if activating:
        schedule_first_step_for_unscheduled(db, c)
    db.refresh(c)
    invalidate_analytics_cache()
    return c


@router.post("/{campaign_id}/sync-sheet")
def sync_campaign_sheet_now(
    campaign_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Trigger immediate live writeback of Delivery Status, Seen At, and Replied into Google Sheets."""
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    if not c.sheet_url and not c.sheet_id:
        raise HTTPException(400, "No Google Sheet is linked to this campaign.")
    res = sync_campaign_to_google_sheet(db, c, force=True)
    if not res.get("ok"):
        raise HTTPException(400, res.get("error") or "Google Sheet sync failed")
    return res


@router.delete("/{campaign_id}")
def delete_campaign(
    campaign_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    db.delete(c)
    db.commit()
    invalidate_analytics_cache()
    return {"ok": True}


@router.post("/{campaign_id}/duplicate", response_model=CampaignOut)
def duplicate_campaign(
    campaign_id: int,
    payload: DuplicatePayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    src = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    new_name = (payload.name or f"{src.name} (copy)").strip()
    if not new_name:
        raise HTTPException(400, "name cannot be empty")
    dup = Campaign(
        name=new_name,
        status=CampaignStatus.draft,
        thread_emails=src.thread_emails,
        user_id=current_user.id,
    )
    db.add(dup)
    db.flush()
    for s in src.steps:
        db.add(CampaignStep(
            campaign_id=dup.id,
            order=s.order,
            template_id=s.template_id,
            day_offset=s.day_offset,
            condition=getattr(s, "condition", "no_reply") or "no_reply",
        ))
    db.flush()
    if payload.copy_recipients:
        contact_ids = list(db.scalars(
            select(distinct(Enrollment.contact_id)).where(
                Enrollment.campaign_id == src.id
            )
        ).all())
        if contact_ids:
            enroll_contacts(db, dup, contact_ids)
    db.commit()
    db.refresh(dup)
    return dup


@router.put("/{campaign_id}/steps", response_model=CampaignOut)
def replace_steps(
    campaign_id: int,
    payload: StepsPayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    from ..auth_utils import can_view_template
    steps = payload.steps
    for s in steps:
        tpl = db.get(Template, s.template_id)
        if not tpl:
            raise HTTPException(400, f"template {s.template_id} not found")
        if current_user.role != UserRole.admin and not can_view_template(current_user, tpl.category):
            raise HTTPException(403, f"You do not have access to template {s.template_id}")
    has_sends = db.scalar(
        select(ScheduledSend.id)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .where(Enrollment.campaign_id == c.id)
        .limit(1)
    )
    if has_sends is not None:
        raise HTTPException(409, "Cannot replace steps on a campaign that already has scheduled or sent emails.")
    for existing in list(c.steps):
        db.delete(existing)
    db.flush()
    for s in steps:
        cond = getattr(s, "condition", "no_reply") or "no_reply"
        if cond not in {"always", "no_reply", "not_opened"}:
            raise HTTPException(400, f"invalid step condition: {cond}")
        db.add(CampaignStep(
            campaign_id=c.id,
            order=s.order,
            template_id=s.template_id,
            day_offset=s.day_offset,
            condition=cond,
        ))
    db.commit()
    db.refresh(c)
    return c


@router.post("/{campaign_id}/enroll")
def enroll(
    campaign_id: int,
    payload: EnrollRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    ids: list[int] = []
    vis = contact_visibility_clause(current_user)
    if payload.contact_ids is not None:
        if len(payload.contact_ids) == 0:
            raise HTTPException(400, "contact_ids cannot be empty")
        q_chk = select(Contact.id).where(Contact.id.in_(list(payload.contact_ids)))
        if vis is not None:
            q_chk = q_chk.where(vis)
        ids = list(db.scalars(q_chk).all())
    else:
        filt = payload.filter or {}
        q = select(Contact.id).where(Contact.unsubscribed == False)  # noqa: E712
        if vis is not None:
            q = q.where(vis)
        stage = filt.get("stage")
        if stage:
            try:
                stage_enum = ContactStage(stage)
            except ValueError:
                raise HTTPException(400, "invalid stage filter")
            q = q.where(Contact.stage == stage_enum)
        source = filt.get("source")
        if source:
            q = q.where(Contact.source == source)
        # Exclude contacts already enrolled in this campaign.
        already = select(Enrollment.contact_id).where(
            Enrollment.campaign_id == campaign_id
        )
        q = q.where(Contact.id.not_in(already))
        ids = list(db.scalars(q).all())
    if not ids:
        raise HTTPException(400, "no matching contacts to enroll")
    result = enroll_contacts(db, c, ids)
    return result


@router.delete("/{campaign_id}/enrollments/{enrollment_id}")
def remove_enrollment(
    campaign_id: int,
    enrollment_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Hard-delete an enrollment along with its sends, tracking tokens, and
    related send-scoped events. Engagement history for those sends is lost."""
    require_campaign_access(db.get(Campaign, campaign_id), current_user)
    enr = db.get(Enrollment, enrollment_id)
    if not enr or enr.campaign_id != campaign_id:
        raise HTTPException(404, "enrollment not found")

    send_ids = list(db.scalars(
        select(ScheduledSend.id).where(ScheduledSend.enrollment_id == enr.id)
    ).all())
    if send_ids:
        db.execute(sa_delete(TrackingToken).where(TrackingToken.send_id.in_(send_ids)))
        db.execute(sa_delete(Event).where(Event.send_id.in_(send_ids)))
    # Enrollment cascades to ScheduledSend via relationship config.
    db.delete(enr)
    db.commit()
    return {"ok": True, "deleted_sends": len(send_ids)}


@router.post("/{campaign_id}/sends/{send_id}/send-now")
def send_now(
    campaign_id: int,
    send_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    s = db.get(ScheduledSend, send_id)
    if not s or s.enrollment.campaign_id != campaign_id:
        raise HTTPException(404, "send not found in this campaign")

    from ..campaigns.window import compute_safe_schedule_plan, is_in_window

    if not is_in_window(db=db):
        plan = compute_safe_schedule_plan(db, 1, user=c.user or current_user, allow_immediate=False)
        slots = plan.get("scheduled_slots_utc") or []
        if slots and s.status == SendStatus.pending:
            s.send_at = slots[0]
            db.commit()
        return {
            "send_id": s.id,
            "status": s.status.value,
            "sent_at": s.sent_at.isoformat() if s.sent_at else None,
            "send_at": s.send_at.isoformat() if s.send_at else None,
            "deferred_to_working_hours": True,
            "error": None,
        }

    try:
        s = send_one_now(db, send_id)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f"send failed: {e}")
    return {
        "send_id": s.id,
        "status": s.status.value,
        "sent_at": s.sent_at.isoformat() if s.sent_at else None,
        "error": s.error,
    }


def _dispatch_rows_with_safe_plan(
    db: Session,
    c: Campaign,
    current_user: User,
    rows: list[ScheduledSend],
    *,
    always_commit: bool = False,
) -> dict:
    """Schedule deferred sends into safe working-hours slots and blast immediate ones."""
    from ..campaigns.window import compute_safe_schedule_plan

    plan = compute_safe_schedule_plan(
        db, len(rows), user=c.user or current_user, allow_immediate=True
    )
    imm_count = plan["immediate_count"]
    imm_rows = rows[:imm_count]
    def_rows = rows[imm_count:]
    slots = plan.get("scheduled_slots_utc") or []
    now_utc = datetime.utcnow()
    imm_updated = False
    for r in imm_rows:
        if r.send_at and r.send_at < now_utc:
            r.send_at = now_utc
            imm_updated = True
    for idx, r in enumerate(def_rows):
        if idx < len(slots):
            r.send_at = slots[idx]
    if def_rows or imm_updated or always_commit:
        db.commit()
    if imm_rows:
        blast_pending_sends([r.id for r in imm_rows])
    return {
        "queued": len(rows),
        "immediate_count": len(imm_rows),
        "deferred_count": len(def_rows),
        "first_send_label": plan.get("first_send_label"),
    }


@router.post("/{campaign_id}/sends/send-all")
def send_all_now(
    campaign_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Dispatch pending sends for this campaign strictly within working hours & safe-send caps.

    Outside working hours (e.g. 10 PM), queues all pending sends starting at 9:00 AM next working day.
    """
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    rows = list(
        db.scalars(
            select(ScheduledSend)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .join(Contact, Enrollment.contact_id == Contact.id)
            .where(
                Enrollment.campaign_id == campaign_id,
                Enrollment.status == EnrollmentStatus.active,
                Contact.unsubscribed == False,  # noqa: E712
                ScheduledSend.status == SendStatus.pending,
            )
            .order_by(ScheduledSend.send_at.asc())
        ).all()
    )
    if not rows:
        return {"queued": 0, "immediate_count": 0, "deferred_count": 0}

    return _dispatch_rows_with_safe_plan(db, c, current_user, rows)


@router.post("/{campaign_id}/sends/send-safe-batch")
def send_safe_batch_now(
    campaign_id: int,
    limit: int = 25,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Safely send up to `limit` (max 25) pending emails within working hours, or queue for 9:00 AM if after-hours."""
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    safe_limit = max(1, min(limit, 25))
    rows = list(
        db.scalars(
            select(ScheduledSend)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .join(Contact, Enrollment.contact_id == Contact.id)
            .where(
                Enrollment.campaign_id == campaign_id,
                Enrollment.status == EnrollmentStatus.active,
                Contact.unsubscribed == False,  # noqa: E712
                ScheduledSend.status == SendStatus.pending,
            )
            .order_by(ScheduledSend.send_at.asc())
            .limit(safe_limit)
        ).all()
    )
    if not rows:
        return {"queued": 0, "immediate_count": 0, "deferred_count": 0}

    return _dispatch_rows_with_safe_plan(db, c, current_user, rows)


@router.post("/{campaign_id}/sends/retry-failed")
def retry_failed_sends(
    campaign_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Reset all failed sends in this campaign to pending and reschedule them safely."""
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    candidates = list(
        db.scalars(
            select(ScheduledSend)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .join(Contact, Enrollment.contact_id == Contact.id)
            .join(CampaignStep, ScheduledSend.step_id == CampaignStep.id)
            .where(
                Enrollment.campaign_id == campaign_id,
                Enrollment.status == EnrollmentStatus.active,
                Contact.unsubscribed == False,  # noqa: E712
                ScheduledSend.status == SendStatus.failed,
            )
            .order_by(Enrollment.id.asc(), CampaignStep.order.asc(), ScheduledSend.send_at.asc())
        ).all()
    )
    # Only retry the earliest failed step per enrollment (avoid blasting step 0 + 1 together)
    rows: list[ScheduledSend] = []
    seen_enr: set[int] = set()
    for r in candidates:
        if r.enrollment_id in seen_enr:
            continue
        seen_enr.add(r.enrollment_id)
        rows.append(r)
    if not rows:
        return {"retried": 0, "queued": 0, "immediate_count": 0, "deferred_count": 0}

    now_utc = datetime.utcnow()
    for r in rows:
        r.status = SendStatus.pending
        r.error = None
        r.claimed_at = None
        r.attempt_token = None
        r.send_at = now_utc

    res = _dispatch_rows_with_safe_plan(db, c, current_user, rows, always_commit=True)
    invalidate_analytics_cache()
    if c.sheet_sync_enabled and c.sheet_id:
        from ..gmail.sheets import enqueue_campaign_sheet_sync
        enqueue_campaign_sheet_sync(c.id)
    return {"retried": len(rows), **res}


@router.get("/{campaign_id}/upcoming")
def upcoming(
    campaign_id: int,
    limit: int = 20,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_campaign_access(db.get(Campaign, campaign_id), current_user)
    q = (
        select(ScheduledSend, Enrollment, Contact, CampaignStep, Template)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Contact, Enrollment.contact_id == Contact.id)
        .join(CampaignStep, ScheduledSend.step_id == CampaignStep.id)
        .join(Template, CampaignStep.template_id == Template.id)
        .where(
            Enrollment.campaign_id == campaign_id,
            ScheduledSend.status == SendStatus.pending,
        )
        .order_by(ScheduledSend.send_at.asc())
        .limit(limit)
    )
    rows = db.execute(q).all()
    return [
        {
            "send_id": s.id,
            "send_at": s.send_at.isoformat() + "Z" if s.send_at.tzinfo is None else s.send_at.isoformat(),
            "step_order": step.order,
            "template_name": tpl.name,
            "contact_id": contact.id,
            "contact_email": contact.email,
            "contact_name": contact.name,
        }
        for (s, _enr, contact, step, tpl) in rows
    ]


@router.get("/{campaign_id}/recipients")
def list_recipients(
    campaign_id: int,
    stage: Optional[RecipientStage] = None,
    clicked: Optional[bool] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_campaign_access(db.get(Campaign, campaign_id), current_user)

    q = (
        select(Enrollment, Contact)
        .join(Contact, Enrollment.contact_id == Contact.id)
        .where(Enrollment.campaign_id == campaign_id)
    )
    if stage is not None:
        q = q.where(Enrollment.stage == stage)
    rows = db.execute(q.order_by(Enrollment.enrolled_at.desc())).all()

    result = []
    for enr, contact in rows:
        sends = db.scalars(
            select(ScheduledSend).where(ScheduledSend.enrollment_id == enr.id)
        ).all()
        sent_count = sum(1 for s in sends if s.status == SendStatus.sent)
        pending = [s for s in sends if s.status == SendStatus.pending]
        next_send_at = min((s.send_at for s in pending), default=None)

        send_ids = [s.id for s in sends]
        opens_unique = 0
        replies_unique = 0
        clicks_count = 0
        if send_ids:
            opens_unique = db.scalar(
                select(func.count(distinct(Event.send_id)))
                .where(Event.send_id.in_(send_ids), Event.type == EventType.opened)
            ) or 0
            replies_unique = db.scalar(
                select(func.count(distinct(Event.send_id)))
                .where(Event.send_id.in_(send_ids), Event.type == EventType.replied)
            ) or 0
            clicks_count = db.scalar(
                select(func.count(Event.id))
                .where(Event.send_id.in_(send_ids), Event.type == EventType.clicked)
            ) or 0

        if clicked is True and clicks_count == 0:
            continue
        if clicked is False and clicks_count > 0:
            continue

        result.append({
            "enrollment_id": enr.id,
            "contact_id": contact.id,
            "contact_email": contact.email,
            "contact_name": contact.name,
            "stage": enr.stage.value,
            "status": enr.status.value,
            "enrolled_at": enr.enrolled_at.isoformat(),
            "sent_count": sent_count,
            "opens_unique": opens_unique,
            "replies_unique": replies_unique,
            "clicks_count": clicks_count,
            "next_send_at": next_send_at.isoformat() if next_send_at else None,
            "unsubscribed": contact.unsubscribed,
        })
    return result


@router.get("/{campaign_id}/recipients/{enrollment_id}/timeline")
def recipient_timeline(
    campaign_id: int,
    enrollment_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_campaign_access(db.get(Campaign, campaign_id), current_user)
    enr = db.get(Enrollment, enrollment_id)
    if not enr or enr.campaign_id != campaign_id:
        raise HTTPException(404, "enrollment not found in this campaign")
    contact = enr.contact

    sends = db.scalars(
        select(ScheduledSend)
        .where(ScheduledSend.enrollment_id == enrollment_id)
        .order_by(ScheduledSend.send_at.asc())
    ).all()

    send_payloads = []
    for s in sends:
        step = s.step
        template = step.template if step else None
        events = db.scalars(
            select(Event)
            .where(Event.send_id == s.id)
            .order_by(Event.created_at.asc())
        ).all()
        send_payloads.append({
            "send_id": s.id,
            "step_order": step.order if step else None,
            "template_name": template.name if template else None,
            "status": s.status.value,
            "send_at": s.send_at.isoformat(),
            "sent_at": s.sent_at.isoformat() if s.sent_at else None,
            "error": s.error,
            "events": [
                {
                    "id": e.id,
                    "type": e.type.value,
                    "created_at": e.created_at.isoformat(),
                    "data": e.data or {},
                }
                for e in events
            ],
        })

    # Also surface stage_change events not tied to a send (manual stage edits etc.)
    stage_events = db.scalars(
        select(Event)
        .where(
            Event.contact_id == contact.id,
            Event.type == EventType.stage_change,
            Event.send_id.is_(None),
        )
        .order_by(Event.created_at.asc())
    ).all()

    return {
        "enrollment": {
            "id": enr.id,
            "campaign_id": enr.campaign_id,
            "contact_id": contact.id,
            "contact_email": contact.email,
            "contact_name": contact.name,
            "stage": enr.stage.value,
            "status": enr.status.value,
            "enrolled_at": enr.enrolled_at.isoformat(),
            "stopped_reason": enr.stopped_reason,
        },
        "sends": send_payloads,
        "stage_events": [
            {
                "id": e.id,
                "created_at": e.created_at.isoformat(),
                "data": e.data or {},
            }
            for e in stage_events
        ],
    }


@router.post("/{campaign_id}/pause", response_model=CampaignOut)
def pause(
    campaign_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    c.status = CampaignStatus.paused
    db.commit()
    db.refresh(c)
    return c


@router.post("/{campaign_id}/resume", response_model=CampaignOut)
def resume(
    campaign_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = require_campaign_access(db.get(Campaign, campaign_id), current_user)
    was_active = c.status == CampaignStatus.active
    c.status = CampaignStatus.active
    db.commit()
    if not was_active:
        schedule_first_step_for_unscheduled(db, c)
    db.refresh(c)
    return c


@router.get("/{campaign_id}/stats")
def stats(
    campaign_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_campaign_access(db.get(Campaign, campaign_id), current_user)

    try:
        poll_replies_if_stale(db)
    except Exception:
        db.rollback()

    enrolled = db.scalar(
        select(func.count(Enrollment.id)).where(Enrollment.campaign_id == campaign_id)
    ) or 0

    sent_q = (
        select(func.count(ScheduledSend.id))
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .where(Enrollment.campaign_id == campaign_id, ScheduledSend.status == SendStatus.sent)
    )
    sent = db.scalar(sent_q) or 0

    total_sends = db.scalar(
        select(func.count(ScheduledSend.id))
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .where(Enrollment.campaign_id == campaign_id)
    ) or 0

    recipients = db.scalar(
        select(func.count(distinct(Enrollment.contact_id)))
        .join(ScheduledSend, ScheduledSend.enrollment_id == Enrollment.id)
        .where(Enrollment.campaign_id == campaign_id, ScheduledSend.status == SendStatus.sent)
    ) or 0

    def _ev_count(event_type: EventType) -> tuple[int, int]:
        total = db.scalar(
            select(func.count(Event.id))
            .join(ScheduledSend, Event.send_id == ScheduledSend.id)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .where(Enrollment.campaign_id == campaign_id, Event.type == event_type)
        ) or 0
        unique = db.scalar(
            select(func.count(distinct(Event.contact_id)))
            .join(ScheduledSend, Event.send_id == ScheduledSend.id)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .where(Enrollment.campaign_id == campaign_id, Event.type == event_type)
        ) or 0
        return total, unique

    opens, unique_opens = _ev_count(EventType.opened)
    clicks, unique_clicks = _ev_count(EventType.clicked)
    replies, unique_replies = _ev_count(EventType.replied)

    registered = db.scalar(
        select(func.count(Enrollment.id))
        .join(Contact, Enrollment.contact_id == Contact.id)
        .where(Enrollment.campaign_id == campaign_id, Contact.stage == ContactStage.registered)
    ) or 0
    unsubscribed = db.scalar(
        select(func.count(distinct(Contact.id)))
        .join(Enrollment, Enrollment.contact_id == Contact.id)
        .where(Enrollment.campaign_id == campaign_id, Contact.unsubscribed == True)
    ) or 0

    def _rate(num: int, denom: int) -> float:
        return round((num / denom), 4) if denom else 0.0

    rates = {
        "open": _rate(unique_opens, recipients),
        "click": _rate(unique_clicks, recipients),
        "reply": _rate(unique_replies, recipients),
        "registered": _rate(registered, enrolled),
        "unsubscribed": _rate(unsubscribed, enrolled),
    }

    by_step = []
    steps = db.scalars(
        select(CampaignStep).where(CampaignStep.campaign_id == campaign_id).order_by(CampaignStep.order)
    ).all()
    for step in steps:
        step_sent = db.scalar(
            select(func.count(ScheduledSend.id))
            .where(ScheduledSend.step_id == step.id, ScheduledSend.status == SendStatus.sent)
        ) or 0
        step_opens = db.scalar(
            select(func.count(distinct(Event.contact_id)))
            .join(ScheduledSend, Event.send_id == ScheduledSend.id)
            .where(ScheduledSend.step_id == step.id, Event.type == EventType.opened)
        ) or 0
        step_clicks = db.scalar(
            select(func.count(distinct(Event.contact_id)))
            .join(ScheduledSend, Event.send_id == ScheduledSend.id)
            .where(ScheduledSend.step_id == step.id, Event.type == EventType.clicked)
        ) or 0
        step_replies = db.scalar(
            select(func.count(distinct(Event.contact_id)))
            .join(ScheduledSend, Event.send_id == ScheduledSend.id)
            .where(ScheduledSend.step_id == step.id, Event.type == EventType.replied)
        ) or 0
        by_step.append({
            "order": step.order,
            "sent": step_sent,
            "opens": step_opens,
            "clicks": step_clicks,
            "replies": step_replies,
            "open_rate": _rate(step_opens, step_sent),
            "click_rate": _rate(step_clicks, step_sent),
            "reply_rate": _rate(step_replies, step_sent),
        })

    return {
        "sent": sent,
        "total_sends": total_sends,
        "recipients": recipients,
        "opens": opens,
        "unique_opens": unique_opens,
        "clicks": clicks,
        "unique_clicks": unique_clicks,
        "replies": replies,
        "unique_replies": unique_replies,
        "enrolled": enrolled,
        "registered": registered,
        "unsubscribed": unsubscribed,
        "rates": rates,
        "by_step": by_step,
    }
