from __future__ import annotations

import base64
import email
import imaplib
import logging
import re
import threading
import time
from datetime import datetime, timedelta
from email.message import Message
from email.utils import getaddresses
from typing import Iterable, Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..cache import (
    acquire_distributed_lock,
    cache_get_json,
    cache_set_json,
    invalidate_analytics_cache,
    release_distributed_lock,
)
from ..config import settings
from ..settings_store import resolve_email_creds
from ..models import (
    ScheduledSend, Event, EventType, Contact, ContactStage,
    Enrollment, EnrollmentStatus, User,
)
from ..auth_utils import normalize_mail_password, resolve_user_sending_creds
from ..crm.stages import auto_advance_on_event, _skip_pending_sends
from .auth import _IPv4IMAP4_SSL
from .oauth import refresh_access_token, list_gmail_messages, get_gmail_message
from .sheets import enqueue_campaign_sheet_sync

logger = logging.getLogger(__name__)
_poll_lock = threading.Lock()
_last_poll_ts = 0.0


_MSGID_RE = re.compile(r"<[^<>\s]+>")
# Common "On <date>, <person> wrote:" delimiters in reply quotes. We only need
# to catch the start of the quoted block; anything after gets dropped.
_QUOTE_HEADER_RE = re.compile(
    r"(?im)^\s*(on\s.+?\bwrote:|from:\s.+|-----\s*original message\s*-----).*$"
)

# Automated bounce / non-delivery reports (NDRs) thread on the original message
# via In-Reply-To/References, so they otherwise look like replies. Detect them so
# we can tag them as bounces and unsubscribe the dead address instead.
_BOUNCE_FROM_RE = re.compile(r"mailer-daemon|postmaster|mail delivery", re.IGNORECASE)
_BOUNCE_SUBJECT_RE = re.compile(
    r"delivery status notification|undeliverable|mail delivery (failed|subsystem)|"
    r"returned mail|delivery (has )?failed|failure notice|message blocked|"
    r"couldn'?t be delivered",
    re.IGNORECASE,
)
_BOUNCE_BODY_RE = re.compile(
    r"address not found|could(n'?t| not) be delivered|was(n'?t| not) delivered|"
    r"recipient('?s)? (inbox|mailbox) (is )?full|mailbox (is )?full|"
    r"user unknown|no such user|account does not exist|recipient address rejected|"
    r"delivery (to the following|has failed)|permanent (failure|error)|"
    r"quota exceeded|account (has been )?disabled|message blocked",
    re.IGNORECASE,
)


def _strip_quoted_reply(text: str) -> str:
    """Return only the new content the recipient typed, dropping the quoted original.

    Heuristics: cut at the first 'On ... wrote:' line, then drop any line starting with '>'.
    """
    if not text:
        return ""
    m = _QUOTE_HEADER_RE.search(text)
    if m:
        text = text[: m.start()]
    new_lines = [ln for ln in text.splitlines() if not ln.lstrip().startswith(">")]
    return "\n".join(new_lines).strip()


def _extract_msgids(value: Optional[str]) -> list[str]:
    if not value:
        return []
    return _MSGID_RE.findall(value)


def _strip_html(html: str) -> str:
    text = re.sub(r"<\s*br\s*/?>", "\n", html, flags=re.IGNORECASE)
    text = re.sub(r"</\s*p\s*>", "\n\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", "", text)
    return text


def _decode_payload(part: Message) -> str:
    try:
        payload = part.get_payload(decode=True)
        if payload is None:
            return ""
        charset = part.get_content_charset() or "utf-8"
        return payload.decode(charset, errors="ignore")
    except Exception:
        return ""


def _extract_body(msg: Message) -> str:
    plain_parts: list[str] = []
    html_parts: list[str] = []
    if msg.is_multipart():
        for part in msg.walk():
            ctype = part.get_content_type()
            disp = (part.get("Content-Disposition") or "").lower()
            if "attachment" in disp:
                continue
            if ctype == "text/plain":
                plain_parts.append(_decode_payload(part))
            elif ctype == "text/html":
                html_parts.append(_decode_payload(part))
    else:
        ctype = msg.get_content_type()
        body = _decode_payload(msg)
        if ctype == "text/html":
            html_parts.append(body)
        else:
            plain_parts.append(body)

    if plain_parts:
        return "\n".join(p for p in plain_parts if p)
    if html_parts:
        return _strip_html("\n".join(p for p in html_parts if p))
    return ""


def _from_email(msg: Message) -> str:
    addrs = getaddresses(msg.get_all("From", []) or [])
    if not addrs:
        return ""
    return (addrs[0][1] or "").lower()


