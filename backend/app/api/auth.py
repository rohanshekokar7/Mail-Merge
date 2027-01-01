from __future__ import annotations

import html as _html
import ipaddress
import logging
import os
import secrets
import urllib.parse
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..cache import rate_limit_allow
from ..config import settings
from ..crypto import encrypt_secret
from ..db import get_db
from ..html_sanitize import sanitize_email_html, strip_header_controls
from ..models import User, UserRole
from ..auth_utils import (
    ALLOWED_EMAIL_POLICY_MSG,
    SESSION_COOKIE_NAME,
    SUPER_ADMIN_EMAIL,
    TOKEN_MAX_AGE_SECONDS,
    is_super_admin_email,
    decode_access_token,
    hash_password,
    is_allowed_portal_email,
    normalize_mail_password,
    verify_password,
    create_access_token,
    get_current_user,
    resolve_user_sending_creds,
    _oauth_state_serializer,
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
    name: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=10, max_length=256)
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
    current_password: Optional[str] = None
    new_password: Optional[str] = Field(default=None, min_length=10, max_length=256)


class GoogleLinkStartRequest(BaseModel):
    frontend_origin: Optional[str] = None
    return_path: str = "/settings"


_OAUTH_NONCE_COOKIE = "mm_oauth_nonce"
_BASE_ALLOWED_SMTP_HOSTS: frozenset[str] = frozenset({
    "smtp.gmail.com",
    "smtp-mail.outlook.com",
    "smtp.office365.com",
    "smtp.mail.yahoo.com",
    "smtp.zoho.com",
    "smtp.zoho.in",
})


def _allowed_smtp_hosts() -> set[str]:
    hosts = set(_BASE_ALLOWED_SMTP_HOSTS)
    if settings.SMTP_HOST:
        hosts.add(settings.SMTP_HOST.strip().lower())
    for h in (settings.ALLOWED_SMTP_HOSTS or "").split(","):
        ch = h.strip().lower()
        if ch:
            hosts.add(ch)
    return hosts


def _validate_smtp_host_and_port(host: Optional[str], port: Optional[int]) -> tuple[Optional[str], Optional[int]]:
    clean_host = host.strip().lower() if host and host.strip() else None
    if clean_host is not None:
        if any(c in clean_host for c in ("\r", "\n", " ", "/", "\\")):
            raise HTTPException(status_code=400, detail="Invalid SMTP hostname.")
        # Block raw IP literals (prevents loopback / RFC1918 / metadata SSRF)
        try:
            ipaddress.ip_address(clean_host)
            raise HTTPException(status_code=400, detail="Direct IP addresses are not permitted for SMTP host.")
        except ValueError:
            pass
        if clean_host not in _allowed_smtp_hosts():
            raise HTTPException(
                status_code=400,
                detail=f"SMTP host '{clean_host}' is not in the permitted allowlist.",
            )
    if port is not None and port not in {465, 587}:
        raise HTTPException(status_code=400, detail="SMTP port must be 465 or 587.")
    return clean_host, port


def _set_session_cookie(response: Response, token: str, request: Optional[Request] = None) -> None:
    is_https = (
        settings.BASE_URL.lower().startswith("https://")
        or (request is not None and (request.headers.get("x-forwarded-proto") or request.url.scheme) == "https")
    )
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=TOKEN_MAX_AGE_SECONDS,
        httponly=True,
        secure=is_https,
        samesite="lax",
        path="/",
    )


def _clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/", samesite="lax", httponly=True)


def _client_ip(request: Request) -> str:
    peer = request.client.host if request.client else "local"
    trusted = {p.strip() for p in (settings.TRUSTED_PROXIES or "").split(",") if p.strip()}
    if peer in trusted or peer in {"127.0.0.1", "::1"}:
        fwd = request.headers.get("x-forwarded-for", "").strip()
        if fwd:
            # Take rightmost untrusted hop when behind reverse proxy
            parts = [p.strip() for p in fwd.split(",") if p.strip()]
            if parts:
                return parts[-1]
    return peer


def _enforce_auth_rate_limit(request: Request, action: str, limit: int = 20) -> None:
    client_ip = _client_ip(request)
    allowed, _cnt, retry_after = rate_limit_allow(f"auth:{action}:{client_ip}", limit=limit, window_seconds=60)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many {action} attempts. Please wait {retry_after}s and try again.",
            headers={"Retry-After": str(retry_after)},
        )


