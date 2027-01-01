from __future__ import annotations

import base64
import re
import secrets
import smtplib
import socket
from email import encoders, policy as email_policy
from email.header import Header
from email.mime.base import MIMEBase
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr, formatdate, make_msgid, parseaddr
from pathlib import Path

from ..db import SessionLocal
from ..html_sanitize import strip_header_controls
from ..settings_store import resolve_base_url, resolve_email_creds
from ..tracking.unsubscribe import build_unsubscribe_url
from .auth import format_mail_auth_error, open_authenticated_smtp
from .oauth import send_via_gmail_api

_ALLOWED_INLINE_SUBTYPES = frozenset({"png", "jpeg", "jpg", "gif", "webp"})
_MAX_INLINE_BYTES = 5 * 1024 * 1024
_MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024
_BASIC_EMAIL_RE = re.compile(r"^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]+$")


def _validate_single_email(raw: str) -> str:
    clean = strip_header_controls(raw)
    _, addr = parseaddr(clean)
    addr = addr.strip()
    if not addr or not _BASIC_EMAIL_RE.match(addr):
        raise ValueError(f"Invalid email address: {raw!r}")
    return addr


def _extract_inline_data_images(html: str, domain: str) -> tuple[str, list[MIMEBase]]:
    """Convert safe raster `<img src="data:image/...;base64,...">` into RFC 2387 `cid:` MIME parts.

    Explicitly blocks `image/svg+xml` (XSS risk) and enforces a decoded byte cap.
    """
    if not html or "data:image/" not in html.lower():
        return html, []

    inline_parts: list[MIMEBase] = []
    seq = 0

    def _replace(match: re.Match[str]) -> str:
        nonlocal seq
        prefix, raw_sub, b64_payload, suffix = (
            match.group(1),
            match.group(2).lower(),
            match.group(3),
            match.group(4),
        )
        if raw_sub not in _ALLOWED_INLINE_SUBTYPES:
            return ""
        try:
            clean_b64 = re.sub(r"\s+", "", b64_payload)
            if len(clean_b64) > (_MAX_INLINE_BYTES * 4 // 3) + 16:
                return ""
            img_bytes = base64.b64decode(clean_b64, validate=True)
            if len(img_bytes) > _MAX_INLINE_BYTES:
                return ""
        except Exception:
            return ""

        seq += 1
        subtype = "jpeg" if raw_sub == "jpg" else raw_sub
        ext = subtype
        cid_token = f"inline-{seq}-{secrets.token_hex(5)}@{domain}"

        part = MIMEBase("image", subtype)
        part.set_payload(img_bytes)
        encoders.encode_base64(part)
        part.add_header("Content-ID", f"<{cid_token}>")
        part.add_header("Content-Disposition", "inline", filename=f"signature-{seq}.{ext}")
        inline_parts.append(part)
        return f"{prefix}cid:{cid_token}{suffix}"

    rewritten_html = _DATA_URI_IMG_RE.sub(_replace, html)
    return rewritten_html, inline_parts


def _html_to_text(html: str) -> str:
    import html as _html_mod
    cleaned = re.sub(r"<(script|style)\b[^>]*>[\s\S]*?</\1>", "", html, flags=re.IGNORECASE)
    cleaned = re.sub(r"<\s*br\s*/?>", "\n", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"</\s*(?:p|div|li|tr|h[1-6])\s*>", "\n\n", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"<[^>]+>", "", cleaned)
    return _html_mod.unescape(cleaned).strip()


def _parse_addr_list(val: list[str] | str | None) -> list[str]:
    if not val:
        return []
    raw_items = re.split(r"[,;\r\n]+", val) if isinstance(val, str) else [a for a in val if isinstance(a, str)]
    out: list[str] = []
    seen: set[str] = set()
    for item in raw_items:
        clean = strip_header_controls(item)
        if not clean or "@" not in clean:
            continue
        _, addr = parseaddr(clean)
        addr = addr.strip()
        if addr and _BASIC_EMAIL_RE.match(addr) and addr.lower() not in seen:
            seen.add(addr.lower())
            out.append(addr)
    return out


def send_email(
    to_email: str,
    subject: str,
    body: str,
    format: str = "html",
    in_reply_to: str | None = None,
    references: str | None = None,
    creds: dict | None = None,
    cc: list[str] | str | None = None,
    bcc: list[str] | str | None = None,
    attachments: list[dict] | None = None,
    unsubscribe_url: str | None = None,
    gmail_thread_id: str | None = None,
) -> tuple[str, str]:
    """Send an email via SMTP.

    `format` is "html" or "plaintext"; HTML sends are multipart/alternative with a
    stripped plain-text fallback, plaintext sends are bare text/plain.
    """
    if creds is None:
        db = SessionLocal()
        try:
            creds = resolve_email_creds(db)
        finally:
            db.close()

    sender_email = creds["sender_email"]
    if not sender_email:
        raise RuntimeError("SENDER_EMAIL/SMTP_USERNAME is not configured")

    domain = sender_email.split("@", 1)[1] if "@" in sender_email else "localhost"
    msg_id = make_msgid(domain=domain)

    fmt = (format or "html").lower()
    if fmt == "plaintext":
        body_part = MIMEText(body, "plain", "utf-8")
    else:
        rewritten_html, inline_images = _extract_inline_data_images(body, domain)
        alt_part = MIMEMultipart("alternative")
        alt_part.attach(MIMEText(_html_to_text(rewritten_html), "plain", "utf-8"))
        alt_part.attach(MIMEText(rewritten_html, "html", "utf-8"))
        if inline_images:
            related_part = MIMEMultipart("related")
            related_part.attach(alt_part)
            for img_part in inline_images:
                related_part.attach(img_part)
            body_part = related_part
        else:
            body_part = alt_part

    valid_attachments = [a for a in (attachments or []) if isinstance(a, dict) and a.get("content_b64")]
    if valid_attachments:
        msg = MIMEMultipart("mixed")
        msg.attach(body_part)
        total_att_bytes = 0
        for att in valid_attachments:
            filename = strip_header_controls(Path(str(att.get("filename") or "attachment")).name) or "attachment"
            ctype = strip_header_controls(str(att.get("content_type") or "application/octet-stream"))
            maintype, _, subtype = ctype.partition("/")
            if not re.match(r"^[a-zA-Z0-9!#$&^_.+-]+$", maintype) or not re.match(r"^[a-zA-Z0-9!#$&^_.+-]+$", subtype):
                maintype, subtype = "application", "octet-stream"
            raw_att = base64.b64decode(re.sub(r"\s+", "", str(att["content_b64"])), validate=True)
            total_att_bytes += len(raw_att)
            if total_att_bytes > _MAX_TOTAL_ATTACHMENT_BYTES:
                raise ValueError("Total attachment size exceeds 20 MB limit.")
            part = MIMEBase(maintype, subtype)
            part.set_payload(raw_att)
            encoders.encode_base64(part)
            part.add_header("Content-Disposition", "attachment", filename=filename)
            msg.attach(part)
    else:
        msg = body_part

    clean_to = _validate_single_email(to_email)
    clean_sender = _validate_single_email(sender_email)
    clean_sender_name = strip_header_controls(creds.get("sender_name") or "")
    clean_subject = strip_header_controls(subject)
    cc_list = _parse_addr_list(cc)
    bcc_list = _parse_addr_list(bcc)

    msg["To"] = clean_to
    if cc_list:
        msg["Cc"] = ", ".join(cc_list)
    encoded_name = str(Header(clean_sender_name, "utf-8")) if clean_sender_name and not clean_sender_name.isascii() else clean_sender_name
    msg["From"] = formataddr((encoded_name, clean_sender))
    msg["Subject"] = Header(clean_subject, "utf-8") if not clean_subject.isascii() else clean_subject
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = msg_id

    # RFC 8058 One-Click HTTPS Unsubscribe + mailto fallback headers
    resolved_unsub_url = strip_header_controls(
        unsubscribe_url or build_unsubscribe_url(resolve_base_url(None), email=clean_to)
    )
    msg["List-Unsubscribe"] = (
        f"<{resolved_unsub_url}>, <mailto:{clean_sender}?subject=unsubscribe>"
    )
    msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    msg["X-Mailer"] = "MailMerge Enterprise Suite"

    def _fmt_msgid(tok: str) -> str:
        t = strip_header_controls(tok)
        if t.startswith("<") and t.endswith(">"):
            return t
        return f"<{t}>" if "@" in t else f"<{t}@{domain}>"

    if in_reply_to:
        fmt_irt = _fmt_msgid(in_reply_to)
        msg["In-Reply-To"] = fmt_irt
        if references:
            ref_tokens = [_fmt_msgid(tok) for tok in references.split() if tok.strip()]
            if fmt_irt not in ref_tokens:
                ref_tokens.append(fmt_irt)
            msg["References"] = " ".join(ref_tokens) if ref_tokens else fmt_irt
        else:
            msg["References"] = fmt_irt

    # Prefer Gmail API over HTTPS when user connected via Google OAuth
    if creds.get("google_refresh_token"):
        if bcc_list:
            msg["Bcc"] = ", ".join(bcc_list)
        gmail_id, thread_id = send_via_gmail_api(
            creds["google_refresh_token"],
            msg.as_bytes(policy=email_policy.SMTP),
            thread_id=gmail_thread_id,
        )
        return msg_id, thread_id or gmail_thread_id or gmail_id or msg_id

    all_recipients = [clean_to] + cc_list + bcc_list

    try:
        smtp = open_authenticated_smtp(creds, timeout=25)
    except Exception as e:
        raise RuntimeError(format_mail_auth_error("SMTP", e, str(creds.get("smtp_host") or ""))) from e

    try:
        refused = smtp.sendmail(clean_sender, all_recipients, msg.as_bytes(policy=email_policy.SMTP))
        if refused and clean_to in refused:
            raise RuntimeError(f"Primary recipient rejected by mail server: {refused[clean_to]}")
    except smtplib.SMTPRecipientsRefused as e:
        raise RuntimeError(f"Address not found / rejected by recipient mail server: {e}")
    except smtplib.SMTPSenderRefused as e:
        raise RuntimeError(f"Sender address rejected by mail server: {e}")
    except smtplib.SMTPDataError as e:
        raise RuntimeError(f"Mail delivery data rejected (possible spam filter trigger): {e}")
    finally:
        try:
            smtp.quit()
        except Exception:
            try:
                smtp.close()
            except Exception:
                pass

    return msg_id, msg_id