def _is_bounce_parts(
    raw_from: str,
    from_addr: str,
    subject: str,
    body: str,
    has_delivery_status: bool = False,
) -> bool:
    """Heuristically detect a non-delivery report (bounce) vs a genuine reply.

    Requires DSN report type, bounce sender, or strong bounce subject so normal replies
    quoting phrases like 'quota exceeded' or 'account disabled' are never misclassified.
    """
    if _BOUNCE_FROM_RE.search(raw_from) or _BOUNCE_FROM_RE.search(from_addr or ""):
        return True
    if has_delivery_status:
        return True
    if subject and _BOUNCE_SUBJECT_RE.search(subject):
        return True
    return False


def _is_bounce_message(msg: Message, from_addr: str, subject: str, body: str) -> bool:
    """Heuristically detect a non-delivery report (bounce) vs a genuine reply."""
    raw_from = " ".join(msg.get_all("From", []) or [])
    has_dsn = False
    if (msg.get_content_type() or "").lower() == "multipart/report":
        if "delivery-status" in (msg.get_param("report-type") or "").lower():
            has_dsn = True
    if not has_dsn and msg.is_multipart():
        for part in msg.walk():
            if part.get_content_type() == "message/delivery-status":
                has_dsn = True
                break
    return _is_bounce_parts(raw_from, from_addr, subject, body, has_delivery_status=has_dsn)


def _unsubscribe_contact(db: Session, contact: Contact, send: ScheduledSend, source: str) -> None:
    """Mark a contact unsubscribed and stop all their active enrollments."""
    if contact.unsubscribed:
        return
    contact.unsubscribed = True
    db.add(Event(
        contact_id=contact.id,
        send_id=send.id,
        type=EventType.unsubscribed,
        data={"source": source},
    ))
    for enr in db.scalars(
        select(Enrollment).where(
            Enrollment.contact_id == contact.id,
            Enrollment.status == EnrollmentStatus.active,
        )
    ).all():
        enr.status = EnrollmentStatus.stopped
        enr.stopped_reason = "unsubscribed"
        _skip_pending_sends(db, enr.id, "unsubscribed")


def _record_inbound_message(
    db: Session,
    send: ScheduledSend,
    inbound_msgid: str,
    from_addr: str,
    in_reply_to: str | None,
    subject: str,
    body_text: str,
    is_bounce: bool,
    alt_msgids: tuple[str, ...] = (),
    rfc_message_id: str | None = None,
) -> int:
    enrollment = send.enrollment
    contact = enrollment.contact
    known_ids = {m for m in (inbound_msgid, *alt_msgids) if m}

    for ev in db.scalars(
        select(Event).where(
            Event.contact_id == contact.id,
            Event.type.in_([EventType.replied, EventType.bounced]),
        )
    ).all():
        stored_id = (ev.data or {}).get("gmail_message_id")
        if stored_id and stored_id in known_ids:
            return 0

    if is_bounce:
        db.add(Event(
            contact_id=contact.id,
            send_id=send.id,
            type=EventType.bounced,
            data={
                "gmail_message_id": inbound_msgid,
                "in_reply_to": in_reply_to,
                "from": from_addr,
                "subject": subject[:200],
            },
        ))
        _unsubscribe_contact(db, contact, send, source="bounce")
        if enrollment.campaign.sheet_sync_enabled and enrollment.campaign.sheet_id:
            enqueue_campaign_sheet_sync(enrollment.campaign_id)
        return 1

    new_text = _strip_quoted_reply(body_text or "")
    clean_full_reply = (new_text or body_text or "").strip()
    snippet = clean_full_reply.replace("\n", " ")[:200]
    resolved_rfc_id = rfc_message_id or (
        inbound_msgid if inbound_msgid and inbound_msgid.startswith("<") else None
    )

    db.add(Event(
        contact_id=contact.id,
        send_id=send.id,
        type=EventType.replied,
        data={
            "gmail_message_id": inbound_msgid,
            "rfc_message_id": resolved_rfc_id,
            "gmail_thread_id": send.gmail_thread_id,
            "in_reply_to": in_reply_to,
            "from": from_addr,
            "subject": (subject or "")[:500],
            "snippet": snippet,
            "body_text": clean_full_reply[:50000],
            "full_text": (body_text or "").strip()[:50000],
        },
    ))

    auto_advance_on_event(db, contact, EventType.replied, enrollment=enrollment)

    keyword = settings.UNSUBSCRIBE_KEYWORD.lower().strip()
    unsub_match = any(
        ln.strip().lower() == keyword
        for ln in (new_text or "").splitlines()
    )
    if unsub_match:
        _unsubscribe_contact(db, contact, send, source="reply_keyword")

    if enrollment.campaign.sheet_sync_enabled and enrollment.campaign.sheet_id:
        enqueue_campaign_sheet_sync(enrollment.campaign_id)
    return 1


