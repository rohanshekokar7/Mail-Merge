"""RFC 8058 One-Click HTTPS Unsubscribe token signing & URL generation."""
from __future__ import annotations

from typing import Any, Optional

from itsdangerous import BadSignature, SignatureExpired, URLSafeSerializer, URLSafeTimedSerializer

from ..config import settings

_UNSUB_SALT = "rfc8058-one-click-unsubscribe"
_UNSUB_MAX_AGE_SECONDS = 60 * 60 * 24 * 365  # 1 year


def _timed_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.unsubscribe_secret, salt=_UNSUB_SALT)


def _legacy_serializer() -> URLSafeSerializer:
    # Allows verifying previously-sent emails signed with TRACKING_SECRET directly
    return URLSafeSerializer(settings.TRACKING_SECRET, salt=_UNSUB_SALT)


def sign_unsubscribe_token(
    contact_id: Optional[int] = None,
    send_id: Optional[int] = None,
    email: Optional[str] = None,
) -> str:
    payload: dict[str, Any] = {}
    if contact_id is not None:
        payload["cid"] = int(contact_id)
    if send_id is not None:
        payload["sid"] = int(send_id)
    if email:
        payload["e"] = email.strip().lower()
    if not payload:
        raise ValueError("Unsubscribe token payload cannot be empty")
    return _timed_serializer().dumps(payload)


def unsign_unsubscribe_token(token: str) -> dict[str, Any]:
    data: Any = None
    try:
        data = _timed_serializer().loads(token, max_age=_UNSUB_MAX_AGE_SECONDS)
    except SignatureExpired as exc:
        raise ValueError("Unsubscribe link has expired") from exc
    except BadSignature:
        try:
            data = _legacy_serializer().loads(token)
        except BadSignature as exc:
            raise ValueError("Invalid unsubscribe token signature") from exc
    if not isinstance(data, dict) or not data:
        raise ValueError("Invalid unsubscribe payload")
    return data


def build_unsubscribe_url(
    base_url: str,
    contact_id: Optional[int] = None,
    send_id: Optional[int] = None,
    email: Optional[str] = None,
) -> str:
    tok = sign_unsubscribe_token(contact_id=contact_id, send_id=send_id, email=email)
    clean_base = (base_url or settings.BASE_URL or "http://localhost:8000").strip().rstrip("/")
    return f"{clean_base}/t/u/{tok}"
