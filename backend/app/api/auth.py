from __future__ import annotations

import logging
import os
import secrets
import urllib.parse
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..cache import rate_limit_allow
from ..config import settings
from ..db import get_db
from ..models import User, UserRole
from ..auth_utils import (
    hash_password,
    verify_password,
    create_access_token,
    get_current_user,
    resolve_user_sending_creds,
)
from ..gmail.auth import connection_ok
from ..gmail.oauth import (
    build_google_auth_url,
    check_gmail_api_ok,
    exchange_google_code,
)
from ..gmail.send import send_email
from ..maturing import evaluate_user_maturity, get_user_maturity_status

logger = logging.getLogger("app")

router = APIRouter(prefix="/api/auth", tags=["auth"])


class UserRegisterRequest(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1)
    password: str = Field(min_length=4)
    sender_name: Optional[str] = None
    smtp_password: Optional[str] = None


class UserLoginRequest(BaseModel):
    email: EmailStr
    password: str


class UserUpdateRequest(BaseModel):
    name: Optional[str] = None
    sender_name: Optional[str] = None
    smtp_host: Optional[str] = None
    smtp_port: Optional[int] = None
    smtp_username: Optional[str] = None
    smtp_password: Optional[str] = None
    smtp_use_tls: Optional[bool] = None
    new_password: Optional[str] = None


class UserProfileResponse(BaseModel):
    id: int
    email: str
    name: str
    role: str
    is_active: bool
    sender_name: Optional[str] = None
    smtp_host: Optional[str] = None
    smtp_port: Optional[int] = None
    smtp_username: Optional[str] = None
    smtp_password_set: bool = False
    created_at: str
    last_login_at: Optional[str] = None


def _serialize_user(user: User) -> dict:
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "role": user.role.value if hasattr(user.role, "value") else str(user.role),
        "is_active": user.is_active,
        "sender_name": user.sender_name or user.name,
        "smtp_host": user.smtp_host,
        "smtp_port": user.smtp_port,
        "smtp_username": user.smtp_username or user.email,
        "smtp_password_set": bool(user.smtp_password),
        "google_connected": bool(user.google_refresh_token),
        "daily_limit": int(user.daily_limit or settings.MATURITY_INITIAL_CAP),
        "created_at": user.created_at.isoformat() if user.created_at else "",
        "last_login_at": user.last_login_at.isoformat() if user.last_login_at else None,
    }


def _enforce_auth_rate_limit(request: Request, action: str, limit: int = 20) -> None:
    fwd = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    client_ip = fwd or (request.client.host if request.client else "local")
    allowed, _cnt, retry_after = rate_limit_allow(f"auth:{action}:{client_ip}", limit=limit, window_seconds=60)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many {action} attempts. Please wait {retry_after}s and try again.",
            headers={"Retry-After": str(retry_after)},
        )


@router.post("/register")
def register_user(request: Request, payload: UserRegisterRequest, db: Session = Depends(get_db)):
    _enforce_auth_rate_limit(request, "register", limit=15)
    clean_email = payload.email.strip().lower()
    existing = db.scalar(select(User).where(User.email == clean_email))
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="An account with this email address already exists.",
        )

    # First registered user becomes admin if no users exist
    is_first = db.scalar(select(User).limit(1)) is None
    role = UserRole.admin if is_first else UserRole.user

    h, s = hash_password(payload.password)
    user = User(
        email=clean_email,
        name=payload.name.strip(),
        hashed_password=h,
        salt=s,
        role=role,
        is_active=True,
        sender_name=payload.sender_name.strip() if payload.sender_name else payload.name.strip(),
        smtp_username=clean_email,
        smtp_password=payload.smtp_password.strip() if payload.smtp_password else None,
        created_at=datetime.utcnow(),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token(user)
    return {
        "token": token,
        "user": _serialize_user(user),
    }


@router.post("/login")
def login_user(request: Request, payload: UserLoginRequest, db: Session = Depends(get_db)):
    _enforce_auth_rate_limit(request, "login", limit=25)
    clean_email = payload.email.strip().lower()
    user = db.scalar(select(User).where(User.email == clean_email))
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This account has been deactivated. Please contact an administrator.",
        )

    if not verify_password(payload.password, user.hashed_password, user.salt):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )

    user.last_login_at = datetime.utcnow()
    db.commit()
    db.refresh(user)

    token = create_access_token(user)
    return {
        "token": token,
        "user": _serialize_user(user),
    }


