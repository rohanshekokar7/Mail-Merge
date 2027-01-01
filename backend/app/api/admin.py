from __future__ import annotations

import csv
import io
import logging
import re
import secrets
from datetime import datetime
from typing import Any, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import case, distinct, func, or_, select
from sqlalchemy.orm import Session

from ..auth_utils import (
    ALLOWED_EMAIL_POLICY_MSG,
    SUPER_ADMIN_EMAIL,
    SUPER_ADMIN_EMAILS,
    is_super_admin_email,
    get_current_admin,
    get_current_admin_or_senior_manager,
    get_user_portfolios,
    hash_password,
    is_allowed_portal_email,
    is_confidential_cmr_am,
    normalize_designation,
    normalize_portfolio,
    normalize_portfolios,
    parse_portfolios,
)
from ..campaigns.render import render_preview
from ..db import get_db
from ..maturing import evaluate_user_maturity
from ..models import (
    Campaign,
    CampaignStatus,
    CampaignStep,
    Contact,
    ContactStage,
    Enrollment,
    Event,
    EventType,
    MailMergeDraft,
    ScheduledSend,
    SendStatus,
    Template,
    User,
    UserRole,
)

logger = logging.getLogger("app")

router = APIRouter(prefix="/api/admin", tags=["admin"])


def _parse_iso_date(val: Optional[str], end_of_day: bool = False) -> Optional[datetime]:
    if not val or not val.strip():
        return None
    clean = val.strip()
    try:
        if len(clean) == 10:
            dt = datetime.strptime(clean, "%Y-%m-%d")
            if end_of_day:
                return dt.replace(hour=23, minute=59, second=59, microsecond=999999)
            return dt
        parsed = datetime.fromisoformat(clean.replace("Z", "+00:00"))
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone().replace(tzinfo=None)
        return parsed
    except Exception:
        return None


def _pct(num: int, denom: int) -> float:
    return round((num / denom) * 100.0, 1) if denom > 0 else 0.0


def _confidential_cmr_am_ids(db: Session, viewer_id: int) -> list[int]:
    users = db.scalars(select(User).where(User.designation == "associate_manager")).all()
    return [u.id for u in users if u.id != viewer_id and is_confidential_cmr_am(u)]


class AdminUserCreateRequest(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1)
    password: Optional[str] = None
    role: UserRole = UserRole.user
    designation: Optional[str] = "associate_manager"
    portfolio: Optional[str] = None
    is_active: bool = True
    sender_name: Optional[str] = None


class AdminUserUpdateRequest(BaseModel):
    name: Optional[str] = None
    role: Optional[UserRole] = None
    designation: Optional[str] = None
    portfolio: Optional[str] = None
    is_active: Optional[bool] = None
    reset_password: Optional[str] = None
    sender_name: Optional[str] = None
    custom_daily_limit: Optional[int] = None
    reset_daily_limit: Optional[bool] = None


class AdminUserLimitRequest(BaseModel):
    custom_daily_limit: Optional[int] = None
    reset_to_normal: bool = False


