from __future__ import annotations

from datetime import datetime
import html as html_mod
from typing import Optional

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..cache import invalidate_analytics_cache, rate_limit_allow
from ..db import get_db
from ..models import (
    Contact,
    Enrollment,
    EnrollmentStatus,
    Event,
    EventType,
    ScheduledSend,
    TokenKind,
    TrackingToken,
)
from ..tracking.pixel import PIXEL_GIF
from ..tracking.click import unsign_url
from ..tracking.unsubscribe import unsign_unsubscribe_token
from ..crm.stages import auto_advance_on_event, _skip_pending_sends
from ..gmail.sheets import enqueue_campaign_sheet_sync, enqueue_contact_sheets_sync


router = APIRouter(tags=["tracking"])


@router.get("/t/o/{token}.gif")
def open_pixel(token: str, db: Session = Depends(get_db)):
    tt = db.scalar(select(TrackingToken).where(TrackingToken.token == token, TrackingToken.kind == TokenKind.open))
    headers = {"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", "Pragma": "no-cache"}
    if not tt:
        return Response(content=PIXEL_GIF, media_type="image/gif", headers=headers)

    send = db.get(ScheduledSend, tt.send_id)
    if send:
        if send.sent_at and (datetime.utcnow() - send.sent_at).total_seconds() < 30:
            return Response(content=PIXEL_GIF, media_type="image/gif", headers=headers)
        enrollment = send.enrollment
        contact = enrollment.contact
        existing = db.scalar(
            select(Event).where(
                Event.contact_id == contact.id,
                Event.send_id == send.id,
                Event.type == EventType.opened,
            )
        )
        db.add(Event(
            contact_id=contact.id,
            send_id=send.id,
            type=EventType.opened,
            data={"token": token},
        ))
        if not existing:
            auto_advance_on_event(db, contact, EventType.opened, enrollment=enrollment)
        db.commit()
        invalidate_analytics_cache()
        if enrollment.campaign.sheet_sync_enabled and enrollment.campaign.sheet_id:
            enqueue_campaign_sheet_sync(enrollment.campaign_id)

    return Response(content=PIXEL_GIF, media_type="image/gif", headers=headers)


@router.get("/t/of/{token}")
def open_footer(token: str, db: Session = Depends(get_db)):
    """Plaintext-email footer link. Records an open event then redirects.

    Plaintext can't render a 1x1 pixel, so the only way to detect opens is to
    inject a 'view this email online' link that pings here on click.
    """
    from ..settings_store import resolve_base_url

    tt = db.scalar(select(TrackingToken).where(TrackingToken.token == token, TrackingToken.kind == TokenKind.open))
    if tt:
        send = db.get(ScheduledSend, tt.send_id)
        if send:
            enrollment = send.enrollment
            contact = enrollment.contact
            existing = db.scalar(
                select(Event).where(
                    Event.contact_id == contact.id,
                    Event.send_id == send.id,
                    Event.type == EventType.opened,
                )
            )
            db.add(Event(
                contact_id=contact.id,
                send_id=send.id,
                type=EventType.opened,
                data={"token": token, "source": "footer_link"},
            ))
            if not existing:
                auto_advance_on_event(db, contact, EventType.opened, enrollment=enrollment)
            db.commit()

    target = tt.url if (tt and tt.url) else resolve_base_url(db)
    return RedirectResponse(url=target, status_code=302)


