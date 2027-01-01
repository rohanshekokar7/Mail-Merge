from __future__ import annotations

import base64
import csv
import io
import logging
import re
import secrets
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from bs4 import BeautifulSoup
from fastapi import APIRouter, Depends, HTTPException
from jinja2 import Environment, BaseLoader, meta, select_autoescape
from pydantic import BaseModel, Field
from sqlalchemy import select, func
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db, SessionLocal
from ..models import (
    Campaign, CampaignStep, CampaignStatus, Enrollment, EnrollmentStatus,
    ScheduledSend, SendStatus, Contact, ContactStage, RecipientStage,
    Template, User, UserRole, Event, EventType, MailMergeDraft,
)
from ..gmail.send import send_email
from ..gmail.replies import poll_replies_if_stale
from ..gmail.sheets import (
    enqueue_campaign_sheet_sync,
    enqueue_contact_sheets_sync,
    parse_google_sheet_id_and_gid,
)
from ..campaigns.scheduler import blast_pending_sends, send_one_now, _sends_today
from ..campaigns.enroll import _jittered_send_at
from ..campaigns.render import render_preview
from ..campaigns.spintax import (
    build_string_jinja_env,
    count_spintax_combinations,
    enrich_render_context,
    ensure_uniform_email_html,
    find_fallback_guarded_variables,
    normalize_template_placeholders,
    resolve_spintax,
    sanitize_merge_variable_html,
)
from ..campaigns.window import compute_safe_schedule_plan
from ..crm.stages import set_stage
from ..settings_store import resolve_base_url, resolve_daily_send_cap
from ..auth_utils import (
    get_current_user,
    get_current_user_optional,
    require_campaign_access,
    resolve_user_sending_creds,
)
from ..cache import invalidate_analytics_cache
from ..deliverability import verify_recipients_list, analyze_spam_risk, verify_single_email
from ..tracking.unsubscribe import build_unsubscribe_url

logger = logging.getLogger("app")

router = APIRouter(
    prefix="/api/mail-merge",
    tags=["mail-merge"],
    dependencies=[Depends(get_current_user)],
)


def _string_env(autoescape: bool = False) -> Environment:
    return build_string_jinja_env(autoescape=autoescape)


def _detect_template_variables(template_str: str) -> set[str]:
    """Extract all undeclared variable names used in a Jinja2 template string."""
    if not template_str:
        return set()
    try:
        env = _string_env(autoescape=False)
        parsed = env.parse(normalize_template_placeholders(template_str))
        return meta.find_undeclared_variables(parsed)
    except Exception:
        return set()


def _build_context(recipient_data: dict[str, Any], base_url: Optional[str] = None) -> dict[str, Any]:
    email_val = str(recipient_data.get("email", "") or "").strip()
    raw_name = recipient_data.get("name", "")
    ctx = {
        "email": email_val,
        "name": raw_name.strip() if isinstance(raw_name, str) else (raw_name or ""),
        "unsubscribe_keyword": settings.UNSUBSCRIBE_KEYWORD,
        "unsubscribe_url": build_unsubscribe_url(
            base_url or settings.BASE_URL, email=email_val or "recipient@example.com"
        ),
    }
    # Add all custom fields or root keys (trimming whitespace-only blank cells so `or` fallbacks fire)
    for k, v in recipient_data.items():
        if k not in ctx and v is not None:
            ctx[k] = v.strip() if isinstance(v, str) else v
    custom_fields = recipient_data.get("custom_fields")
    if isinstance(custom_fields, dict):
        for k, v in custom_fields.items():
            if v is not None:
                ctx[k] = v.strip() if isinstance(v, str) else v
    return enrich_render_context(ctx)


class MailMergePreviewRequest(BaseModel):
    subject_template: str
    body_template: str
    format: str = "html"
    recipient: dict[str, Any] = Field(default_factory=dict)


class MailMergePreviewResponse(BaseModel):
    subject: str
    body: str
    format: str
    detected_variables: list[str]
    missing_variables: list[str]
    spintax_variations: int = 1
    error: Optional[str] = None


@router.post("/preview", response_model=MailMergePreviewResponse)
def preview_mail_merge(payload: MailMergePreviewRequest):
    ctx = _build_context(payload.recipient)
    fmt = (payload.format or "html").lower()

    # Detect all variables in both templates
    subject_vars = _detect_template_variables(payload.subject_template)
    body_vars = _detect_template_variables(payload.body_template)
    all_vars = sorted(subject_vars.union(body_vars))

    guarded = find_fallback_guarded_variables(
        payload.subject_template
    ) | find_fallback_guarded_variables(payload.body_template)

    missing = [
        v
        for v in all_vars
        if v not in guarded and (v not in ctx or str(ctx[v]).strip() == "" or ctx[v] is None)
    ]
    spintax_total = min(
        100_000,
        count_spintax_combinations(payload.subject_template)
        * count_spintax_combinations(payload.body_template),
    )

    try:
        seed_base = str(ctx.get("email") or "preview")
        env_subject = _string_env(autoescape=False)
        norm_subj = normalize_template_placeholders(payload.subject_template)
        rendered_subject = " ".join(
            resolve_spintax(
                env_subject.from_string(norm_subj).render(**ctx),
                seed_key=f"subj:{seed_base}",
            ).splitlines()
        ).strip()

        env_body = _string_env(autoescape=(fmt == "html"))
        clean_preview_body = (
            sanitize_merge_variable_html(payload.body_template)
            if fmt == "html"
            else payload.body_template
        )
        norm_body = normalize_template_placeholders(clean_preview_body)
        rendered_body = resolve_spintax(
            env_body.from_string(norm_body).render(**ctx),
            seed_key=f"body:{seed_base}",
        )
        if fmt == "html":
            rendered_body = ensure_uniform_email_html(rendered_body)

        return MailMergePreviewResponse(
            subject=rendered_subject,
            body=rendered_body,
            format=fmt,
            detected_variables=all_vars,
            missing_variables=missing,
            spintax_variations=spintax_total,
            error=None,
        )
    except Exception as e:
        logger.warning("Mail merge preview template error: %s", e)
        return MailMergePreviewResponse(
            subject="",
            body="",
            format=fmt,
            detected_variables=all_vars,
            missing_variables=missing,
            spintax_variations=spintax_total,
            error=str(e),
        )


class VerifyRecipientsPayload(BaseModel):
    recipients: list[dict[str, Any]] = Field(default_factory=list)


@router.post("/verify-recipients")
def verify_recipients_endpoint(payload: VerifyRecipientsPayload):
    """Pre-flight verification for bulk recipients.
    Detects syntax flaws, dead domains without MX records, common typos, and duplicates.
    Automatically expands comma/semicolon-separated multi-email entries.
    """
    if not payload.recipients:
        return {
            "total_processed": 0,
            "deliverable_count": 0,
            "typo_count": 0,
            "undeliverable_count": 0,
            "duplicate_count": 0,
            "bounce_risk_pct": 0,
            "deliverable": [],
            "typos": [],
            "undeliverable": [],
            "duplicates": [],
        }
    expanded: list[dict[str, Any]] = []
    for item in payload.recipients:
        raw_em = str(item.get("email") or "").strip()
        all_ems = _extract_all_emails_from_cell(raw_em)
        if len(all_ems) > 1:
            for em in all_ems:
                clone = dict(item)
                clone["email"] = em
                expanded.append(clone)
        else:
            expanded.append(item)
    return verify_recipients_list(expanded)


_EMAIL_CELL_RE = re.compile(r"([a-zA-Z0-9_.+\-]+@[a-zA-Z0-9\-]+(?:\.[a-zA-Z0-9\-]+)+)")
_CC_BCC_HEADER_RE = re.compile(r"^(?:cc|bcc|cc[\-_ ]?e?mail|bcc[\-_ ]?e?mail)s?$", re.IGNORECASE)
_EMAIL_HEADER_RE = re.compile(
    r"(?:e[\-_ ]?mail|\bmail(?:[\-_ ]?\d+|\b)|email\d+|mail\d+|primary[\-_ ]?mail|secondary[\-_ ]?mail|alt(?:ernate)?[\-_ ]?mail)",
    re.IGNORECASE,
)
_HEADER_KEYWORDS_RE = re.compile(
    r"\b(email|e-mail|mail|email1|email2|email3|name|company|organization|org|poc|contact|role|title|designation|phone|linkedin|website|city|college)\b",
    re.IGNORECASE,
)


def _normalize_tag_key(header: str, fallback_idx: int = 0) -> str:
    cleaned = re.sub(r"[^a-z0-9_]", "_", (header or "").strip().lower())
    cleaned = re.sub(r"_+", "_", cleaned).strip("_")
    return cleaned or f"column_{fallback_idx + 1}"


