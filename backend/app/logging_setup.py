from __future__ import annotations

import json
import logging
import os
import re
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any


_CONFIGURED = False

SENSITIVE_KEY_TOKENS: tuple[str, ...] = (
    "password",
    "passwd",
    "pwd",
    "secret",
    "token",
    "authorization",
    "cookie",
    "api_key",
    "apikey",
    "credential",
    "salt",
    "hash",
    "content_b64",
    "private_key",
)

# Regex patterns to scrub sensitive fields even inside pre-formatted strings or URLs
_JSON_SENSITIVE_KV_RE = re.compile(
    r'("(?P<key>[^"]*(?:password|passwd|pwd|secret|token|authorization|cookie|api_key|apikey|credential|salt|hash|content_b64|private_key)[^"]*)"\s*:\s*)("(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|null|true|false|-?\d+(?:\.\d+)?)',
    re.IGNORECASE,
)
_PYDICT_SENSITIVE_KV_RE = re.compile(
    r"('(?P<key>[^']*(?:password|passwd|pwd|secret|token|authorization|cookie|api_key|apikey|credential|salt|hash|content_b64|private_key)[^']*)'\s*:\s*)('(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|None|True|False|-?\d+(?:\.\d+)?)",
    re.IGNORECASE,
)
_QUERY_SENSITIVE_RE = re.compile(
    r"([?&][^=&\s\"']*(?:password|passwd|pwd|secret|token|code|api_key|apikey)[^=&\s\"']*=)([^&\s\"']+)",
    re.IGNORECASE,
)
_AUTH_HEADER_RE = re.compile(
    r"(\b(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]+",
    re.IGNORECASE,
)
_REDIS_URL_PW_RE = re.compile(r"(rediss?://[^:/@\s]*:)([^@\s]+)(@)", re.IGNORECASE)


def is_sensitive_key(key: Any) -> bool:
    k = str(key or "").strip().lower()
    if not k:
        return False
    if k == "code":
        return True
    return any(tok in k for tok in SENSITIVE_KEY_TOKENS)


def sanitize_payload_for_log(obj: Any, max_str_len: int = 400, _depth: int = 0) -> Any:
    """Recursively redact passwords, tokens, OAuth codes, and secrets with depth cap."""
    if _depth > 8:
        return "[TRUNCATED]"
    if isinstance(obj, dict):
        sanitized: dict[str, Any] = {}
        for k, v in obj.items():
            if is_sensitive_key(k):
                sanitized[str(k)] = "[REDACTED]"
            else:
                sanitized[str(k)] = sanitize_payload_for_log(v, max_str_len=max_str_len, _depth=_depth + 1)
        return sanitized
    if isinstance(obj, list):
        return [sanitize_payload_for_log(item, max_str_len=max_str_len, _depth=_depth + 1) for item in obj[:25]]
    if isinstance(obj, tuple):
        return tuple(sanitize_payload_for_log(item, max_str_len=max_str_len, _depth=_depth + 1) for item in obj[:25])
    if isinstance(obj, str):
        scrubbed = redact_log_text(obj)
        if len(scrubbed) > max_str_len:
            return f"{scrubbed[:max_str_len]}...<{len(scrubbed)} chars>"
        return scrubbed
    return obj


def redact_log_text(text: str) -> str:
    """Scrub sensitive JSON values, dict literals, query params, Redis URIs, and auth headers."""
    if not text:
        return text
    out = _JSON_SENSITIVE_KV_RE.sub(r'\1"[REDACTED]"', text)
    out = _PYDICT_SENSITIVE_KV_RE.sub(r"\1'[REDACTED]'", out)
    out = _QUERY_SENSITIVE_RE.sub(r"\1[REDACTED]", out)
    out = _AUTH_HEADER_RE.sub(r"\1[REDACTED]", out)
    out = _REDIS_URL_PW_RE.sub(r"\1[REDACTED]\3", out)
    return out


def format_request_body_for_log(raw_bytes: bytes, path: str = "") -> str:
    """Safely summarize an HTTP request body for logging with guaranteed secret redaction."""
    if not raw_bytes:
        return "-"
    try:
        decoded = raw_bytes.decode("utf-8", errors="replace").strip()
    except Exception:
        return f"<{len(raw_bytes)} bytes>"
    if not decoded:
        return "-"

    try:
        parsed = json.loads(decoded)
        safe_obj = sanitize_payload_for_log(parsed)
        serialized = json.dumps(safe_obj, ensure_ascii=False)
        return serialized[:1500]
    except Exception:
        # Non-JSON or malformed payload: never log raw auth bodies; redact patterns everywhere else
        if "/auth/" in path or "/admin/users" in path or "/settings" in path:
            return "[REDACTED_NON_JSON_BODY]"
        return redact_log_text(decoded[:1200])


class SensitiveDataLogFilter(logging.Filter):
    """Root log filter ensuring no password, token, or secret ever reaches disk or stdout."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            rendered = record.getMessage()
            scrubbed = redact_log_text(rendered)
            if scrubbed != rendered:
                record.msg = scrubbed
                record.args = ()
        except Exception:
            pass
        return True


def _scrub_existing_log_files(base_log_path: Path) -> None:
    """Redact any historical sensitive fields that may exist in previously written log files."""
    candidates = [base_log_path, *(base_log_path.parent.glob(f"{base_log_path.name}.*"))]
    for p in candidates:
        if not p.exists() or not p.is_file():
            continue
        try:
            original = p.read_text(encoding="utf-8", errors="replace")
            scrubbed = redact_log_text(original)
            if scrubbed != original:
                p.write_text(scrubbed, encoding="utf-8")
        except Exception:
            pass


def configure_logging() -> Path:
    """Configure root logger with automatic password/secret redaction. Idempotent."""
    global _CONFIGURED
    log_path = Path("data") / "app.log"
    if _CONFIGURED:
        return log_path

    os.makedirs("data", exist_ok=True)
    _scrub_existing_log_files(log_path)

    fmt = logging.Formatter(
        "%(asctime)s %(levelname)-5s [%(name)s] %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    redaction_filter = SensitiveDataLogFilter()

    file_handler = RotatingFileHandler(
        log_path, maxBytes=5 * 1024 * 1024, backupCount=3, encoding="utf-8"
    )
    file_handler.setFormatter(fmt)
    file_handler.setLevel(logging.DEBUG)
    file_handler.addFilter(redaction_filter)

    stream_handler = logging.StreamHandler()
    stream_handler.setFormatter(fmt)
    stream_handler.setLevel(logging.INFO)
    stream_handler.addFilter(redaction_filter)

    root = logging.getLogger()
    root.setLevel(logging.DEBUG)
    root.handlers = [file_handler, stream_handler]

    # Bring uvicorn loggers into the same redacted handlers
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access", "apscheduler"):
        lg = logging.getLogger(name)
        lg.handlers = []
        lg.propagate = True
        lg.setLevel(logging.DEBUG if name != "uvicorn.access" else logging.INFO)

    _CONFIGURED = True
    logging.getLogger(__name__).info("Logging initialised (secret redaction active). File: %s", log_path.resolve())
    return log_path
