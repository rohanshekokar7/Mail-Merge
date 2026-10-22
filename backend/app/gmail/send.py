from __future__ import annotations

import re
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr, make_msgid

from ..db import SessionLocal
from ..settings_store import resolve_email_creds


def _html_to_text(html: str) -> str:
    text = re.sub(r"<\s*br\s*/?>", "\n", html, flags=re.IGNORECASE)
    text = re.sub(r"</\s*p\s*>", "\n\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", "", text)
    return text.strip()


def send_email(
    to_email: str,
    subject: str,
    body: str,
    format: str = "html",
    in_reply_to: str | None = None,
    references: str | None = None,
    creds: dict | None = None,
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
        msg = MIMEText(body, "plain", "utf-8")
    else:
        msg = MIMEMultipart("alternative")
        msg.attach(MIMEText(_html_to_text(body), "plain", "utf-8"))
        msg.attach(MIMEText(body, "html", "utf-8"))

    msg["To"] = to_email
    msg["From"] = formataddr((creds["sender_name"], sender_email))
    msg["Subject"] = subject
    msg["Message-ID"] = msg_id

    # Compliance headers for Google & Yahoo 2024 deliverability guidelines
    msg["List-Unsubscribe"] = f"<mailto:{sender_email}?subject=unsubscribe>"
    msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    msg["X-Mailer"] = "MailMerge Enterprise Suite"

    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
        msg["References"] = references or in_reply_to

    smtp = smtplib.SMTP(creds["smtp_host"], creds["smtp_port"], timeout=30)
    try:
        smtp.ehlo()
        if creds["smtp_use_tls"]:
            smtp.starttls()
            smtp.ehlo()
        smtp.login(creds["smtp_username"], creds["smtp_password"])
        smtp.sendmail(sender_email, [to_email], msg.as_string())
    except smtplib.SMTPRecipientsRefused as e:
        # Recipient address rejected (e.g. 550 User unknown, mailbox not found)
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