def _enforce_user_rate_limit(user_id: int, action: str, limit: int = 10, window: int = 60) -> None:
    allowed, _cnt, retry_after = rate_limit_allow(f"user:{action}:{user_id}", limit=limit, window_seconds=window)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Rate limit exceeded for {action}. Please wait {retry_after}s.",
            headers={"Retry-After": str(retry_after)},
        )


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


@router.post("/register")
def register_user(request: Request, response: Response, payload: UserRegisterRequest, db: Session = Depends(get_db)):
    _enforce_auth_rate_limit(request, "register", limit=15)
    if not settings.ALLOW_PASSWORD_SELF_REGISTER:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Self-registration is disabled. Please use Sign in with Google or contact an administrator.",
        )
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

    h, s = hash_password(payload.password)
    user = User(
        email=clean_email,
        name=payload.name.strip(),
        hashed_password=h,
        salt=s,
        role=UserRole.user,
        is_active=True,
        email_verified=False,
        sender_name=payload.sender_name.strip() if payload.sender_name else payload.name.strip(),
        smtp_username=clean_email,
        smtp_password=encrypt_secret(normalize_mail_password(payload.smtp_password) or None),
        created_at=datetime.now(timezone.utc).replace(tzinfo=None),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token(user)
    _set_session_cookie(response, token, request)
    return {
        "token": token,
        "user": _serialize_user(user),
    }


@router.post("/login")
def login_user(request: Request, response: Response, payload: UserLoginRequest, db: Session = Depends(get_db)):
    _enforce_auth_rate_limit(request, "login", limit=25)
    clean_email = payload.email.strip().lower()
    acct_allowed, _, acct_retry = rate_limit_allow(f"auth:acct:{clean_email}", limit=12, window_seconds=300)
    if not acct_allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many login attempts for this account. Please wait {acct_retry}s.",
            headers={"Retry-After": str(acct_retry)},
        )
    user = db.scalar(select(User).where(User.email == clean_email))
    if not user or not user.is_active or not verify_password(payload.password, user.hashed_password, user.salt):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )

    user.last_login_at = datetime.now(timezone.utc).replace(tzinfo=None)
    db.commit()
    db.refresh(user)

    token = create_access_token(user)
    _set_session_cookie(response, token, request)
    return {
        "token": token,
        "user": _serialize_user(user),
    }


@router.post("/logout")
def logout_user(response: Response):
    _clear_session_cookie(response)
    return {"ok": True}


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
    response: Response,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if payload.name is not None:
        current_user.name = strip_header_controls(payload.name)
    if payload.sender_name is not None:
        current_user.sender_name = strip_header_controls(payload.sender_name) or None

    old_host = (current_user.smtp_host or "").strip().lower()
    if payload.smtp_host is not None or payload.smtp_port is not None:
        clean_host, clean_port = _validate_smtp_host_and_port(
            payload.smtp_host if payload.smtp_host is not None else current_user.smtp_host,
            payload.smtp_port if payload.smtp_port is not None else current_user.smtp_port,
        )
        if payload.smtp_host is not None:
            current_user.smtp_host = clean_host
            # Clear saved SMTP password whenever host changes so creds cannot be redirected
            if (clean_host or "") != old_host and not (payload.smtp_password and payload.smtp_password.strip()):
                current_user.smtp_password = None
        if payload.smtp_port is not None:
            current_user.smtp_port = clean_port

    if payload.smtp_username is not None:
        current_user.smtp_username = strip_header_controls(payload.smtp_username) or None
    if payload.smtp_password is not None and payload.smtp_password.strip() != "":
        norm_pw = normalize_mail_password(
            payload.smtp_password,
            current_user.smtp_host or "smtp.gmail.com",
        )
        if norm_pw:
            current_user.smtp_password = encrypt_secret(norm_pw)
    if payload.smtp_use_tls is not None:
        if not payload.smtp_use_tls and settings.ENVIRONMENT.lower() == "production":
            raise HTTPException(status_code=400, detail="TLS is required for SMTP connections.")
        current_user.smtp_use_tls = payload.smtp_use_tls

    if payload.new_password:
        if not payload.current_password or not verify_password(
            payload.current_password, current_user.hashed_password, current_user.salt
        ):
            raise HTTPException(status_code=400, detail="Current password is required and must be correct.")
        h, s = hash_password(payload.new_password)
        current_user.hashed_password = h
        current_user.salt = s
        current_user.token_version = int(getattr(current_user, "token_version", 0) or 0) + 1
        db.commit()
        db.refresh(current_user)
        # Re-issue fresh session cookie for current browser while revoking old sessions
        _set_session_cookie(response, create_access_token(current_user), request)
        return _serialize_user(current_user)

    db.commit()
    db.refresh(current_user)
    return _serialize_user(current_user)