@router.get("/me")
def get_my_profile(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    evaluate_user_maturity(db, current_user)
    return _serialize_user(current_user)


@router.get("/maturity")
def get_my_maturity(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return live account maturing quota (20 -> +10/+20 -> 300/day) and hourly 25/hr status."""
    return get_user_maturity_status(db, current_user)


@router.patch("/me")
def update_my_profile(
    payload: UserUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if payload.name is not None:
        current_user.name = payload.name.strip()
    if payload.sender_name is not None:
        current_user.sender_name = payload.sender_name.strip() or None
    if payload.smtp_host is not None:
        current_user.smtp_host = payload.smtp_host.strip() or None
    if payload.smtp_port is not None:
        current_user.smtp_port = payload.smtp_port or None
    if payload.smtp_username is not None:
        current_user.smtp_username = payload.smtp_username.strip() or None
    if payload.smtp_password is not None and payload.smtp_password.strip() != "":
        current_user.smtp_password = payload.smtp_password.strip()
    if payload.smtp_use_tls is not None:
        current_user.smtp_use_tls = payload.smtp_use_tls

    if payload.new_password:
        h, s = hash_password(payload.new_password)
        current_user.hashed_password = h
        current_user.salt = s

    db.commit()
    db.refresh(current_user)
    return _serialize_user(current_user)


@router.get("/email/status")
def email_status(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    creds = resolve_user_sending_creds(db, current_user)
    if current_user.google_refresh_token:
        smtp_ok, imap_ok, error = check_gmail_api_ok(current_user.google_refresh_token)
    else:
        smtp_ok, imap_ok, error = connection_ok(db, creds=creds)
    return {
        "smtp_ok": smtp_ok,
        "imap_ok": imap_ok,
        "error": error,
        "sender_email": creds["sender_email"],
        "sender_name": creds["sender_name"],
        "smtp_host": creds["smtp_host"],
        "smtp_port": creds["smtp_port"],
        "smtp_password_set": bool(creds.get("smtp_password")),
        "google_connected": bool(current_user.google_refresh_token),
    }


@router.post("/email/test")
def email_test(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    creds = resolve_user_sending_creds(db, current_user)
    if current_user.google_refresh_token:
        smtp_ok, imap_ok, error = check_gmail_api_ok(current_user.google_refresh_token)
    else:
        smtp_ok, imap_ok, error = connection_ok(db, creds=creds)
    return {
        "smtp_ok": smtp_ok,
        "imap_ok": imap_ok,
        "error": error,
        "sender_email": creds["sender_email"],
        "sender_name": creds["sender_name"],
        "google_connected": bool(current_user.google_refresh_token),
    }


def _default_frontend_origin() -> str:
    env_front = (os.getenv("FRONTEND_URL") or "").split(",")[0].strip().rstrip("/")
    if env_front:
        return env_front
    base = settings.BASE_URL.rstrip("/")
    if "localhost:8000" in base:
        return "http://localhost:5173"
    return base


def _google_redirect_uri(request: Request, frontend_origin: Optional[str] = None) -> str:
    if frontend_origin and frontend_origin.startswith("https://"):
        return f"{frontend_origin.rstrip('/')}/api/auth/google/callback"
    base = settings.BASE_URL.rstrip("/")
    if not base or "localhost:8000" in base:
        proto = request.headers.get("x-forwarded-proto") or request.url.scheme
        host = request.headers.get("x-forwarded-host") or request.headers.get("host")
        if host:
            base = f"{proto}://{host}"
    return f"{base}/api/auth/google/callback"


@router.get("/google/login")
def google_login(
    request: Request,
    frontend_origin: Optional[str] = None,
):
    origin = (frontend_origin or _default_frontend_origin()).rstrip("/")
    redirect_uri = _google_redirect_uri(request, origin)
    try:
        auth_url = build_google_auth_url(redirect_uri=redirect_uri, state=origin)
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))
    return RedirectResponse(url=auth_url)


@router.get("/google/callback")
def google_callback(
    request: Request,
    code: Optional[str] = None,
    error: Optional[str] = None,
    state: Optional[str] = None,
    db: Session = Depends(get_db),
):
    frontend_origin = (urllib.parse.unquote(state) if state else _default_frontend_origin()).rstrip("/")
    if not frontend_origin.startswith("http"):
        frontend_origin = _default_frontend_origin()
    if error or not code:
        err_msg = urllib.parse.quote(error or "Google sign-in was cancelled.")
        return RedirectResponse(url=f"{frontend_origin}/login?google_error={err_msg}")

    redirect_uri = _google_redirect_uri(request, frontend_origin)
    try:
        info = exchange_google_code(code=code, redirect_uri=redirect_uri)
    except Exception as e:
        logger.error("Google OAuth callback error: %s", e)
        err_msg = urllib.parse.quote(str(e))
        return RedirectResponse(url=f"{frontend_origin}/login?google_error={err_msg}")

    email = info["email"]
    if not email:
        err_msg = urllib.parse.quote("Google account did not return an email address.")
        return RedirectResponse(url=f"{frontend_origin}/login?google_error={err_msg}")

    user = db.scalar(select(User).where(User.email == email))
    if not user:
        allowed_raw = os.getenv("ALLOWED_GOOGLE_EMAILS", "")
        allowed_emails = {e.strip().lower() for e in allowed_raw.split(",") if e.strip()}
        is_first_user = db.scalar(select(User.id).limit(1)) is None
        if not is_first_user and email not in allowed_emails:
            err_msg = urllib.parse.quote(
                f"Access denied: {email} is not authorized. Please ask an administrator to add your email."
            )
            return RedirectResponse(url=f"{frontend_origin}/login?google_error={err_msg}")

        h, s = hash_password(secrets.token_urlsafe(24))
        user = User(
            email=email,
            name=info.get("name") or email.split("@")[0],
            hashed_password=h,
            salt=s,
            role=UserRole.admin if is_first_user else UserRole.user,
            is_active=True,
            sender_name=info.get("name") or email.split("@")[0],
        )
        db.add(user)
        db.flush()

    if not user.is_active:
        err_msg = urllib.parse.quote("This account has been deactivated by an administrator.")
        return RedirectResponse(url=f"{frontend_origin}/login?google_error={err_msg}")

    if info.get("refresh_token"):
        user.google_refresh_token = info["refresh_token"]
    if info.get("access_token"):
        user.google_access_token = info["access_token"]
    user.last_login_at = datetime.utcnow()
    db.commit()
    db.refresh(user)

    token = create_access_token(user)
    return RedirectResponse(url=f"{frontend_origin}/login?google_token={urllib.parse.quote(token)}")


class SendTestRequest(BaseModel):
    to: EmailStr


@router.post("/email/send-test")
def email_send_test(
    body: SendTestRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    creds = resolve_user_sending_creds(db, current_user)
    subject = "Mail Merge Verification - Smoke Test"
    html = (
        "<html><body>"
        "<h2>Mail Merge Smoke Test</h2>"
        "<p>This email confirms that your outgoing mail delivery is configured and functioning correctly.</p>"
        f"<p>Sender: <b>{creds['sender_name']} &lt;{creds['sender_email']}&gt;</b></p>"
        "</body></html>"
    )
    try:
        msg_id, _ = send_email(body.to, subject, html, creds=creds)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"sent": True, "to": body.to, "message_id": msg_id, "sender_email": creds["sender_email"]}
