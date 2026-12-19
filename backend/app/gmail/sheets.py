"""Two-Way Google Sheets Live Writeback Engine (Google Sheets REST API v4).

Updates `Delivery Status`, `Seen At`, and `Replied` columns directly back into the
linked Google Sheet whenever emails are sent, opened, clicked, replied, bounced,
unsubscribed, or tagged in the Unified Reply Inbox.
"""
from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import SessionLocal
from ..models import (
    Campaign,
    Contact,
    ContactStage,
    Enrollment,
    Event,
    EventType,
    ScheduledSend,
    SendStatus,
    User,
)
from ..settings_store import resolve_scheduling
from .oauth import refresh_access_token

logger = logging.getLogger("app.sheets")

SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets"
_EMAIL_RE = re.compile(r"([a-zA-Z0-9_.+\-]+@[a-zA-Z0-9\-]+\.[a-zA-Z0-9.\-]+)")


def parse_google_sheet_id_and_gid(raw_url: Optional[str]) -> tuple[Optional[str], Optional[str]]:
    """Extract standard Google Spreadsheet ID and optional worksheet gid from URL."""
    url_str = (raw_url or "").strip()
    if not url_str:
        return None, None
    if url_str.startswith("docs.google.com/"):
        url_str = "https://" + url_str
    parsed = urllib.parse.urlparse(url_str)
    if "/spreadsheets/d/e/" in parsed.path:
        # Published-to-web URLs do not expose the editable spreadsheetId
        return None, None
    m = re.search(r"/spreadsheets/d/([a-zA-Z0-9\-_]+)", parsed.path)
    if not m:
        return None, None
    sheet_id = m.group(1)
    q = urllib.parse.parse_qs(parsed.query)
    gid = (q.get("gid") or [None])[0]
    if not gid and parsed.fragment:
        fm = re.search(r"(?:^|[?&])gid=(\d+)", parsed.fragment)
        if fm:
            gid = fm.group(1)
    return sheet_id, gid


def _col_idx_to_a1(idx: int) -> str:
    """Convert 0-based column index to A1 notation letters (0 -> A, 25 -> Z, 26 -> AA)."""
    n = idx + 1
    letters: list[str] = []
    while n > 0:
        n, rem = divmod(n - 1, 26)
        letters.append(chr(ord("A") + rem))
    return "".join(reversed(letters))


def _quote_sheet_tab(title: str) -> str:
    escaped = (title or "Sheet1").replace("'", "''")
    return f"'{escaped}'"


