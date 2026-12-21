from __future__ import annotations

import base64
import re
import secrets
import smtplib
import socket
from email import encoders
from email.mime.base import MIMEBase
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr, make_msgid

from ..db import SessionLocal
from ..settings_store import resolve_base_url, resolve_email_creds
from ..tracking.unsubscribe import build_unsubscribe_url
from .auth import format_mail_auth_error, open_authenticated_smtp
from .oauth import send_via_gmail_api


_DATA_URI_IMG_RE = re.compile(
    r'(<img\b[^>]*?\bsrc=["\'])data:image/([a-zA-Z0-9.+\-]+);base64,([A-Za-z0-9+/=\s]+)(["\'][^>]*>)',
    re.IGNORECASE,
)


def _extract_inline_data_images(html: str, domain: str) -> tuple[str, list[MIMEBase]]:
    """Convert `<img src="data:image/...;base64,...">` (e.g. uploaded signature images/logos)
    into RFC 2387 inline `cid:` MIME parts because Gmail strips `data:` URI images."""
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
        try:
            clean_b64 = re.sub(r"\s+", "", b64_payload)
            img_bytes = base64.b64decode(clean_b64)
        except Exception:
            return match.group(0)

        seq += 1
        subtype = "jpeg" if raw_sub == "jpg" else raw_sub
        ext = "svg" if "svg" in subtype else subtype.split("+")[0]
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
    text = re.sub(r"<\s*br\s*/?>", "\n", html, flags=re.IGNORECASE)
    text = re.sub(r"</\s*p\s*>", "\n\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", "", text)
    return text.strip()


def _parse_addr_list(val: list[str] | str | None) -> list[str]:
    if not val:
        return []
    if isinstance(val, str):
        return [a.strip() for a in val.split(",") if a.strip() and "@" in a]
    return [a.strip() for a in val if isinstance(a, str) and a.strip() and "@" in a]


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
        for att in valid_attachments:
            filename = str(att.get("filename") or "attachment")
            ctype = str(att.get("content_type") or "application/octet-stream")
            maintype, _, subtype = ctype.partition("/")
            if not maintype or not subtype:
                maintype, subtype = "application", "octet-stream"
            part = MIMEBase(maintype, subtype)
            part.set_payload(base64.b64decode(att["content_b64"]))
            encoders.encode_base64(part)
            part.add_header("Content-Disposition", "attachment", filename=filename)
            msg.attach(part)
    else:
        msg = body_part

    cc_list = _parse_addr_list(cc)
    bcc_list = _parse_addr_list(bcc)

    msg["To"] = to_email
    if cc_list:
        msg["Cc"] = ", ".join(cc_list)
    msg["From"] = formataddr((creds["sender_name"], sender_email))
    msg["Subject"] = subject
    msg["Message-ID"] = msg_id

    # RFC 8058 One-Click HTTPS Unsubscribe + mailto fallback headers
    resolved_unsub_url = unsubscribe_url or build_unsubscribe_url(
        resolve_base_url(None), email=to_email
    )
    msg["List-Unsubscribe"] = (
        f"<{resolved_unsub_url}>, <mailto:{sender_email}?subject=unsubscribe>"
    )
    msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    msg["X-Mailer"] = "MailMerge Enterprise Suite"

    if in_reply_to:
        fmt_irt = in_reply_to if in_reply_to.startswith("<") else f"<{in_reply_to}@{domain}>"
        msg["In-Reply-To"] = fmt_irt
        if references:
            ref_tokens = [
                tok if tok.startswith("<") else f"<{tok}@{domain}>"
                for tok in references.split()
                if tok.strip()
            ]
            msg["References"] = " ".join(ref_tokens) if ref_tokens else fmt_irt
        else:
            msg["References"] = fmt_irt

    # Prefer Gmail API over HTTPS when user connected via Google OAuth
    if creds.get("google_refresh_token"):
        if bcc_list:
            msg["Bcc"] = ", ".join(bcc_list)
        gmail_id, thread_id = send_via_gmail_api(
            creds["google_refresh_token"],
            msg.as_bytes(),
            thread_id=gmail_thread_id,
        )
        # Preserve RFC 2822 Message-ID (`msg_id`) for universal In-Reply-To/References threading
        # across Gmail, Outlook, and corporate mail servers, alongside Gmail's native threadId.
        return msg_id, thread_id or gmail_thread_id or gmail_id or msg_id

    all_recipients = [to_email] + cc_list + bcc_list

    try:
        smtp = open_authenticated_smtp(creds, timeout=25)
    except Exception as e:
        raise RuntimeError(format_mail_auth_error("SMTP", e, str(creds.get("smtp_host") or ""))) from e

    try:
        smtp.sendmail(sender_email, all_recipients, msg.as_string())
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
