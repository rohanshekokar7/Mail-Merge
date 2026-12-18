from __future__ import annotations

import hashlib
import logging
import os
import re
import secrets
from datetime import datetime
from typing import Optional

from fastapi import Depends, HTTPException, Header, status
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db, SessionLocal
from .models import Campaign, Contact, Enrollment, User, UserRole
from .settings_store import resolve_email_creds

logger = logging.getLogger("app")

_SERIALIZER = URLSafeTimedSerializer(settings.TRACKING_SECRET, salt="user-auth-token")
TOKEN_MAX_AGE_SECONDS = 60 * 60 * 24 * 7  # 7 days

SUPER_ADMIN_EMAIL = "anantbhaidav@gmail.com"
DEFAULT_ALLOWED_DOMAINS: frozenset[str] = frozenset({"ecell-iitkgp.co.in"})
DEFAULT_ALLOWED_EMAILS: frozenset[str] = frozenset({SUPER_ADMIN_EMAIL})

ALLOWED_EMAIL_POLICY_MSG = (
    "Access denied: Only official @ecell-iitkgp.co.in cell mail IDs are permitted to log in or connect Google OAuth."
)


def get_allowed_auth_policy() -> tuple[set[str], set[str]]:
    """Return (allowed_domains, allowed_exact_emails) for portal login & OAuth."""
    domains = set(DEFAULT_ALLOWED_DOMAINS)
    raw_doms = (os.getenv("ALLOWED_EMAIL_DOMAINS") or "").strip()
    for d in raw_doms.split(","):
        clean_d = d.strip().lower().lstrip("@")
        if clean_d:
            domains.add(clean_d)

    emails = set(DEFAULT_ALLOWED_EMAILS)
    raw_emails = (os.getenv("ALLOWED_GOOGLE_EMAILS") or "").strip()
    for e in raw_emails.split(","):
        clean_e = e.strip().lower()
        if clean_e and "@" in clean_e:
            # Never allow wildcard personal gmail addresses unless explicitly listed
            e_dom = clean_e.split("@", 1)[1]
            if e_dom in domains or clean_e == SUPER_ADMIN_EMAIL:
                emails.add(clean_e)

    return domains, emails


def is_allowed_portal_email(email: Optional[str]) -> bool:
    """Strictly allow only @ecell-iitkgp.co.in cell emails and anantbhaidav@gmail.com."""
    clean = (email or "").strip().lower()
    if not clean or " " in clean or "@" not in clean:
        return False
    local, _, domain = clean.partition("@")
    if not local or not domain:
        return False
    allowed_domains, allowed_emails = get_allowed_auth_policy()
    if clean in allowed_emails:
        return True
    if domain in allowed_domains:
        return True
    return False


def hash_password(password: str) -> tuple[str, str]:
    """Hash password using PBKDF2-HMAC-SHA256 with cryptographically random salt."""
    salt_bytes = secrets.token_bytes(16)
    salt_hex = salt_bytes.hex()
    hashed = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_bytes, 100_000)
    return hashed.hex(), salt_hex


def verify_password(password: str, hashed_hex: str, salt_hex: str) -> bool:
    """Verify password against salt and stored hash."""
    try:
        salt_bytes = bytes.fromhex(salt_hex)
        expected_hash = bytes.fromhex(hashed_hex)
        actual_hash = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_bytes, 100_000)
        return secrets.compare_digest(actual_hash, expected_hash)
    except Exception:
        return False


def create_access_token(user: User) -> str:
    """Generate signed authentication token containing user ID and role."""
    payload = {
        "sub": user.id,
        "email": user.email,
        "role": user.role.value if hasattr(user.role, "value") else str(user.role),
        "created_at": datetime.utcnow().isoformat(),
    }
    return _SERIALIZER.dumps(payload)


def decode_access_token(token: str) -> dict:
    """Decode and validate authentication token."""
    try:
        return _SERIALIZER.loads(token, max_age=TOKEN_MAX_AGE_SECONDS)
    except SignatureExpired:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session has expired. Please log in again.",
        )
    except BadSignature:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token.",
        )


