from __future__ import annotations

import os
from typing import Any, Optional

from sqlalchemy.orm import Session

from .models import Setting


# Credential keys editable via the settings API. All read DB first, then fall
# back to the env var of the same name (uppercased).
CREDENTIAL_KEYS: tuple[str, ...] = (
    "smtp_host",
    "smtp_port",
    "smtp_username",
    "smtp_password",
    "smtp_use_tls",
    "imap_host",
    "imap_port",
    "imap_username",
    "imap_password",
    "sender_email",
    "sender_name",
)

PASSWORD_KEYS: frozenset[str] = frozenset({"smtp_password", "imap_password"})

# Scheduling keys editable from the Settings page. All read DB first, then fall
# back to env via the upper-cased name.
SCHEDULING_KEYS: tuple[str, ...] = (
    "send_window_enabled",
    "send_timezone",
    "send_hour_start",
    "send_hour_end",
    "send_weekdays_only",
    "send_at_jitter_minutes",
)

MASK = "********"

_DETECTED_PUBLIC_BASE_URL: str = ""


def record_detected_public_base_url(scheme: str, host: str) -> None:
    """Cache the live public origin seen on incoming HTTP requests (e.g. https://mail.ecell-iitkgp.co.in)
    so tracking pixels, click redirects, and RFC 8058 unsubscribe URLs automatically align with the
    deployed HTTPS domain even when BASE_URL was left at localhost.
    """
    global _DETECTED_PUBLIC_BASE_URL
    clean_host = (host or "").split(",")[0].strip()
    if not clean_host:
        return
    hostname_only = clean_host.split(":", 1)[0].strip().lower()
    if hostname_only in {"localhost", "127.0.0.1", "0.0.0.0", "testserver", ""}:
        return
    clean_scheme = (scheme or "https").split(",")[0].strip().lower()
    if clean_scheme not in {"http", "https"}:
        clean_scheme = "https"
    candidate = f"{clean_scheme}://{clean_host}".rstrip("/")
    # Prefer HTTPS once seen
    if _DETECTED_PUBLIC_BASE_URL.startswith("https://") and not candidate.startswith("https://"):
        return
    _DETECTED_PUBLIC_BASE_URL = candidate


def get_setting(db: Session, key: str, default: Any = None) -> Any:
    row = db.get(Setting, key)
    if row is None:
        return default
    return row.value


def set_setting(db: Session, key: str, value: Any) -> None:
    row = db.get(Setting, key)
    if row is None:
        db.add(Setting(key=key, value=value))
    else:
        row.value = value