def _extract_all_emails_from_cell(raw: str) -> list[str]:
    """Extract all valid email addresses from a single cell (comma, semicolon, slash, space, newline, or RFC <addr> separated)."""
    if not raw:
        return []
    matches = _EMAIL_CELL_RE.findall(str(raw))
    out: list[str] = []
    seen: set[str] = set()
    for m in matches:
        clean = m.strip().strip(".,;:").lower()
        if clean and "@" in clean and clean not in seen:
            seen.add(clean)
            out.append(clean)
    return out


def _extract_email_from_cell(raw: str) -> str:
    found = _extract_all_emails_from_cell(raw)
    return found[0] if found else ""


def _build_google_sheet_csv_urls(raw_url: str) -> tuple[list[str], str, Optional[str]]:
    url_str = (raw_url or "").strip()
    if not url_str:
        raise HTTPException(400, "Please provide a Google Sheets link.")
    if url_str.startswith("docs.google.com/"):
        url_str = "https://" + url_str

    parsed = urllib.parse.urlparse(url_str)
    if parsed.scheme not in {"http", "https"} or (parsed.hostname or "").lower() != "docs.google.com":
        raise HTTPException(
            400,
            "Invalid Google Sheets URL. Expected a link from docs.google.com/spreadsheets/...",
        )

    query_params = urllib.parse.parse_qs(parsed.query)
    gid: Optional[str] = (query_params.get("gid") or [None])[0]
    if not gid and parsed.fragment:
        frag_match = re.search(r"(?:^|[?&])gid=(\d+)", parsed.fragment)
        if frag_match:
            gid = frag_match.group(1)

    # 1. Published-to-web link: /spreadsheets/d/e/<PUB_ID>/...
    pub_match = re.search(r"/spreadsheets/d/e/([a-zA-Z0-9\-_]+)", parsed.path)
    if pub_match:
        pub_id = pub_match.group(1)
        params = {"output": "csv"}
        if gid:
            params["gid"] = gid
            params["single"] = "true"
        export_url = f"https://docs.google.com/spreadsheets/d/e/{pub_id}/pub?{urllib.parse.urlencode(params)}"
        return [export_url], pub_id, gid

    # 2. Standard spreadsheet link: /spreadsheets/d/<SHEET_ID>/...
    sheet_match = re.search(r"/spreadsheets/d/([a-zA-Z0-9\-_]+)", parsed.path)
    if not sheet_match:
        raise HTTPException(
            400,
            "Could not detect a Google Spreadsheet ID in the link. Copy the full URL from your browser address bar or Share menu.",
        )

    sheet_id = sheet_match.group(1)
    gid_suffix = f"&gid={urllib.parse.quote(gid)}" if gid else ""
    urls = [
        f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv{gid_suffix}",
        f"https://docs.google.com/spreadsheets/d/{sheet_id}/gviz/tq?tqx=out:csv{gid_suffix}",
    ]
    return urls, sheet_id, gid


def _extract_filename_from_disposition(content_disp: str) -> Optional[str]:
    if not content_disp:
        return None
    utf8_match = re.search(r"filename\*=UTF-8''([^;\r\n]+)", content_disp, re.IGNORECASE)
    if utf8_match:
        name = urllib.parse.unquote(utf8_match.group(1)).strip().strip("\"'")
    else:
        std_match = re.search(r'filename="?([^";\r\n]+)"?', content_disp, re.IGNORECASE)
        name = std_match.group(1).strip() if std_match else ""
    if not name:
        return None
    if name.lower().endswith(".csv"):
        name = name[:-4]
    return name.strip() or None


def _col_letters_to_index(cell_ref: str) -> int:
    letters = "".join(ch for ch in cell_ref if ch.isalpha()).upper()
    if not letters:
        return 0
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


_MAX_XLSX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024


def _read_zip_entry_bounded(zf: zipfile.ZipFile, name: str, remaining: list[int]) -> bytes:
    info = zf.getinfo(name)
    if info.file_size > _MAX_XLSX_UNCOMPRESSED_BYTES or info.file_size > remaining[0]:
        raise HTTPException(413, "Excel (.xlsx) expanded content exceeds safe 32 MB limit.")
    with zf.open(info, "r") as fh:
        data = fh.read(remaining[0] + 1)
    if len(data) > remaining[0]:
        raise HTTPException(413, "Excel (.xlsx) expanded content exceeds safe 32 MB limit.")
    remaining[0] -= len(data)
    return data


