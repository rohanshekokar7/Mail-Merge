from __future__ import annotations

import base64
import logging
import re
import secrets
from datetime import datetime, timedelta
from typing import Any, Optional

from bs4 import BeautifulSoup
from fastapi import APIRouter, Depends, HTTPException
from jinja2 import Environment, BaseLoader, meta, select_autoescape
from pydantic import BaseModel, Field
from sqlalchemy import select, func
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db, SessionLocal
from ..models import (
    Campaign, CampaignStep, CampaignStatus, Enrollment, EnrollmentStatus,
    ScheduledSend, SendStatus, Contact, ContactStage, RecipientStage,
    Template, User,
)
from ..gmail.send import send_email
from ..campaigns.scheduler import blast_pending_sends, send_one_now, _sends_today
from ..campaigns.enroll import _jittered_send_at
from ..campaigns.window import compute_safe_schedule_plan
from ..settings_store import resolve_daily_send_cap
from ..auth_utils import get_current_user_optional, resolve_user_sending_creds
from ..deliverability import verify_recipients_list, analyze_spam_risk, verify_single_email

logger = logging.getLogger("app")

router = APIRouter(prefix="/api/mail-merge", tags=["mail-merge"])


def _string_env(autoescape: bool = False) -> Environment:
    return Environment(
        loader=BaseLoader(),
        autoescape=select_autoescape(["html", "xml"]) if autoescape else False,
    )


def _detect_template_variables(template_str: str) -> set[str]:
    """Extract all undeclared variable names used in a Jinja2 template string."""
    if not template_str:
        return set()
    try:
        env = _string_env(autoescape=False)
        parsed = env.parse(template_str)
        return meta.find_undeclared_variables(parsed)
    except Exception:
        return set()


def _build_context(recipient_data: dict[str, Any]) -> dict[str, Any]:
    ctx = {
        "email": recipient_data.get("email", ""),
        "name": recipient_data.get("name", ""),
        "unsubscribe_keyword": settings.UNSUBSCRIBE_KEYWORD,
    }
    # Add all custom fields or root keys
    for k, v in recipient_data.items():
        if k not in ctx and v is not None:
            ctx[k] = v
    custom_fields = recipient_data.get("custom_fields")
    if isinstance(custom_fields, dict):
        for k, v in custom_fields.items():
            if v is not None:
                ctx[k] = v
    return ctx


class MailMergePreviewRequest(BaseModel):
    subject_template: str
    body_template: str
    format: str = "html"
    recipient: dict[str, Any] = Field(default_factory=dict)


class MailMergePreviewResponse(BaseModel):
    subject: str
    body: str
    format: str
    detected_variables: list[str]
    missing_variables: list[str]
    error: Optional[str] = None


@router.post("/preview", response_model=MailMergePreviewResponse)
def preview_mail_merge(payload: MailMergePreviewRequest):
    ctx = _build_context(payload.recipient)
    fmt = (payload.format or "html").lower()

    # Detect all variables in both templates
    subject_vars = _detect_template_variables(payload.subject_template)
    body_vars = _detect_template_variables(payload.body_template)
    all_vars = sorted(subject_vars.union(body_vars))

    missing = [v for v in all_vars if v not in ctx or ctx[v] == "" or ctx[v] is None]

    try:
        env_subject = _string_env(autoescape=False)
        rendered_subject = env_subject.from_string(payload.subject_template).render(**ctx)

        env_body = _string_env(autoescape=(fmt == "html"))
        rendered_body = env_body.from_string(payload.body_template).render(**ctx)

        return MailMergePreviewResponse(
            subject=rendered_subject,
            body=rendered_body,
            format=fmt,
            detected_variables=all_vars,
            missing_variables=missing,
            error=None,
        )
    except Exception as e:
        logger.warning("Mail merge preview template error: %s", e)
        return MailMergePreviewResponse(
            subject="",
            body="",
            format=fmt,
            detected_variables=all_vars,
            missing_variables=missing,
            error=str(e),
        )