@router.get("/t/c/{token}")
def click_redirect(token: str, u: Optional[str] = Query(None), db: Session = Depends(get_db)):
    tt = db.scalar(select(TrackingToken).where(TrackingToken.token == token, TrackingToken.kind == TokenKind.click))

    original_url: Optional[str] = tt.url if tt else None
    # Back-compat: older emails still carry a signed ?u=<dest> param. Trust the
    # DB-stored url when present; fall back to the signed param otherwise.
    if original_url is None and u is not None:
        try:
            original_url = unsign_url(u)
        except ValueError:
            return Response(content="Invalid link", status_code=400)

    if original_url is None:
        return Response(content="Invalid link", status_code=400)

    from ..html_sanitize import is_safe_http_url
    if not is_safe_http_url(original_url, allow_mailto=False):
        return Response(content="Unsafe redirect URL", status_code=400)

    if tt:
        send = db.get(ScheduledSend, tt.send_id)
        if send:
            contact = send.enrollment.contact
            db.add(Event(
                contact_id=contact.id,
                send_id=send.id,
                type=EventType.clicked,
                data={"token": token, "url": original_url},
            ))
            db.commit()
            invalidate_analytics_cache()
            if send.enrollment.campaign.sheet_sync_enabled and send.enrollment.campaign.sheet_id:
                enqueue_campaign_sheet_sync(send.enrollment.campaign_id)

    return RedirectResponse(url=original_url, status_code=302)


def _mask_email(addr: str) -> str:
    if not addr or "@" not in addr:
        return "your email address"
    local, _, dom = addr.partition("@")
    if len(local) <= 2:
        masked_local = local[0] + "*" if local else "*"
    else:
        masked_local = local[:2] + "*" * min(5, len(local) - 2)
    return f"{masked_local}@{dom}"


def _resolve_unsubscribe_target(
    db: Session, payload: dict
) -> tuple[Optional[Contact], Optional[ScheduledSend], str]:
    send: Optional[ScheduledSend] = None
    contact: Optional[Contact] = None
    sid = payload.get("sid")
    cid = payload.get("cid")
    raw_email = (payload.get("e") or "").strip().lower()

    if sid is not None:
        try:
            send = db.get(ScheduledSend, int(sid))
        except (TypeError, ValueError):
            send = None
    if cid is not None:
        try:
            contact = db.get(Contact, int(cid))
        except (TypeError, ValueError):
            contact = None
    if contact is None and send is not None and send.enrollment is not None:
        contact = send.enrollment.contact
    if contact is None and raw_email:
        contact = db.scalar(select(Contact).where(Contact.email == raw_email))

    resolved_email = contact.email if contact else raw_email
    return contact, send, resolved_email


def _render_unsub_html(title: str, message: str, button_action: Optional[str] = None) -> str:
    safe_title = html_mod.escape(title)
    safe_msg = html_mod.escape(message)
    form_block = ""
    if button_action:
        safe_action = html_mod.escape(button_action)
        form_block = (
            f'<form method="POST" action="{safe_action}" style="margin-top:20px;">'
            '<input type="hidden" name="List-Unsubscribe" value="One-Click" />'
            '<button type="submit" style="background:#0b57d0;color:#ffffff;border:none;border-radius:8px;'
            'padding:11px 22px;font-size:14px;font-weight:600;cursor:pointer;">'
            "Confirm One-Click Unsubscribe"
            "</button>"
            "</form>"
        )
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{safe_title}</title>
</head>
<body style="margin:0;padding:32px 16px;background:#f6f8fc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <div style="max-width:460px;margin:48px auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:28px 32px;box-shadow:0 4px 16px rgba(15,23,42,0.05);text-align:center;">
    <div style="font-size:18px;font-weight:700;color:#0f172a;margin-bottom:10px;">{safe_title}</div>
    <p style="margin:0;font-size:14px;line-height:1.6;color:#475569;">{safe_msg}</p>
    {form_block}
  </div>