def _parse_xlsx_bytes_to_rows(raw_bytes: bytes) -> list[list[str]]:
    """Parse an Excel .xlsx workbook into a 2D list of string cells with zip-bomb protection."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw_bytes))
    except Exception as exc:
        raise HTTPException(400, f"Invalid Excel (.xlsx) file: {exc}") from exc

    remaining = [_MAX_XLSX_UNCOMPRESSED_BYTES]
    with zf:
        names = set(zf.namelist())
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_bytes = _read_zip_entry_bounded(zf, "xl/sharedStrings.xml", remaining)
            if b"<!ENTITY" in ss_bytes or b"<!DOCTYPE" in ss_bytes:
                raise HTTPException(400, "Unsafe XML entities in Excel file.")
            ss_root = ET.fromstring(ss_bytes)
            for si in ss_root.iter():
                if si.tag.endswith("}si") or si.tag == "si":
                    parts: list[str] = []
                    for t_el in si.iter():
                        if (t_el.tag.endswith("}t") or t_el.tag == "t") and t_el.text:
                            parts.append(t_el.text)
                    shared_strings.append("".join(parts))

        sheet_paths = sorted(
            (n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")),
            key=lambda p: int(m.group(1)) if (m := re.search(r"sheet(\d+)\.xml$", p)) else 9999,
        )
        if not sheet_paths:
            raise HTTPException(400, "No worksheets found inside the Excel (.xlsx) file.")

        for sp in sheet_paths:
            sp_bytes = _read_zip_entry_bounded(zf, sp, remaining)
            if b"<!ENTITY" in sp_bytes or b"<!DOCTYPE" in sp_bytes:
                raise HTTPException(400, "Unsafe XML entities in Excel worksheet.")
            ws_root = ET.fromstring(sp_bytes)
            rows_out: list[list[str]] = []
            for row_el in ws_root.iter():
                if not (row_el.tag.endswith("}row") or row_el.tag == "row"):
                    continue
                row_cells: dict[int, str] = {}
                max_col = -1
                next_col = 0
                for c_el in row_el:
                    if not (c_el.tag.endswith("}c") or c_el.tag == "c"):
                        continue
                    ref = c_el.attrib.get("r", "")
                    c_idx = _col_letters_to_index(ref) if ref else next_col
                    next_col = c_idx + 1
                    max_col = max(max_col, c_idx)
                    c_type = c_el.attrib.get("t", "")
                    val_str = ""
                    if c_type == "inlineStr":
                        parts = [
                            t_el.text
                            for t_el in c_el.iter()
                            if (t_el.tag.endswith("}t") or t_el.tag == "t") and t_el.text
                        ]
                        val_str = "".join(parts)
                    else:
                        v_el = next(
                            (ch for ch in c_el if ch.tag.endswith("}v") or ch.tag == "v"),
                            None,
                        )
                        raw_v = (v_el.text or "") if v_el is not None else ""
                        if c_type == "s":
                            try:
                                s_idx = int(raw_v)
                                val_str = shared_strings[s_idx] if 0 <= s_idx < len(shared_strings) else ""
                            except Exception:
                                val_str = raw_v
                        else:
                            val_str = raw_v
                    row_cells[c_idx] = val_str.strip()

                if max_col >= 0:
                    built = [row_cells.get(i, "") for i in range(max_col + 1)]
                    if any(built):
                        rows_out.append(built)
            if rows_out:
                return rows_out
        return []


def _parse_tabular_grid(non_empty_rows: list[list[str]], sheet_title: str) -> dict[str, Any]:
    """Auto-detect headers, multi-email cells (comma/semicolon/newline), and multiple email columns (email1, email2, email3, etc.)."""
    if not non_empty_rows:
        raise HTTPException(400, "The uploaded sheet contains no data rows.")

    max_cols = max(len(r) for r in non_empty_rows)
    padded_rows = [r + [""] * (max_cols - len(r)) for r in non_empty_rows]

    # Check if row 0 itself already contains an email (headerless sheet)
    row0_email_cols = [
        idx for idx, c in enumerate(padded_rows[0]) if bool(_extract_all_emails_from_cell(c))
    ]

    if row0_email_cols:
        headers = []
        name_assigned = False
        email_seq = 0
        for idx in range(max_cols):
            if idx in row0_email_cols:
                email_seq += 1
                headers.append("Email" if len(row0_email_cols) == 1 else f"Email {email_seq}")
            elif not name_assigned:
                headers.append("Name")
                name_assigned = True
            else:
                headers.append(f"Column {idx + 1}")
        data_rows = padded_rows
    else:
        best_idx = 0
        best_score = -1
        scan_limit = min(10, len(padded_rows) - 1)
        for idx in range(max(1, scan_limit)):
            cand = padded_rows[idx]
            if any(bool(_extract_all_emails_from_cell(c)) for c in cand):
                continue
            non_blank_cells = sum(1 for c in cand if c)
            keyword_hits = sum(1 for c in cand if _HEADER_KEYWORDS_RE.search(c))
            next_rows = padded_rows[idx + 1 : idx + 8]
            next_has_emails = sum(
                1 for nr in next_rows if any(bool(_extract_all_emails_from_cell(c)) for c in nr)
            )
            score = (keyword_hits * 5) + (non_blank_cells * 2) + (next_has_emails * 3)
            if idx == 0:
                score += 2
            if score > best_score:
                best_score = score
                best_idx = idx

        header_idx = best_idx
        raw_headers = padded_rows[header_idx]
        data_rows = padded_rows[header_idx + 1 :]

        used_col_indices = [
            col_i
            for col_i in range(max_cols)
            if raw_headers[col_i] or any(dr[col_i] for dr in data_rows)
        ]
        if not used_col_indices:
            raise HTTPException(400, "No usable columns found in the sheet.")

        headers = []
        seen_headers: dict[str, int] = {}
        for pos, col_i in enumerate(used_col_indices):
            h = raw_headers[col_i].strip() or f"Column {pos + 1}"
            lower_h = h.lower()
            if lower_h in seen_headers:
                seen_headers[lower_h] += 1
                h = f"{h} {seen_headers[lower_h]}"
            else:
                seen_headers[lower_h] = 1
            headers.append(h)

        data_rows = [[dr[col_i] for col_i in used_col_indices] for dr in data_rows]

    if not data_rows:
        raise HTTPException(
            400,
            "Sheet has column headers, but no contact rows were found below them.",
        )

    num_cols = len(headers)

    # Detect ALL email columns (email, email1, email2, email3, secondary email, or columns containing email values)
    email_hits_per_col = [
        sum(1 for dr in data_rows if bool(_extract_all_emails_from_cell(dr[c_i])))
        for c_i in range(num_cols)
    ]
    non_empty_per_col = [
        sum(1 for dr in data_rows if dr[c_i].strip())
        for c_i in range(num_cols)
    ]

    email_col_indices: list[int] = []
    for c_i, h in enumerate(headers):
        if _CC_BCC_HEADER_RE.match(h.strip()):
            continue
        header_is_email = bool(_EMAIL_HEADER_RE.search(h))
        hits = email_hits_per_col[c_i]
        non_empty = non_empty_per_col[c_i]
        value_ratio = (hits / non_empty) if non_empty > 0 else 0.0
        if (header_is_email and hits > 0) or (hits > 0 and value_ratio >= 0.2):
            email_col_indices.append(c_i)

    if not email_col_indices:
        best_value_email_col = (
            max(range(num_cols), key=lambda i: email_hits_per_col[i])
            if any(h > 0 for h in email_hits_per_col)
            else 0
        )
        email_col_indices = [best_value_email_col]

    primary_email_idx = email_col_indices[0]
    email_col_set = set(email_col_indices)

    # Auto-detect name column (excluding detected email columns)
    name_idx = next(
        (
            i
            for i, h in enumerate(headers)
            if i not in email_col_set
            and re.match(
                r"^(name|full_name|fullname|first_name|firstname|contact_name|recipient|recipient_name|person_name|poc_name|speaker_name|investor_name)$",
                h.strip(),
                re.IGNORECASE,
            )
        ),
        -1,
    )
    if name_idx == -1:
        name_idx = next(
            (
                i
                for i, h in enumerate(headers)
                if i not in email_col_set
                and re.match(r"^(poc|contact_person|person|founder|lead|speaker|investor)$", h.strip(), re.IGNORECASE)
            ),
            -1,
        )
    if name_idx == -1:
        name_idx = next(
            (
                i
                for i, h in enumerate(headers)
                if i not in email_col_set
                and re.search(r"name", h, re.IGNORECASE)
                and not re.search(r"company|org|domain|file|firm|startup", h, re.IGNORECASE)
            ),
            -1,
        )
    if name_idx == -1:
        name_idx = next(
            (i for i, h in enumerate(headers) if i not in email_col_set and re.search(r"name", h, re.IGNORECASE)),
            -1,
        )

    header_tags = [_normalize_tag_key(h, idx) for idx, h in enumerate(headers)]
    tag_list: list[str] = []
    for t in ["name", "email", *header_tags]:
        if t and t not in tag_list:
            tag_list.append(t)

    recipients: list[dict[str, Any]] = []
    skipped_rows = 0
    rows_with_valid_email = 0

    for row_idx, dr in enumerate(data_rows):
        row_emails: list[str] = []
        seen_in_row: set[str] = set()
        for ec_i in email_col_indices:
            if ec_i < len(dr):
                for em in _extract_all_emails_from_cell(dr[ec_i]):
                    if em not in seen_in_row:
                        seen_in_row.add(em)
                        row_emails.append(em)

        # Fallback scan across other non-CC/BCC cells in this row if primary email columns were blank
        if not row_emails:
            for c_i, cell_val in enumerate(dr):
                if c_i in email_col_set or (c_i < len(headers) and _CC_BCC_HEADER_RE.match(headers[c_i].strip())):
                    continue
                for em in _extract_all_emails_from_cell(cell_val):
                    if em not in seen_in_row:
                        seen_in_row.add(em)
                        row_emails.append(em)

        if not row_emails:
            skipped_rows += 1
            continue

        rows_with_valid_email += 1
        raw_name = dr[name_idx].strip() if (name_idx != -1 and name_idx < len(dr)) else ""
        person_group = f"row_{row_idx + 1}"

        base_fields: dict[str, str] = {}
        for c_i, h in enumerate(headers):
            val = dr[c_i].strip() if c_i < len(dr) else ""
            norm_key = header_tags[c_i]
            base_fields[norm_key] = val
            # Also store original header key so {{ Company }} / {{ Firm }} works regardless of casing
            clean_orig = h.strip()
            if clean_orig and clean_orig not in base_fields:
                base_fields[clean_orig] = val
            legacy_key = re.sub(r"[^a-z0-9_]", "_", h.lower())
            if legacy_key and legacy_key not in base_fields:
                base_fields[legacy_key] = val

        for extracted_email in row_emails:
            resolved_name = raw_name or extracted_email.split("@")[0]
            custom_fields = dict(base_fields)
            custom_fields["email"] = extracted_email
            custom_fields["name"] = raw_name if raw_name else resolved_name
            custom_fields["_person_group"] = person_group
            if len(row_emails) > 1:
                custom_fields["_all_row_emails"] = ", ".join(row_emails)

            recipients.append({
                "email": extracted_email,
                "name": resolved_name,
                "custom_fields": custom_fields,
            })

    if not recipients:
        raise HTTPException(
            400,
            f"No valid email addresses were detected in '{sheet_title}'. Ensure your sheet has at least one column containing recipient emails.",
        )

    detected_email_col_names = [headers[i] for i in email_col_indices if 0 <= i < len(headers)]
    email_col_label = ", ".join(detected_email_col_names) if detected_email_col_names else "Email"

    return {
        "ok": True,
        "sheet_title": sheet_title,
        "headers": headers,
        "raw_rows": data_rows[:2000],
        "email_column": email_col_label,
        "email_columns": detected_email_col_names,
        "name_column": headers[name_idx] if 0 <= name_idx < len(headers) else None,
        "available_tags": tag_list,
        "recipients": recipients,
        "total_rows": len(data_rows),
        "rows_with_email": rows_with_valid_email,
        "valid_recipients": len(recipients),
        "expanded_extra_emails": max(0, len(recipients) - rows_with_valid_email),
        "skipped_rows": skipped_rows,
    }


def _parse_sheet_csv_rows(csv_text: str, sheet_title: str) -> dict[str, Any]:
    cleaned_text = csv_text.lstrip("\ufeff").strip()
    if not cleaned_text:
        raise HTTPException(400, "The sheet or CSV file appears to be empty.")

    sample = "\n".join(cleaned_text.splitlines()[:10])
    delimiter = ","
    try:
        sniffed = csv.Sniffer().sniff(sample, delimiters=",\t;")
        delimiter = sniffed.delimiter
    except Exception:
        delimiter = ","

    reader = csv.reader(io.StringIO(cleaned_text), delimiter=delimiter)
    non_empty_rows: list[list[str]] = []
    for raw_row in reader:
        trimmed = [cell.strip() for cell in raw_row]
        if any(trimmed):
            non_empty_rows.append(trimmed)

    return _parse_tabular_grid(non_empty_rows, sheet_title)


class ParseTabularFilePayload(BaseModel):
    filename: str
    content_b64: str = Field(max_length=21_000_000)


@router.post("/parse-file")
def parse_tabular_file_endpoint(
    payload: ParseTabularFilePayload,
    current_user: User = Depends(get_current_user),
):
    """Parse an uploaded .csv, .tsv, or .xlsx Excel file with multi-email cell and multi-email column expansion."""
    fname = (payload.filename or "Uploaded_Contacts.csv").strip()
    if len(payload.content_b64) > 21_000_000:
        raise HTTPException(413, "Uploaded file exceeds the 15 MB limit.")
    try:
        raw_bytes = base64.b64decode(payload.content_b64, validate=False)
    except Exception as exc:
        raise HTTPException(400, f"Could not decode uploaded file: {exc}") from exc

    if len(raw_bytes) > 15 * 1024 * 1024:
        raise HTTPException(400, "Uploaded file exceeds the 15 MB limit.")

    low_name = fname.lower()
    if low_name.endswith(".xlsx") or raw_bytes[:2] == b"PK":
        grid = _parse_xlsx_bytes_to_rows(raw_bytes)
        return _parse_tabular_grid(grid, fname)

    if b"\x00" in raw_bytes[:4096]:
        raise HTTPException(400, "Unsupported binary file format. Please upload CSV, TSV, or XLSX.")
    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw_bytes.decode("cp1252", errors="replace")
    return _parse_sheet_csv_rows(text, fname)


class _SafeGoogleRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        from urllib.parse import urlparse
        parsed = urlparse(newurl)
        host = (parsed.hostname or "").lower()
        if parsed.scheme != "https" or not (
            host == "docs.google.com"
            or host.endswith(".googleusercontent.com")
            or host == "accounts.google.com"
        ):
            raise urllib.error.HTTPError(newurl, 403, f"Blocked redirect to untrusted host: {host}", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_GOOGLE_SHEET_OPENER = urllib.request.build_opener(_SafeGoogleRedirectHandler())


class GoogleSheetFetchPayload(BaseModel):
    sheet_url: str


@router.post("/fetch-google-sheet")
def fetch_google_sheet_endpoint(payload: GoogleSheetFetchPayload):
    """Fetch a shared Google Sheet link directly, auto-detect columns, email, name,
    and merge tags, and return parsed mail-merge recipients ready for outreach.
    """
    export_urls, sheet_id, gid = _build_google_sheet_csv_urls(payload.sheet_url)

    csv_bytes: Optional[bytes] = None
    sheet_title: Optional[str] = None
    last_err: Optional[str] = None

    for candidate_url in export_urls:
        req = urllib.request.Request(
            candidate_url,
            headers={
                "User-Agent": "Mozilla/5.0 (compatible; MailMergePortal/1.0)",
                "Accept": "text/csv,text/plain,*/*",
            },
        )
        try:
            with _GOOGLE_SHEET_OPENER.open(req, timeout=15) as resp:
                content_type = (resp.headers.get("Content-Type") or "").lower()
                final_url = (resp.geturl() or "").lower()
                raw_data = resp.read(10 * 1024 * 1024 + 1)
                if len(raw_data) > 10 * 1024 * 1024:
                    raise HTTPException(400, "Google Sheet exceeds the 10 MB import limit.")

                preview_head = raw_data[:512].lstrip().lower()
                if (
                    "accounts.google.com" in final_url
                    or "text/html" in content_type
                    or preview_head.startswith(b"<!doctype html")
                    or preview_head.startswith(b"<html")
                ):
                    last_err = "private_or_html"
                    continue

                csv_bytes = raw_data
                disp = resp.headers.get("Content-Disposition") or ""
                sheet_title = _extract_filename_from_disposition(disp)
                break
        except HTTPException:
            raise
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                last_err = "private_or_html"
            elif e.code == 404:
                raise HTTPException(
                    404,
                    "Google Sheet not found (404). Please check that the spreadsheet link is valid.",
                )
            else:
                last_err = f"HTTP {e.code}"
        except urllib.error.URLError as e:
            last_err = f"Network error reaching Google Sheets: {e.reason}"
        except Exception as e:
            last_err = str(e)

    if csv_bytes is None:
        if last_err == "private_or_html":
            raise HTTPException(
                400,
                "This Google Sheet is restricted. Open the sheet → click Share → set General access to 'Anyone with the link' (Viewer), then import again.",
            )
        raise HTTPException(
            400,
            f"Unable to load Google Sheet ({last_err or 'unknown error'}). Ensure the link is shared with 'Anyone with the link'.",
        )

    try:
        csv_text = csv_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        csv_text = csv_bytes.decode("latin-1", errors="replace")

    resolved_title = sheet_title or f"Google Sheet ({sheet_id[:8]})"
    result = _parse_sheet_csv_rows(csv_text, resolved_title)
    result["spreadsheet_id"] = sheet_id
    result["gid"] = gid
    return result


class AnalyzeSpamPayload(BaseModel):
    subject: str = ""
    body: str = ""


@router.post("/analyze-spam")
def analyze_spam_endpoint(
    payload: AnalyzeSpamPayload,
    db: Session = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    """Analyze subject and body for spam keywords, all-caps, missing unsubscribe, and HTTPS/domain alignment."""
    creds = resolve_user_sending_creds(db, current_user)
    return analyze_spam_risk(
        payload.subject,
        payload.body,
        sender_email=creds.get("sender_email"),
        base_url=resolve_base_url(db),
    )


class AttachmentItem(BaseModel):
    filename: str
    content_type: str = "application/octet-stream"
    content_b64: str


def _validate_attachments(attachments: Optional[list[AttachmentItem]]) -> Optional[list[dict]]:
    if not attachments:
        return None
    total_bytes = 0
    cleaned: list[dict] = []
    for att in attachments:
        try:
            raw = base64.b64decode(att.content_b64, validate=True)
        except Exception:
            raise HTTPException(400, f"Invalid attachment encoding for {att.filename}")
        total_bytes += len(raw)
        if total_bytes > 15 * 1024 * 1024:
            raise HTTPException(400, "Total attachment size cannot exceed 15 MB.")
        cleaned.append({
            "filename": att.filename.strip() or "attachment",
            "content_type": att.content_type or "application/octet-stream",
            "content_b64": att.content_b64,
        })
    return cleaned or None


class MailMergeTestRequest(BaseModel):
    test_email: str
    subject_template: str
    body_template: str
    format: str = "html"
    recipient_data: dict[str, Any] = Field(default_factory=dict)
    attachments: Optional[list[AttachmentItem]] = None


@router.post("/send-test")
def send_test_email(
    payload: MailMergeTestRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ctx = _build_context(payload.recipient_data)
    fmt = (payload.format or "html").lower()

    try:
        seed_base = str(payload.test_email or ctx.get("email") or "test")
        env_subject = _string_env(autoescape=False)
        norm_subj = normalize_template_placeholders(payload.subject_template)
        subject = " ".join(
            resolve_spintax(
                env_subject.from_string(norm_subj).render(**ctx),
                seed_key=f"subj:{seed_base}",
            ).splitlines()
        ).strip()

        env_body = _string_env(autoescape=(fmt == "html"))
        clean_test_body = (
            sanitize_merge_variable_html(payload.body_template)
            if fmt == "html"
            else payload.body_template
        )
        norm_body = normalize_template_placeholders(clean_test_body)
        body = resolve_spintax(
            env_body.from_string(norm_body).render(**ctx),
            seed_key=f"body:{seed_base}",
        )
        if fmt == "html":
            body = ensure_uniform_email_html(body)
    except Exception as e:
        raise HTTPException(400, f"Template render error: {e}")

    creds = resolve_user_sending_creds(db, current_user)
    cleaned_attachments = _validate_attachments(payload.attachments)

    try:
        msg_id, thread_id = send_email(
            to_email=payload.test_email,
            subject=f"[TEST] {subject}",
            body=body,
            format=fmt,
            creds=creds,
            attachments=cleaned_attachments,
        )
        return {
            "ok": True,
            "message_id": msg_id,
            "thread_id": thread_id,
            "sent_to": payload.test_email,
            "subject": f"[TEST] {subject}",
            "sent_from": creds.get("sender_email") if creds else None,
        }
    except Exception as e:
        logger.exception("Failed to send test email")
        raise HTTPException(500, f"Failed to send email: {e}")


class RecipientItem(BaseModel):
    email: str
    name: Optional[str] = None
    custom_fields: dict[str, Any] = Field(default_factory=dict)


class FollowUpStepPayload(BaseModel):
    delay_days: int = Field(default=3, ge=1, le=60)
    body_template: str
    subject_template: Optional[str] = None
    condition: str = "no_reply"  # "no_reply" or "not_opened"


class MailMergeExecuteRequest(BaseModel):
    campaign_name: Optional[str] = None
    subject_template: str
    body_template: str
    format: str = "html"
    recipients: list[RecipientItem]
    save_contacts: bool = True
    send_mode: str = "immediate"  # "immediate" or "queue"
    scheduled_at: Optional[str] = None
    filter_invalid: bool = True  # Safeguard against hard bounces and non-existent domains
    cc: Optional[str] = None
    bcc: Optional[str] = None
    attachments: Optional[list[AttachmentItem]] = None
    draft_id: Optional[int] = None
    sheet_url: Optional[str] = None
    sheet_sync_enabled: bool = False
    source_name: Optional[str] = None
    source_headers: Optional[list[str]] = None
    source_rows: Optional[list[list[Any]]] = None
    follow_ups: list[FollowUpStepPayload] = Field(default_factory=list)


@router.post("/execute")
def execute_mail_merge(
    payload: MailMergeExecuteRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not payload.recipients:
        raise HTTPException(400, "Recipients list cannot be empty")

    fmt = (payload.format or "html").lower()
    now_str = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
    raw_title = (
        payload.campaign_name.strip()
        if payload.campaign_name and payload.campaign_name.strip()
        else payload.subject_template.strip()
    )
    if raw_title:
        cleaned_title = re.sub(
            r"\{\{\s*([A-Za-z0-9_ \-./]+?)(?:\s*\|\s*[^}]*|\s+or\s+[^}]*)?\s*\}\}",
            lambda m: f"[{m.group(1).strip()}]",
            raw_title,
        )
        cleaned_title = resolve_spintax(cleaned_title, seed_key="campaign-title").strip()
        display_title = cleaned_title[:80] or f"Mail Merge ({datetime.utcnow().strftime('%b %d, %H:%M')})"
    else:
        display_title = f"Mail Merge ({datetime.utcnow().strftime('%b %d, %H:%M')})"

    # 1. Create unique Template (sanitizing any leaked inline span/font styles around merge variables)
    clean_initial_body = (
        sanitize_merge_variable_html(payload.body_template)
        if fmt == "html"
        else payload.body_template
    )
    unique_tpl_name = f"Mail Merge: {display_title} [{secrets.token_hex(4)}]"
    template = Template(
        name=unique_tpl_name,
        subject_template=payload.subject_template,
        body=clean_initial_body,
        format=fmt,
        file_path="",
    )
    db.add(template)
    db.flush()

    cleaned_attachments = _validate_attachments(payload.attachments)
    clean_sheet_url = (payload.sheet_url or "").strip() or None
    parsed_sheet_id, parsed_sheet_gid = parse_google_sheet_id_and_gid(clean_sheet_url)
    enable_sheet_sync = bool(payload.sheet_sync_enabled and parsed_sheet_id)

    valid_follow_ups = [
        fu for fu in (payload.follow_ups or []) if (fu.body_template or "").strip()
    ]

    # Build source dataset snapshot so Admins can inspect/export the exact sheet/Excel/CSV used
    clean_source_name = (payload.source_name or "").strip() or None
    if clean_sheet_url:
        resolved_source_type = "google_sheet"
        if not clean_source_name:
            clean_source_name = "Google Sheet"
    elif clean_source_name and clean_source_name.lower().endswith(".xlsx"):
        resolved_source_type = "excel"
    elif clean_source_name:
        resolved_source_type = "csv"
    else:
        resolved_source_type = "manual"
        clean_source_name = "Recipients List"

    snap_headers: list[str] = [str(h).strip() for h in (payload.source_headers or []) if str(h).strip()]
    snap_rows: list[list[str]] = []
    if snap_headers and payload.source_rows:
        hlen = len(snap_headers)
        for raw_r in payload.source_rows[:3000]:
            if isinstance(raw_r, (list, tuple)):
                str_r = ["" if cell is None else str(cell) for cell in raw_r[:hlen]]
                if len(str_r) < hlen:
                    str_r.extend([""] * (hlen - len(str_r)))
                snap_rows.append(str_r)
    else:
        # Reconstruct tabular snapshot from payload.recipients + custom_fields
        if not snap_headers:
            discovered: list[str] = ["Email", "Name"]
            seen_low = {"email", "name"}
            for rec in payload.recipients[:1000]:
                for k in (rec.custom_fields or {}).keys():
                    ks = str(k).strip()
                    if not ks or ks.startswith("_") or ks.lower() in seen_low:
                        continue
                    norm_ks = _normalize_tag_key(ks)
                    if norm_ks in seen_low:
                        continue
                    seen_low.add(ks.lower())
                    seen_low.add(norm_ks)
                    discovered.append(ks)
            snap_headers = discovered
        for rec in payload.recipients[:3000]:
            cf_map = rec.custom_fields or {}
            built_row: list[str] = []
            for h_idx, h_name in enumerate(snap_headers):
                h_low = h_name.strip().lower()
                h_norm = _normalize_tag_key(h_name, h_idx)
                if h_low == "email":
                    val = rec.email
                elif h_low == "name":
                    val = rec.name or cf_map.get("name") or ""
                else:
                    val = cf_map.get(h_name)
                    if val is None:
                        val = cf_map.get(h_norm, "")
                built_row.append("" if val is None else str(val))
            snap_rows.append(built_row)

    # 2. Create Campaign bound to current_user
    campaign = Campaign(
        name=display_title,
        status=CampaignStatus.active,
        thread_emails=len(valid_follow_ups) > 0,
        user_id=current_user.id if current_user else None,
        attachments=cleaned_attachments,
        sheet_url=clean_sheet_url,
        sheet_id=parsed_sheet_id,
        sheet_gid=parsed_sheet_gid,
        sheet_sync_enabled=enable_sheet_sync,
        source_type=resolved_source_type,
        source_name=clean_source_name,
        source_data={"headers": snap_headers, "rows": snap_rows},
    )
    db.add(campaign)
    db.flush()

    # 3. Create initial CampaignStep (order=0) + any automated Follow-Up CampaignSteps
    step = CampaignStep(
        campaign_id=campaign.id,
        order=0,
        template_id=template.id,
        day_offset=0,
        condition="always",
    )
    db.add(step)
    db.flush()

    for idx, fu in enumerate(valid_follow_ups, start=1):
        fu_subj = (
            fu.subject_template.strip()
            if fu.subject_template and fu.subject_template.strip()
            else f"Re: {payload.subject_template}"
        )
        clean_fu_body = (
            sanitize_merge_variable_html(fu.body_template)
            if fmt == "html"
            else fu.body_template
        )
        fu_tpl = Template(
            name=f"Mail Merge: {display_title} (Step {idx + 1}) [{secrets.token_hex(4)}]",
            subject_template=fu_subj,
            body=clean_fu_body,
            format=fmt,
            file_path="",
        )
        db.add(fu_tpl)
        db.flush()

        cond = fu.condition if fu.condition in {"no_reply", "not_opened"} else "no_reply"
        db.add(
            CampaignStep(
                campaign_id=campaign.id,
                order=idx,
                template_id=fu_tpl.id,
                day_offset=max(1, int(fu.delay_days or 3)),
                condition=cond,
            )
        )
    if valid_follow_ups:
        db.flush()

    # 4. Enroll recipients and create ScheduledSends (expanding any multi-email entries cleanly)
    now = datetime.utcnow()
    send_ids: list[int] = []
    skipped_count = 0

    expanded_recipient_items: list[RecipientItem] = []
    for raw_idx, r in enumerate(payload.recipients):
        cf_existing = dict(r.custom_fields or {})
        already_expanded = bool(cf_existing.get("_person_group"))
        extracted_list = _extract_all_emails_from_cell(r.email)
        # If not already expanded by sheet/file parser, also inspect any email1/email2/email3 custom_fields
        if not already_expanded and cf_existing:
            for k, v in cf_existing.items():
                if str(k).startswith("_"):
                    continue
                if _EMAIL_HEADER_RE.search(str(k)) and not _CC_BCC_HEADER_RE.match(str(k)):
                    for em in _extract_all_emails_from_cell(str(v or "")):
                        if em not in extracted_list:
                            extracted_list.append(em)

        if not extracted_list:
            skipped_count += 1
            continue

        group_id = str(cf_existing.get("_person_group") or f"exec_row_{raw_idx + 1}")
        for em in extracted_list:
            cf_clone = dict(cf_existing)
            cf_clone["email"] = em
            cf_clone["_person_group"] = group_id
            expanded_recipient_items.append(
                RecipientItem(
                    email=em,
                    name=r.name,
                    custom_fields=cf_clone,
                )
            )

    seen_exec_emails: set[str] = set()
    for r in expanded_recipient_items:
        clean_email = r.email.strip().lower()
        if not clean_email or "@" not in clean_email:
            skipped_count += 1
            continue
        if clean_email in seen_exec_emails:
            skipped_count += 1
            continue
        seen_exec_emails.add(clean_email)

        if payload.filter_invalid:
            ver = verify_single_email(clean_email)
            if not ver["is_valid"]:
                logger.info(
                    "Deliverability safeguard: skipped invalid/undeliverable email %s: %s",
                    clean_email, ver["reason"]
                )
                skipped_count += 1
                continue

        # Prepare custom fields including optional CC/BCC
        row_cf = dict(r.custom_fields or {})
        if payload.cc and payload.cc.strip():
            row_cf["_cc"] = payload.cc.strip()
        else:
            row_cf.pop("_cc", None)
        if payload.bcc and payload.bcc.strip():
            row_cf["_bcc"] = payload.bcc.strip()
        else:
            row_cf.pop("_bcc", None)

        # Find or create contact
        contact = db.scalar(select(Contact).where(Contact.email == clean_email))
        if not contact:
            contact = Contact(
                email=clean_email,
                name=r.name.strip() if r.name else None,
                custom_fields=row_cf,
                stage=ContactStage.new,
                source="mail_merge",
                user_id=current_user.id,
            )
            db.add(contact)
            db.flush()
        else:
            if payload.save_contacts:
                if r.name and not contact.name:
                    contact.name = r.name.strip()
                merged_cf = dict(contact.custom_fields or {})
                merged_cf.update(row_cf)
                if not payload.cc:
                    merged_cf.pop("_cc", None)
                if not payload.bcc:
                    merged_cf.pop("_bcc", None)
                contact.custom_fields = merged_cf
                db.flush()

        if contact.unsubscribed:
            skipped_count += 1
            continue

        # Reuse existing enrollment if this email appears multiple times in the CSV
        # so every row in the uploaded CSV still receives its mail.
        existing_enr = db.scalar(
            select(Enrollment).where(
                Enrollment.contact_id == contact.id,
                Enrollment.campaign_id == campaign.id,
            )
        )
        if existing_enr:
            enrollment = existing_enr
        else:
            enrollment = Enrollment(
                contact_id=contact.id,
                campaign_id=campaign.id,
                status=EnrollmentStatus.active,
                stage=RecipientStage.pending,
            )
            db.add(enrollment)
            db.flush()

        # Send time
        if payload.send_mode == "immediate":
            send_at = now
        elif payload.scheduled_at:
            try:
                parsed_dt = datetime.fromisoformat(payload.scheduled_at.replace("Z", "+00:00"))
                if parsed_dt.tzinfo is not None:
                    parsed_dt = parsed_dt.astimezone(timezone.utc).replace(tzinfo=None)
                send_at = parsed_dt
            except Exception:
                send_at = _jittered_send_at(now, db)
        else:
            send_at = _jittered_send_at(now, db)

        send = ScheduledSend(
            enrollment_id=enrollment.id,
            step_id=step.id,
            send_at=send_at,
            status=SendStatus.pending,
        )
        db.add(send)
        db.flush()
        send_ids.append(send.id)

    # Remove the saved Mail Merge Draft if this send originated from a draft
    if payload.draft_id is not None:
        draft_obj = db.get(MailMergeDraft, payload.draft_id)
        if draft_obj and (
            current_user is None
            or draft_obj.user_id is None
            or draft_obj.user_id == current_user.id
        ):
            db.delete(draft_obj)

    # 5. Safe sending: cap immediate burst to <=25/hr (ONLY during corporate working hours)
    #    and user's matured daily quota, and distribute all remaining or after-hours emails
    #    into multi-hour corporate-window batches starting at 9:00 AM BEFORE committing.
    immediate_ids: list[int] = []
    queued_ids: list[int] = []

    scheduled_base_utc: Optional[datetime] = None
    is_future_day_schedule = False
    if payload.send_mode != "immediate" and payload.scheduled_at:
        try:
            parsed_sched = datetime.fromisoformat(payload.scheduled_at.replace("Z", "+00:00"))
            if parsed_sched.tzinfo is not None:
                parsed_sched = parsed_sched.astimezone(timezone.utc)
            else:
                parsed_sched = parsed_sched.replace(tzinfo=timezone.utc)
            now_utc_aware = datetime.now(timezone.utc)
            if parsed_sched > now_utc_aware:
                scheduled_base_utc = parsed_sched
                is_future_day_schedule = parsed_sched.date() > now_utc_aware.date()
        except Exception:
            scheduled_base_utc = None

    plan = compute_safe_schedule_plan(
        db,
        len(send_ids),
        now_utc=scheduled_base_utc,
        sent_today=0 if is_future_day_schedule else None,
        sent_last_hour=0 if scheduled_base_utc is not None else None,
        user=current_user,
        allow_immediate=(payload.send_mode == "immediate"),
    )

    if send_ids:
        immediate_limit = plan["immediate_count"] if payload.send_mode == "immediate" else 0
        immediate_ids = send_ids[:immediate_limit]
        queued_ids = send_ids[immediate_limit:]
        slots = plan["scheduled_slots_utc"]

        if queued_ids and slots:
            queued_rows = db.scalars(
                select(ScheduledSend).where(ScheduledSend.id.in_(queued_ids))
            ).all()
            row_by_id = {r.id: r for r in queued_rows}
            for idx, sid in enumerate(queued_ids):
                row = row_by_id.get(sid)
                if row and idx < len(slots):
                    row.send_at = slots[idx]

    db.commit()
    invalidate_analytics_cache()
    if campaign.sheet_sync_enabled and campaign.sheet_id:
        enqueue_campaign_sheet_sync(campaign.id)

    if immediate_ids:
        blast_pending_sends(immediate_ids)

    return {
        "ok": True,
        "campaign_id": campaign.id,
        "campaign_name": campaign.name,
        "total_recipients": len(expanded_recipient_items) or len(payload.recipients),
        "scheduled_sends": len(send_ids),
        "immediate_count": len(immediate_ids),
        "queued_count": len(queued_ids),
        "daily_cap": plan["daily_cap"],
        "in_office_hours_now": plan["in_office_hours_now"],
        "office_hours_label": plan["office_hours_label"],
        "first_send_label": plan.get("first_send_label"),
        "estimated_days": plan["estimated_days"],
        "estimated_completion_label": plan["estimated_completion_label"],
        "estimated_duration_label": plan["estimated_duration_label"],
        "skipped": skipped_count,
        "send_mode": payload.send_mode,
        "follow_up_steps": len(valid_follow_ups),
    }


@router.get("/estimate")
def estimate_mail_merge_schedule(
    count: int = 0,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    plan = compute_safe_schedule_plan(db, max(0, count), user=current_user)
    plan.pop("scheduled_slots_utc", None)
    return plan


class MailMergeDraftPayload(BaseModel):
    subject: str = ""
    body: str = ""
    cc: Optional[str] = None
    bcc: Optional[str] = None
    source_name: Optional[str] = None
    sheet_url: Optional[str] = None
    sheet_sync_enabled: bool = False
    headers: list[str] = Field(default_factory=list)
    recipients: list[dict[str, Any]] = Field(default_factory=list)
    available_tags: list[str] = Field(default_factory=lambda: ["name", "email"])
    attachments: Optional[list[dict[str, Any]]] = None
    follow_ups: list[dict[str, Any]] = Field(default_factory=list)


def _plain_body_snippet(html_or_text: str, max_len: int = 140) -> str:
    if not html_or_text:
        return ""
    try:
        cleaned = re.sub(
            r'<div[^>]*data-signature=["\']true["\'][^>]*>[\s\S]*?</div>',
            "",
            html_or_text,
            flags=re.IGNORECASE,
        )
        text = BeautifulSoup(cleaned, "html.parser").get_text(" ", strip=True)
        return text[:max_len]
    except Exception:
        return re.sub(r"<[^>]+>", " ", html_or_text).strip()[:max_len]


def _serialize_draft(d: MailMergeDraft, include_full: bool = True) -> dict[str, Any]:
    recips = d.recipients if isinstance(d.recipients, list) else []
    data: dict[str, Any] = {
        "id": d.id,
        "user_id": d.user_id,
        "subject": d.subject or "",
        "snippet": _plain_body_snippet(d.body or ""),
        "cc": d.cc,
        "bcc": d.bcc,
        "source_name": d.source_name,
        "sheet_url": d.sheet_url,
        "sheet_sync_enabled": bool(d.sheet_sync_enabled),
        "headers": d.headers if isinstance(d.headers, list) else [],
        "available_tags": d.available_tags if isinstance(d.available_tags, list) else ["name", "email"],
        "recipients_count": len(recips),
        "attachments_count": len(d.attachments) if isinstance(d.attachments, list) else 0,
        "follow_ups_count": len(d.follow_ups) if isinstance(d.follow_ups, list) else 0,
        "created_at": d.created_at.isoformat() if d.created_at else "",
        "updated_at": d.updated_at.isoformat() if d.updated_at else "",
    }
    if include_full:
        data["body"] = d.body or ""
        data["recipients"] = recips
        data["attachments"] = d.attachments if isinstance(d.attachments, list) else []
        data["follow_ups"] = d.follow_ups if isinstance(d.follow_ups, list) else []
    return data


@router.get("/drafts")
def list_mail_merge_drafts(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    q = (
        select(MailMergeDraft)
        .where(MailMergeDraft.user_id == current_user.id)
        .order_by(MailMergeDraft.updated_at.desc())
    )
    rows = db.scalars(q).all()
    return [_serialize_draft(d, include_full=True) for d in rows]


@router.get("/drafts/{draft_id}")
def get_mail_merge_draft(
    draft_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    d = db.get(MailMergeDraft, draft_id)
    if not d:
        raise HTTPException(404, "Draft not found")
    if current_user.role != UserRole.admin and d.user_id != current_user.id:
        raise HTTPException(403, "Not authorized to view this draft")
    return _serialize_draft(d, include_full=True)


@router.post("/drafts")
def create_mail_merge_draft(
    payload: MailMergeDraftPayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    now = datetime.utcnow()
    d = MailMergeDraft(
        user_id=current_user.id,
        subject=payload.subject or "",
        body=payload.body or "",
        cc=(payload.cc or "").strip() or None,
        bcc=(payload.bcc or "").strip() or None,
        source_name=(payload.source_name or "").strip() or None,
        sheet_url=(payload.sheet_url or "").strip() or None,
        sheet_sync_enabled=bool(payload.sheet_sync_enabled),
        headers=payload.headers or [],
        recipients=payload.recipients or [],
        available_tags=payload.available_tags or ["name", "email"],
        attachments=payload.attachments or None,
        follow_ups=payload.follow_ups or [],
        created_at=now,
        updated_at=now,
    )
    db.add(d)
    db.commit()
    db.refresh(d)
    return _serialize_draft(d, include_full=True)


@router.put("/drafts/{draft_id}")
def update_mail_merge_draft(
    draft_id: int,
    payload: MailMergeDraftPayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    d = db.get(MailMergeDraft, draft_id)
    if not d:
        raise HTTPException(404, "Draft not found")
    if current_user.role != UserRole.admin and d.user_id != current_user.id:
        raise HTTPException(403, "Not authorized to update this draft")

    d.subject = payload.subject or ""
    d.body = payload.body or ""
    d.cc = (payload.cc or "").strip() or None
    d.bcc = (payload.bcc or "").strip() or None
    d.source_name = (payload.source_name or "").strip() or None
    d.sheet_url = (payload.sheet_url or "").strip() or None
    d.sheet_sync_enabled = bool(payload.sheet_sync_enabled)
    d.headers = payload.headers or []
    d.recipients = payload.recipients or []
    d.available_tags = payload.available_tags or ["name", "email"]
    d.attachments = payload.attachments or None
    d.follow_ups = payload.follow_ups or []
    d.updated_at = datetime.utcnow()

    db.commit()
    db.refresh(d)
    return _serialize_draft(d, include_full=True)


@router.delete("/drafts/{draft_id}")
def delete_mail_merge_draft(
    draft_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    d = db.get(MailMergeDraft, draft_id)
    if not d:
        raise HTTPException(404, "Draft not found")
    if current_user.role != UserRole.admin and d.user_id != current_user.id:
        raise HTTPException(403, "Not authorized to delete this draft")
    db.delete(d)
    db.commit()
    return {"ok": True, "deleted_id": draft_id}


@router.get("/inbox")
def list_inbox_replies(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return received email replies strictly scoped to current_user's campaigns (or all for admin)."""
    try:
        poll_replies_if_stale(db)
    except Exception:
        db.rollback()

    if current_user.role == UserRole.admin:
        q = (
            select(Event, Contact, ScheduledSend, Enrollment, Campaign)
            .join(Contact, Event.contact_id == Contact.id)
            .outerjoin(ScheduledSend, Event.send_id == ScheduledSend.id)
            .outerjoin(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .outerjoin(Campaign, Enrollment.campaign_id == Campaign.id)
            .where(Event.type == EventType.replied)
            .order_by(Event.created_at.desc())
            .limit(200)
        )
    else:
        q = (
            select(Event, Contact, ScheduledSend, Enrollment, Campaign)
            .join(Contact, Event.contact_id == Contact.id)
            .join(ScheduledSend, Event.send_id == ScheduledSend.id)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .join(Campaign, Enrollment.campaign_id == Campaign.id)
            .where(Event.type == EventType.replied, Campaign.user_id == current_user.id)
            .order_by(Event.created_at.desc())
            .limit(200)
        )
    rows = db.execute(q).all()

    items = []
    for ev, contact, send, enr, camp in rows:
        ev_data = ev.data if isinstance(ev.data, dict) else {}
        ev_subj = (ev_data.get("subject") or "").strip()
        if ev_subj:
            reply_subj = ev_subj
        else:
            base_subj = (send.sent_subject if send and send.sent_subject else None) or (
                camp.name if camp else "Mail Merge"
            )
            reply_subj = (
                base_subj
                if base_subj.lstrip().lower().startswith("re:")
                else f"Re: {base_subj}"
            )
        full_body = ev_data.get("body_text") or ev_data.get("snippet") or ""
        items.append({
            "event_id": ev.id,
            "contact_id": contact.id,
            "contact_email": ev_data.get("from") or contact.email,
            "contact_name": contact.name,
            "contact_stage": contact.stage.value if hasattr(contact.stage, "value") else str(contact.stage),
            "campaign_id": camp.id if camp else None,
            "campaign_name": camp.name if camp else None,
            "enrollment_id": enr.id if enr else None,
            "send_id": send.id if send else None,
            "subject": reply_subj,
            "snippet": ev_data.get("snippet") or full_body[:200],
            "body_text": full_body,
            "full_text": ev_data.get("full_text") or full_body,
            "created_at": ev.created_at.isoformat() if ev.created_at else "",
        })
    return items


@router.get("/inbox/{event_id}/thread")
def get_inbox_reply_thread(
    event_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return full chronological conversation thread (outbound steps, recipient replies, and quick replies)."""
    anchor_ev = db.get(Event, event_id)
    if not anchor_ev:
        raise HTTPException(404, "Reply event not found")
    contact = db.get(Contact, anchor_ev.contact_id)
    if not contact:
        raise HTTPException(404, "Contact not found")

    anchor_send = db.get(ScheduledSend, anchor_ev.send_id) if anchor_ev.send_id else None
    enrollment = anchor_send.enrollment if anchor_send else None
    campaign = enrollment.campaign if enrollment else None
    if current_user.role != UserRole.admin:
        if not campaign or campaign.user_id != current_user.id:
            raise HTTPException(403, "Not authorized to view this reply thread")

    messages: list[dict[str, Any]] = []
    seen_quick_reply_ev_ids: set[int] = set()

    # 1. Sent campaign steps for this enrollment (or all sent sends for this contact if no enrollment)
    if enrollment is not None:
        sends = db.scalars(
            select(ScheduledSend)
            .where(
                ScheduledSend.enrollment_id == enrollment.id,
                ScheduledSend.status == SendStatus.sent,
            )
            .order_by(ScheduledSend.sent_at.asc())
        ).all()
    else:
        sends = db.scalars(
            select(ScheduledSend)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .where(
                Enrollment.contact_id == contact.id,
                ScheduledSend.status == SendStatus.sent,
            )
            .order_by(ScheduledSend.sent_at.asc())
        ).all()

    send_id_set = {s.id for s in sends}
    for s in sends:
        rendered_subj = s.sent_subject or ""
        rendered_body_html = ""
        if s.step and s.step.template:
            try:
                p_subj, p_body = render_preview(s.step.template, contact)
                if not rendered_subj:
                    rendered_subj = p_subj
                rendered_body_html = p_body
            except Exception:
                rendered_body_html = s.step.template.body or ""
        plain_text = _plain_body_snippet(rendered_body_html, max_len=20000)
        messages.append({
            "id": f"send-{s.id}",
            "direction": "outbound",
            "kind": "campaign_step",
            "step_order": s.step.order if s.step else 0,
            "sender": (
                campaign.user.email
                if (campaign and campaign.user)
                else (current_user.email if current_user else "You")
            ),
            "subject": rendered_subj,
            "body_text": plain_text,
            "body_html": rendered_body_html,
            "timestamp": (s.sent_at or s.send_at).isoformat() if (s.sent_at or s.send_at) else "",
        })

    # 2. Inbound replies + outbound quick replies for this contact
    ev_rows = db.scalars(
        select(Event)
        .where(
            Event.contact_id == contact.id,
            Event.type.in_([EventType.replied, EventType.sent]),
        )
        .order_by(Event.created_at.asc())
    ).all()

    for ev in ev_rows:
        data = ev.data if isinstance(ev.data, dict) else {}
        if ev.type == EventType.replied:
            if enrollment is not None and ev.send_id is not None and send_id_set and ev.send_id not in send_id_set:
                continue
            full_txt = data.get("body_text") or data.get("snippet") or ""
            messages.append({
                "id": f"reply-{ev.id}",
                "event_id": ev.id,
                "direction": "inbound",
                "kind": "recipient_reply",
                "sender": data.get("from") or contact.email,
                "subject": data.get("subject") or "",
                "body_text": full_txt,
                "full_raw_text": data.get("full_text") or full_txt,
                "timestamp": ev.created_at.isoformat() if ev.created_at else "",
            })
        elif ev.type == EventType.sent and data.get("kind") == "quick_reply":
            if enrollment is not None and ev.send_id is not None and send_id_set and ev.send_id not in send_id_set:
                continue
            seen_quick_reply_ev_ids.add(ev.id)
            messages.append({
                "id": f"quick-{ev.id}",
                "event_id": ev.id,
                "direction": "outbound",
                "kind": "quick_reply",
                "sender": data.get("sender_email") or (current_user.email if current_user else "You"),
                "subject": data.get("subject") or "",
                "body_text": data.get("body_text") or "",
                "body_html": data.get("body_html") or "",
                "timestamp": ev.created_at.isoformat() if ev.created_at else "",
            })

    messages.sort(key=lambda m: m.get("timestamp") or "")

    base_subject = (
        (anchor_ev.data or {}).get("subject")
        or (anchor_send.sent_subject if anchor_send else "")
        or (campaign.name if campaign else "Outreach")
    )
    if not base_subject.lstrip().lower().startswith("re:"):
        base_subject = f"Re: {base_subject}"

    return {
        "event_id": anchor_ev.id,
        "reply_subject": base_subject,
        "contact": {
            "id": contact.id,
            "email": contact.email,
            "name": contact.name,
            "stage": contact.stage.value if hasattr(contact.stage, "value") else str(contact.stage),
            "unsubscribed": contact.unsubscribed,
            "custom_fields": contact.custom_fields or {},
        },
        "campaign": (
            {
                "id": campaign.id,
                "name": campaign.name,
            }
            if campaign
            else None
        ),
        "messages": messages,
    }


class QuickReplyRequest(BaseModel):
    body: str = Field(min_length=1)
    subject: Optional[str] = None
    format: str = "html"
    stage: Optional[ContactStage] = None


def _plain_to_clean_html(text: str) -> str:
    import html as html_mod

    paragraphs = [p.strip() for p in re.split(r"\n{2,}", text.strip()) if p.strip()]
    if not paragraphs:
        return f"<p>{html_mod.escape(text)}</p>"
    rendered = []
    for p in paragraphs:
        lines = "<br/>".join(html_mod.escape(ln) for ln in p.splitlines())
        rendered.append(
            f'<p style="margin:0 0 12px 0;font-size:14px;line-height:1.6;color:#1e293b;">{lines}</p>'
        )
    return "".join(rendered)


@router.post("/inbox/{event_id}/reply")
def send_inbox_quick_reply(
    event_id: int,
    payload: QuickReplyRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Send a threaded Quick Reply directly from the Unified Reply Inbox and optionally tag CRM stage."""
    anchor_ev = db.get(Event, event_id)
    if not anchor_ev:
        raise HTTPException(404, "Reply event not found")
    contact = db.get(Contact, anchor_ev.contact_id)
    if not contact:
        raise HTTPException(404, "Contact not found")

    anchor_send = db.get(ScheduledSend, anchor_ev.send_id) if anchor_ev.send_id else None
    anchor_camp = anchor_send.enrollment.campaign if (anchor_send and anchor_send.enrollment) else None
    if current_user.role != UserRole.admin:
        if not anchor_camp or anchor_camp.user_id != current_user.id:
            raise HTTPException(403, "Not authorized to reply to this thread")
    ev_data = anchor_ev.data if isinstance(anchor_ev.data, dict) else {}

    to_addr = (ev_data.get("from") or contact.email or "").strip()
    if not to_addr or "@" not in to_addr:
        raise HTTPException(400, "Recipient email address is missing")

    from ..html_sanitize import strip_header_controls
    base_subj = strip_header_controls(
        (payload.subject or "").strip()
        or (ev_data.get("subject") or "").strip()
        or (anchor_send.sent_subject if anchor_send and anchor_send.sent_subject else "")
        or "Outreach"
    )
    final_subj = base_subj if base_subj.lstrip().lower().startswith("re:") else f"Re: {base_subj}"

    # Build threading headers (In-Reply-To & References + Gmail threadId)
    ref_chain: list[str] = []
    if anchor_send and anchor_send.gmail_message_id:
        ref_chain.append(anchor_send.gmail_message_id)
    inbound_rfc = ev_data.get("rfc_message_id") or ev_data.get("gmail_message_id")
    if inbound_rfc and inbound_rfc not in ref_chain:
        ref_chain.append(inbound_rfc)

    in_reply_to = ref_chain[-1] if ref_chain else None
    references = " ".join(ref_chain) if ref_chain else None
    gmail_thread_id = ev_data.get("gmail_thread_id") or (
        anchor_send.gmail_thread_id if anchor_send else None
    )

    from ..html_sanitize import sanitize_email_html
    raw_body = payload.body.strip()
    fmt = (payload.format or "html").lower()
    if fmt == "html" and "<" not in raw_body:
        html_body = _plain_to_clean_html(raw_body)
        plain_text = raw_body
    elif fmt == "html":
        html_body = sanitize_email_html(raw_body)
        plain_text = _plain_body_snippet(html_body, max_len=20000)
    else:
        html_body = ""
        plain_text = raw_body

    creds = resolve_user_sending_creds(db, current_user)
    unsub_url = build_unsubscribe_url(
        resolve_base_url(db),
        contact_id=contact.id,
        send_id=anchor_send.id if anchor_send else None,
        email=contact.email,
    )

    try:
        msg_id, thread_id = send_email(
            to_email=to_addr,
            subject=final_subj,
            body=html_body if fmt == "html" else plain_text,
            format=fmt,
            in_reply_to=in_reply_to,
            references=references,
            creds=creds,
            unsubscribe_url=unsub_url,
            gmail_thread_id=gmail_thread_id,
        )
    except Exception as exc:
        logger.exception("Failed to send quick reply for event %s", event_id)
        raise HTTPException(500, f"Failed to send reply: {exc}") from exc

    reply_ev = Event(
        contact_id=contact.id,
        send_id=anchor_send.id if anchor_send else None,
        type=EventType.sent,
        data={
            "kind": "quick_reply",
            "gmail_message_id": msg_id,
            "thread_id": thread_id,
            "sender_email": creds.get("sender_email"),
            "to_email": to_addr,
            "subject": final_subj,
            "body_text": plain_text,
            "body_html": html_body,
        },
    )
    db.add(reply_ev)

    if payload.stage is not None and payload.stage != contact.stage:
        set_stage(db, contact, payload.stage, reason="inbox_quick_reply")

    db.commit()
    invalidate_analytics_cache()
    enqueue_contact_sheets_sync(db, contact.id)

    return {
        "ok": True,
        "message_id": msg_id,
        "thread_id": thread_id,
        "sent_to": to_addr,
        "subject": final_subj,
        "contact_stage": contact.stage.value if hasattr(contact.stage, "value") else str(contact.stage),
    }


@router.get("/{campaign_id}/status")
def get_mail_merge_status(
    campaign_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    campaign = require_campaign_access(db.get(Campaign, campaign_id), current_user)

    q = (
        select(ScheduledSend, Enrollment, Contact)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Contact, Enrollment.contact_id == Contact.id)
        .where(Enrollment.campaign_id == campaign_id)
        .order_by(ScheduledSend.id.asc())
    )
    rows = db.execute(q).all()

    items = []
    status_counts = {"pending": 0, "sent": 0, "failed": 0, "skipped": 0}

    for send, enrollment, contact in rows:
        st = send.status.value
        status_counts[st] = status_counts.get(st, 0) + 1
        items.append({
            "send_id": send.id,
            "contact_id": contact.id,
            "email": contact.email,
            "name": contact.name,
            "status": st,
            "sent_at": send.sent_at.isoformat() if send.sent_at else None,
            "error": send.error,
            "recipient_stage": enrollment.stage.value if hasattr(enrollment, "stage") else None,
        })

    return {
        "campaign_id": campaign.id,
        "campaign_name": campaign.name,
        "total": len(rows),
        "counts": status_counts,
        "is_complete": status_counts["pending"] == 0,
        "items": items,
    }
