from __future__ import annotations

import hashlib
import logging
import os
import re
import secrets
from datetime import datetime
from typing import Optional

from fastapi import Cookie, Depends, HTTPException, Header, status
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .config import settings
from .crypto import decrypt_secret
from .db import get_db, SessionLocal
from .models import Campaign, Contact, Enrollment, User, UserRole
from .settings_store import resolve_email_creds

logger = logging.getLogger("app")

SESSION_COOKIE_NAME = "mm_session"
TOKEN_MAX_AGE_SECONDS = 60 * 60 * 24 * 7  # 7 days
_PBKDF2_ITERATIONS = 600_000


def _auth_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.auth_secret, salt="user-auth-token")


def _oauth_state_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.oauth_state_secret, salt="google-oauth-state")


# Keep alias for backwards compatibility in imports
_SERIALIZER = URLSafeTimedSerializer(settings.auth_secret, salt="user-auth-token")

SUPER_ADMIN_EMAIL = "anantbhaidav@gmail.com"
SUPER_ADMIN_EMAILS: frozenset[str] = frozenset({
    SUPER_ADMIN_EMAIL,
    "shekokarrohan2007@gmail.com",
})
DEFAULT_ALLOWED_DOMAINS: frozenset[str] = frozenset({"ecell-iitkgp.co.in"})
DEFAULT_ALLOWED_EMAILS: frozenset[str] = frozenset(SUPER_ADMIN_EMAILS)


def is_super_admin_email(email: Optional[str]) -> bool:
    """Return True if the email belongs to a protected super administrator."""
    return (email or "").strip().lower() in SUPER_ADMIN_EMAILS

ALLOWED_EMAIL_POLICY_MSG = (
    "Access denied: Only official @ecell-iitkgp.co.in cell mail IDs are permitted to log in or connect Google OAuth."
)


def get_allowed_auth_policy() -> tuple[set[str], set[str]]:
    """Return (allowed_domains, allowed_exact_emails) for portal login & OAuth."""
    domains = set(DEFAULT_ALLOWED_DOMAINS)
    raw_doms = (settings.ALLOWED_EMAIL_DOMAINS or os.getenv("ALLOWED_EMAIL_DOMAINS") or "").strip()
    for d in raw_doms.split(","):
        clean_d = d.strip().lower().lstrip("@")
        if clean_d:
            domains.add(clean_d)

    emails = set(DEFAULT_ALLOWED_EMAILS)
    raw_emails = (settings.ALLOWED_GOOGLE_EMAILS or os.getenv("ALLOWED_GOOGLE_EMAILS") or "").strip()
    for e in raw_emails.split(","):
        clean_e = e.strip().lower()
        if clean_e and "@" in clean_e:
            # Never allow wildcard personal gmail addresses unless explicitly listed
            e_dom = clean_e.split("@", 1)[1]
            if e_dom in domains or is_super_admin_email(clean_e):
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
    """Hash password using PBKDF2-HMAC-SHA256 (600k iterations) with random salt."""
    salt_bytes = secrets.token_bytes(16)
    salt_hex = salt_bytes.hex()
    hashed = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_bytes, _PBKDF2_ITERATIONS)
    return f"pbkdf2${_PBKDF2_ITERATIONS}${hashed.hex()}", salt_hex


def verify_password(password: str, hashed_hex: str, salt_hex: str) -> bool:
    """Verify password against salt and stored hash (supports legacy 100k and 600k formats)."""
    try:
        salt_bytes = bytes.fromhex(salt_hex)
        if hashed_hex.startswith("pbkdf2$"):
            _, iter_str, digest_hex = hashed_hex.split("$", 2)
            iterations = int(iter_str)
            expected_hash = bytes.fromhex(digest_hex)
        else:
            iterations = 100_000
            expected_hash = bytes.fromhex(hashed_hex)
        actual_hash = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_bytes, iterations)
        return secrets.compare_digest(actual_hash, expected_hash)
    except Exception:
        return False