</body>
</html>"""


@router.get("/t/u/{token}", response_class=HTMLResponse)
def rfc8058_unsubscribe_confirm_page(token: str, db: Session = Depends(get_db)):
    """Browser confirmation view for unsubscribe links.

    Per RFC 8058 Section 3.1, GET requests MUST NOT mutate subscription state because
    automated anti-spam link scanners pre-fetch GET URLs. Submitting the button issues
    a POST to `/t/u/{token}` which immediately unsubscribes the recipient.
    """
    try:
        payload = unsign_unsubscribe_token(token)
    except ValueError:
        return HTMLResponse(
            content=_render_unsub_html(
                "Invalid Unsubscribe Link",
                "This unsubscribe link is invalid or corrupted.",
            ),
            status_code=400,
        )

    contact, _send, resolved_email = _resolve_unsubscribe_target(db, payload)
    if contact and contact.unsubscribed:
        return HTMLResponse(
            content=_render_unsub_html(
                "Already Unsubscribed",
                f"{_mask_email(resolved_email)} is already unsubscribed from future outreach.",
            ),
            status_code=200,
        )

    return HTMLResponse(
        content=_render_unsub_html(
            "Unsubscribe from Future Emails",
            f"Click below to immediately opt {_mask_email(resolved_email)} out of all future outreach messages.",
            button_action=f"/t/u/{token}",
        ),
        status_code=200,
    )


@router.post("/t/u/{token}")
async def rfc8058_one_click_unsubscribe(
    token: str,
    request: Request,
    db: Session = Depends(get_db),
):
    """RFC 8058 One-Click HTTPS Unsubscribe POST endpoint.

    Handles both automated `List-Unsubscribe=One-Click` POSTs from Gmail, Yahoo, and
    Apple Mail (requiring zero cookies/CSRF/interaction) and form POSTs from the
    browser confirmation page.
    """
    client_ip = request.client.host if request.client else "remote"
    allowed, _, retry_after = rate_limit_allow(f"unsub:{client_ip}", limit=120, window_seconds=60)
    if not allowed:
        return JSONResponse(
            status_code=429,
            content={"detail": "Rate limit exceeded"},
            headers={"Retry-After": str(retry_after)},
        )

    try:
        payload = unsign_unsubscribe_token(token)
    except ValueError:
        return JSONResponse(status_code=400, content={"ok": False, "detail": "Invalid token"})

    contact, send, resolved_email = _resolve_unsubscribe_target(db, payload)
    if contact is None and resolved_email and "@" in resolved_email:
        # Create a suppressed contact record so future imports skip this address too
        contact = Contact(
            email=resolved_email,
            unsubscribed=True,
            source="rfc8058_unsubscribe",
        )
        db.add(contact)
        db.flush()

    if contact is not None and not contact.unsubscribed:
        contact.unsubscribed = True
        db.add(
            Event(
                contact_id=contact.id,
                send_id=send.id if send else None,
                type=EventType.unsubscribed,
                data={"source": "rfc8058_one_click"},
            )
        )
        for enr in db.scalars(
            select(Enrollment).where(
                Enrollment.contact_id == contact.id,
                Enrollment.status == EnrollmentStatus.active,
            )
        ).all():
            enr.status = EnrollmentStatus.stopped
            enr.stopped_reason = "unsubscribed"
            _skip_pending_sends(db, enr.id, "unsubscribed")
        db.commit()
        invalidate_analytics_cache()
        enqueue_contact_sheets_sync(db, contact.id)
    elif contact is not None:
        db.commit()

    accept = (request.headers.get("accept") or "").lower()
    content_type = (request.headers.get("content-type") or "").lower()
    cl_raw = request.headers.get("content-length")
    try:
        cl_val = int(cl_raw) if cl_raw else 0
    except ValueError:
        cl_val = 0
    raw_body = ""
    if cl_val <= 16384:
        raw_body = (await request.body())[:16384].decode("utf-8", errors="ignore")
    is_automated_rfc8058 = (
        "list-unsubscribe=one-click" in raw_body.lower()
        and "text/html" not in accept
    )
    if not is_automated_rfc8058 and "text/html" in accept and "application/json" not in content_type:
        return HTMLResponse(
            content=_render_unsub_html(
                "Unsubscribed Successfully",
                f"{_mask_email(resolved_email)} has been unsubscribed and removed from all active sequences.",
            ),
            status_code=200,
        )

    return JSONResponse(
        status_code=200,
        content={"ok": True, "unsubscribed": True},
    )
