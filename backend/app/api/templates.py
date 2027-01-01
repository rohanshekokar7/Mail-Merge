from __future__ import annotations

import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth_utils import (
    can_edit_template,
    can_view_template,
    get_current_user,
    get_user_portfolios,
    normalize_portfolio,
)
from ..db import get_db
from ..models import Template, Contact, User, UserRole
from ..schemas import TemplateCreate, TemplateUpdate, TemplateOut, PreviewOut
from ..campaigns.render import TEMPLATES_DIR, render_preview
from pydantic import BaseModel


class DuplicateTemplatePayload(BaseModel):
    name: Optional[str] = None


router = APIRouter(
    prefix="/api/templates",
    tags=["templates"],
    dependencies=[Depends(get_current_user)],
)


def _validate_format(fmt: str) -> str:
    fmt = (fmt or "html").lower()
    if fmt not in {"html", "plaintext"}:
        raise HTTPException(400, "format must be 'html' or 'plaintext'")
    return fmt


@router.post("", response_model=TemplateOut)
def create_template(
    payload: TemplateCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    existing = db.scalar(select(Template).where(Template.name == payload.name))
    if existing:
        raise HTTPException(409, "template name exists")
    fmt = _validate_format(payload.format)
    body = payload.body
    if payload.file_path:
        raise HTTPException(400, "Custom file_path templates are not allowed; provide body directly.")
    if not body:
        raise HTTPException(400, "provide template body")
    from ..html_sanitize import sanitize_email_html
    if fmt == "html":
        body = sanitize_email_html(body)
    file_path = ""

    user_ports = get_user_portfolios(current_user)
    if current_user.role == UserRole.admin or (
        getattr(current_user, "designation", None) == "student_advisor" and not user_ports
    ):
        category = normalize_portfolio(payload.category) or (payload.category or "Events").strip() or "Events"
    else:
        if not user_ports:
            raise HTTPException(403, "No portfolio assigned to your account. Contact Admin.")
        req_cat = normalize_portfolio(payload.category)
        if req_cat and req_cat.lower() in [p.lower() for p in user_ports]:
            category = next(p for p in user_ports if p.lower() == req_cat.lower())
        else:
            category = user_ports[0]

    t = Template(
        name=payload.name,
        subject_template=payload.subject_template,
        body=body,
        format=fmt,
        category=category,
        file_path=file_path,
        follow_ups=payload.follow_ups or [],
        is_system=False,
        created_by_user_id=current_user.id,
    )
    db.add(t)
    db.commit()
    db.refresh(t)
    return _hydrate_file_body(t)


_GENERATED_MERGE_TPL_RE = re.compile(r"^Mail Merge: .* \[[0-9a-f]{8}\]$", re.DOTALL)


def _hydrate_file_body(t: Template) -> Template:
    if not t.body and t.file_path:
        raw_fp = Path(t.file_path)
        if not raw_fp.is_absolute():
            base_dir = TEMPLATES_DIR.resolve()
            disk_file = (base_dir / raw_fp).resolve()
            if disk_file.is_relative_to(base_dir) and disk_file.suffix.lower() == ".html" and disk_file.is_file():
                try:
                    t.body = disk_file.read_text(encoding="utf-8")
                except Exception:
                    pass
    if t.follow_ups is None:
        t.follow_ups = []
    return t


@router.get("", response_model=list[TemplateOut])
def list_templates(
    include_generated: bool = Query(False),
    category: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = select(Template).order_by(Template.category.asc(), Template.id.asc())
    if category and category.strip():
        q = q.where(Template.category == category.strip())
    rows = db.scalars(q).all()
    filtered = [
        t
        for t in rows
        if (include_generated or not _GENERATED_MERGE_TPL_RE.match(t.name or ""))
        and can_view_template(current_user, t.category)
    ]
    return [_hydrate_file_body(t) for t in filtered]


@router.get("/{template_id}", response_model=TemplateOut)
def get_template(
    template_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    t = db.get(Template, template_id)
    if not t:
        raise HTTPException(404, "template not found")
    if not can_view_template(current_user, t.category):
        raise HTTPException(403, "You do not have permission to view templates from another portfolio.")
    return _hydrate_file_body(t)


@router.patch("/{template_id}", response_model=TemplateOut)
def update_template(
    template_id: int,
    payload: TemplateUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    t = db.get(Template, template_id)
    if not t:
        raise HTTPException(404, "template not found")
    if not can_edit_template(current_user, t.category):
        raise HTTPException(
            403,
            "Only Admin or the Senior Manager of this portfolio can edit templates.",
        )
    if payload.name is not None:
        dup_name = db.scalar(
            select(Template.id).where(Template.name == payload.name, Template.id != template_id)
        )
        if dup_name:
            raise HTTPException(409, "template name exists")
        t.name = payload.name
    if payload.subject_template is not None:
        t.subject_template = payload.subject_template
    if payload.format is not None:
        t.format = _validate_format(payload.format)
    if payload.body is not None:
        from ..html_sanitize import sanitize_email_html
        t.body = sanitize_email_html(payload.body) if (t.format or "html") == "html" else payload.body
    if payload.category is not None:
        if current_user.role == UserRole.admin:
            t.category = normalize_portfolio(payload.category) or payload.category.strip() or "Events"
        else:
            req_cat = normalize_portfolio(payload.category)
            user_ports = [p.lower() for p in get_user_portfolios(current_user)]
            if req_cat and req_cat.lower() not in user_ports:
                raise HTTPException(403, "You cannot move a template to another portfolio.")
    if payload.follow_ups is not None:
        t.follow_ups = payload.follow_ups
    # Mark user-edited templates as custom so restarts never overwrite or delete user changes
    t.is_system = False
    db.commit()
    db.refresh(t)
    return _hydrate_file_body(t)


@router.post("/{template_id}/duplicate", response_model=TemplateOut)
def duplicate_template(
    template_id: int,
    payload: DuplicateTemplatePayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    src = db.get(Template, template_id)
    if not src:
        raise HTTPException(404, "template not found")
    if not can_view_template(current_user, src.category):
        raise HTTPException(403, "You do not have permission to duplicate templates from another portfolio.")
    new_name = (payload.name or f"{src.name} (copy)").strip()
    if not new_name:
        raise HTTPException(400, "name cannot be empty")
    if db.scalar(select(Template).where(Template.name == new_name)):
        raise HTTPException(409, "template name exists")
    dup = Template(
        name=new_name,
        subject_template=src.subject_template,
        body=src.body,
        format=src.format,
        category=src.category or "Events",
        file_path=src.file_path,
        follow_ups=list(src.follow_ups or []),
        is_system=False,
        created_by_user_id=current_user.id,
    )
    db.add(dup)
    db.commit()
    db.refresh(dup)
    return _hydrate_file_body(dup)


@router.delete("/{template_id}", status_code=204)
def delete_template(
    template_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    t = db.get(Template, template_id)
    if not t:
        raise HTTPException(404, "template not found")
    if not can_edit_template(current_user, t.category):
        raise HTTPException(
            403,
            "Only Admin or the Senior Manager of this portfolio can delete templates.",
        )
    db.delete(t)
    db.commit()
    return None


@router.get("/{template_id}/preview", response_model=PreviewOut)
def preview(
    template_id: int,
    contact_id: Optional[int] = Query(None),
    step: int = Query(0, ge=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    t = db.get(Template, template_id)
    if not t:
        raise HTTPException(404, "template not found")
    if not can_view_template(current_user, t.category):
        raise HTTPException(403, "You do not have permission to preview templates from another portfolio.")
    if contact_id is not None:
        from ..auth_utils import can_user_access_contact
        c = db.get(Contact, contact_id)
        if not c:
            raise HTTPException(404, "contact not found")
        if not can_user_access_contact(db, c, current_user):
            raise HTTPException(403, "You do not have permission to preview with this contact.")
    else:
        c = Contact(
            email="partner@firm.com",
            name="",
            custom_fields={},
        )

    render_target = t
    fu_list = t.follow_ups if isinstance(t.follow_ups, list) else []
    if step > 0:
        idx = step - 1
        if idx >= len(fu_list):
            raise HTTPException(404, "follow-up step not found")
        fu = fu_list[idx] or {}
        fu_subj = (
            str(fu.get("subject_template") or "").strip()
            or f"Re: {t.subject_template}"
        )
        render_target = Template(
            name=f"{t.name} (Follow-Up {step})",
            subject_template=fu_subj,
            body=str(fu.get("body_template") or ""),
            format=t.format or "html",
            category=t.category or "Events",
            file_path="",
        )

    subject, body = render_preview(render_target, c)
    return PreviewOut(subject=subject, html=body, format=(t.format or "html"))