def _decode_b64url(data: str) -> str:
    if not data:
        return ""
    padded = data + "=" * (-len(data) % 4)
    try:
        return base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8", errors="ignore")
    except Exception:
        return ""


def _extract_gmail_body(payload: dict) -> tuple[str, bool]:
    plain_parts: list[str] = []
    html_parts: list[str] = []
    has_dsn = False

    def _walk(part: dict) -> None:
        nonlocal has_dsn
        mime = (part.get("mimeType") or "").lower()
        if mime == "message/delivery-status":
            has_dsn = True
        if mime == "multipart/report":
            has_dsn = True
        body_data = (part.get("body") or {}).get("data") or ""
        if mime == "text/plain" and body_data:
            plain_parts.append(_decode_b64url(body_data))
        elif mime == "text/html" and body_data:
            html_parts.append(_decode_b64url(body_data))
        for sub in part.get("parts") or []:
            _walk(sub)

    _walk(payload or {})
    if plain_parts:
        return "\n".join(p for p in plain_parts if p), has_dsn
    if html_parts:
        return _strip_html("\n".join(p for p in html_parts if p)), has_dsn
    return "", has_dsn


def _poll_gmail_api_user(db: Session, user: User) -> int:
    from ..crypto import decrypt_secret
    from ..models import Campaign

    raw_tok = decrypt_secret(user.google_refresh_token)
    if not raw_tok:
        return 0
    access_token = refresh_access_token(raw_tok)
    messages = list_gmail_messages(access_token, query="newer_than:14d -in:drafts -in:sent", max_results=100)
    if not messages:
        return 0

    thread_ids = {m.get("threadId") for m in messages if m.get("threadId")}
    if not thread_ids:
        return 0

    sends = db.scalars(
        select(ScheduledSend)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .where(
            ScheduledSend.gmail_thread_id.in_(thread_ids),
            Campaign.user_id == user.id,
        )
    ).all()
    if not sends:
        return 0

    thread_to_send: dict[str, ScheduledSend] = {}
    known_sent_ids: set[str] = set()
    for s in sends:
        if s.gmail_message_id:
            known_sent_ids.add(s.gmail_message_id)
        if s.gmail_thread_id:
            prev = thread_to_send.get(s.gmail_thread_id)
            if prev is None or ((s.sent_at or datetime.min) > (prev.sent_at or datetime.min)):
                thread_to_send[s.gmail_thread_id] = s

    my_email = (user.email or "").strip().lower()
    count = 0

    for m in messages:
        msg_id = m.get("id") or ""
        thread_id = m.get("threadId") or ""
        send = thread_to_send.get(thread_id)
        if not send or not msg_id or msg_id in known_sent_ids:
            continue

        try:
            full = get_gmail_message(access_token, msg_id)
        except Exception as e:
            logger.warning("Failed to fetch Gmail message %s: %s", msg_id, e)
            continue

        payload = full.get("payload") or {}
        headers_map: dict[str, str] = {}
        for h in payload.get("headers") or []:
            name = (h.get("name") or "").lower()
            if name and name not in headers_map:
                headers_map[name] = h.get("value") or ""

        raw_from = headers_map.get("from", "")
        addrs = getaddresses([raw_from]) if raw_from else []
        from_addr = (addrs[0][1] or "").lower() if addrs else ""
        if from_addr and my_email and from_addr == my_email:
            continue

        rfc_msgid = headers_map.get("message-id", "").strip()
        if rfc_msgid and rfc_msgid in known_sent_ids:
            continue
        in_reply_to = headers_map.get("in-reply-to")
        subject = headers_map.get("subject", "").strip()
        body_text, has_dsn = _extract_gmail_body(payload)
        if not body_text:
            body_text = full.get("snippet") or ""

        is_bounce = _is_bounce_parts(raw_from, from_addr, subject, body_text, has_delivery_status=has_dsn)
        count += _record_inbound_message(
            db=db,
            send=send,
            inbound_msgid=msg_id,
            from_addr=from_addr,
            in_reply_to=in_reply_to,
            subject=subject,
            body_text=body_text,
            is_bounce=is_bounce,
            alt_msgids=(rfc_msgid,) if rfc_msgid else (),
            rfc_message_id=rfc_msgid or None,
        )

    return count


