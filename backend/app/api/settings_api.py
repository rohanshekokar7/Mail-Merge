from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth_utils import get_current_admin, get_current_user, resolve_user_sending_creds
from ..db import get_db
from ..deliverability import verify_sender_domain_dns
from ..models import Setting, User
from ..settings_store import (
    PASSWORD_KEYS,
    MASK,
    mask_password,
    db_password_is_set,
    resolve_base_url,
    resolve_dkim_selector,
)


router = APIRouter(prefix="/api/settings", tags=["settings"])


def _load_all(db: Session) -> dict[str, Any]:
    rows = db.scalars(select(Setting)).all()
    return {r.key: r.value for r in rows}


def _serialize(db: Session) -> dict[str, Any]:
    raw = _load_all(db)
    out: dict[str, Any] = {}
    for k, v in raw.items():
        if k in PASSWORD_KEYS:
            out[k] = mask_password(v)
        else:
            out[k] = v
    # Always include the password-set helper flags so the frontend can render
    # the "(saved)" hint even when the password is sourced from env.
    out["smtp_password_set"] = db_password_is_set(db, "smtp_password")
    out["imap_password_set"] = db_password_is_set(db, "imap_password")
    out["effective_base_url"] = resolve_base_url(db)
    out["effective_dkim_selector"] = resolve_dkim_selector(db)
    return out


@router.get("")
def list_settings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return _serialize(db)


@router.put("")
def update_settings(
    payload: dict[str, Any],
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    for key, value in payload.items():
        # Never let derived/read-only fields be written.
        if key in (
            "smtp_password_set",
            "imap_password_set",
            "effective_base_url",
            "effective_dkim_selector",
        ):
            continue

        if key in PASSWORD_KEYS:
            # Skip-on-mask: empty string or the mask sentinel means "leave alone".
            if value is None or value == "" or value == MASK:
                continue
            _upsert(db, key, value)
        else:
            # Non-password: empty string clears the DB row (env fallback applies).
            if value is None or value == "":
                row = db.get(Setting, key)
                if row is not None:
                    db.delete(row)
            else:
                _upsert(db, key, value)

    db.commit()
    return _serialize(db)


def _upsert(db: Session, key: str, value: Any) -> None:
    row = db.get(Setting, key)
    if row is None:
        db.add(Setting(key=key, value=value))
    else:
        row.value = value


@router.get("/domain-health")
def check_domain_deliverability_health(
    domain: Optional[str] = Query(None),
    base_url: Optional[str] = Query(None),
    dkim_selector: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Audit SPF, 2048-bit DKIM, DMARC (p=quarantine/reject), and HTTPS BASE_URL domain alignment."""
    creds = resolve_user_sending_creds(db, current_user)
    target_sender = (domain or "").strip() or creds.get("sender_email") or "outreach@ecell-iitkgp.co.in"
    effective_base = (base_url or "").strip().rstrip("/") or resolve_base_url(db)
    effective_selector = (dkim_selector or "").strip() or resolve_dkim_selector(db)
    return verify_sender_domain_dns(
        sender_email=target_sender,
        base_url=effective_base,
        dkim_selector=effective_selector,
    )