@router.get("/stats")
def get_admin_system_stats(
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    now = datetime.utcnow()
    start_today = now.replace(hour=0, minute=0, second=0, microsecond=0)

    is_viewer_super = is_super_admin_email(admin.email)
    user_vis_filter = [] if is_viewer_super else [func.lower(User.email).notin_(SUPER_ADMIN_EMAILS)]

    total_users = db.scalar(select(func.count(User.id)).where(*user_vis_filter)) or 0
    active_users = (
        db.scalar(
            select(func.count(User.id)).where(User.is_active.is_(True), *user_vis_filter)
        )
        or 0
    )
    oauth_users = (
        db.scalar(
            select(func.count(User.id)).where(
                User.is_active.is_(True),
                User.google_refresh_token.is_not(None),
                User.google_refresh_token != "",
                *user_vis_filter,
            )
        )
        or 0
    )

    total_campaigns = db.scalar(select(func.count(Campaign.id))) or 0
    active_campaigns = (
        db.scalar(select(func.count(Campaign.id)).where(Campaign.status == CampaignStatus.active))
        or 0
    )
    total_contacts = db.scalar(select(func.count(Contact.id))) or 0
    total_drafts = db.scalar(select(func.count(MailMergeDraft.id))) or 0

    total_sends = db.scalar(select(func.count(ScheduledSend.id))) or 0
    sent_sends = (
        db.scalar(select(func.count(ScheduledSend.id)).where(ScheduledSend.status == SendStatus.sent))
        or 0
    )
    sends_today = (
        db.scalar(
            select(func.count(ScheduledSend.id)).where(
                ScheduledSend.status == SendStatus.sent,
                ScheduledSend.sent_at >= start_today,
            )
        )
        or 0
    )
    pending_sends = (
        db.scalar(
            select(func.count(ScheduledSend.id)).where(ScheduledSend.status == SendStatus.pending)
        )
        or 0
    )
    failed_sends = (
        db.scalar(
            select(func.count(ScheduledSend.id)).where(ScheduledSend.status == SendStatus.failed)
        )
        or 0
    )

    total_opened = (
        db.scalar(
            select(func.count(distinct(Event.send_id))).where(Event.type == EventType.opened)
        )
        or 0
    )
    total_clicked = (
        db.scalar(
            select(func.count(distinct(Event.send_id))).where(Event.type == EventType.clicked)
        )
        or 0
    )
    total_replied = (
        db.scalar(
            select(func.count(distinct(Event.contact_id))).where(Event.type == EventType.replied)
        )
        or 0
    )
    total_events = db.scalar(select(func.count(Event.id))) or 0

    return {
        "users": {
            "total": total_users,
            "active": active_users,
            "oauth_connected": oauth_users,
        },
        "merges": {
            "total_campaigns": total_campaigns,
            "active_campaigns": active_campaigns,
            "total_contacts": total_contacts,
            "total_drafts": total_drafts,
        },
        "deliveries": {
            "total": total_sends,
            "sent": sent_sends,
            "sent_today": sends_today,
            "pending": pending_sends,
            "failed": failed_sends,
            "opened": total_opened,
            "clicked": total_clicked,
            "replied": total_replied,
            "total_events": total_events,
            "delivery_rate": (sent_sends / (sent_sends + failed_sends) * 100)
            if (sent_sends + failed_sends) > 0
            else 100.0,
            "open_rate": _pct(total_opened, sent_sends),
            "click_rate": _pct(total_clicked, sent_sends),
            "reply_rate": _pct(total_replied, sent_sends),
        },
    }


@router.get("/users")
def list_admin_users(
    role: Optional[str] = Query(None),
    designation: Optional[str] = Query(None),
    portfolio: Optional[str] = Query(None),
    is_active: Optional[bool] = Query(None),
    auth_mode: Optional[str] = Query(None, description="oauth | smtp | unconfigured"),
    search: Optional[str] = Query(None),
    viewer: User = Depends(get_current_admin_or_senior_manager),
    db: Session = Depends(get_db),
):
    now = datetime.utcnow()
    start_today = now.replace(hour=0, minute=0, second=0, microsecond=0)

    is_viewer_admin = viewer.role == UserRole.admin
    is_viewer_super = is_super_admin_email(viewer.email)
    q = select(User).order_by(User.created_at.desc())

    if not is_viewer_admin:
        # Senior Manager: only see Associate Managers who share at least one portfolio
        viewer_ports = [p.lower() for p in get_user_portfolios(viewer)]
        if not viewer_ports:
            return []
        q = q.where(
            User.role != UserRole.admin,
            User.designation == "associate_manager",
            User.portfolio.is_not(None),
        )
    else:
        if not is_viewer_super:
            q = q.where(func.lower(User.email).notin_(SUPER_ADMIN_EMAILS))
        if role in {"admin", "user"}:
            q = q.where(User.role == UserRole(role))
        if designation and designation.strip():
            q = q.where(User.designation == normalize_designation(designation))
        if portfolio and portfolio.strip():
            if portfolio.strip().lower() == "__unassigned__":
                q = q.where(User.portfolio.is_(None))

    if is_active is not None:
        q = q.where(User.is_active.is_(is_active))
    if search and search.strip():
        lk = f"%{search.strip()}%"
        q = q.where(
            or_(
                User.name.ilike(lk),
                User.email.ilike(lk),
                User.sender_name.ilike(lk),
                User.portfolio.ilike(lk),
            )
        )

    users = db.scalars(q).all()
    viewer_port_set = {p.lower() for p in get_user_portfolios(viewer)} if not is_viewer_admin else None
    filter_norm_p = (
        normalize_portfolio(portfolio)
        if (is_viewer_admin and portfolio and portfolio.strip() and portfolio.strip().lower() != "__unassigned__")
        else None
    )
    results = []
    for u in users:
        u_ports_lower = {p.lower() for p in get_user_portfolios(u)}
        if viewer_port_set is not None and not (u_ports_lower & viewer_port_set):
            continue
        if filter_norm_p and filter_norm_p.lower() not in u_ports_lower:
            continue
        has_google = bool(u.google_refresh_token)
        has_smtp = bool(u.smtp_password)
        if auth_mode == "oauth" and not has_google:
            continue
        if auth_mode == "smtp" and not has_smtp:
            continue
        if auth_mode == "unconfigured" and (has_google or has_smtp):
            continue

        camp_count = (
            db.scalar(select(func.count(Campaign.id)).where(Campaign.user_id == u.id)) or 0
        )
        drafts_count = (
            db.scalar(select(func.count(MailMergeDraft.id)).where(MailMergeDraft.user_id == u.id))
            or 0
        )
        mails_sent = (
            db.scalar(
                select(func.count(ScheduledSend.id))
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Campaign.user_id == u.id, ScheduledSend.status == SendStatus.sent)
            )
            or 0
        )
        sent_today = (
            db.scalar(
                select(func.count(ScheduledSend.id))
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(
                    Campaign.user_id == u.id,
                    ScheduledSend.status == SendStatus.sent,
                    ScheduledSend.sent_at >= start_today,
                )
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
                select(func.count(distinct(Event.send_id)))
                .join(ScheduledSend, Event.send_id == ScheduledSend.id)
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Campaign.user_id == u.id, Event.type == EventType.opened)
            )
            or 0
        )
        mails_clicked = (
            db.scalar(
                select(func.count(distinct(Event.send_id)))
                .join(ScheduledSend, Event.send_id == ScheduledSend.id)
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Campaign.user_id == u.id, Event.type == EventType.clicked)
            )
            or 0
        )
        mails_replied = (
            db.scalar(
                select(func.count(distinct(Event.contact_id)))
                .join(ScheduledSend, Event.send_id == ScheduledSend.id)
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Campaign.user_id == u.id, Event.type == EventType.replied)
            )
            or 0
        )
        normal_lim = evaluate_user_maturity(db, u, commit=False, include_override=False)
        custom_lim = (
            int(u.custom_daily_limit)
            if (u.custom_daily_limit is not None and int(u.custom_daily_limit) >= 1)
            else None
        )
        d_lim = custom_lim if custom_lim is not None else normal_lim
        results.append(
            {
                "id": u.id,
                "email": u.email,
                "name": u.name,
                "role": u.role.value if hasattr(u.role, "value") else str(u.role),
                "designation": getattr(u, "designation", "associate_manager") or "associate_manager",
                "portfolio": getattr(u, "portfolio", None),
                "is_active": u.is_active,
                "is_protected_admin": u.id == 1 or is_super_admin_email(u.email),
                "sender_name": u.sender_name or u.name,
                "smtp_host": u.smtp_host,
                "smtp_port": u.smtp_port,
                "smtp_username": u.smtp_username or u.email,
                "smtp_password_set": has_smtp,
                "google_connected": has_google,
                "daily_limit": d_lim,
                "normal_daily_limit": normal_lim,
                "custom_daily_limit": custom_lim,
                "is_custom_limit": custom_lim is not None,
                "sent_today": sent_today,
                "remaining_today": max(0, d_lim - sent_today),
                "campaigns_count": camp_count,
                "drafts_count": drafts_count,
                "mails_sent": mails_sent,
                "mails_pending": mails_pending,
                "mails_failed": mails_failed,
                "mails_opened": mails_opened,
                "mails_clicked": mails_clicked,
                "mails_replied": mails_replied,
                "open_rate": _pct(mails_opened, mails_sent),
                "reply_rate": _pct(mails_replied, mails_sent),
                "created_at": u.created_at.isoformat() if u.created_at else "",
                "last_login_at": u.last_login_at.isoformat() if u.last_login_at else None,
            }
        )
    db.commit()
    return results


@router.get("/portfolios/stats")
def get_portfolio_stats(
    viewer: User = Depends(get_current_admin_or_senior_manager),
    db: Session = Depends(get_db),
):
    """Aggregate mail counts per portfolio; Senior Managers only see AMs in their portfolio."""
    users = list_admin_users(
        role=None,
        designation=None,
        portfolio=None,
        is_active=None,
        auth_mode=None,
        search=None,
        viewer=viewer,
        db=db,
    )
    viewer_ports_allowed = (
        {p.lower() for p in get_user_portfolios(viewer)}
        if viewer.role != UserRole.admin
        else None
    )
    buckets: dict[str, dict[str, Any]] = {}
    for u in users:
        u_ports = parse_portfolios(u.get("portfolio"))
        if viewer_ports_allowed is not None:
            u_ports = [p for p in u_ports if p.lower() in viewer_ports_allowed]
        if not u_ports:
            u_ports = ["Unassigned"]
        for port_key in u_ports:
            if port_key not in buckets:
                buckets[port_key] = {
                    "portfolio": port_key,
                    "users_count": 0,
                    "mails_sent": 0,
                    "sent_today": 0,
                    "mails_opened": 0,
                    "mails_replied": 0,
                    "mails_failed": 0,
                    "mails_pending": 0,
                    "members": [],
                }
            b = buckets[port_key]
            b["users_count"] += 1
            b["mails_sent"] += int(u.get("mails_sent") or 0)
            b["sent_today"] += int(u.get("sent_today") or 0)
            b["mails_opened"] += int(u.get("mails_opened") or 0)
            b["mails_replied"] += int(u.get("mails_replied") or 0)
            b["mails_failed"] += int(u.get("mails_failed") or 0)
            b["mails_pending"] += int(u.get("mails_pending") or 0)
            b["members"].append(u)

    out = []
    for b in buckets.values():
        b["open_rate"] = _pct(b["mails_opened"], b["mails_sent"])
        b["reply_rate"] = _pct(b["mails_replied"], b["mails_sent"])
        b["members"].sort(key=lambda m: (-int(m.get("mails_sent") or 0), m.get("name") or ""))
        out.append(b)
    out.sort(key=lambda x: (-x["mails_sent"], x["portfolio"]))
    return out


