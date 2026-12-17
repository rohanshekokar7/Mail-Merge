from __future__ import annotations

import logging
import secrets
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select, func
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import (
    User, UserRole, Campaign, Enrollment, ScheduledSend, SendStatus, Contact, Event, EventType,
)
from ..auth_utils import (
    ALLOWED_EMAIL_POLICY_MSG,
    hash_password,
    get_current_admin,
    is_allowed_portal_email,
)
from ..maturing import evaluate_user_maturity

logger = logging.getLogger("app")

router = APIRouter(prefix="/api/admin", tags=["admin"])


class AdminUserCreateRequest(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1)
    password: Optional[str] = None
    role: UserRole = UserRole.user
    is_active: bool = True
    sender_name: Optional[str] = None


class AdminUserUpdateRequest(BaseModel):
    name: Optional[str] = None
    role: Optional[UserRole] = None
    is_active: Optional[bool] = None
    reset_password: Optional[str] = None
    sender_name: Optional[str] = None


@router.get("/stats")
def get_admin_system_stats(
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    total_users = db.scalar(select(func.count(User.id))) or 0
    active_users = db.scalar(select(func.count(User.id)).where(User.is_active.is_(True))) or 0
    total_campaigns = db.scalar(select(func.count(Campaign.id))) or 0
    total_sends = db.scalar(select(func.count(ScheduledSend.id))) or 0
    sent_sends = db.scalar(select(func.count(ScheduledSend.id)).where(ScheduledSend.status == SendStatus.sent)) or 0
    pending_sends = db.scalar(select(func.count(ScheduledSend.id)).where(ScheduledSend.status == SendStatus.pending)) or 0
    failed_sends = db.scalar(select(func.count(ScheduledSend.id)).where(ScheduledSend.status == SendStatus.failed)) or 0
    total_contacts = db.scalar(select(func.count(Contact.id))) or 0
    total_opened = db.scalar(select(func.count(Event.id)).where(Event.type == EventType.opened)) or 0
    total_replied = db.scalar(select(func.count(Event.id)).where(Event.type == EventType.replied)) or 0

    return {
        "users": {
            "total": total_users,
            "active": active_users,
        },
        "merges": {
            "total_campaigns": total_campaigns,
            "total_contacts": total_contacts,
        },
        "deliveries": {
            "total": total_sends,
            "sent": sent_sends,
            "pending": pending_sends,
            "failed": failed_sends,
            "opened": total_opened,
            "replied": total_replied,
            "delivery_rate": (sent_sends / total_sends * 100) if total_sends > 0 else 0,
        },
    }


@router.get("/users")
def list_admin_users(
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    users = db.scalars(select(User).order_by(User.created_at.desc())).all()
    results = []
    for u in users:
        camp_count = db.scalar(select(func.count(Campaign.id)).where(Campaign.user_id == u.id)) or 0
        mails_sent = (
            db.scalar(
                select(func.count(ScheduledSend.id))
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Campaign.user_id == u.id, ScheduledSend.status == SendStatus.sent)
            )
            or 0
        )
        mails_pending = (
            db.scalar(
                select(func.count(ScheduledSend.id))
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Campaign.user_id == u.id, ScheduledSend.status == SendStatus.pending)
            )
            or 0
        )
        mails_failed = (
            db.scalar(
                select(func.count(ScheduledSend.id))
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Campaign.user_id == u.id, ScheduledSend.status == SendStatus.failed)
            )
            or 0
        )
        mails_opened = (
            db.scalar(
                select(func.count(Event.id))
                .join(ScheduledSend, Event.send_id == ScheduledSend.id)
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Campaign.user_id == u.id, Event.type == EventType.opened)
            )
            or 0
        )
        mails_replied = (
            db.scalar(
                select(func.count(Event.id))
                .join(ScheduledSend, Event.send_id == ScheduledSend.id)
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Campaign.user_id == u.id, Event.type == EventType.replied)
            )
            or 0
        )
        d_lim = evaluate_user_maturity(db, u, commit=False)
        results.append({
            "id": u.id,
            "email": u.email,
            "name": u.name,
            "role": u.role.value if hasattr(u.role, "value") else str(u.role),
            "is_active": u.is_active,
            "sender_name": u.sender_name or u.name,
            "smtp_host": u.smtp_host,
            "smtp_port": u.smtp_port,
            "smtp_username": u.smtp_username or u.email,
            "smtp_password_set": bool(u.smtp_password),
            "daily_limit": d_lim,
            "campaigns_count": camp_count,
            "mails_sent": mails_sent,
            "mails_pending": mails_pending,
            "mails_failed": mails_failed,
            "mails_opened": mails_opened,
            "mails_replied": mails_replied,
            "created_at": u.created_at.isoformat() if u.created_at else "",
            "last_login_at": u.last_login_at.isoformat() if u.last_login_at else None,
        })
    db.commit()
    return results


