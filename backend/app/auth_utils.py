from __future__ import annotations

import hashlib
import logging
import re
import secrets
from datetime import datetime
from typing import Optional

from fastapi import Depends, HTTPException, Header, status
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db, SessionLocal
from .models import User, UserRole
from .settings_store import resolve_email_creds

logger = logging.getLogger("app")

_SERIALIZER = URLSafeTimedSerializer(settings.TRACKING_SECRET, salt="user-auth-token")
TOKEN_MAX_AGE_SECONDS = 60 * 60 * 24 * 7  # 7 days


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
            if user and user.is_active:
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
    """Ensure at least one admin account exists on initial application boot."""
    # Check for existing admin or user
    existing_admin = db.scalar(select(User).where(User.role == UserRole.admin).limit(1))
    if existing_admin is None:
        logger.info("Initializing default administrator account: admin@mailmerge.com")
        h, s = hash_password("admin123")
        admin = User(
            email="admin@mailmerge.com",
            name="System Administrator",
            hashed_password=h,
            salt=s,
            role=UserRole.admin,
            is_active=True,
            sender_name="System Administrator",
        )
        db.add(admin)
        db.commit()
    elif existing_admin.email == "admin@mailmerge.local":
        existing_admin.email = "admin@mailmerge.com"
        db.commit()