def get_current_user(
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
) -> User:
    """FastAPI dependency to extract and verify the current authenticated user."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please log in.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    token = authorization.split("Bearer ", 1)[1].strip()
    payload = decode_access_token(token)
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token payload.")

    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User account not found.")
    if not is_allowed_portal_email(user.email):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=ALLOWED_EMAIL_POLICY_MSG)
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This account has been deactivated.")

    return user


def get_current_user_optional(
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
) -> Optional[User]:
    """Optional authentication dependency; returns None if not authenticated."""
    if not authorization or not authorization.startswith("Bearer "):
        return None
    try:
        token = authorization.split("Bearer ", 1)[1].strip()
        payload = decode_access_token(token)
        user_id = payload.get("sub")
        if user_id:
            user = db.get(User, user_id)
            if user and user.is_active and is_allowed_portal_email(user.email):
                return user
    except Exception:
        pass
    return None


def get_current_admin(current_user: User = Depends(get_current_user)) -> User:
    """FastAPI dependency requiring administrator privileges."""
    if current_user.role != UserRole.admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator access required.",
        )
    return current_user


def contact_visibility_clause(user: User):
    """SQLAlchemy WHERE predicate restricting Contact visibility to records owned/enrolled by `user`."""
    if user.role == UserRole.admin:
        return None
    enrolled_contact_ids = (
        select(Enrollment.contact_id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .where(Campaign.user_id == user.id)
    )
    return or_(Contact.user_id == user.id, Contact.id.in_(enrolled_contact_ids))


def can_user_access_contact(db: Session, contact: Contact, user: User) -> bool:
    if user.role == UserRole.admin:
        return True
    if contact.user_id == user.id:
        return True
    hit = db.scalar(
        select(Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .where(Enrollment.contact_id == contact.id, Campaign.user_id == user.id)
        .limit(1)
    )
    return hit is not None


def require_campaign_access(campaign: Optional[Campaign], user: User) -> Campaign:
    if not campaign:
        raise HTTPException(status_code=404, detail="Campaign not found.")
    if user.role != UserRole.admin and campaign.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to access this campaign.",
        )
    return campaign


def normalize_mail_password(raw_password: Optional[str], host: Optional[str] = None) -> str:
    """Normalize an SMTP/IMAP password.

    Google displays 16-character App Passwords in four space-separated groups
    (`abcd efgh ijkl mnop`). Stripping internal whitespace for Gmail hosts prevents
    copy-paste authentication failures.
    """
    if not raw_password:
        return ""
    cleaned = str(raw_password).strip()
    if cleaned == "********":
        return ""
    host_low = (host or "smtp.gmail.com").lower()
    if "gmail.com" in host_low or "googlemail.com" in host_low:
        return re.sub(r"\s+", "", cleaned)
    return cleaned


def resolve_user_sending_creds(db: Session, user: Optional[User]) -> dict:
    """Resolve sending credentials.

    CRITICAL RULE:
    When user is authenticated, emails MUST send by that registered mail only!
    The sender_email is strictly locked to user.email, and we never mix another
    account's global SMTP password with this user's email address.
    """
    sys_creds = resolve_email_creds(db)
    if not user:
        norm_sys_pw = normalize_mail_password(
            sys_creds.get("smtp_password"), sys_creds.get("smtp_host")
        )
        out = dict(sys_creds)
        out["smtp_password"] = norm_sys_pw
        out["imap_password"] = normalize_mail_password(
            sys_creds.get("imap_password") or norm_sys_pw, sys_creds.get("imap_host")
        )
        return out

    # Lock sender & receiver (SMTP/IMAP) emails to the logged-in user's registered email
    sender_email = user.email.strip().lower()
    sender_name = user.sender_name.strip() if user.sender_name else user.name

    smtp_host = user.smtp_host or sys_creds.get("smtp_host") or settings.SMTP_HOST
    smtp_port = user.smtp_port or sys_creds.get("smtp_port") or settings.SMTP_PORT
    smtp_username = sender_email

    # Only inherit global/system SMTP password if the global SMTP username matches this user
    sys_user_email = (sys_creds.get("smtp_username") or sys_creds.get("sender_email") or "").strip().lower()
    fallback_sys_pw = (
        (sys_creds.get("smtp_password") or settings.SMTP_PASSWORD)
        if sys_user_email and sys_user_email == sender_email
        else ""
    )
    raw_pw = user.smtp_password or fallback_sys_pw
    smtp_password = normalize_mail_password(raw_pw, smtp_host)
    smtp_use_tls = (
        user.smtp_use_tls
        if user.smtp_use_tls is not None
        else sys_creds.get("smtp_use_tls", True)
    )

    imap_host = sys_creds.get("imap_host") or "imap.gmail.com"
    imap_port = int(sys_creds.get("imap_port") or 993)

    return {
        "smtp_host": smtp_host,
        "smtp_port": int(smtp_port or 587),
        "smtp_username": smtp_username,
        "smtp_password": smtp_password,
        "smtp_use_tls": smtp_use_tls,
        "sender_email": sender_email,
        "sender_name": sender_name,
        "imap_host": imap_host,
        "imap_port": imap_port,
        "imap_username": smtp_username,
        "imap_password": normalize_mail_password(raw_pw, imap_host),
        "google_refresh_token": user.google_refresh_token,
    }


def seed_default_admin_if_empty(db: Session) -> None:
    """Ensure authorized E-Cell admin accounts exist and unauthorized non-cell accounts are disabled."""
    changed = False

    # 1. Migrate legacy placeholder admin@mailmerge.com / .local to admin@ecell-iitkgp.co.in
    target_cell_admin = "admin@ecell-iitkgp.co.in"
    cell_admin = db.scalar(select(User).where(User.email == target_cell_admin))
    legacy_admins = db.scalars(
        select(User).where(User.email.in_(["admin@mailmerge.com", "admin@mailmerge.local"]))
    ).all()
    for leg in legacy_admins:
        if cell_admin is None:
            leg.email = target_cell_admin
            leg.smtp_username = target_cell_admin
            leg.role = UserRole.admin
            leg.is_active = True
            cell_admin = leg
            changed = True
        else:
            if leg.is_active or leg.google_refresh_token:
                leg.is_active = False
                leg.google_refresh_token = None
                leg.google_access_token = None
                changed = True

    # 2. Ensure admin@ecell-iitkgp.co.in exists
    if cell_admin is None:
        logger.info("Initializing E-Cell administrator account: %s", target_cell_admin)
        h, s = hash_password("admin123")
        cell_admin = User(
            email=target_cell_admin,
            name="E-Cell Administrator",
            hashed_password=h,
            salt=s,
            role=UserRole.admin,
            is_active=True,
            sender_name="Entrepreneurship Cell, IIT Kharagpur",
            smtp_username=target_cell_admin,
        )
        db.add(cell_admin)
        changed = True

    # 3. Ensure anantbhaidav@gmail.com is provisioned as active Admin
    super_admin = db.scalar(select(User).where(User.email == SUPER_ADMIN_EMAIL))
    if super_admin is None:
        h, s = hash_password("admin123")
        super_admin = User(
            email=SUPER_ADMIN_EMAIL,
            name="Anant Bhaidav",
            hashed_password=h,
            salt=s,
            role=UserRole.admin,
            is_active=True,
            sender_name="Entrepreneurship Cell, IIT Kharagpur",
            smtp_username=SUPER_ADMIN_EMAIL,
        )
        db.add(super_admin)
        changed = True
    else:
        if super_admin.role != UserRole.admin or not super_admin.is_active:
            super_admin.role = UserRole.admin
            super_admin.is_active = True
            changed = True

    # 4. Deactivate and clear OAuth tokens on any previously created non-allowed accounts
    all_users = db.scalars(select(User)).all()
    for u in all_users:
        if not is_allowed_portal_email(u.email):
            if u.is_active or u.google_refresh_token or u.google_access_token:
                u.is_active = False
                u.google_refresh_token = None
                u.google_access_token = None
                changed = True

    if changed:
        db.commit()
