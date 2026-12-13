"""RFC 8058 One-Click HTTPS Unsubscribe token signing & URL generation."""
from __future__ import annotations

from typing import Any, Optional

from itsdangerous import BadSignature, URLSafeSerializer

from ..config import settings

_UNSUB_SERIALIZER = URLSafeSerializer(
    settings.TRACKING_SECRET, salt="rfc8058-one-click-unsubscribe"
)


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
    return _UNSUB_SERIALIZER.dumps(payload)


def unsign_unsubscribe_token(token: str) -> dict[str, Any]:
    try:
        data = _UNSUB_SERIALIZER.loads(token)
        if not isinstance(data, dict):
            raise ValueError("Invalid unsubscribe payload")
        return data
    except BadSignature as exc:
        raise ValueError("Invalid unsubscribe token signature") from exc


def build_unsubscribe_url(
    base_url: str,
    contact_id: Optional[int] = None,
    send_id: Optional[int] = None,
    email: Optional[str] = None,
) -> str:
    tok = sign_unsubscribe_token(contact_id=contact_id, send_id=send_id, email=email)
    clean_base = (base_url or settings.BASE_URL or "http://localhost:8000").strip().rstrip("/")
    return f"{clean_base}/t/u/{tok}"