class VerifyRecipientsPayload(BaseModel):
    recipients: list[dict[str, Any]] = Field(default_factory=list)


@router.post("/verify-recipients")
def verify_recipients_endpoint(payload: VerifyRecipientsPayload):
    """Pre-flight verification for bulk recipients.
    Detects syntax flaws, dead domains without MX records, common typos, and duplicates.
    """
    if not payload.recipients:
        return {
            "total_processed": 0,
            "deliverable_count": 0,
            "typo_count": 0,
            "undeliverable_count": 0,
            "duplicate_count": 0,
            "bounce_risk_pct": 0,
            "deliverable": [],
            "typos": [],
            "undeliverable": [],
            "duplicates": [],
        }
    return verify_recipients_list(payload.recipients)


class AnalyzeSpamPayload(BaseModel):
    subject: str = ""
    body: str = ""


@router.post("/analyze-spam")
def analyze_spam_endpoint(payload: AnalyzeSpamPayload):
    """Analyze subject and body for spam keywords, all-caps, and missing unsubscribe headers."""
    return analyze_spam_risk(payload.subject, payload.body)


class AttachmentItem(BaseModel):
    filename: str
    content_type: str = "application/octet-stream"
    content_b64: str


def _validate_attachments(attachments: Optional[list[AttachmentItem]]) -> Optional[list[dict]]:
    if not attachments:
        return None
    total_bytes = 0
    cleaned: list[dict] = []
    for att in attachments:
        try:
            raw = base64.b64decode(att.content_b64, validate=True)
        except Exception:
            raise HTTPException(400, f"Invalid attachment encoding for {att.filename}")
        total_bytes += len(raw)
        if total_bytes > 15 * 1024 * 1024:
            raise HTTPException(400, "Total attachment size cannot exceed 15 MB.")
        cleaned.append({
            "filename": att.filename.strip() or "attachment",
            "content_type": att.content_type or "application/octet-stream",
            "content_b64": att.content_b64,
        })
    return cleaned or None


class MailMergeTestRequest(BaseModel):
    test_email: str
    subject_template: str
    body_template: str
    format: str = "html"
    recipient_data: dict[str, Any] = Field(default_factory=dict)
    attachments: Optional[list[AttachmentItem]] = None


