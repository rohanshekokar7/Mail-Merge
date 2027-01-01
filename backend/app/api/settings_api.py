from __future__ import annotations

from typing import Any, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth_utils import get_current_admin, get_current_user, normalize_mail_password, resolve_user_sending_creds
from ..crypto import encrypt_secret
from ..db import get_db
from ..deliverability import verify_sender_domain_dns
from ..html_sanitize import is_safe_http_url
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


class SettingsUpdatePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    smtp_host: Optional[str] = None
    smtp_port: Optional[int] = Field(default=None, ge=1, le=65535)
    smtp_username: Optional[str] = None
    smtp_password: Optional[str] = None
    smtp_use_tls: Optional[bool] = None
    imap_host: Optional[str] = None
    imap_port: Optional[int] = Field(default=None, ge=1, le=65535)
    imap_username: Optional[str] = None
    imap_password: Optional[str] = None
    sender_email: Optional[str] = None
    sender_name: Optional[str] = None
    base_url: Optional[str] = None
    dkim_selector: Optional[str] = None
    daily_send_cap: Optional[int] = Field(default=None, ge=1, le=2000)
    unsubscribe_keyword: Optional[str] = None
    send_window_enabled: Optional[bool] = None
    send_timezone: Optional[str] = None
    send_hour_start: Optional[int] = Field(default=None, ge=0, le=23)
    send_hour_end: Optional[int] = Field(default=None, ge=1, le=24)
    send_weekdays_only: Optional[bool] = None
    send_at_jitter_minutes: Optional[int] = Field(default=None, ge=0, le=120)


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
    out["smtp_password_set"] = db_password_is_set(db, "smtp_password")
    out["imap_password_set"] = db_password_is_set(db, "imap_password")
    out["effective_base_url"] = resolve_base_url(db)
    out["effective_dkim_selector"] = resolve_dkim_selector(db)
    return out


@router.get("")
def list_settings(
    db: Session = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    return _serialize(db)


@router.put("")
def update_settings(
    payload: SettingsUpdatePayload,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    data = payload.model_dump(exclude_unset=True)
    if data.get("base_url") and not is_safe_http_url(data["base_url"], allow_mailto=False):
        raise HTTPException(status_code=400, detail="base_url must be a valid http:// or https:// URL.")
    if data.get("send_timezone"):
        try:
            ZoneInfo(data["send_timezone"])
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Invalid IANA send_timezone.") from exc
    eff_start = data.get("send_hour_start")
    eff_end = data.get("send_hour_end")
    if eff_start is not None and eff_end is not None and eff_start >= eff_end:
        raise HTTPException(status_code=400, detail="send_hour_start must be less than send_hour_end.")

    for key, value in data.items():
        if key in PASSWORD_KEYS:
            if value is None or str(value).strip() == "" or value == MASK:
                continue
            host_hint = data.get("smtp_host") if key == "smtp_password" else data.get("imap_host")
            norm_pw = normalize_mail_password(str(value), host_hint)
            if norm_pw:
                _upsert(db, key, encrypt_secret(norm_pw))
        else:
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
