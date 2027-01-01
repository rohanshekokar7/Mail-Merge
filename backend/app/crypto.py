"""Authenticated encryption-at-rest helper for stored SMTP passwords & OAuth tokens.

Uses Fernet (AES-128-CBC + HMAC-SHA256) when ``CREDENTIALS_ENCRYPTION_KEY`` is set.
Encrypted values are prefixed with ``enc:v1:`` so legacy plaintext rows continue to
read cleanly and can be re-encrypted lazily on write or via a migration script.
"""
from __future__ import annotations

import logging
from typing import Optional

from .config import settings

logger = logging.getLogger(__name__)

_ENC_PREFIX = "enc:v1:"


def _get_fernet():
    key = (settings.CREDENTIALS_ENCRYPTION_KEY or "").strip()
    if not key:
        return None
    from cryptography.fernet import Fernet

    return Fernet(key.encode("utf-8"))


def encrypt_secret(value: Optional[str]) -> Optional[str]:
    """Encrypt a secret string when an encryption key is configured."""
    if not value:
        return value
    if value.startswith(_ENC_PREFIX):
        return value
    f = _get_fernet()
    if f is None:
        return value
    token = f.encrypt(value.encode("utf-8")).decode("ascii")
    return f"{_ENC_PREFIX}{token}"


def decrypt_secret(value: Optional[str]) -> Optional[str]:
    """Decrypt an ``enc:v1:`` secret, or return legacy plaintext unchanged."""
    if not value or not value.startswith(_ENC_PREFIX):
        return value
    f = _get_fernet()
    if f is None:
        logger.error("Encrypted secret encountered but CREDENTIALS_ENCRYPTION_KEY is not set.")
        return None
    try:
        raw_tok = value[len(_ENC_PREFIX):].encode("ascii")
        return f.decrypt(raw_tok).decode("utf-8")
    except Exception:
        logger.error("Failed to decrypt stored credential (wrong key or corrupted ciphertext).")
        return None