def _sheets_request(
    method: str,
    url: str,
    access_token: str,
    payload: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Accept": "application/json",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="ignore")
        if exc.code == 403:
            raise RuntimeError(
                "Google Sheets write denied (403). Reconnect Google OAuth in Settings to grant Spreadsheets access and ensure your Google account has Editor access on this Sheet."
            ) from exc
        if exc.code == 404:
            raise RuntimeError("Google Sheet not found (404). Verify the spreadsheet URL.") from exc
        raise RuntimeError(f"Google Sheets API error ({exc.code}): {body[:300]}") from exc


def _resolve_worksheet_title(sheet_id: str, gid: Optional[str], access_token: str) -> str:
    meta_url = f"{SHEETS_API_BASE}/{urllib.parse.quote(sheet_id)}?fields=sheets.properties"
    meta = _sheets_request("GET", meta_url, access_token)
    sheets = meta.get("sheets") or []
    if not sheets:
        return "Sheet1"
    if gid is not None:
        for sh in sheets:
            props = sh.get("properties") or {}
            if str(props.get("sheetId")) == str(gid):
                return str(props.get("title") or "Sheet1")
    first_props = (sheets[0].get("properties") or {})
    return str(first_props.get("title") or "Sheet1")


def _extract_all_emails(cell: str) -> list[str]:
    s = (cell or "").strip()
    if not s:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for m in _EMAIL_RE.findall(s):
        clean = m.strip().strip(".,;:").lower()
        if clean and "@" in clean and clean not in seen:
            seen.add(clean)
            out.append(clean)
    return out


def _extract_email(cell: str) -> str:
    found = _extract_all_emails(cell)
    return found[0] if found else ""


def _format_local_dt(dt_naive_utc: Optional[datetime], tz: ZoneInfo) -> str:
    if dt_naive_utc is None:
        return ""
    aware = (
        dt_naive_utc.replace(tzinfo=timezone.utc)
        if dt_naive_utc.tzinfo is None
        else dt_naive_utc.astimezone(timezone.utc)
    )
    local = aware.astimezone(tz)
    return local.strftime("%d %b %Y, %I:%M %p")


def _compute_campaign_contact_statuses(
    db: Session,
    campaign: Campaign,
) -> dict[str, tuple[str, str, str]]:
    """Build map: email_lower -> (delivery_status_str, seen_at_str, replied_str)."""
    try:
        tz_name = resolve_scheduling(db).get("timezone") or "Asia/Kolkata"
        tz = ZoneInfo(tz_name)
    except Exception:
        tz = ZoneInfo("Asia/Kolkata")

    rows = db.execute(
        select(Enrollment, Contact)
        .join(Contact, Enrollment.contact_id == Contact.id)
        .where(Enrollment.campaign_id == campaign.id)
    ).all()
    if not rows:
        return {}

    enr_ids = [enr.id for enr, _ in rows]
    all_sends = db.scalars(
        select(ScheduledSend)
        .where(ScheduledSend.enrollment_id.in_(enr_ids))
        .order_by(ScheduledSend.id.asc())
    ).all()
    sends_by_enr: dict[int, list[ScheduledSend]] = {}
    send_ids: list[int] = []
    for s in all_sends:
        sends_by_enr.setdefault(s.enrollment_id, []).append(s)
        send_ids.append(s.id)

    events_by_send: dict[int, list[Event]] = {}
    if send_ids:
        evs = db.scalars(
            select(Event)
            .where(Event.send_id.in_(send_ids))
            .order_by(Event.created_at.asc())
        ).all()
        for ev in evs:
            if ev.send_id is not None:
                events_by_send.setdefault(ev.send_id, []).append(ev)

    status_by_email: dict[str, tuple[str, str, str]] = {}
    for enr, contact in rows:
        email_key = (contact.email or "").strip().lower()
        if not email_key:
            continue

        sends = sends_by_enr.get(enr.id, [])
        sent_rows = [s for s in sends if s.status == SendStatus.sent]
        failed_rows = [s for s in sends if s.status == SendStatus.failed]
        pending_rows = [s for s in sends if s.status == SendStatus.pending]

        open_times: list[datetime] = []
        click_times: list[datetime] = []
        reply_events: list[Event] = []
        bounced = False

        for s in sends:
            for ev in events_by_send.get(s.id, []):
                if ev.type == EventType.opened:
                    open_times.append(ev.created_at)
                elif ev.type == EventType.clicked:
                    click_times.append(ev.created_at)
                elif ev.type == EventType.replied:
                    reply_events.append(ev)
                elif ev.type == EventType.bounced:
                    bounced = True

        # 1. Determine Delivery Status
        if contact.unsubscribed and bounced:
            delivery_status = "Bounced"
        elif contact.unsubscribed:
            delivery_status = "Unsubscribed"
        elif bounced or (failed_rows and not sent_rows):
            delivery_status = "Failed / Bounced"
        elif contact.stage == ContactStage.registered:
            delivery_status = "Registered"
        elif contact.stage == ContactStage.interested:
            delivery_status = "Interested"
        elif reply_events:
            delivery_status = "Replied"
        elif click_times:
            delivery_status = "Clicked"
        elif open_times:
            delivery_status = "Opened"
        elif sent_rows:
            last_sent = sent_rows[-1].sent_at
            step_label = f" (Step {len(sent_rows)})" if len(sent_rows) > 1 else ""
            delivery_status = f"Sent{step_label} — {_format_local_dt(last_sent, tz)}"
        elif pending_rows:
            nxt = min((p.send_at for p in pending_rows if p.send_at), default=None)
            delivery_status = f"Scheduled ({_format_local_dt(nxt, tz)})" if nxt else "Queued"
        else:
            delivery_status = "Skipped"

        # 2. Seen At
        seen_at_str = _format_local_dt(open_times[-1], tz) if open_times else ""

        # 3. Replied column
        if reply_events:
            latest_rep = reply_events[-1]
            rep_ts = _format_local_dt(latest_rep.created_at, tz)
            rep_snip = str((latest_rep.data or {}).get("snippet") or "").strip()
            stage_tag = (
                f" [{contact.stage.value.capitalize()}]"
                if contact.stage in {ContactStage.interested, ContactStage.registered}
                else ""
            )
            if rep_snip:
                replied_str = f'Yes{stage_tag} ({rep_ts}): "{rep_snip[:90]}"'
            else:
                replied_str = f"Yes{stage_tag} ({rep_ts})"
        elif contact.stage in {ContactStage.interested, ContactStage.registered}:
            replied_str = contact.stage.value.capitalize()
        else:
            replied_str = ""

        status_by_email[email_key] = (delivery_status, seen_at_str, replied_str)

    return status_by_email


def _resolve_oauth_refresh_token(db: Session, campaign: Campaign) -> Optional[str]:
    if campaign.user and campaign.user.google_refresh_token:
        return campaign.user.google_refresh_token
    fallback_user = db.scalar(
        select(User)
        .where(User.google_refresh_token.isnot(None), User.is_active == True)  # noqa: E712
        .order_by(User.id.asc())
        .limit(1)
    )
    return fallback_user.google_refresh_token if fallback_user else None


def sync_campaign_to_google_sheet(
    db: Session,
    campaign: Campaign,
    force: bool = False,
) -> dict[str, Any]:
    """Write live Delivery Status, Seen At, and Replied columns back into Google Sheets."""
    if not campaign.sheet_sync_enabled and not force:
        return {"ok": False, "skipped": True, "reason": "sheet_sync_disabled"}

    sheet_id = campaign.sheet_id
    sheet_gid = campaign.sheet_gid
    if not sheet_id and campaign.sheet_url:
        sheet_id, sheet_gid = parse_google_sheet_id_and_gid(campaign.sheet_url)
        campaign.sheet_id = sheet_id
        campaign.sheet_gid = sheet_gid

    if not sheet_id:
        err = "No editable Google Spreadsheet ID attached to this campaign."
        campaign.sheet_sync_error = err
        db.commit()
        return {"ok": False, "error": err}

    refresh_tok = _resolve_oauth_refresh_token(db, campaign)
    if not refresh_tok:
        err = "Connect Google OAuth in Settings to enable live 2-way Google Sheets writeback."
        campaign.sheet_sync_error = err
        db.commit()
        return {"ok": False, "error": err}

    try:
        access_token = refresh_access_token(refresh_tok)
        tab_title = _resolve_worksheet_title(sheet_id, sheet_gid, access_token)
        quoted_tab = _quote_sheet_tab(tab_title)

        read_range = urllib.parse.quote(f"{quoted_tab}!A1:ZZ2000")
        read_url = f"{SHEETS_API_BASE}/{urllib.parse.quote(sheet_id)}/values/{read_range}"
        sheet_data = _sheets_request("GET", read_url, access_token)
        values: list[list[str]] = sheet_data.get("values") or []
        if not values:
            raise RuntimeError(f"Worksheet '{tab_title}' is empty.")

        # Detect header row & email column
        header_row_idx = 0
        for idx in range(min(10, len(values))):
            row = values[idx]
            if not any(_extract_email(str(c)) for c in row):
                header_row_idx = idx
                break

        headers = [str(c).strip() for c in values[header_row_idx]]
        num_cols = max(len(headers), max((len(r) for r in values), default=1))
        while len(headers) < num_cols:
            headers.append("")

        # Find email column
        email_col = -1
        for c_idx, h in enumerate(headers):
            if re.search(r"email|\bmail\b", h, re.IGNORECASE):
                email_col = c_idx
                break
        if email_col == -1:
            best_c, best_hits = 0, 0
            for c_idx in range(num_cols):
                hits = sum(
                    1
                    for r in values[header_row_idx + 1 :]
                    if c_idx < len(r) and _extract_email(str(r[c_idx]))
                )
                if hits > best_hits:
                    best_c, best_hits = c_idx, hits
            email_col = best_c

        # Locate or allocate `Delivery Status`, `Seen At`, `Replied` columns
        target_cols = ["Delivery Status", "Seen At", "Replied"]
        col_map: dict[str, int] = {}
        header_updates: list[dict[str, Any]] = []

        for label in target_cols:
            existing_idx = next(
                (i for i, h in enumerate(headers) if h.strip().lower() == label.lower()),
                -1,
            )
            if existing_idx != -1:
                col_map[label] = existing_idx
            else:
                new_idx = len(headers)
                headers.append(label)
                col_map[label] = new_idx
                cell_ref = f"{quoted_tab}!{_col_idx_to_a1(new_idx)}{header_row_idx + 1}"
                header_updates.append({"range": cell_ref, "values": [[label]]})

        statuses = _compute_campaign_contact_statuses(db, campaign)
        batch_data: list[dict[str, Any]] = list(header_updates)
        updated_rows = 0

        for r_idx in range(header_row_idx + 1, len(values)):
            row = values[r_idx]
            # Collect all emails present in the primary email column or any additional email columns on this row
            matched_emails: list[str] = []
            if email_col < len(row):
                for em in _extract_all_emails(str(row[email_col])):
                    if em in statuses and em not in matched_emails:
                        matched_emails.append(em)
            for c_idx, cell_v in enumerate(row):
                if c_idx == email_col:
                    continue
                for em in _extract_all_emails(str(cell_v)):
                    if em in statuses and em not in matched_emails:
                        matched_emails.append(em)
            if not matched_emails:
                continue

            if len(matched_emails) == 1:
                deliv_val, seen_val, rep_val = statuses[matched_emails[0]]
            else:
                # Aggregate across all addresses belonging to this person's row
                tuples = [statuses[em] for em in matched_emails]
                deliv_val = " / ".join(dict.fromkeys(t[0] for t in tuples if t[0]))
                seen_val = next((t[1] for t in tuples if t[1]), "")
                rep_val = next((t[2] for t in tuples if t[2] and not t[2].startswith("No")), tuples[0][2])
            row_1based = r_idx + 1
            for label, val in (
                ("Delivery Status", deliv_val),
                ("Seen At", seen_val),
                ("Replied", rep_val),
            ):
                c_a1 = _col_idx_to_a1(col_map[label])
                batch_data.append({
                    "range": f"{quoted_tab}!{c_a1}{row_1based}",
                    "values": [[val]],
                })
            updated_rows += 1

        if batch_data:
            batch_url = (
                f"{SHEETS_API_BASE}/{urllib.parse.quote(sheet_id)}/values:batchUpdate"
            )
            _sheets_request(
                "POST",
                batch_url,
                access_token,
                payload={
                    "valueInputOption": "RAW",
                    "data": batch_data,
                },
            )

        campaign.sheet_last_synced_at = datetime.utcnow()
        campaign.sheet_sync_error = None
        db.commit()
        return {
            "ok": True,
            "campaign_id": campaign.id,
            "sheet_title": tab_title,
            "updated_rows": updated_rows,
            "synced_at": campaign.sheet_last_synced_at.isoformat(),
        }
    except Exception as exc:
        logger.warning("Google Sheets writeback failed for campaign %s: %s", campaign.id, exc)
        campaign.sheet_sync_error = str(exc)[:500]
        db.commit()
        return {"ok": False, "error": str(exc)}


def sync_campaign_sheet_by_id(campaign_id: int, force: bool = False) -> dict[str, Any]:
    db = SessionLocal()
    try:
        camp = db.get(Campaign, campaign_id)
        if not camp:
            return {"ok": False, "error": "Campaign not found"}
        return sync_campaign_to_google_sheet(db, camp, force=force)
    finally:
        db.close()


def enqueue_campaign_sheet_sync(campaign_id: Optional[int]) -> None:
    """Coalesce and enqueue an asynchronous Google Sheets writeback for `campaign_id`."""
    if not campaign_id:
        return
    from ..task_queue import enqueue_background_callable

    bucket = int(time.time() // 8)
    enqueue_background_callable(
        "sync_google_sheet_task",
        sync_campaign_sheet_by_id,
        int(campaign_id),
        job_id=f"sheet_sync:{campaign_id}:{bucket}",
        defer_seconds=1.5,
    )


def enqueue_contact_sheets_sync(db: Session, contact_id: Optional[int]) -> None:
    """Trigger sheet sync for any live-synced campaigns where `contact_id` is enrolled."""
    if not contact_id:
        return
    camp_ids = db.scalars(
        select(Campaign.id)
        .join(Enrollment, Enrollment.campaign_id == Campaign.id)
        .where(
            Enrollment.contact_id == contact_id,
            Campaign.sheet_sync_enabled == True,  # noqa: E712
            Campaign.sheet_id.isnot(None),
        )
    ).all()
    for cid in set(camp_ids):
        enqueue_campaign_sheet_sync(cid)