@router.post("/users/import-csv")
async def import_admin_users_csv(
    file: UploadFile = File(...),
    default_designation: Optional[str] = Form(None),
    default_portfolio: Optional[str] = Form(None),
    default_password: Optional[str] = Form(None),
    create_missing: bool = Form(True),
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    raw_bytes = await file.read(2 * 1024 * 1024 + 1)
    if len(raw_bytes) > 2 * 1024 * 1024:
        raise HTTPException(413, "CSV file exceeds 2 MB limit.")
    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw_bytes.decode("cp1252", errors="replace")

    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise HTTPException(400, "CSV file appears empty or missing headers.")

    def _pick(row: dict[str, Any], keys: list[str]) -> str:
        lowered: dict[str, str] = {}
        for k, v in row.items():
            clean_k = re.sub(r"\s*[\[(]required[\])]\s*", "", str(k or ""), flags=re.IGNORECASE).strip().lower()
            if clean_k:
                lowered[clean_k] = str(v or "").strip()
        for k in keys:
            if k in lowered and lowered[k]:
                return lowered[k]
        return ""

    updated = 0
    created = 0
    skipped = 0
    errors: list[str] = []

    fallback_desig = normalize_designation(default_designation) if default_designation else "associate_manager"
    fallback_port = normalize_portfolios(default_portfolio) if default_portfolio else None

    if default_password and default_password.strip() and len(default_password.strip()) < 10:
        raise HTTPException(400, "Default password must be at least 10 characters.")

    for idx, row in enumerate(reader, start=2):
        email = _pick(row, ["email", "e-mail", "mail", "email address"]).lower()
        if not email or "@" not in email or " " in email:
            if email:
                errors.append(f"Row {idx}: invalid email '{email}'")
            skipped += 1
            continue

        name = _pick(row, ["name", "full name", "complete name", "student name", "member name"])
        raw_port = _pick(row, ["portfolio", "portfolios", "team", "department"])
        raw_pos = _pick(row, ["position", "designation", "role", "hierarchy", "post"])

        port = normalize_portfolios(raw_port) if raw_port else fallback_port
        desig = normalize_designation(raw_pos, default=fallback_desig) if raw_pos else fallback_desig

        existing = db.scalar(select(User).where(func.lower(User.email) == email))
        if existing:
            if (existing.role == UserRole.admin or is_super_admin_email(existing.email)) and not is_super_admin_email(admin.email):
                errors.append(f"Row {idx}: skipped protected admin '{email}'")
                skipped += 1
                continue
            if name and (not existing.name or existing.name == existing.email):
                existing.name = name
            existing.designation = desig
            if port is not None:
                existing.portfolio = port
            updated += 1
        else:
            if not create_missing:
                skipped += 1
                continue
            pw = (default_password or "").strip() or secrets.token_urlsafe(16)
            h, s = hash_password(pw)
            u_name = name or email.split("@")[0]
            new_u = User(
                email=email,
                name=u_name,
                hashed_password=h,
                salt=s,
                role=UserRole.user,
                designation=desig,
                portfolio=port,
                is_active=True,
                email_verified=True,
                sender_name=u_name,
                smtp_username=email,
                created_at=datetime.utcnow(),
            )
            db.add(new_u)
            created += 1

    db.commit()
    return {
        "ok": True,
        "updated": updated,
        "created": created,
        "skipped": skipped,
        "errors": errors[:20],
    }


@router.post("/users")
def create_admin_user(
    payload: AdminUserCreateRequest,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    clean_email = payload.email.strip().lower()
    existing = db.scalar(select(User).where(User.email == clean_email))
    if existing:
        raise HTTPException(status_code=400, detail="A user with this email already exists.")

    raw_pw = (payload.password or "").strip()
    if raw_pw and len(raw_pw) < 4:
        raise HTTPException(status_code=400, detail="Password must be at least 4 characters.")
    h, s = hash_password(raw_pw or secrets.token_urlsafe(24))
    desig = normalize_designation(payload.designation)
    port = normalize_portfolios(payload.portfolio)
    user = User(
        email=clean_email,
        name=payload.name.strip(),
        hashed_password=h,
        salt=s,
        role=payload.role,
        designation=desig,
        portfolio=port,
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
        "designation": user.designation,
        "portfolio": user.portfolio,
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
    if (is_super_admin_email(user.email) or user.id == 1) and not is_super_admin_email(admin.email):
        raise HTTPException(status_code=403, detail="Protected system account cannot be modified.")

    if payload.name is not None:
        user.name = payload.name.strip()
    if payload.sender_name is not None:
        user.sender_name = payload.sender_name.strip() or None
    if payload.role is not None:
        if (payload.role == UserRole.admin or user.role == UserRole.admin) and not is_super_admin_email(admin.email):
            raise HTTPException(status_code=403, detail="Only super admins can grant or revoke admin role.")
        user.role = payload.role
    if payload.designation is not None:
        user.designation = normalize_designation(payload.designation)
    if payload.portfolio is not None:
        user.portfolio = normalize_portfolios(payload.portfolio)
    if payload.is_active is not None:
        if user.id == admin.id and not payload.is_active:
            raise HTTPException(status_code=400, detail="You cannot deactivate your own account.")
        user.is_active = payload.is_active
        if not payload.is_active:
            user.token_version = int(getattr(user, "token_version", 0) or 0) + 1

    if payload.reset_password:
        if len(payload.reset_password) < 10:
            raise HTTPException(status_code=400, detail="Reset password must be at least 10 characters.")
        h, s = hash_password(payload.reset_password)
        user.hashed_password = h
        user.salt = s
        user.token_version = int(getattr(user, "token_version", 0) or 0) + 1

    if payload.reset_daily_limit:
        user.custom_daily_limit = None
    elif payload.custom_daily_limit is not None:
        if payload.custom_daily_limit < 1 or payload.custom_daily_limit > 2000:
            raise HTTPException(
                status_code=400, detail="Daily sending limit must be between 1 and 2000 mails/day."
            )
        user.custom_daily_limit = int(payload.custom_daily_limit)

    normal_lim = evaluate_user_maturity(db, user, commit=False, include_override=False)
    db.commit()
    db.refresh(user)
    effective_lim = (
        int(user.custom_daily_limit)
        if (user.custom_daily_limit is not None and int(user.custom_daily_limit) >= 1)
        else normal_lim
    )
    return {
        "ok": True,
        "user_id": user.id,
        "email": user.email,
        "role": user.role.value if hasattr(user.role, "value") else str(user.role),
        "is_active": user.is_active,
        "daily_limit": effective_lim,
        "normal_daily_limit": normal_lim,
        "custom_daily_limit": user.custom_daily_limit,
        "is_custom_limit": user.custom_daily_limit is not None,
    }


@router.post("/users/{user_id}/daily-limit")
def set_admin_user_daily_limit(
    user_id: int,
    payload: AdminUserLimitRequest,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    """Set a custom daily sending limit for any member or restore their normal matured limit."""
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")
    if is_super_admin_email(user.email) and not is_super_admin_email(admin.email):
        raise HTTPException(status_code=403, detail="Protected system account cannot be modified.")

    if payload.reset_to_normal or payload.custom_daily_limit is None:
        user.custom_daily_limit = None
    else:
        lim = int(payload.custom_daily_limit)
        if lim < 1 or lim > 2000:
            raise HTTPException(
                status_code=400,
                detail="Daily sending limit must be between 1 and 2000 mails/day.",
            )
        user.custom_daily_limit = lim

    normal_lim = evaluate_user_maturity(db, user, commit=False, include_override=False)
    db.commit()
    db.refresh(user)
    effective_lim = (
        int(user.custom_daily_limit)
        if (user.custom_daily_limit is not None and int(user.custom_daily_limit) >= 1)
        else normal_lim
    )
    return {
        "ok": True,
        "user_id": user.id,
        "daily_limit": effective_lim,
        "normal_daily_limit": normal_lim,
        "custom_daily_limit": user.custom_daily_limit,
        "is_custom_limit": user.custom_daily_limit is not None,
    }


@router.delete("/users/{user_id}")
def delete_admin_user(
    user_id: int,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    if user_id == admin.id:
        raise HTTPException(
            status_code=400, detail="You cannot delete your own administrator account."
        )

    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")
    if is_super_admin_email(user.email) or user.id == 1:
        raise HTTPException(status_code=403, detail="Protected system account cannot be deleted.")
    if user.role == UserRole.admin and not is_super_admin_email(admin.email):
        raise HTTPException(status_code=403, detail="Only super admins can delete administrator accounts.")

    db.delete(user)
    db.commit()
    return {"ok": True, "deleted_user_id": user_id}


@router.get("/merges")
@router.get("/mail-merges")
def list_all_mail_merges(
    user_id: Optional[int] = Query(None),
    status: Optional[str] = Query(None),
    engagement: Optional[str] = Query(
        None,
        description="has_replies | has_opens | has_failures | has_pending | completed",
    ),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    limit: int = Query(200, ge=1, le=500),
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    start_dt = _parse_iso_date(date_from, end_of_day=False)
    end_dt = _parse_iso_date(date_to, end_of_day=True)

    q = select(Campaign).outerjoin(User, Campaign.user_id == User.id).order_by(Campaign.created_at.desc())
    cmr_ids = _confidential_cmr_am_ids(db, admin.id)
    if cmr_ids:
        q = q.where(or_(Campaign.user_id.is_(None), Campaign.user_id.notin_(cmr_ids)))
    if user_id is not None:
        q = q.where(Campaign.user_id == user_id)
    if status and status in {s.value for s in CampaignStatus}:
        q = q.where(Campaign.status == CampaignStatus(status))
    if start_dt is not None:
        q = q.where(Campaign.created_at >= start_dt)
    if end_dt is not None:
        q = q.where(Campaign.created_at <= end_dt)

    search_term = (search or "").strip().lower()
    campaigns = db.scalars(q.limit(limit * 2 if (search_term or engagement) else limit)).all()

    results = []
    for c in campaigns:
        user = c.user
        steps = sorted(c.steps or [], key=lambda st: st.order)
        subject_preview = (
            steps[0].template.subject_template
            if steps and steps[0].template
            else c.name
        )

        if search_term:
            hay = " ".join(
                filter(
                    None,
                    [
                        c.name,
                        subject_preview,
                        user.name if user else "",
                        user.email if user else "",
                    ],
                )
            ).lower()
            recipient_match = False
            if search_term not in hay:
                for enr in c.enrollments or []:
                    ct = enr.contact
                    if ct and (
                        search_term in (ct.email or "").lower()
                        or search_term in (ct.name or "").lower()
                    ):
                        recipient_match = True
                        break
            if search_term not in hay and not recipient_match:
                continue

        total_recipients = len(c.enrollments) if c.enrollments else 0
        sent_count = 0
        pending_count = 0
        failed_count = 0
        skipped_count = 0
        next_send_dt: Optional[datetime] = None

        for enr in c.enrollments or []:
            for s in enr.sends or []:
                if s.status == SendStatus.sent:
                    sent_count += 1
                elif s.status == SendStatus.pending:
                    pending_count += 1
                    if s.send_at and (next_send_dt is None or s.send_at < next_send_dt):
                        next_send_dt = s.send_at
                elif s.status == SendStatus.failed:
                    failed_count += 1
                elif s.status == SendStatus.skipped:
                    skipped_count += 1

        ev_rows = db.execute(
            select(Event.type, func.count(distinct(Event.contact_id)))
            .select_from(Event)
            .join(ScheduledSend, Event.send_id == ScheduledSend.id)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .where(Enrollment.campaign_id == c.id)
            .group_by(Event.type)
        ).all()
        ev_map = {et: int(cnt or 0) for et, cnt in ev_rows}
        opened_count = ev_map.get(EventType.opened, 0)
        clicked_count = ev_map.get(EventType.clicked, 0)
        replied_count = ev_map.get(EventType.replied, 0)
        bounced_count = ev_map.get(EventType.bounced, 0) + failed_count

        if engagement == "has_replies" and replied_count == 0:
            continue
        if engagement == "has_opens" and opened_count == 0:
            continue
        if engagement == "has_failures" and bounced_count == 0:
            continue
        if engagement == "has_pending" and pending_count == 0:
            continue
        if engagement == "completed" and (pending_count > 0 or sent_count == 0):
            continue

        results.append(
            {
                "campaign_id": c.id,
                "campaign_name": c.name,
                "subject_preview": subject_preview,
                "steps_count": max(1, len(steps)),
                "thread_emails": bool(c.thread_emails),
                "sheet_url": c.sheet_url,
                "sheet_sync_enabled": bool(c.sheet_sync_enabled),
                "source_type": c.source_type
                or ("google_sheet" if c.sheet_url else "csv"),
                "source_name": c.source_name
                or ("Google Sheet" if c.sheet_url else "Campaign Recipients"),
                "status": c.status.value if hasattr(c.status, "value") else str(c.status),
                "created_at": c.created_at.isoformat() if c.created_at else "",
                "next_send_at": next_send_dt.isoformat() if next_send_dt else None,
                "user_id": user.id if user else None,
                "user_email": user.email if user else None,
                "user_name": user.name if user else None,
                "total_recipients": total_recipients,
                "sent_count": sent_count,
                "pending_count": pending_count,
                "failed_count": failed_count,
                "skipped_count": skipped_count,
                "opened_count": opened_count,
                "clicked_count": clicked_count,
                "replied_count": replied_count,
                "open_rate": _pct(opened_count, sent_count),
                "reply_rate": _pct(replied_count, sent_count),
            }
        )
        if len(results) >= limit:
            break

    return results


def _build_campaign_source_dataset(c: Campaign) -> dict[str, Any]:
    """Return stored spreadsheet/CSV/Excel snapshot for `c`, or reconstruct it seamlessly
    from enrolled contacts and their custom_fields for historical campaigns."""
    src_type = c.source_type or ("google_sheet" if c.sheet_url else "csv")
    src_name = c.source_name or ("Google Sheet" if c.sheet_url else f"{c.name} — Recipients")
    raw_snap = c.source_data if isinstance(c.source_data, dict) else None

    if raw_snap and isinstance(raw_snap.get("headers"), list) and isinstance(raw_snap.get("rows"), list):
        headers = [str(h) for h in raw_snap["headers"]]
        rows = [
            ["" if cell is None else str(cell) for cell in r]
            for r in raw_snap["rows"]
            if isinstance(r, list)
        ]
        if headers and rows:
            return {
                "source_type": src_type,
                "source_name": src_name,
                "sheet_url": c.sheet_url,
                "headers": headers,
                "rows": rows,
                "total_rows": len(rows),
                "is_reconstructed": False,
            }

    # Reconstruct from enrollments + contact.custom_fields
    headers: list[str] = ["Email", "Name"]
    seen_norm = {"email", "name"}
    enrollments = list(c.enrollments or [])
    for enr in enrollments:
        ct = enr.contact
        if not ct or not isinstance(ct.custom_fields, dict):
            continue
        for k in ct.custom_fields.keys():
            ks = str(k).strip()
            if not ks or ks.startswith("_"):
                continue
            norm_k = re.sub(r"_+", "_", re.sub(r"[^a-z0-9_]", "_", ks.lower())).strip("_")
            if ks.lower() in seen_norm or norm_k in seen_norm:
                continue
            seen_norm.add(ks.lower())
            seen_norm.add(norm_k)
            headers.append(ks)

    rows: list[list[str]] = []
    for enr in enrollments:
        ct = enr.contact
        if not ct:
            continue
        cf = ct.custom_fields if isinstance(ct.custom_fields, dict) else {}
        row_vals: list[str] = []
        for h in headers:
            hl = h.lower()
            hn = re.sub(r"_+", "_", re.sub(r"[^a-z0-9_]", "_", hl)).strip("_")
            if hl == "email":
                val = ct.email or ""
            elif hl == "name":
                val = ct.name or cf.get("name") or ""
            else:
                val = cf.get(h)
                if val is None:
                    val = cf.get(hn, "")
            row_vals.append("" if val is None else str(val))
        rows.append(row_vals)

    return {
        "source_type": src_type,
        "source_name": src_name,
        "sheet_url": c.sheet_url,
        "headers": headers,
        "rows": rows,
        "total_rows": len(rows),
        "is_reconstructed": True,
    }


@router.get("/campaigns/{campaign_id}/detail")
def get_admin_campaign_detail(
    campaign_id: int,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    """Deep Admin Campaign Inspector returning owner, step templates, KPIs, and every recipient row."""
    c = db.get(Campaign, campaign_id)
    if not c:
        raise HTTPException(status_code=404, detail="Campaign not found")

    owner = c.user
    if owner and owner.id != admin.id and is_confidential_cmr_am(owner):
        raise HTTPException(
            status_code=403,
            detail="Confidential: CMR Associate Manager mails cannot be inspected.",
        )
    steps_sorted = sorted(c.steps or [], key=lambda st: st.order)

    # Preload events across this campaign grouped by send_id
    ev_rows = db.execute(
        select(Event)
        .join(ScheduledSend, Event.send_id == ScheduledSend.id)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .where(Enrollment.campaign_id == c.id)
        .order_by(Event.created_at.asc())
    ).scalars().all()

    events_by_send: dict[int, list[Event]] = {}
    for ev in ev_rows:
        if ev.send_id:
            events_by_send.setdefault(ev.send_id, []).append(ev)

    step_stats: dict[int, dict[str, int]] = {}
    for st in steps_sorted:
        step_stats[st.id] = {
            "sent": 0,
            "pending": 0,
            "failed": 0,
            "skipped": 0,
            "opens": 0,
            "clicks": 0,
            "replies": 0,
        }

    recipients_out = []
    tot_sent = 0
    tot_pending = 0
    tot_failed = 0
    tot_skipped = 0
    opened_contacts: set[int] = set()
    clicked_contacts: set[int] = set()
    replied_contacts: set[int] = set()

    for enr in c.enrollments or []:
        ct = enr.contact
        sends_sorted = sorted(
            enr.sends or [],
            key=lambda s: (s.step.order if s.step else 0, s.id),
        )
        enr_sends_out = []
        last_reply_snippet: Optional[str] = None
        enr_opens = 0
        enr_clicks = 0
        enr_replies = 0

        for s in sends_sorted:
            st_val = s.status.value if hasattr(s.status, "value") else str(s.status)
            if s.status == SendStatus.sent:
                tot_sent += 1
                if s.step_id in step_stats:
                    step_stats[s.step_id]["sent"] += 1
            elif s.status == SendStatus.pending:
                tot_pending += 1
                if s.step_id in step_stats:
                    step_stats[s.step_id]["pending"] += 1
            elif s.status == SendStatus.failed:
                tot_failed += 1
                if s.step_id in step_stats:
                    step_stats[s.step_id]["failed"] += 1
            elif s.status == SendStatus.skipped:
                tot_skipped += 1
                if s.step_id in step_stats:
                    step_stats[s.step_id]["skipped"] += 1

            s_evs = events_by_send.get(s.id, [])
            s_open_cnt = sum(1 for e in s_evs if e.type == EventType.opened)
            s_click_cnt = sum(1 for e in s_evs if e.type == EventType.clicked)
            s_reply_evs = [e for e in s_evs if e.type == EventType.replied]

            if s_open_cnt > 0:
                enr_opens += s_open_cnt
                if ct:
                    opened_contacts.add(ct.id)
                if s.step_id in step_stats:
                    step_stats[s.step_id]["opens"] += 1
            if s_click_cnt > 0:
                enr_clicks += s_click_cnt
                if ct:
                    clicked_contacts.add(ct.id)
                if s.step_id in step_stats:
                    step_stats[s.step_id]["clicks"] += 1
            if s_reply_evs:
                enr_replies += len(s_reply_evs)
                if ct:
                    replied_contacts.add(ct.id)
                if s.step_id in step_stats:
                    step_stats[s.step_id]["replies"] += 1
                latest_rep = s_reply_evs[-1]
                if isinstance(latest_rep.data, dict):
                    last_reply_snippet = (
                        latest_rep.data.get("body_text")
                        or latest_rep.data.get("snippet")
                        or last_reply_snippet
                    )

            enr_sends_out.append(
                {
                    "send_id": s.id,
                    "step_order": s.step.order if s.step else 0,
                    "status": st_val,
                    "subject": s.sent_subject
                    or (s.step.template.subject_template if s.step and s.step.template else ""),
                    "send_at": s.send_at.isoformat() if s.send_at else None,
                    "sent_at": s.sent_at.isoformat() if s.sent_at else None,
                    "error": s.error,
                    "opens": s_open_cnt,
                    "clicks": s_click_cnt,
                    "replies": len(s_reply_evs),
                }
            )

        recipients_out.append(
            {
                "enrollment_id": enr.id,
                "contact_id": ct.id if ct else 0,
                "email": ct.email if ct else "",
                "name": ct.name if ct else None,
                "contact_stage": (
                    ct.stage.value if ct and hasattr(ct.stage, "value") else str(ct.stage if ct else "new")
                ),
                "recipient_stage": (
                    enr.stage.value if hasattr(enr.stage, "value") else str(enr.stage)
                ),
                "enrollment_status": (
                    enr.status.value if hasattr(enr.status, "value") else str(enr.status)
                ),
                "current_step": max(
                    (sd["step_order"] + 1 for sd in enr_sends_out if sd["status"] == "sent"),
                    default=0,
                ),
                "opens_total": enr_opens,
                "clicks_total": enr_clicks,
                "replies_total": enr_replies,
                "last_reply_snippet": last_reply_snippet,
                "sends": enr_sends_out,
            }
        )

    steps_out = []
    for st in steps_sorted:
        tpl = st.template
        ss = step_stats.get(st.id, {})
        steps_out.append(
            {
                "step_id": st.id,
                "order": st.order,
                "day_offset": st.day_offset,
                "condition": st.condition,
                "template_id": st.template_id,
                "subject_template": tpl.subject_template if tpl else "",
                "body_html": (tpl.body or "") if tpl else "",
                "format": (tpl.format or "html") if tpl else "html",
                "sent_count": ss.get("sent", 0),
                "pending_count": ss.get("pending", 0),
                "failed_count": ss.get("failed", 0),
                "opens_count": ss.get("opens", 0),
                "clicks_count": ss.get("clicks", 0),
                "replies_count": ss.get("replies", 0),
            }
        )

    att_list = []
    if isinstance(c.attachments, list):
        for att in c.attachments:
            if isinstance(att, dict):
                att_list.append(
                    {
                        "filename": att.get("filename", "attachment"),
                        "content_type": att.get("content_type", "application/octet-stream"),
                        "size": att.get("size"),
                    }
                )

    source_dataset = _build_campaign_source_dataset(c)

    return {
        "campaign": {
            "id": c.id,
            "name": c.name,
            "status": c.status.value if hasattr(c.status, "value") else str(c.status),
            "thread_emails": bool(c.thread_emails),
            "created_at": c.created_at.isoformat() if c.created_at else "",
            "sheet_url": c.sheet_url,
            "sheet_sync_enabled": bool(c.sheet_sync_enabled),
            "sheet_last_synced_at": c.sheet_last_synced_at.isoformat()
            if c.sheet_last_synced_at
            else None,
            "sheet_sync_error": c.sheet_sync_error,
            "source_type": source_dataset["source_type"],
            "source_name": source_dataset["source_name"],
            "attachments": att_list,
        },
        "source_dataset": source_dataset,
        "owner": {
            "id": owner.id,
            "name": owner.name,
            "email": owner.email,
            "sender_name": owner.sender_name or owner.name,
            "daily_limit": (
                int(owner.custom_daily_limit)
                if (owner.custom_daily_limit is not None and int(owner.custom_daily_limit) >= 1)
                else owner.daily_limit
            ),
            "google_connected": bool(owner.google_refresh_token),
        }
        if owner
        else None,
        "kpis": {
            "total_recipients": len(recipients_out),
            "sent": tot_sent,
            "pending": tot_pending,
            "failed": tot_failed,
            "skipped": tot_skipped,
            "unique_opens": len(opened_contacts),
            "unique_clicks": len(clicked_contacts),
            "unique_replies": len(replied_contacts),
            "open_rate": _pct(len(opened_contacts), tot_sent),
            "click_rate": _pct(len(clicked_contacts), tot_sent),
            "reply_rate": _pct(len(replied_contacts), tot_sent),
        },
        "steps": steps_out,
        "recipients": recipients_out,
    }


@router.get("/sends")
def list_admin_sends(
    user_id: Optional[int] = Query(None),
    campaign_id: Optional[int] = Query(None),
    status: Optional[str] = Query(None, description="sent | pending | failed | skipped"),
    engagement: Optional[str] = Query(
        None,
        description="opened | clicked | replied | bounced | unopened | no_reply",
    ),
    step_order: Optional[int] = Query(None, ge=0),
    stage: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=250),
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    """Multi-dimensional Sent & Queued Mails Explorer across all organization members."""
    start_dt = _parse_iso_date(date_from, end_of_day=False)
    end_dt = _parse_iso_date(date_to, end_of_day=True)

    base_q = (
        select(ScheduledSend, Enrollment, Campaign, CampaignStep, Template, Contact, User)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .join(CampaignStep, ScheduledSend.step_id == CampaignStep.id)
        .join(Template, CampaignStep.template_id == Template.id)
        .join(Contact, Enrollment.contact_id == Contact.id)
        .outerjoin(User, Campaign.user_id == User.id)
    )

    cmr_ids = _confidential_cmr_am_ids(db, admin.id)
    if cmr_ids:
        base_q = base_q.where(
            or_(Campaign.user_id.is_(None), Campaign.user_id.notin_(cmr_ids)),
            or_(Contact.user_id.is_(None), Contact.user_id.notin_(cmr_ids)),
        )

    if user_id is not None:
        base_q = base_q.where(Campaign.user_id == user_id)
    if campaign_id is not None:
        base_q = base_q.where(Campaign.id == campaign_id)
    if status and status in {s.value for s in SendStatus}:
        base_q = base_q.where(ScheduledSend.status == SendStatus(status))
    if step_order is not None:
        if step_order >= 1:
            # Allow step_order=1 to filter follow-ups or exact step; let's check exact step_order,
            # while step_order == 99 means "any follow-up (order >= 1)"
            if step_order == 99:
                base_q = base_q.where(CampaignStep.order >= 1)
            else:
                base_q = base_q.where(CampaignStep.order == step_order)
        else:
            base_q = base_q.where(CampaignStep.order == 0)
    if stage and stage in {s.value for s in ContactStage}:
        base_q = base_q.where(Contact.stage == ContactStage(stage))

    ts_col = func.coalesce(ScheduledSend.sent_at, ScheduledSend.send_at)
    if start_dt is not None:
        base_q = base_q.where(ts_col >= start_dt)
    if end_dt is not None:
        base_q = base_q.where(ts_col <= end_dt)

    if search and search.strip():
        lk = f"%{search.strip()}%"
        base_q = base_q.where(
            or_(
                ScheduledSend.sent_subject.ilike(lk),
                Template.subject_template.ilike(lk),
                Contact.email.ilike(lk),
                Contact.name.ilike(lk),
                Campaign.name.ilike(lk),
                User.email.ilike(lk),
                User.name.ilike(lk),
                ScheduledSend.error.ilike(lk),
            )
        )

    if engagement:
        opened_sq = select(Event.send_id).where(
            Event.type == EventType.opened, Event.send_id.is_not(None)
        )
        clicked_sq = select(Event.send_id).where(
            Event.type == EventType.clicked, Event.send_id.is_not(None)
        )
        replied_sq = select(Event.send_id).where(
            Event.type == EventType.replied, Event.send_id.is_not(None)
        )
        bounced_sq = select(Event.send_id).where(
            Event.type == EventType.bounced, Event.send_id.is_not(None)
        )
        if engagement == "opened":
            base_q = base_q.where(ScheduledSend.id.in_(opened_sq))
        elif engagement == "clicked":
            base_q = base_q.where(ScheduledSend.id.in_(clicked_sq))
        elif engagement == "replied":
            base_q = base_q.where(ScheduledSend.id.in_(replied_sq))
        elif engagement == "bounced":
            base_q = base_q.where(
                or_(
                    ScheduledSend.status == SendStatus.failed,
                    ScheduledSend.id.in_(bounced_sq),
                )
            )
        elif engagement == "unopened":
            base_q = base_q.where(
                ScheduledSend.status == SendStatus.sent,
                ScheduledSend.id.not_in(opened_sq),
            )
        elif engagement == "no_reply":
            base_q = base_q.where(
                ScheduledSend.status == SendStatus.sent,
                ScheduledSend.id.not_in(replied_sq),
            )

    count_subq = base_q.with_only_columns(
        func.count(ScheduledSend.id),
        func.sum(case((ScheduledSend.status == SendStatus.sent, 1), else_=0)),
        func.sum(case((ScheduledSend.status == SendStatus.pending, 1), else_=0)),
        func.sum(case((ScheduledSend.status == SendStatus.failed, 1), else_=0)),
        func.sum(case((ScheduledSend.status == SendStatus.skipped, 1), else_=0)),
    ).order_by(None)
    tot_cnt, sent_cnt, pend_cnt, fail_cnt, skip_cnt = db.execute(count_subq).one()
    total = int(tot_cnt or 0)

    offset = (page - 1) * limit
    rows = db.execute(
        base_q.order_by(
            func.coalesce(ScheduledSend.sent_at, ScheduledSend.send_at).desc(),
            ScheduledSend.id.desc(),
        )
        .offset(offset)
        .limit(limit)
    ).all()

    send_ids = [s.id for s, *_ in rows]
    ev_by_send: dict[int, list[Event]] = {}
    if send_ids:
        evs = db.scalars(
            select(Event)
            .where(Event.send_id.in_(send_ids))
            .order_by(Event.created_at.asc())
        ).all()
        for ev in evs:
            if ev.send_id:
                ev_by_send.setdefault(ev.send_id, []).append(ev)

    items = []
    for s, enr, camp, step, tpl, ct, owner in rows:
        s_evs = ev_by_send.get(s.id, [])
        opens = [e for e in s_evs if e.type == EventType.opened]
        clicks = [e for e in s_evs if e.type == EventType.clicked]
        replies = [e for e in s_evs if e.type == EventType.replied]
        reply_snip = None
        if replies and isinstance(replies[-1].data, dict):
            reply_snip = replies[-1].data.get("snippet") or replies[-1].data.get("body_text")

        items.append(
            {
                "send_id": s.id,
                "status": s.status.value if hasattr(s.status, "value") else str(s.status),
                "step_order": step.order,
                "day_offset": step.day_offset,
                "subject": s.sent_subject or tpl.subject_template,
                "send_at": s.send_at.isoformat() if s.send_at else None,
                "sent_at": s.sent_at.isoformat() if s.sent_at else None,
                "error": s.error,
                "gmail_message_id": s.gmail_message_id,
                "gmail_thread_id": s.gmail_thread_id,
                "campaign_id": camp.id,
                "campaign_name": camp.name,
                "sender_id": owner.id if owner else None,
                "sender_name": (owner.name if owner else None) or "System Relay",
                "sender_email": (owner.email if owner else None) or "Default Relay",
                "contact_id": ct.id,
                "recipient_email": ct.email,
                "recipient_name": ct.name,
                "recipient_stage": ct.stage.value if hasattr(ct.stage, "value") else str(ct.stage),
                "opens_count": len(opens),
                "clicks_count": len(clicks),
                "replies_count": len(replies),
                "first_opened_at": opens[0].created_at.isoformat() if opens else None,
                "replied_at": replies[-1].created_at.isoformat() if replies else None,
                "reply_snippet": (reply_snip or "")[:180] if reply_snip else None,
            }
        )

    return {
        "total": total,
        "page": page,
        "limit": limit,
        "summary_counts": {
            "sent": int(sent_cnt or 0),
            "pending": int(pend_cnt or 0),
            "failed": int(fail_cnt or 0),
            "skipped": int(skip_cnt or 0),
        },
        "items": items,
    }


@router.get("/sends/{send_id}")
def get_admin_send_detail(
    send_id: int,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    """Inspect a single dispatched or scheduled email: exact rendered HTML body, subject, sender, recipient, and event timeline."""
    s = db.get(ScheduledSend, send_id)
    if not s:
        raise HTTPException(status_code=404, detail="Scheduled/sent mail not found")

    enr = s.enrollment
    camp = enr.campaign if enr else None
    owner = camp.user if camp else None
    if owner and owner.id != admin.id and is_confidential_cmr_am(owner):
        raise HTTPException(
            status_code=403,
            detail="Confidential: CMR Associate Manager mails cannot be inspected.",
        )
    ct = enr.contact if enr else None
    step = s.step
    tpl = step.template if step else None

    rendered_subject = s.sent_subject or (tpl.subject_template if tpl else "(No subject)")
    rendered_html = (tpl.body or "") if tpl else ""
    fmt = (tpl.format or "html") if tpl else "html"

    if tpl and ct:
        try:
            prev_subj, prev_body = render_preview(tpl, ct)
            if not s.sent_subject:
                rendered_subject = prev_subj
            rendered_html = prev_body
        except Exception as exc:
            logger.warning("Admin send preview render fallback on send %s: %s", send_id, exc)

    evs = db.scalars(
        select(Event)
        .where(Event.send_id == s.id)
        .order_by(Event.created_at.asc())
    ).all()

    events_out = []
    for ev in evs:
        d = ev.data if isinstance(ev.data, dict) else {}
        events_out.append(
            {
                "id": ev.id,
                "type": ev.type.value if hasattr(ev.type, "value") else str(ev.type),
                "created_at": ev.created_at.isoformat(),
                "url": d.get("url"),
                "snippet": d.get("snippet"),
                "body_text": d.get("body_text"),
                "subject": d.get("subject"),
                "data": d,
            }
        )

    att_list = []
    if camp and isinstance(camp.attachments, list):
        for att in camp.attachments:
            if isinstance(att, dict):
                att_list.append(
                    {
                        "filename": att.get("filename", "attachment"),
                        "content_type": att.get("content_type", "application/octet-stream"),
                        "size": att.get("size"),
                    }
                )

    return {
        "send_id": s.id,
        "status": s.status.value if hasattr(s.status, "value") else str(s.status),
        "step_order": step.order if step else 0,
        "day_offset": step.day_offset if step else 0,
        "condition": step.condition if step else "always",
        "subject": rendered_subject,
        "body_html": rendered_html,
        "format": fmt,
        "send_at": s.send_at.isoformat() if s.send_at else None,
        "sent_at": s.sent_at.isoformat() if s.sent_at else None,
        "error": s.error,
        "gmail_message_id": s.gmail_message_id,
        "gmail_thread_id": s.gmail_thread_id,
        "sender": {
            "id": owner.id,
            "name": owner.name,
            "email": owner.email,
            "sender_name": owner.sender_name or owner.name,
        }
        if owner
        else None,
        "recipient": {
            "id": ct.id,
            "email": ct.email,
            "name": ct.name,
            "stage": ct.stage.value if hasattr(ct.stage, "value") else str(ct.stage),
            "unsubscribed": ct.unsubscribed,
            "source": ct.source,
            "custom_fields": ct.custom_fields or {},
        }
        if ct
        else None,
        "campaign": {
            "id": camp.id,
            "name": camp.name,
            "status": camp.status.value if hasattr(camp.status, "value") else str(camp.status),
            "attachments": att_list,
        }
        if camp
        else None,
        "events": events_out,
    }


@router.get("/activity")
def list_admin_activity_log(
    user_id: Optional[int] = Query(None),
    campaign_id: Optional[int] = Query(None),
    event_type: Optional[str] = Query(
        None,
        description="sent | opened | clicked | replied | bounced | unsubscribed | stage_change",
    ),
    stage: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(60, ge=1, le=250),
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    """Detailed chronological activity stream across every member, campaign, and contact."""
    start_dt = _parse_iso_date(date_from, end_of_day=False)
    end_dt = _parse_iso_date(date_to, end_of_day=True)

    base_q = (
        select(Event, Contact, ScheduledSend, CampaignStep, Template, Campaign, User)
        .join(Contact, Event.contact_id == Contact.id)
        .outerjoin(ScheduledSend, Event.send_id == ScheduledSend.id)
        .outerjoin(CampaignStep, ScheduledSend.step_id == CampaignStep.id)
        .outerjoin(Template, CampaignStep.template_id == Template.id)
        .outerjoin(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .outerjoin(Campaign, Enrollment.campaign_id == Campaign.id)
        .outerjoin(User, Campaign.user_id == User.id)
    )

    cmr_ids = _confidential_cmr_am_ids(db, admin.id)
    if cmr_ids:
        base_q = base_q.where(
            or_(Campaign.user_id.is_(None), Campaign.user_id.notin_(cmr_ids)),
            or_(Contact.user_id.is_(None), Contact.user_id.notin_(cmr_ids)),
        )

    if user_id is not None:
        base_q = base_q.where(Campaign.user_id == user_id)
    if campaign_id is not None:
        base_q = base_q.where(Campaign.id == campaign_id)
    if event_type and event_type in {e.value for e in EventType}:
        base_q = base_q.where(Event.type == EventType(event_type))
    if stage and stage in {s.value for s in ContactStage}:
        base_q = base_q.where(Contact.stage == ContactStage(stage))
    if start_dt is not None:
        base_q = base_q.where(Event.created_at >= start_dt)
    if end_dt is not None:
        base_q = base_q.where(Event.created_at <= end_dt)

    if search and search.strip():
        lk = f"%{search.strip()}%"
        base_q = base_q.where(
            or_(
                Contact.email.ilike(lk),
                Contact.name.ilike(lk),
                Campaign.name.ilike(lk),
                User.name.ilike(lk),
                User.email.ilike(lk),
                ScheduledSend.sent_subject.ilike(lk),
                Template.subject_template.ilike(lk),
            )
        )

    total = int(
        db.scalar(base_q.with_only_columns(func.count(Event.id)).order_by(None)) or 0
    )

    type_rows = db.execute(
        base_q.with_only_columns(Event.type, func.count(Event.id))
        .group_by(Event.type)
        .order_by(None)
    ).all()
    counts_by_type: dict[str, int] = {
        (et.value if hasattr(et, "value") else str(et)): int(cnt or 0)
        for et, cnt in type_rows
    }

    offset = (page - 1) * limit
    rows = db.execute(
        base_q.order_by(Event.created_at.desc(), Event.id.desc())
        .offset(offset)
        .limit(limit)
    ).all()

    items = []
    for ev, ct, send_obj, step_obj, tpl_obj, camp_obj, owner_obj in rows:
        ev_type = ev.type.value if hasattr(ev.type, "value") else str(ev.type)
        d: dict[str, Any] = ev.data if isinstance(ev.data, dict) else {}
        detail = ""
        if ev_type == "replied":
            detail = str(d.get("body_text") or d.get("snippet") or "Recipient replied")[:240]
        elif ev_type == "clicked":
            detail = f"Clicked link: {d.get('url', '')}"
        elif ev_type == "stage_change":
            detail = f"CRM stage updated: {d.get('from', '?')} → {d.get('to', ct.stage.value if hasattr(ct.stage, 'value') else ct.stage)}"
        elif ev_type == "bounced":
            detail = str(d.get("reason") or d.get("error") or (send_obj.error if send_obj else "Delivery bounce"))
        elif ev_type == "unsubscribed":
            detail = f"Unsubscribed ({d.get('method', 'link/reply')})"
        elif ev_type == "opened":
            detail = "Recipient opened email (tracking pixel verified)"
        elif ev_type == "sent":
            detail = f"Dispatched Step {(step_obj.order + 1) if step_obj else 1}"

        subj = (
            (send_obj.sent_subject if send_obj else None)
            or (tpl_obj.subject_template if tpl_obj else None)
            or d.get("subject")
            or (camp_obj.name if camp_obj else "")
        )

        items.append(
            {
                "event_id": ev.id,
                "event_type": ev_type,
                "created_at": ev.created_at.isoformat(),
                "user_id": owner_obj.id if owner_obj else None,
                "user_name": (owner_obj.name if owner_obj else None) or "Workspace",
                "user_email": owner_obj.email if owner_obj else None,
                "campaign_id": camp_obj.id if camp_obj else None,
                "campaign_name": camp_obj.name if camp_obj else None,
                "send_id": send_obj.id if send_obj else None,
                "step_order": step_obj.order if step_obj else 0,
                "subject": subj,
                "contact_id": ct.id,
                "contact_email": ct.email,
                "contact_name": ct.name,
                "contact_stage": ct.stage.value if hasattr(ct.stage, "value") else str(ct.stage),
                "detail": detail,
            }
        )

    return {
        "total": total,
        "page": page,
        "limit": limit,
        "counts_by_type": counts_by_type,
        "items": items,
    }