@router.post("/users")
def create_admin_user(
    payload: AdminUserCreateRequest,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    clean_email = payload.email.strip().lower()
    if not is_allowed_portal_email(clean_email):
        raise HTTPException(status_code=400, detail=ALLOWED_EMAIL_POLICY_MSG)
    existing = db.scalar(select(User).where(User.email == clean_email))
    if existing:
        raise HTTPException(status_code=400, detail="A user with this email already exists.")

    raw_pw = (payload.password or "").strip()
    if raw_pw and len(raw_pw) < 4:
        raise HTTPException(status_code=400, detail="Password must be at least 4 characters.")
    h, s = hash_password(raw_pw or secrets.token_urlsafe(24))
    user = User(
        email=clean_email,
        name=payload.name.strip(),
        hashed_password=h,
        salt=s,
        role=payload.role,
        is_active=payload.is_active,
        sender_name=payload.sender_name.strip() if payload.sender_name else payload.name.strip(),
        smtp_username=clean_email,
        created_at=datetime.utcnow(),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "role": user.role.value if hasattr(user.role, "value") else str(user.role),
        "is_active": user.is_active,
    }


@router.patch("/users/{user_id}")
def update_admin_user(
    user_id: int,
    payload: AdminUserUpdateRequest,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    if payload.name is not None:
        user.name = payload.name.strip()
    if payload.sender_name is not None:
        user.sender_name = payload.sender_name.strip() or None
    if payload.role is not None:
        user.role = payload.role
    if payload.is_active is not None:
        if user.id == admin.id and not payload.is_active:
            raise HTTPException(status_code=400, detail="You cannot deactivate your own account.")
        user.is_active = payload.is_active

    if payload.reset_password:
        h, s = hash_password(payload.reset_password)
        user.hashed_password = h
        user.salt = s

    db.commit()
    db.refresh(user)
    return {"ok": True, "user_id": user.id, "email": user.email, "role": str(user.role), "is_active": user.is_active}


@router.delete("/users/{user_id}")
def delete_admin_user(
    user_id: int,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    if user_id == admin.id:
        raise HTTPException(status_code=400, detail="You cannot delete your own administrator account.")

    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    db.delete(user)
    db.commit()
    return {"ok": True, "deleted_user_id": user_id}


@router.get("/merges")
@router.get("/mail-merges")
def list_all_mail_merges(
    limit: int = 100,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    campaigns = db.scalars(select(Campaign).order_by(Campaign.created_at.desc()).limit(limit)).all()
    results = []
    for c in campaigns:
        user = c.user
        total_recipients = len(c.enrollments) if c.enrollments else 0

        # Gather send & engagement statuses across enrollments
        sent_count = 0
        pending_count = 0
        failed_count = 0
        for enr in (c.enrollments or []):
            for s in (enr.sends or []):
                if s.status == SendStatus.sent:
                    sent_count += 1
                elif s.status == SendStatus.pending:
                    pending_count += 1
                elif s.status == SendStatus.failed:
                    failed_count += 1

        opened_count = (
            db.scalar(
                select(func.count(Event.id))
                .join(ScheduledSend, Event.send_id == ScheduledSend.id)
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .where(Enrollment.campaign_id == c.id, Event.type == EventType.opened)
            )
            or 0
        )
        replied_count = (
            db.scalar(
                select(func.count(Event.id))
                .join(ScheduledSend, Event.send_id == ScheduledSend.id)
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .where(Enrollment.campaign_id == c.id, Event.type == EventType.replied)
            )
            or 0
        )

        results.append({
            "campaign_id": c.id,
            "campaign_name": c.name,
            "status": c.status.value if hasattr(c.status, "value") else str(c.status),
            "created_at": c.created_at.isoformat() if c.created_at else "",
            "user_id": user.id if user else None,
            "user_email": user.email if user else None,
            "user_name": user.name if user else None,
            "total_recipients": total_recipients,
            "sent_count": sent_count,
            "pending_count": pending_count,
            "failed_count": failed_count,
            "opened_count": opened_count,
            "replied_count": replied_count,
        })
    return results