def _poll_imap_for_creds(db: Session, creds: dict) -> int:
    imap_host = (creds.get("imap_host") or "imap.gmail.com").strip()
    imap_port = int(creds.get("imap_port") or 993)
    imap_username = (creds.get("imap_username") or "").strip()
    imap_password = normalize_mail_password(creds.get("imap_password"), imap_host)
    if not imap_username or not imap_password:
        return 0

    try:
        imap = _IPv4IMAP4_SSL(imap_host, imap_port, timeout=15)
    except Exception:
        return 0

    count = 0
    try:
        try:
            imap.login(imap_username, imap_password)
        except Exception:
            return 0

        try:
            imap.select("INBOX", readonly=True)
        except Exception:
            return 0

        since = (datetime.utcnow() - timedelta(days=7)).strftime("%d-%b-%Y")
        try:
            typ, data = imap.search(None, f'(SINCE {since})')
        except Exception:
            return 0
        if typ != "OK" or not data or not data[0]:
            return 0

        uids = data[0].split()
        my_email = (imap_username or "").lower()
        sender_email = (creds["sender_email"] or "").lower()

        for uid in uids:
            try:
                typ, msg_data = imap.fetch(uid, "(RFC822)")
            except Exception:
                continue
            if typ != "OK" or not msg_data:
                continue

            raw = None
            for chunk in msg_data:
                if isinstance(chunk, tuple) and len(chunk) >= 2:
                    raw = chunk[1]
                    break
            if not raw:
                continue

            try:
                msg = email.message_from_bytes(raw)
            except Exception:
                continue

            inbound_msgid = (msg.get("Message-ID") or "").strip()
            from_addr = _from_email(msg)
            if from_addr and (from_addr == my_email or from_addr == sender_email):
                continue

            in_reply_to = msg.get("In-Reply-To")
            references = msg.get("References")
            referenced_ids = set(_extract_msgids(in_reply_to)) | set(_extract_msgids(references))
            if not referenced_ids:
                continue

            sends = db.scalars(
                select(ScheduledSend).where(
                    ScheduledSend.gmail_message_id.in_(referenced_ids)
                )
            ).all()
            if not sends:
                sends = db.scalars(
                    select(ScheduledSend).where(
                        ScheduledSend.gmail_thread_id.in_(referenced_ids)
                    )
                ).all()
            if not sends:
                continue

            send = sends[0]
            body_text = _extract_body(msg)
            subject = (msg.get("Subject") or "").strip()
            is_bounce = _is_bounce_message(msg, from_addr, subject, body_text)
            count += _record_inbound_message(
                db=db,
                send=send,
                inbound_msgid=inbound_msgid,
                from_addr=from_addr,
                in_reply_to=in_reply_to,
                subject=subject,
                body_text=body_text,
                is_bounce=is_bounce,
                rfc_message_id=inbound_msgid or None,
            )

        db.commit()
        return count
    finally:
        try:
            imap.logout()
        except Exception:
            try:
                imap.shutdown()
            except Exception:
                pass


def poll_replies(db: Session) -> int:
    total = 0
    polled_accounts: set[str] = set()

    oauth_users = db.scalars(
        select(User).where(User.google_refresh_token.isnot(None), User.is_active == True)  # noqa: E712
    ).all()
    for user in oauth_users:
        if user.email:
            polled_accounts.add(user.email.strip().lower())
        try:
            n = _poll_gmail_api_user(db, user)
            if n:
                db.commit()
                total += n
        except Exception as e:
            db.rollback()
            logger.warning("Gmail API reply poll failed for user %s: %s", user.email, e)

    app_pw_users = db.scalars(
        select(User).where(
            User.google_refresh_token.is_(None),
            User.smtp_password.isnot(None),
            User.is_active == True,  # noqa: E712
        )
    ).all()
    for user in app_pw_users:
        acct_key = (user.email or "").strip().lower()
        if not acct_key or acct_key in polled_accounts:
            continue
        polled_accounts.add(acct_key)
        try:
            u_creds = resolve_user_sending_creds(db, user)
            total += _poll_imap_for_creds(db, u_creds)
        except Exception as e:
            db.rollback()
            logger.warning("IMAP reply poll failed for user %s: %s", user.email, e)

    sys_creds = resolve_email_creds(db)
    sys_acct = (sys_creds.get("imap_username") or "").strip().lower()
    if sys_acct and sys_acct not in polled_accounts:
        total += _poll_imap_for_creds(db, sys_creds)

    if total:
        invalidate_analytics_cache()
    return total


def poll_replies_if_stale(db: Session, min_interval_seconds: int = 20) -> int:
    state_key = "mm:cache:state:last_reply_poll"
    last_state = cache_get_json(state_key)
    now_epoch = time.time()
    if isinstance(last_state, dict):
        last_ep = float(last_state.get("ts") or 0.0)
        if (now_epoch - last_ep) < min_interval_seconds:
            return 0

    lock_tok = acquire_distributed_lock("poll_replies", ttl_seconds=55)
    if not lock_tok:
        return 0
    try:
        cache_set_json(state_key, {"ts": time.time()}, ttl_seconds=max(30, min_interval_seconds * 2))
        return poll_replies(db)
    finally:
        release_distributed_lock("poll_replies", lock_tok)