def _stringify(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    return str(v)


def get_credential(db: Optional[Session], key: str) -> str:
    """Return DB value if set non-empty, else env var (uppercased), else ''.

    Always returns a string. Callers that need int/bool should coerce.
    """
    if db is not None:
        try:
            v = get_setting(db, key)
        except Exception:
            v = None
        s = _stringify(v).strip()
        if s != "":
            return s
    env = os.environ.get(key.upper(), "")
    return env or ""


def get_credential_int(db: Optional[Session], key: str, default: int) -> int:
    raw = get_credential(db, key)
    if not raw:
        return default
    try:
        return int(raw)
    except (TypeError, ValueError):
        return default


def get_credential_bool(db: Optional[Session], key: str, default: bool) -> bool:
    raw = get_credential(db, key).lower()
    if raw == "":
        return default
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    return default


def mask_password(value: Any) -> str:
    """Return mask if a non-empty password is set, else empty string."""
    if value is None:
        return ""
    s = str(value)
    if s == "":
        return ""
    return MASK


def password_is_set(db: Session, key: str) -> bool:
    """True if a non-empty password exists in DB OR env."""
    return get_credential(db, key) != ""


def db_password_is_set(db: Session, key: str) -> bool:
    """True only if a non-empty password is stored in the DB (env doesn't count)."""
    try:
        v = get_setting(db, key)
    except Exception:
        return False
    return _stringify(v).strip() != ""


def resolve_scheduling(db: Optional[Session] = None) -> dict:
    """Effective send-window/jitter settings (DB → env → config default).

    If `db` is None, opens its own short-lived session so callers without one
    (e.g. window helpers) can still hit DB-backed overrides.
    """
    from .config import settings as cfg

    own = db is None
    if own:
        from .db import SessionLocal
        db = SessionLocal()
    try:
        return {
            "enabled": get_credential_bool(db, "send_window_enabled", cfg.SEND_WINDOW_ENABLED),
            "timezone": get_credential(db, "send_timezone") or cfg.SEND_TIMEZONE,
            "hour_start": get_credential_int(db, "send_hour_start", cfg.SEND_HOUR_START),
            "hour_end": get_credential_int(db, "send_hour_end", cfg.SEND_HOUR_END),
            "weekdays_only": get_credential_bool(db, "send_weekdays_only", cfg.SEND_WEEKDAYS_ONLY),
            "at_jitter_minutes": get_credential_int(db, "send_at_jitter_minutes", cfg.SEND_AT_JITTER_MINUTES),
        }
    finally:
        if own:
            db.close()


def resolve_daily_send_cap(db: Optional[Session] = None) -> int:
    """Effective daily send cap (DB → env → config default).

    Mirrors resolve_scheduling so the Settings-page `daily_send_cap` value
    actually takes effect: DB row wins, then the DAILY_SEND_CAP env var, then
    the config default. Opens its own short-lived session when `db` is None.
    """
    from .config import settings as cfg

    own = db is None
    if own:
        from .db import SessionLocal
        db = SessionLocal()
    try:
        return get_credential_int(db, "daily_send_cap", cfg.DAILY_SEND_CAP)
    finally:
        if own:
            db.close()


def resolve_base_url(db: Optional[Session] = None) -> str:
    """Effective public BASE_URL for tracking pixels, click redirects, and RFC 8058 unsubscribe.

    Priority:
    1. Explicit non-localhost DB `base_url` override or `BASE_URL` env/config.
    2. Live auto-detected public HTTPS origin from incoming requests (`_DETECTED_PUBLIC_BASE_URL`).
    3. Local development fallback (`http://localhost:8000`).
    """
    from .config import settings as cfg

    own = db is None
    if own:
        from .db import SessionLocal
        db = SessionLocal()
    try:
        db_val = (get_credential(db, "base_url") or "").strip().rstrip("/")
        cfg_val = (cfg.BASE_URL or "").strip().rstrip("/")

        def _is_local(u: str) -> bool:
            low = u.lower()
            return (
                not low
                or "://localhost" in low
                or "://127.0.0.1" in low
                or "://0.0.0.0" in low
            )

        if db_val and not _is_local(db_val):
            return db_val
        if cfg_val and not _is_local(cfg_val):
            return cfg_val
        if _DETECTED_PUBLIC_BASE_URL:
            return _DETECTED_PUBLIC_BASE_URL
        return db_val or cfg_val or "http://localhost:8000"
    finally:
        if own:
            db.close()


def resolve_dkim_selector(db: Optional[Session] = None) -> str:
    """Preferred DKIM selector configured in Settings / env (`DKIM_SELECTOR`)."""
    from .config import settings as cfg

    own = db is None
    if own:
        from .db import SessionLocal
        db = SessionLocal()
    try:
        raw = get_credential(db, "dkim_selector") or cfg.DKIM_SELECTOR
        return (raw or "google").strip()
    finally:
        if own:
            db.close()


def resolve_email_creds(db: Optional[Session]) -> dict:
    """Resolve effective SMTP/IMAP settings combining DB + env fallback.

    Returns a dict with all keys. Strings are empty when not set. Numeric/bool
    fields are coerced. `imap_username`/`imap_password`/`sender_email` fall back
    to SMTP values when blank, matching the legacy config.py @property logic.
    """
    from .config import settings as cfg

    smtp_host = get_credential(db, "smtp_host") or cfg.SMTP_HOST
    smtp_port = get_credential_int(db, "smtp_port", cfg.SMTP_PORT)
    smtp_username = get_credential(db, "smtp_username") or cfg.SMTP_USERNAME
    smtp_password = get_credential(db, "smtp_password") or cfg.SMTP_PASSWORD
    smtp_use_tls = get_credential_bool(db, "smtp_use_tls", cfg.SMTP_USE_TLS)

    imap_host = get_credential(db, "imap_host") or cfg.IMAP_HOST
    imap_port = get_credential_int(db, "imap_port", cfg.IMAP_PORT)
    imap_username = get_credential(db, "imap_username") or (cfg.IMAP_USERNAME or "") or smtp_username
    imap_password = get_credential(db, "imap_password") or (cfg.IMAP_PASSWORD or "") or smtp_password

    sender_email = get_credential(db, "sender_email") or (cfg.SENDER_EMAIL or "") or smtp_username
    sender_name = get_credential(db, "sender_name") or cfg.SENDER_NAME

    return {
        "smtp_host": smtp_host,
        "smtp_port": smtp_port,
        "smtp_username": smtp_username,
        "smtp_password": smtp_password,
        "smtp_use_tls": smtp_use_tls,
        "imap_host": imap_host,
        "imap_port": imap_port,
        "imap_username": imap_username,
        "imap_password": imap_password,
        "sender_email": sender_email,
        "sender_name": sender_name,
    }
