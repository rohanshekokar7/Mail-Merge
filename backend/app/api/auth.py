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
    ALLOWED_EMAIL_POLICY_MSG,
    SUPER_ADMIN_EMAIL,
    is_super_admin_email,
    decode_access_token,
    hash_password,
    is_allowed_portal_email,
    normalize_mail_password,
    verify_password,
    create_access_token,
    get_current_user,
    resolve_user_sending_creds,
    _SERIALIZER,
)
from ..gmail.auth import connection_ok
from ..gmail.oauth import (
    build_google_auth_url,
    check_gmail_api_ok,
    exchange_google_code,
    is_google_oauth_configured,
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
    normal_lim = int(user.daily_limit or settings.MATURITY_INITIAL_CAP)
    custom_lim = (
        int(user.custom_daily_limit)
        if (user.custom_daily_limit is not None and int(user.custom_daily_limit) >= 1)
        else None
    )
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "role": user.role.value if hasattr(user.role, "value") else str(user.role),
        "designation": getattr(user, "designation", "associate_manager") or "associate_manager",
        "portfolio": getattr(user, "portfolio", None),
        "is_active": user.is_active,
        "sender_name": user.sender_name or user.name,
        "smtp_host": user.smtp_host,
        "smtp_port": user.smtp_port,
        "smtp_username": user.smtp_username or user.email,
        "smtp_password_set": bool(user.smtp_password),
        "google_connected": bool(user.google_refresh_token),
        "daily_limit": custom_lim if custom_lim is not None else normal_lim,
        "normal_daily_limit": normal_lim,
        "custom_daily_limit": custom_lim,
        "is_custom_limit": custom_lim is not None,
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
    if not is_allowed_portal_email(clean_email):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ALLOWED_EMAIL_POLICY_MSG,
        )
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
        smtp_password=normalize_mail_password(payload.smtp_password) or None,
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
    if not user and not is_allowed_portal_email(clean_email):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ALLOWED_EMAIL_POLICY_MSG,
        )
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
        norm_pw = normalize_mail_password(
            payload.smtp_password,
            payload.smtp_host or current_user.smtp_host or "smtp.gmail.com",
        )
        if norm_pw:
            current_user.smtp_password = norm_pw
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
        "google_oauth_configured": is_google_oauth_configured(),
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
        "google_oauth_configured": is_google_oauth_configured(),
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


def _pack_oauth_state(
    frontend_origin: str,
    return_path: str = "/login",
    link_user_id: Optional[int] = None,
) -> str:
    return _SERIALIZER.dumps({
        "o": frontend_origin,
        "p": return_path if return_path.startswith("/") else "/login",
        "u": link_user_id,
    })


def _unpack_oauth_state(raw_state: Optional[str]) -> tuple[str, str, Optional[int]]:
    default_origin = _default_frontend_origin()
    if not raw_state:
        return default_origin, "/login", None
    try:
        data = _SERIALIZER.loads(raw_state, max_age=1800)
        if isinstance(data, dict):
            orig = str(data.get("o") or default_origin).rstrip("/")
            if not orig.startswith("http"):
                orig = default_origin
            path = str(data.get("p") or "/login")
            if not path.startswith("/"):
                path = "/login"
            uid = data.get("u")
            return orig, path, int(uid) if uid is not None else None
    except Exception:
        pass
    unquoted = urllib.parse.unquote(raw_state).rstrip("/")
    if unquoted.startswith("http"):
        return unquoted, "/login", None
    return default_origin, "/login", None


@router.get("/google/login")
def google_login(
    request: Request,
    frontend_origin: Optional[str] = None,
    return_path: Optional[str] = None,
    auth_token: Optional[str] = None,
    email_hint: Optional[str] = None,
    db: Session = Depends(get_db),
):
    origin = (frontend_origin or _default_frontend_origin()).rstrip("/")
    safe_return = return_path if (return_path and return_path.startswith("/")) else "/login"
    sep = "&" if "?" in safe_return else "?"

    if email_hint:
        hint_clean = email_hint.strip().lower()
        hint_exists = db.scalar(select(User.id).where(User.email == hint_clean)) is not None
        if not hint_exists and not is_allowed_portal_email(hint_clean):
            err_msg = urllib.parse.quote(ALLOWED_EMAIL_POLICY_MSG)
            return RedirectResponse(url=f"{origin}{safe_return}{sep}google_error={err_msg}")

    link_user: Optional[User] = None
    if auth_token:
        try:
            tok_data = decode_access_token(auth_token.strip())
            uid = tok_data.get("sub")
            if uid:
                u_obj = db.get(User, int(uid))
                if u_obj and u_obj.is_active:
                    link_user = u_obj
        except Exception:
            link_user = None

    redirect_uri = _google_redirect_uri(request, origin)
    packed_state = _pack_oauth_state(
        origin,
        return_path=safe_return,
        link_user_id=link_user.id if link_user else None,
    )
    resolved_hint = (link_user.email if link_user else None) or (email_hint.strip() if email_hint else None)
    try:
        auth_url = build_google_auth_url(
            redirect_uri=redirect_uri,
            state=packed_state,
            login_hint=resolved_hint,
        )
    except RuntimeError as e:
        err_msg = urllib.parse.quote(
            f"{e} Ask your server administrator to set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in backend/.env."
        )
        return RedirectResponse(url=f"{origin}{safe_return}{sep}google_error={err_msg}")
    return RedirectResponse(url=auth_url)


