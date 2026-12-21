from __future__ import annotations

import re
import secrets
from pathlib import Path
from typing import Optional, Tuple

from bs4 import BeautifulSoup
from jinja2 import Environment
from sqlalchemy.orm import Session

from ..config import settings
from ..models import Template, Contact, ScheduledSend, TrackingToken, TokenKind
from ..settings_store import resolve_base_url
from ..tracking.unsubscribe import build_unsubscribe_url
from .spintax import (
    build_file_jinja_env,
    build_string_jinja_env,
    enrich_render_context,
    ensure_uniform_email_html,
    normalize_template_placeholders,
    resolve_spintax,
    sanitize_merge_variable_html,
)


TEMPLATES_DIR = Path(__file__).resolve().parent.parent.parent / "templates"

_URL_RE = re.compile(r"https?://[^\s<>\"')]+")


def _file_env() -> Environment:
    return build_file_jinja_env(str(TEMPLATES_DIR))


def _string_env(autoescape: bool) -> Environment:
    return build_string_jinja_env(autoescape=autoescape)


def _context(
    contact: Contact,
    base_url: Optional[str] = None,
    send_id: Optional[int] = None,
) -> dict:
    resolved_base = (base_url or settings.BASE_URL).rstrip("/")
    ctx = {
        "name": contact.name or "",
        "email": contact.email,
        "unsubscribe_keyword": settings.UNSUBSCRIBE_KEYWORD,
        "unsubscribe_url": build_unsubscribe_url(
            resolved_base,
            contact_id=contact.id,
            send_id=send_id,
            email=contact.email,
        ),
    }
    for k, v in (contact.custom_fields or {}).items():
        ctx[k] = v.strip() if isinstance(v, str) else v
    return enrich_render_context(ctx)


def _template_format(template: Template) -> str:
    return (template.format or "html").lower()


def _render_subject(template: Template, ctx: dict) -> str:
    rich_ctx = enrich_render_context(ctx)
    env = _string_env(autoescape=False)
    norm_subj = normalize_template_placeholders(template.subject_template or "")
    rendered = env.from_string(norm_subj).render(**rich_ctx)
    seed = f"subj:{rich_ctx.get('email', '')}:{template.id or template.name}"
    resolved = resolve_spintax(rendered, seed_key=seed)
    return " ".join(resolved.splitlines()).strip()


def _render_body(template: Template, ctx: dict) -> str:
    rich_ctx = enrich_render_context(ctx)
    fmt = _template_format(template)
    seed = f"body:{rich_ctx.get('email', '')}:{template.id or template.name}"
    if template.body:
        env = _string_env(autoescape=(fmt == "html"))
        raw_body = (
            sanitize_merge_variable_html(template.body)
            if fmt == "html"
            else template.body
        )
        norm_body = normalize_template_placeholders(raw_body)
        rendered = env.from_string(norm_body).render(**rich_ctx)
        resolved = resolve_spintax(rendered, seed_key=seed)
        return ensure_uniform_email_html(resolved) if fmt == "html" else resolved
    # Fall back to on-disk file (seeded HTML templates).
    if not template.file_path:
        raise ValueError("template has no body and no file_path")
    env = _file_env()
    rendered = env.get_template(template.file_path).render(**rich_ctx)
    return resolve_spintax(rendered, seed_key=seed)


def render_preview(template: Template, contact: Contact) -> Tuple[str, str]:
    ctx = _context(contact)
    return _render_subject(template, ctx), _render_body(template, ctx)


def render_subject(template: Template, contact: Contact) -> str:
    """Render just the subject line for a contact (no body, no tracking tokens).

    Used to reuse the thread root's subject on threaded follow-up sends."""
    return _render_subject(template, _context(contact))


def _new_token() -> str:
    # 9 bytes → 12 url-safe chars, ~72 bits of entropy. Plenty for click/open
    # tokens (scoped to a single send, no auth value).
    return secrets.token_urlsafe(9)


def _instrument_html(db: Session, html: str, send: ScheduledSend, base: str) -> str:
    soup = BeautifulSoup(html, "html.parser")

    for a in soup.find_all("a"):
        href = a.get("href")
        if not href or href.startswith("mailto:") or href.startswith("#") or "/t/u/" in href:
            continue
        token = _new_token()
        db.add(TrackingToken(send_id=send.id, kind=TokenKind.click, url=href, token=token))
        a["href"] = f"{base}/t/c/{token}"

    open_token = _new_token()
    db.add(TrackingToken(send_id=send.id, kind=TokenKind.open, url=None, token=open_token))
    pixel_url = f"{base}/t/o/{open_token}.gif"
    pixel_tag = soup.new_tag("img", src=pixel_url, width="1", height="1", style="display:none")
    body = soup.find("body")
    if body:
        body.append(pixel_tag)
    else:
        soup.append(pixel_tag)
    return str(soup)


def _instrument_plaintext(db: Session, body: str, send: ScheduledSend, base: str) -> str:
    """Plaintext: rewrite inline URLs through the click tracker. No open tracking
    (would require a visible footer link, which we deliberately omit)."""
    def _replace(match: re.Match[str]) -> str:
        url = match.group(0)
        if "/t/u/" in url:
            return url
        token = _new_token()
        db.add(TrackingToken(send_id=send.id, kind=TokenKind.click, url=url, token=token))
        return f"{base}/t/c/{token}"

    return _URL_RE.sub(_replace, body)


def render_email(
    db: Session, template: Template, contact: Contact, send: ScheduledSend
) -> Tuple[str, str, str]:
    """Returns (subject, body, format). Caller must read format to pick MIME type."""
    base = resolve_base_url(db)
    ctx = _context(contact, base_url=base, send_id=send.id)
    subject = _render_subject(template, ctx)
    body = _render_body(template, ctx)
    fmt = _template_format(template)
    if fmt == "plaintext":
        return subject, _instrument_plaintext(db, body, send, base), "plaintext"
    return subject, _instrument_html(db, body, send, base), "html"
