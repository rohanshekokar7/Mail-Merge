from __future__ import annotations

from itsdangerous import URLSafeTimedSerializer, BadSignature

from ..config import settings
from ..html_sanitize import is_safe_http_url


def _serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.TRACKING_SECRET, salt="click")


def sign_url(url: str) -> str:
    if not is_safe_http_url(url, allow_mailto=False):
        raise ValueError("Refusing to sign non-http(s) URL")
    return _serializer().dumps(url)


def unsign_url(signed: str, max_age: int = 60 * 60 * 24 * 365) -> str:
    try:
        url = _serializer().loads(signed, max_age=max_age)
    except BadSignature as e:
        raise ValueError("Invalid signature") from e
    if not is_safe_http_url(url, allow_mailto=False):
        raise ValueError("Unsafe redirect URL")
    return url