@router.get("/google/callback")
def google_callback(
    request: Request,
    code: Optional[str] = None,
    error: Optional[str] = None,
    state: Optional[str] = None,
    db: Session = Depends(get_db),
):
    frontend_origin, return_path, link_user_id = _unpack_oauth_state(state)
    target_base = f"{frontend_origin}{return_path}"
    sep = "&" if "?" in target_base else "?"

    if error or not code:
        err_msg = urllib.parse.quote(error or "Google sign-in was cancelled.")
        return RedirectResponse(url=f"{target_base}{sep}google_error={err_msg}")

    redirect_uri = _google_redirect_uri(request, frontend_origin)
    try:
        info = exchange_google_code(code=code, redirect_uri=redirect_uri)
    except Exception as e:
        logger.error("Google OAuth callback error: %s", e)
        err_msg = urllib.parse.quote(str(e))
        return RedirectResponse(url=f"{target_base}{sep}google_error={err_msg}")

    email = info["email"]
    if not email:
        err_msg = urllib.parse.quote("Google account did not return an email address.")
        return RedirectResponse(url=f"{target_base}{sep}google_error={err_msg}")

    link_user = db.get(User, link_user_id) if link_user_id else None
    user = db.scalar(select(User).where(User.email == email))

    # Allow any user already provisioned by an Admin, or official cell emails, or an Admin linking an account
    is_admin_linking = bool(link_user and link_user.is_active and link_user.role == UserRole.admin)
    if not user and not is_admin_linking and not is_allowed_portal_email(email):
        err_msg = urllib.parse.quote(
            f"Access denied for {email}: Your account has not been provisioned by an administrator."
        )
        return RedirectResponse(url=f"{target_base}{sep}google_error={err_msg}")

    # Case 1: Logged-in user clicked "Connect Google" from Settings
    if link_user and link_user.is_active:
        if link_user.email.strip().lower() == email:
            user = link_user
        elif link_user.role == UserRole.admin:
            if not user:
                h, s = hash_password(secrets.token_urlsafe(24))
                user = User(
                    email=email,
                    name=info.get("name") or link_user.name or email.split("@")[0],
                    hashed_password=h,
                    salt=s,
                    role=UserRole.admin if is_super_admin_email(email) else UserRole.user,
                    is_active=True,
                    sender_name=info.get("name") or link_user.sender_name or email.split("@")[0],
                    smtp_username=email,
                    created_at=datetime.utcnow(),
                )
                db.add(user)
                db.flush()
        else:
            err_msg = urllib.parse.quote(
                f"You are logged in as {link_user.email}, but selected {email} in Google. "
                f"Please reconnect and select {link_user.email} so your sender identity matches."
            )
            return RedirectResponse(url=f"{target_base}{sep}google_error={err_msg}")

    # Case 2: Standard Sign in with Google on /login (allowed only for @ecell-iitkgp.co.in & anantbhaidav@gmail.com)
    if not user:
        h, s = hash_password(secrets.token_urlsafe(24))
        user = User(
            email=email,
            name=info.get("name") or email.split("@")[0],
            hashed_password=h,
            salt=s,
            role=UserRole.admin if email == SUPER_ADMIN_EMAIL else UserRole.user,
            is_active=True,
            sender_name=info.get("name") or email.split("@")[0],
            smtp_username=email,
            created_at=datetime.utcnow(),
        )
        db.add(user)
        db.flush()

    if is_super_admin_email(email) and user.role != UserRole.admin:
        user.role = UserRole.admin

    if not user.is_active:
        err_msg = urllib.parse.quote("This account has been deactivated by an administrator.")
        return RedirectResponse(url=f"{target_base}{sep}google_error={err_msg}")

    if info.get("refresh_token"):
        user.google_refresh_token = info["refresh_token"]
    if info.get("access_token"):
        user.google_access_token = info["access_token"]
    user.last_login_at = datetime.utcnow()
    db.commit()
    db.refresh(user)

    token = create_access_token(user)
    if return_path == "/settings":
        return RedirectResponse(
            url=f"{frontend_origin}/settings?google_connected=1&google_token={urllib.parse.quote(token)}"
        )
    return RedirectResponse(url=f"{frontend_origin}/login?google_token={urllib.parse.quote(token)}")


class SendTestRequest(BaseModel):
    to: EmailStr
    signature_html: Optional[str] = None


@router.post("/email/send-test")
def email_send_test(
    body: SendTestRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    creds = resolve_user_sending_creds(db, current_user)
    subject = "Mail Merge Verification - Smoke Test"
    sig_block = ""
    if body.signature_html and body.signature_html.strip():
        sig_block = (
            '<div data-signature="true" style="margin-top:18px;padding-top:12px;'
            'border-top:1px solid #e2e8f0;">'
            f"{body.signature_html.strip()}"
            "</div>"
        )
    html = (
        "<html><body style=\"font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; "
        "font-size: 14.5px; line-height: 1.65; color: #1e293b;\">"
        "<h2 style=\"margin:0 0 10px;font-size:18px;color:#0f172a;\">Mail Merge Smoke Test</h2>"
        "<p>This email confirms that your outgoing mail delivery is configured and functioning correctly.</p>"
        f"<p>Sender: <b>{creds['sender_name']} &lt;{creds['sender_email']}&gt;</b></p>"
        f"{sig_block}"
        "</body></html>"
    )
    try:
        msg_id, _ = send_email(body.to, subject, html, creds=creds)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"sent": True, "to": body.to, "message_id": msg_id, "sender_email": creds["sender_email"]}