@router.post("/send-test")
def send_test_email(
    payload: MailMergeTestRequest,
    db: Session = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    ctx = _build_context(payload.recipient_data)
    fmt = (payload.format or "html").lower()

    try:
        env_subject = _string_env(autoescape=False)
        subject = env_subject.from_string(payload.subject_template).render(**ctx)

        env_body = _string_env(autoescape=(fmt == "html"))
        body = env_body.from_string(payload.body_template).render(**ctx)
    except Exception as e:
        raise HTTPException(400, f"Template render error: {e}")

    creds = resolve_user_sending_creds(db, current_user)
    cleaned_attachments = _validate_attachments(payload.attachments)

    try:
        msg_id, thread_id = send_email(
            to_email=payload.test_email,
            subject=f"[TEST] {subject}",
            body=body,
            format=fmt,
            creds=creds,
            attachments=cleaned_attachments,
        )
        return {
            "ok": True,
            "message_id": msg_id,
            "thread_id": thread_id,
            "sent_to": payload.test_email,
            "subject": f"[TEST] {subject}",
            "sent_from": creds.get("sender_email") if creds else None,
        }
    except Exception as e:
        logger.exception("Failed to send test email")
        raise HTTPException(500, f"Failed to send email: {e}")


class RecipientItem(BaseModel):
    email: str
    name: Optional[str] = None
    custom_fields: dict[str, Any] = Field(default_factory=dict)


class MailMergeExecuteRequest(BaseModel):
    campaign_name: Optional[str] = None
    subject_template: str
    body_template: str
    format: str = "html"
    recipients: list[RecipientItem]
    save_contacts: bool = True
    send_mode: str = "immediate"  # "immediate" or "queue"
    scheduled_at: Optional[str] = None
    filter_invalid: bool = True  # Safeguard against hard bounces and non-existent domains
    cc: Optional[str] = None
    bcc: Optional[str] = None
    attachments: Optional[list[AttachmentItem]] = None


@router.post("/execute")
def execute_mail_merge(
    payload: MailMergeExecuteRequest,
    db: Session = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    if not payload.recipients:
        raise HTTPException(400, "Recipients list cannot be empty")

    fmt = (payload.format or "html").lower()
    now_str = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
    display_title = payload.campaign_name.strip() if payload.campaign_name else f"Mail Merge ({datetime.utcnow().strftime('%b %d, %H:%M')})"

    # 1. Create unique Template
    unique_tpl_name = f"Mail Merge: {display_title} [{secrets.token_hex(4)}]"
    template = Template(
        name=unique_tpl_name,
        subject_template=payload.subject_template,
        body=payload.body_template,
        format=fmt,
        file_path="",
    )
    db.add(template)
    db.flush()

    cleaned_attachments = _validate_attachments(payload.attachments)

    # 2. Create Campaign bound to current_user
    campaign = Campaign(
        name=display_title,
        status=CampaignStatus.active,
        thread_emails=False,
        user_id=current_user.id if current_user else None,
        attachments=cleaned_attachments,
    )
    db.add(campaign)
    db.flush()

    # 3. Create CampaignStep
    step = CampaignStep(
        campaign_id=campaign.id,
        order=0,
        template_id=template.id,
        day_offset=0,
    )
    db.add(step)
    db.flush()

    # 4. Enroll recipients and create ScheduledSends
    now = datetime.utcnow()
    send_ids: list[int] = []
    skipped_count = 0

    for r in payload.recipients:
        clean_email = r.email.strip().lower()
        if not clean_email or "@" not in clean_email:
            skipped_count += 1
            continue

        if payload.filter_invalid:
            ver = verify_single_email(clean_email)
            if not ver["is_valid"]:
                logger.info(
                    "Deliverability safeguard: skipped invalid/undeliverable email %s: %s",
                    clean_email, ver["reason"]
                )
                skipped_count += 1
                continue

        # Prepare custom fields including optional CC/BCC
        row_cf = dict(r.custom_fields or {})
        if payload.cc and payload.cc.strip():
            row_cf["_cc"] = payload.cc.strip()
        else:
            row_cf.pop("_cc", None)
        if payload.bcc and payload.bcc.strip():
            row_cf["_bcc"] = payload.bcc.strip()
        else:
            row_cf.pop("_bcc", None)

        # Find or create contact
        contact = db.scalar(select(Contact).where(Contact.email == clean_email))
        if not contact:
            contact = Contact(
                email=clean_email,
                name=r.name.strip() if r.name else None,
                custom_fields=row_cf,
                stage=ContactStage.new,
                source="mail_merge",
            )
            db.add(contact)
            db.flush()
        else:
            if payload.save_contacts:
                if r.name and not contact.name:
                    contact.name = r.name.strip()
                merged_cf = dict(contact.custom_fields or {})
                merged_cf.update(row_cf)
                if not payload.cc:
                    merged_cf.pop("_cc", None)
                if not payload.bcc:
                    merged_cf.pop("_bcc", None)
                contact.custom_fields = merged_cf
                db.flush()

        if contact.unsubscribed:
            skipped_count += 1
            continue

        # Reuse existing enrollment if this email appears multiple times in the CSV
        # so every row in the uploaded CSV still receives its mail.
        existing_enr = db.scalar(
            select(Enrollment).where(
                Enrollment.contact_id == contact.id,
                Enrollment.campaign_id == campaign.id,
            )
        )
        if existing_enr:
            enrollment = existing_enr
        else:
            enrollment = Enrollment(
                contact_id=contact.id,
                campaign_id=campaign.id,
                status=EnrollmentStatus.active,
                stage=RecipientStage.pending,
            )
            db.add(enrollment)
            db.flush()

        # Send time
        if payload.send_mode == "immediate":
            send_at = now
        elif payload.scheduled_at:
            try:
                parsed_dt = datetime.fromisoformat(payload.scheduled_at.replace("Z", "+00:00"))
                if parsed_dt.tzinfo is not None:
                    parsed_dt = parsed_dt.astimezone().replace(tzinfo=None)
                send_at = parsed_dt
            except Exception:
                send_at = _jittered_send_at(now, db)
        else:
            send_at = _jittered_send_at(now, db)

        send = ScheduledSend(
            enrollment_id=enrollment.id,
            step_id=step.id,
            send_at=send_at,
            status=SendStatus.pending,
        )
        db.add(send)
        db.flush()
        send_ids.append(send.id)

    db.commit()

    # 5. Safe sending: cap immediate burst to 25 (and remaining daily cap),
    #    and schedule remaining emails into exact office-hours slots.
    immediate_ids: list[int] = []
    queued_ids: list[int] = []
    plan = compute_safe_schedule_plan(db, len(send_ids), sent_today=_sends_today(db))

    if payload.send_mode == "immediate" and send_ids:
        immediate_limit = plan["immediate_count"]
        immediate_ids = send_ids[:immediate_limit]
        queued_ids = send_ids[immediate_limit:]
        slots = plan["scheduled_slots_utc"]

        if queued_ids:
            queued_rows = db.scalars(
                select(ScheduledSend).where(ScheduledSend.id.in_(queued_ids))
            ).all()
            row_by_id = {r.id: r for r in queued_rows}
            for idx, sid in enumerate(queued_ids):
                row = row_by_id.get(sid)
                if row and idx < len(slots):
                    row.send_at = slots[idx]
            db.commit()

        if immediate_ids:
            blast_pending_sends(immediate_ids)

    return {
        "ok": True,
        "campaign_id": campaign.id,
        "campaign_name": campaign.name,
        "total_recipients": len(payload.recipients),
        "scheduled_sends": len(send_ids),
        "immediate_count": len(immediate_ids),
        "queued_count": len(queued_ids),
        "daily_cap": plan["daily_cap"],
        "office_hours_label": plan["office_hours_label"],
        "estimated_days": plan["estimated_days"],
        "estimated_completion_label": plan["estimated_completion_label"],
        "estimated_duration_label": plan["estimated_duration_label"],
        "skipped": skipped_count,
        "send_mode": payload.send_mode,
    }


@router.get("/estimate")
def estimate_mail_merge_schedule(
    count: int = 0,
    db: Session = Depends(get_db),
):
    sent_today = _sends_today(db)
    plan = compute_safe_schedule_plan(db, max(0, count), sent_today=sent_today)
    plan.pop("scheduled_slots_utc", None)
    return plan


@router.get("/{campaign_id}/status")
def get_mail_merge_status(campaign_id: int, db: Session = Depends(get_db)):
    campaign = db.get(Campaign, campaign_id)
    if not campaign:
        raise HTTPException(404, "Campaign not found")

    q = (
        select(ScheduledSend, Enrollment, Contact)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Contact, Enrollment.contact_id == Contact.id)
        .where(Enrollment.campaign_id == campaign_id)
        .order_by(ScheduledSend.id.asc())
    )
    rows = db.execute(q).all()

    items = []
    status_counts = {"pending": 0, "sent": 0, "failed": 0, "skipped": 0}

    for send, enrollment, contact in rows:
        st = send.status.value
        status_counts[st] = status_counts.get(st, 0) + 1
        items.append({
            "send_id": send.id,
            "contact_id": contact.id,
            "email": contact.email,
            "name": contact.name,
            "status": st,
            "sent_at": send.sent_at.isoformat() if send.sent_at else None,
            "error": send.error,
            "recipient_stage": enrollment.stage.value if hasattr(enrollment, "stage") else None,
        })

    return {
        "campaign_id": campaign.id,
        "campaign_name": campaign.name,
        "total": len(rows),
        "counts": status_counts,
        "is_complete": status_counts["pending"] == 0,
        "items": items,
    }