@router.get("/email/status")
def email_status(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _enforce_user_rate_limit(current_user.id, "email_status", limit=15, window=60)
    creds = resolve_user_sending_creds(db, current_user)
    if creds.get("google_refresh_token"):
        smtp_ok, imap_ok, error = check_gmail_api_ok(creds["google_refresh_token"])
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
    _enforce_user_rate_limit(current_user.id, "email_test", limit=10, window=60)
    creds = resolve_user_sending_creds(db, current_user)
    if creds.get("google_refresh_token"):
        smtp_ok, imap_ok, error = check_gmail_api_ok(creds["google_refresh_token"])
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


def _allowed_frontend_origins() -> set[str]:
    origins: set[str] = set()
    for raw in (settings.FRONTEND_URL, settings.ALLOWED_ORIGINS, os.getenv("FRONTEND_URL") or "", os.getenv("ALLOWED_ORIGINS") or ""):
        for part in raw.split(","):
            clean = part.strip().rstrip("/")
            if clean.startswith(("http://", "https://")):
                origins.add(clean)
    base = (settings.BASE_URL or "").strip().rstrip("/")
    if base.startswith(("http://", "https://")):
        origins.add(base)
    if settings.ENVIRONMENT.lower() != "production":
        origins.update({"http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:8000"})
    return origins


def _default_frontend_origin() -> str:
    env_front = (settings.FRONTEND_URL or os.getenv("FRONTEND_URL") or "").split(",")[0].strip().rstrip("/")
    if env_front:
        return env_front
    base = settings.BASE_URL.rstrip("/")
    if "localhost:8000" in base:
        return "http://localhost:5173"
    return base


def _validate_frontend_origin(candidate: Optional[str]) -> str:
    default_orig = _default_frontend_origin()
    if not candidate:
        return default_orig
    clean = candidate.strip().rstrip("/")
    if clean in _allowed_frontend_origins():
        return clean
    return default_orig


def _safe_return_path(raw: Optional[str]) -> str:
    if not raw or not raw.startswith("/") or raw.startswith("//") or "\\" in raw or "\r" in raw or "\n" in raw:
        return "/login"
    return raw


def _google_redirect_uri(request: Request, frontend_origin: Optional[str] = None) -> str:
    base = (settings.BASE_URL or "").strip().rstrip("/")
    if base and "localhost:8000" not in base:
        return f"{base}/api/auth/google/callback"
    if frontend_origin and frontend_origin in _allowed_frontend_origins():
        return f"{frontend_origin}/api/auth/google/callback"
    return f"{request.url.scheme}://{request.url.netloc}/api/auth/google/callback"


def _pack_oauth_state(
    frontend_origin: str,
    return_path: str = "/login",
    link_user_id: Optional[int] = None,
    nonce: str = "",
) -> str:
    return _oauth_state_serializer().dumps({
        "o": _validate_frontend_origin(frontend_origin),
        "p": _safe_return_path(return_path),
        "u": link_user_id,
        "n": nonce,
    })


def _unpack_oauth_state(raw_state: Optional[str]) -> tuple[str, str, Optional[int], str]:
    """Strictly verify signed OAuth state; never fall back to unsigned URLs."""
    if not raw_state:
        raise HTTPException(status_code=400, detail="Missing OAuth state parameter.")
    try:
        data = _oauth_state_serializer().loads(raw_state, max_age=1800)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid or expired OAuth state.") from exc
    if not isinstance(data, dict):
        raise HTTPException(status_code=400, detail="Malformed OAuth state payload.")
    orig = _validate_frontend_origin(str(data.get("o") or ""))
    path = _safe_return_path(str(data.get("p") or "/login"))
    uid = data.get("u")
    nonce = str(data.get("n") or "")
    return orig, path, (int(uid) if uid is not None else None), nonce


@router.post("/google/link-start")
def google_link_start(
    request: Request,
    response: Response,
    payload: GoogleLinkStartRequest,
    current_user: User = Depends(get_current_user),
):
    """Authenticated endpoint to initiate Google OAuth linking without putting JWT in URLs."""
    origin = _validate_frontend_origin(payload.frontend_origin)
    safe_return = _safe_return_path(payload.return_path)
    nonce = secrets.token_urlsafe(24)
    redirect_uri = _google_redirect_uri(request, origin)
    packed_state = _pack_oauth_state(
        origin, return_path=safe_return, link_user_id=current_user.id, nonce=nonce
    )
    auth_url = build_google_auth_url(
        redirect_uri=redirect_uri,
        state=packed_state,
        login_hint=current_user.email,
    )
    is_https = origin.startswith("https://") or settings.BASE_URL.lower().startswith("https://")
    response.set_cookie(
        key=_OAUTH_NONCE_COOKIE,
        value=nonce,
        max_age=1800,
        httponly=True,
        secure=is_https,
        samesite="lax",
        path="/api/auth/google",
    )
    return {"auth_url": auth_url}


@router.get("/google/login")
def google_login(
    request: Request,
    frontend_origin: Optional[str] = None,
    return_path: Optional[str] = None,
    email_hint: Optional[str] = None,
    db: Session = Depends(get_db),
):
    origin = _validate_frontend_origin(frontend_origin)
    safe_return = _safe_return_path(return_path)
    sep = "&" if "?" in safe_return else "?"

    if email_hint:
        hint_clean = email_hint.strip().lower()
        hint_exists = db.scalar(select(User.id).where(User.email == hint_clean)) is not None
        if not hint_exists and not is_allowed_portal_email(hint_clean):
            err_msg = urllib.parse.quote(ALLOWED_EMAIL_POLICY_MSG)
            return RedirectResponse(url=f"{origin}{safe_return}{sep}google_error={err_msg}")

    nonce = secrets.token_urlsafe(24)
    redirect_uri = _google_redirect_uri(request, origin)
    packed_state = _pack_oauth_state(
        origin,
        return_path=safe_return,
        link_user_id=None,
        nonce=nonce,
    )
    resolved_hint = email_hint.strip() if email_hint else None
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

    redir = RedirectResponse(url=auth_url)
    is_https = origin.startswith("https://") or settings.BASE_URL.lower().startswith("https://")
    redir.set_cookie(
        key=_OAUTH_NONCE_COOKIE,
        value=nonce,
        max_age=1800,
        httponly=True,
        secure=is_https,
        samesite="lax",
        path="/api/auth/google",
    )
    return redir


@router.get("/google/callback")
def google_callback(
    request: Request,
    code: Optional[str] = None,
    error: Optional[str] = None,
    state: Optional[str] = None,
    mm_oauth_nonce: Optional[str] = Cookie(None, alias=_OAUTH_NONCE_COOKIE),
    db: Session = Depends(get_db),
):
    frontend_origin, return_path, link_user_id, state_nonce = _unpack_oauth_state(state)
    target_base = f"{frontend_origin}{return_path}"
    sep = "&" if "?" in target_base else "?"

    def _err_redir(msg: str) -> RedirectResponse:
        r = RedirectResponse(url=f"{target_base}{sep}google_error={urllib.parse.quote(msg)}")
        r.delete_cookie(key=_OAUTH_NONCE_COOKIE, path="/api/auth/google")
        return r

    if not state_nonce or not mm_oauth_nonce or not secrets.compare_digest(state_nonce, mm_oauth_nonce):
        return _err_redir("OAuth security check failed (CSRF nonce mismatch). Please try signing in again.")

    if error or not code:
        return _err_redir(error or "Google sign-in was cancelled.")

    redirect_uri = _google_redirect_uri(request, frontend_origin)
    try:
        info = exchange_google_code(code=code, redirect_uri=redirect_uri)
    except Exception as e:
        logger.error("Google OAuth callback error: %s", e)
        return _err_redir("Google authentication failed. Please try again.")

    email = info["email"]
    if not email:
        return _err_redir("Google account did not return an email address.")

    link_user = db.get(User, link_user_id) if link_user_id else None
    user = db.scalar(select(User).where(User.email == email))

    # Allow any user already provisioned by an Admin, or official cell emails, or an Admin linking an account
    is_admin_linking = bool(link_user and link_user.is_active and link_user.role == UserRole.admin)
    if not user and not is_admin_linking and not is_allowed_portal_email(email):
        return _err_redir(
            f"Access denied for {email}: Your account has not been provisioned by an administrator."
        )

    # Case 1: Logged-in user clicked "Connect Google" from Settings
    if link_user and link_user.is_active:
        if link_user.email.strip().lower() == email:
            user = link_user
        elif link_user.role == UserRole.admin:
            if not user:
                h, s = hash_password(secrets.token_urlsafe(32))
                user = User(
                    email=email,
                    name=info.get("name") or link_user.name or email.split("@")[0],
                    hashed_password=h,
                    salt=s,
                    role=UserRole.admin if is_super_admin_email(email) else UserRole.user,
                    is_active=True,
                    email_verified=True,
                    sender_name=info.get("name") or link_user.sender_name or email.split("@")[0],
                    smtp_username=email,
                    created_at=datetime.now(timezone.utc).replace(tzinfo=None),
                )
                db.add(user)
                db.flush()
        else:
            return _err_redir(
                f"You are logged in as {link_user.email}, but selected {email} in Google. "
                f"Please reconnect and select {link_user.email} so your sender identity matches."
            )

    # Case 2: Standard Sign in with Google on /login
    if not user:
        h, s = hash_password(secrets.token_urlsafe(32))
        user = User(
            email=email,
            name=info.get("name") or email.split("@")[0],
            hashed_password=h,
            salt=s,
            role=UserRole.admin if email == SUPER_ADMIN_EMAIL else UserRole.user,
            is_active=True,
            email_verified=True,
            sender_name=info.get("name") or email.split("@")[0],
            smtp_username=email,
            created_at=datetime.now(timezone.utc).replace(tzinfo=None),
        )
        db.add(user)
        db.flush()
    elif not getattr(user, "email_verified", True):
        # Defeat pre-account takeover: reset password & revoke prior sessions when Google verifies ownership
        h, s = hash_password(secrets.token_urlsafe(32))
        user.hashed_password = h
        user.salt = s
        user.token_version = int(getattr(user, "token_version", 0) or 0) + 1
        user.email_verified = True

    if not user.is_active:
        return _err_redir("This account has been deactivated by an administrator.")

    if info.get("refresh_token"):
        user.google_refresh_token = encrypt_secret(info["refresh_token"])
    if info.get("access_token"):
        user.google_access_token = None  # Do not persist short-lived access tokens at rest
    user.last_login_at = datetime.now(timezone.utc).replace(tzinfo=None)
    db.commit()
    db.refresh(user)

    token = create_access_token(user)
    dest = (
        f"{frontend_origin}/settings?google_connected=1"
        if return_path == "/settings"
        else f"{frontend_origin}/login?google_ok=1"
    )
    redir = RedirectResponse(url=dest)
    redir.delete_cookie(key=_OAUTH_NONCE_COOKIE, path="/api/auth/google")
    _set_session_cookie(redir, token, request)
    return redir


class SendTestRequest(BaseModel):
    to: EmailStr
    signature_html: Optional[str] = None


@router.post("/email/send-test")
def email_send_test(
    body: SendTestRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _enforce_user_rate_limit(current_user.id, "email_send_test", limit=5, window=60)
    creds = resolve_user_sending_creds(db, current_user)
    subject = "Mail Merge Verification - Smoke Test"
    sig_block = ""
    if body.signature_html and body.signature_html.strip():
        clean_sig = sanitize_email_html(body.signature_html.strip())
        sig_block = (
            '<div data-signature="true" style="margin-top:18px;padding-top:12px;'
            'border-top:1px solid #e2e8f0;">'
            f"{clean_sig}"
            "</div>"
        )
    safe_sender_name = _html.escape(str(creds["sender_name"]))
    safe_sender_email = _html.escape(str(creds["sender_email"]))
    html = (
        "<html><body style=\"font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; "
        "font-size: 14.5px; line-height: 1.65; color: #1e293b;\">"
        "<h2 style=\"margin:0 0 10px;font-size:18px;color:#0f172a;\">Mail Merge Smoke Test</h2>"
        "<p>This email confirms that your outgoing mail delivery is configured and functioning correctly.</p>"
        f"<p>Sender: <b>{safe_sender_name} &lt;{safe_sender_email}&gt;</b></p>"
        f"{sig_block}"
        "</body></html>"
    )
    try:
        msg_id, _ = send_email(str(body.to), subject, html, creds=creds)
    except Exception as exc:
        logger.warning("Test email failed for user %s: %s", current_user.id, exc)
        raise HTTPException(status_code=400, detail="Failed to send test email. Check your mail account settings.") from exc
    return {"sent": True, "to": str(body.to), "message_id": msg_id, "sender_email": creds["sender_email"]}
