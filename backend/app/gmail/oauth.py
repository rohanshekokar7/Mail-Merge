from __future__ import annotations

import base64
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Optional

from ..config import settings

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo"
GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
GMAIL_PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile"

GOOGLE_SCOPES = " ".join([
    "openid",
    "email",
    "profile",
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/spreadsheets",
])

_TOKEN_CACHE: dict[str, tuple[str, float]] = {}
_TOKEN_CACHE_LOCK = threading.Lock()


def get_google_client_creds() -> tuple[str, str]:
    client_id = (settings.GOOGLE_CLIENT_ID or os.getenv("GOOGLE_CLIENT_ID") or "").strip()
    client_secret = (settings.GOOGLE_CLIENT_SECRET or os.getenv("GOOGLE_CLIENT_SECRET") or "").strip()
    return client_id, client_secret


def is_google_oauth_configured() -> bool:
    client_id, client_secret = get_google_client_creds()
    return bool(client_id and client_secret)


def build_google_auth_url(
    redirect_uri: str,
    state: str = "",
    login_hint: Optional[str] = None,
) -> str:
    client_id, _ = get_google_client_creds()
    if not client_id:
        raise RuntimeError("GOOGLE_CLIENT_ID is not configured on the server.")
    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": GOOGLE_SCOPES,
        "access_type": "offline",
        "prompt": "consent",
        "include_granted_scopes": "true",
    }
    if state:
        params["state"] = state
    if login_hint and "@" in login_hint:
        dom = login_hint.split("@", 1)[1].strip().lower()
        if dom not in {"mailmerge.com", "mailmerge.local", "localhost"}:
            params["login_hint"] = login_hint.strip()
    return f"{GOOGLE_AUTH_URL}?{urllib.parse.urlencode(params)}"


def _post_form(url: str, data: dict[str, str]) -> dict:
    encoded = urllib.parse.urlencode(data).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=encoded,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="ignore")
        low = body.lower()
        if "unauthorized_client" in low:
            raise RuntimeError(
                "Google OAuth error (401 unauthorized_client): Stored refresh token does not match "
                "the server's GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET. Reconnect your Google account "
                "in Settings -> Email account (and verify GOOGLE_CLIENT_ID/SECRET on the server)."
            ) from e
        if "invalid_grant" in low:
            raise RuntimeError(
                "Google OAuth error (invalid_grant): Refresh token expired or revoked. "
                "Reconnect your Google account in Settings -> Email account."
            ) from e
        raise RuntimeError(f"Google OAuth error ({e.code}): {body}") from e


def exchange_google_code(code: str, redirect_uri: str) -> dict:
    client_id, client_secret = get_google_client_creds()
    if not client_id or not client_secret:
        raise RuntimeError("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not configured.")

    token_data = _post_form(
        GOOGLE_TOKEN_URL,
        {
            "code": code,
            "client_id": client_id,
            "client_secret": client_secret,
            "redirect_uri": redirect_uri,
            "grant_type": "authorization_code",
        },
    )
    access_token = token_data.get("access_token")
    if not access_token:
        raise RuntimeError("Google did not return an access_token.")

    req = urllib.request.Request(
        GOOGLE_USERINFO_URL,
        headers={"Authorization": f"Bearer {access_token}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            userinfo = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"Failed to fetch Google profile ({e.code}): {body}") from e

    if userinfo.get("verified_email") is not True:
        raise RuntimeError("Google account email is not verified.")

    return {
        "access_token": access_token,
        "refresh_token": token_data.get("refresh_token"),
        "email": (userinfo.get("email") or "").strip().lower(),
        "name": (userinfo.get("name") or "").strip(),
    }


def refresh_access_token(refresh_token: str) -> str:
    import hashlib

    cache_key = hashlib.sha256(refresh_token.encode("utf-8")).hexdigest()
    now_mono = time.monotonic()
    with _TOKEN_CACHE_LOCK:
        cached = _TOKEN_CACHE.get(cache_key)
        if cached and cached[1] > now_mono:
            return cached[0]

    client_id, client_secret = get_google_client_creds()
    if not client_id or not client_secret:
        raise RuntimeError("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not configured.")
    token_data = _post_form(
        GOOGLE_TOKEN_URL,
        {
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        },
    )
    access_token = token_data.get("access_token")
    if not access_token:
        raise RuntimeError("Failed to refresh Google access token.")
    expires_in = int(token_data.get("expires_in") or 3600)
    with _TOKEN_CACHE_LOCK:
        if len(_TOKEN_CACHE) > 256:
            _TOKEN_CACHE.clear()
        _TOKEN_CACHE[cache_key] = (access_token, time.monotonic() + max(60, expires_in - 120))
    return access_token


def send_via_gmail_api(
    refresh_token: str,
    raw_mime_bytes: bytes,
    thread_id: Optional[str] = None,
) -> tuple[str, str]:
    access_token = refresh_access_token(refresh_token)
    raw_b64 = base64.urlsafe_b64encode(raw_mime_bytes).decode("ascii")
    body_obj: dict[str, str] = {"raw": raw_b64}
    if thread_id and not thread_id.startswith("<"):
        body_obj["threadId"] = thread_id
    payload = json.dumps(body_obj).encode("utf-8")
    req = urllib.request.Request(
        GMAIL_SEND_URL,
        data=payload,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            res = json.loads(resp.read().decode("utf-8"))
            msg_id = res.get("id", "")
            thread_id = res.get("threadId", msg_id)
            return msg_id, thread_id
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"Gmail API send error ({e.code}): {body}") from e


def check_gmail_api_ok(refresh_token: str) -> tuple[bool, bool, Optional[str]]:
    try:
        access_token = refresh_access_token(refresh_token)
        req = urllib.request.Request(
            GMAIL_PROFILE_URL,
            headers={"Authorization": f"Bearer {access_token}"},
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            if resp.status == 200:
                return True, True, None
        return False, False, "Unexpected Gmail API response"
    except Exception as e:
        return False, False, f"Gmail API: {e}"


def list_gmail_messages(
    access_token: str,
    query: str = "newer_than:14d -in:drafts",
    max_results: int = 100,
) -> list[dict]:
    params = urllib.parse.urlencode({"q": query, "maxResults": max_results})
    url = f"https://gmail.googleapis.com/gmail/v1/users/me/messages?{params}"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {access_token}"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            res = json.loads(resp.read().decode("utf-8"))
            return res.get("messages") or []
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"Gmail API list messages error ({e.code}): {body}") from e


def get_gmail_message(access_token: str, msg_id: str) -> dict:
    url = f"https://gmail.googleapis.com/gmail/v1/users/me/messages/{urllib.parse.quote(msg_id)}?format=full"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {access_token}"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"Gmail API get message error ({e.code}): {body}") from e