def create_access_token(user: User) -> str:
    """Generate signed authentication token containing user ID, role, and token version."""
    from datetime import timezone
    payload = {
        "sub": user.id,
        "email": user.email,
        "role": user.role.value if hasattr(user.role, "value") else str(user.role),
        "tv": int(getattr(user, "token_version", 0) or 0),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    return _auth_serializer().dumps(payload)


def decode_access_token(token: str) -> dict:
    """Decode and validate authentication token."""
    try:
        return _auth_serializer().loads(token, max_age=TOKEN_MAX_AGE_SECONDS)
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


def _extract_bearer_or_cookie_token(
    authorization: Optional[str],
    session_cookie: Optional[str],
) -> Optional[str]:
    if authorization and authorization.startswith("Bearer "):
        tok = authorization.split("Bearer ", 1)[1].strip()
        if tok:
            return tok
    if session_cookie and session_cookie.strip():
        return session_cookie.strip()
    return None


def get_current_user(
    authorization: Optional[str] = Header(None),
    mm_session: Optional[str] = Cookie(None, alias=SESSION_COOKIE_NAME),
    db: Session = Depends(get_db),
) -> User:
    """FastAPI dependency to extract and verify the current authenticated user."""
    token = _extract_bearer_or_cookie_token(authorization, mm_session)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please log in.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    payload = decode_access_token(token)
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token payload.")

    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User account not found.")
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This account has been deactivated.")
    if int(payload.get("tv", 0)) != int(getattr(user, "token_version", 0) or 0):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session has been invalidated. Please log in again.",
        )

    return user


def get_current_user_optional(
    authorization: Optional[str] = Header(None),
    mm_session: Optional[str] = Cookie(None, alias=SESSION_COOKIE_NAME),
    db: Session = Depends(get_db),
) -> Optional[User]:
    """Optional authentication dependency; returns None if not authenticated."""
    token = _extract_bearer_or_cookie_token(authorization, mm_session)
    if not token:
        return None
    try:
        payload = decode_access_token(token)
        user_id = payload.get("sub")
        if user_id:
            user = db.get(User, user_id)
            if (
                user
                and user.is_active
                and int(payload.get("tv", 0)) == int(getattr(user, "token_version", 0) or 0)
            ):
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


def get_current_admin_or_senior_manager(current_user: User = Depends(get_current_user)) -> User:
    """FastAPI dependency allowing Main Admin or Senior Managers (scoped in route)."""
    if current_user.role != UserRole.admin and getattr(current_user, "designation", None) != "senior_manager":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator or Senior Manager access required.",
        )
    return current_user


_PORTFOLIO_ALIASES = {
    "cna": "CnA (Competitions & Associations)",
    "competitions": "CnA (Competitions & Associations)",
    "competitions & associations": "CnA (Competitions & Associations)",
    "cna (competitions & associations)": "CnA (Competitions & Associations)",
    "sna": "SnA (Startups & Alumni Relations)",
    "startups": "SnA (Startups & Alumni Relations)",
    "startups & alumni relations": "SnA (Startups & Alumni Relations)",
    "sna (startups & alumni relations)": "SnA (Startups & Alumni Relations)",
    "events": "Events",
    "event": "Events",
    "cmr": "CMR",
    "corporate & media relations": "CMR",
    "corporate and media relations": "CMR",
    "web": "Web",
    "web devlopment": "Web",
    "web development": "Web",
    "web dev": "Web",
}


def normalize_portfolio(raw: Optional[str]) -> Optional[str]:
    if not raw or not raw.strip():
        return None
    cleaned = raw.strip()
    low = cleaned.lower()
    if low in {"all", "none", "null", "n/a", "-"}:
        return None
    return _PORTFOLIO_ALIASES.get(low, cleaned)


def parse_portfolios(raw: Optional[str]) -> list[str]:
    """Split a comma/semicolon/slash-separated portfolio string into normalized unique names."""
    if not raw or not raw.strip():
        return []
    import re as _re

    parts = [p.strip() for p in _re.split(r"[,;/|]+", raw) if p.strip()]
    out: list[str] = []
    seen: set[str] = set()
    for p in parts:
        norm = normalize_portfolio(p)
        if norm and norm.lower() not in seen:
            seen.add(norm.lower())
            out.append(norm)
    return out


def normalize_portfolios(raw: Optional[str]) -> Optional[str]:
    """Normalize one or more portfolios into a canonical comma-separated string."""
    ports = parse_portfolios(raw)
    return ", ".join(ports) if ports else None


def get_user_portfolios(user: User) -> list[str]:
    return parse_portfolios(getattr(user, "portfolio", None))


def is_confidential_cmr_am(user: Optional[User]) -> bool:
    """CMR Associate Manager mails are strictly confidential and cannot be inspected by anyone else."""
    if not user or user.role == UserRole.admin:
        return False
    if getattr(user, "designation", None) != "associate_manager":
        return False
    raw_port = (getattr(user, "portfolio", None) or "").lower()
    if re.search(r"\bcmr\b", raw_port) or "corporate & media" in raw_port or "corporate and media" in raw_port:
        return True
    ports = [p.lower() for p in get_user_portfolios(user)]
    return any(
        p == "cmr"
        or bool(re.search(r"\bcmr\b", p))
        or "corporate & media" in p
        or "corporate and media" in p
        for p in ports
    )


_DESIGNATION_ALIASES = {
    "student_advisor": "student_advisor",
    "student advisor": "student_advisor",
    "student cadvisor": "student_advisor",
    "student cadvisors": "student_advisor",
    "advisor": "student_advisor",
    "cadvisor": "student_advisor",
    "sa": "student_advisor",
    "student_coordinator": "student_coordinator",
    "student coordinator": "student_coordinator",
    "student coordinators": "student_coordinator",
    "coordinator": "student_coordinator",
    "sc": "student_coordinator",
    "senior_manager": "senior_manager",
    "senior manager": "senior_manager",
    "senior managers": "senior_manager",
    "sm": "senior_manager",
    "associate_manager": "associate_manager",
    "associate manager": "associate_manager",
    "associate managers": "associate_manager",
    "associate member": "associate_manager",
    "associate members": "associate_manager",
    "am": "associate_manager",
}


def normalize_designation(raw: Optional[str], default: str = "associate_manager") -> str:
    if not raw or not raw.strip():
        return default
    low = raw.strip().lower().replace("-", " ")
    return _DESIGNATION_ALIASES.get(low, default)


def can_view_template(user: User, template_category: Optional[str]) -> bool:
    if user.role == UserRole.admin:
        return True
    user_ports = [p.lower() for p in get_user_portfolios(user)]
    if getattr(user, "designation", None) == "student_advisor" and not user_ports:
        return True
    tpl_port = (template_category or "").strip().lower()
    return bool(user_ports and tpl_port and tpl_port in user_ports)


def can_edit_template(user: User, template_category: Optional[str]) -> bool:
    if user.role == UserRole.admin:
        return True
    if getattr(user, "designation", None) == "senior_manager":
        user_ports = [p.lower() for p in get_user_portfolios(user)]
        tpl_port = (template_category or "").strip().lower()
        return bool(user_ports and tpl_port and tpl_port in user_ports)
    return False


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

    sys_smtp_host = (sys_creds.get("smtp_host") or settings.SMTP_HOST or "").strip().lower()
    smtp_host = (user.smtp_host or sys_smtp_host or settings.SMTP_HOST).strip()
    smtp_port = user.smtp_port or sys_creds.get("smtp_port") or settings.SMTP_PORT
    smtp_username = sender_email

    # Only inherit global/system SMTP password if BOTH username AND host match the system relay
    sys_user_email = (sys_creds.get("smtp_username") or sys_creds.get("sender_email") or "").strip().lower()
    host_matches_sys = smtp_host.lower() == sys_smtp_host
    fallback_sys_pw = (
        (decrypt_secret(sys_creds.get("smtp_password")) or settings.SMTP_PASSWORD)
        if sys_user_email and sys_user_email == sender_email and host_matches_sys
        else ""
    )
    raw_pw = decrypt_secret(user.smtp_password) or fallback_sys_pw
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
        "google_refresh_token": decrypt_secret(user.google_refresh_token),
    }


def seed_default_admin_if_empty(db: Session) -> None:
    """Provision initial admin ONLY from explicit env vars (no hardcoded passwords or backdoors)."""
    changed = False

    # 1. Disable deprecated placeholder admin accounts if present
    legacy_admins = db.scalars(
        select(User).where(User.email.in_(["admin@mailmerge.com", "admin@mailmerge.local"]))
    ).all()
    for leg in legacy_admins:
        if leg.is_active or leg.google_refresh_token:
            leg.is_active = False
            leg.google_refresh_token = None
            leg.google_access_token = None
            leg.token_version = int(getattr(leg, "token_version", 0) or 0) + 1
            changed = True

    # 2. Provision initial admin strictly from env vars when configured
    init_email = (settings.INITIAL_ADMIN_EMAIL or os.getenv("INITIAL_ADMIN_EMAIL") or "").strip().lower()
    init_pw = settings.INITIAL_ADMIN_PASSWORD or os.getenv("INITIAL_ADMIN_PASSWORD") or ""
    if init_email and init_pw:
        if len(init_pw) < 10:
            raise RuntimeError("INITIAL_ADMIN_PASSWORD must be at least 10 characters long.")
        existing = db.scalar(select(User).where(func.lower(User.email) == init_email))
        if existing is None:
            logger.info("Bootstrapping initial administrator account from env: %s", init_email)
            h, s = hash_password(init_pw)
            db.add(User(
                email=init_email,
                name="Administrator",
                hashed_password=h,
                salt=s,
                role=UserRole.admin,
                is_active=True,
                email_verified=True,
                sender_name="Entrepreneurship Cell, IIT Kharagpur",
                smtp_username=init_email,
            ))
            changed = True
    elif db.scalar(select(User.id).limit(1)) is None:
        logger.warning(
            "No users exist yet. Set INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD in backend/.env "
            "or sign in with Google OAuth as an allowed admin email."
        )

    if changed:
        db.commit()
