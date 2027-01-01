from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from ..auth_utils import (
    can_user_access_contact,
    contact_visibility_clause,
    get_current_user,
)
from ..crm.stages import set_stage, stop_active_enrollments
from ..db import get_db
from ..models import Campaign, Contact, ContactStage, Enrollment, Event, User, UserRole
from ..schemas import (
    ContactCreate,
    ContactOut,
    ContactUpdate,
    EnrollmentOut,
    EventCreate,
    EventOut,
    TimelineOut,
)


router = APIRouter(prefix="/api/contacts", tags=["contacts"])


@router.get("/sources")
def list_sources(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    q = select(Contact.source).where(Contact.source.is_not(None))
    vis = contact_visibility_clause(current_user)
    if vis is not None:
        q = q.where(vis)
    rows = db.scalars(q.distinct()).all()
    return sorted(s for s in rows if s)


@router.post("", response_model=ContactOut)
def create_contact(
    payload: ContactCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    clean_email = payload.email.strip().lower()
    existing = db.scalar(select(Contact).where(func.lower(Contact.email) == clean_email))
    if existing:
        if can_user_access_contact(db, existing, current_user):
            raise HTTPException(409, "contact already exists")
        if existing.user_id is None and current_user.role == UserRole.admin:
            existing.user_id = current_user.id
            db.commit()
            db.refresh(existing)
            return existing
        raise HTTPException(409, "contact already exists in organization directory")
    c = Contact(
        email=clean_email,
        name=payload.name,
        custom_fields=payload.custom_fields,
        stage=payload.stage,
        source=payload.source,
        user_id=current_user.id,
    )
    db.add(c)
    db.commit()
    db.refresh(c)
    return c


@router.get("")
def list_contacts(
    stage: Optional[ContactStage] = None,
    search: Optional[str] = None,
    source: Optional[str] = None,
    not_enrolled_in: Optional[int] = None,
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=1000),
    offset: Optional[int] = Query(None, ge=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    filters = []
    vis = contact_visibility_clause(current_user)
    if vis is not None:
        filters.append(vis)
    if stage:
        filters.append(Contact.stage == stage)
    if source:
        filters.append(Contact.source == source)
    if search:
        like = f"%{search}%"
        filters.append(or_(Contact.email.ilike(like), Contact.name.ilike(like)))
    if not_enrolled_in is not None:
        from ..auth_utils import require_campaign_access
        require_campaign_access(db.get(Campaign, not_enrolled_in), current_user)
        already = select(Enrollment.contact_id).where(
            Enrollment.campaign_id == not_enrolled_in
        )
        filters.append(Contact.id.not_in(already))

    count_q = select(func.count()).select_from(Contact)
    for f in filters:
        count_q = count_q.where(f)
    total = db.scalar(count_q) or 0

    effective_offset = offset if offset is not None else (page - 1) * limit
    q = select(Contact)
    for f in filters:
        q = q.where(f)
    q = q.order_by(Contact.created_at.desc()).limit(limit).offset(effective_offset)
    items = db.scalars(q).all()
    return {
        "items": [ContactOut.model_validate(c).model_dump(mode="json") for c in items],
        "total": total,
    }


@router.get("/{contact_id}", response_model=ContactOut)
def get_contact(
    contact_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = db.get(Contact, contact_id)
    if not c or not can_user_access_contact(db, c, current_user):
        raise HTTPException(404, "not found")
    return c


@router.patch("/{contact_id}", response_model=ContactOut)
def update_contact(
    contact_id: int,
    payload: ContactUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = db.get(Contact, contact_id)
    if not c or not can_user_access_contact(db, c, current_user):
        raise HTTPException(404, "not found")
    if payload.name is not None:
        c.name = payload.name
    if payload.custom_fields is not None:
        c.custom_fields = payload.custom_fields
    if payload.source is not None:
        c.source = payload.source or None
    if payload.registered_at is not None:
        c.registered_at = payload.registered_at
    if payload.unsubscribed is not None:
        c.unsubscribed = payload.unsubscribed
        if payload.unsubscribed:
            stop_active_enrollments(db, c, "unsubscribed")
    if payload.stage is not None and payload.stage != c.stage:
        set_stage(db, c, payload.stage, reason="manual")
    db.commit()
    db.refresh(c)
    from ..cache import invalidate_analytics_cache
    from ..gmail.sheets import enqueue_contact_sheets_sync

    invalidate_analytics_cache()
    enqueue_contact_sheets_sync(db, c.id)
    return c


@router.delete("/{contact_id}", status_code=204)
def delete_contact(
    contact_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = db.get(Contact, contact_id)
    if not c or not can_user_access_contact(db, c, current_user):
        raise HTTPException(404, "not found")
    if current_user.role != UserRole.admin:
        other_enr = db.scalar(
            select(Enrollment.id)
            .join(Campaign, Enrollment.campaign_id == Campaign.id)
            .where(
                Enrollment.contact_id == c.id,
                or_(Campaign.user_id != current_user.id, Campaign.user_id.is_(None)),
            )
            .limit(1)
        )
        if other_enr is not None:
            raise HTTPException(403, "Cannot delete a contact enrolled in another member's campaign.")
    db.delete(c)
    db.commit()
    return None


@router.post("/{contact_id}/events", response_model=EventOut)
def create_event(
    contact_id: int,
    payload: EventCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = db.get(Contact, contact_id)
    if not c or not can_user_access_contact(db, c, current_user):
        raise HTTPException(404, "contact not found")
    if payload.send_id is not None:
        from ..auth_utils import require_campaign_access
        s = db.get(ScheduledSend, payload.send_id)
        if not s or not s.enrollment or s.enrollment.contact_id != contact_id:
            raise HTTPException(400, "send_id does not belong to this contact")
        require_campaign_access(s.enrollment.campaign, current_user)
    ev = Event(
        contact_id=contact_id,
        send_id=payload.send_id,
        type=payload.type,
        data=payload.data,
    )
    db.add(ev)
    if payload.type == EventType.unsubscribed:
        c.unsubscribed = True
    db.commit()
    db.refresh(ev)
    from ..cache import invalidate_analytics_cache
    invalidate_analytics_cache()
    return ev


@router.get("/{contact_id}/timeline", response_model=TimelineOut)
def timeline(
    contact_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    c = db.get(Contact, contact_id)
    if not c or not can_user_access_contact(db, c, current_user):
        raise HTTPException(404, "not found")
    if current_user.role == UserRole.admin:
        events = db.scalars(
            select(Event).where(Event.contact_id == contact_id).order_by(Event.created_at.desc())
        ).all()
        enrollments = db.scalars(
            select(Enrollment).where(Enrollment.contact_id == contact_id)
        ).all()
    else:
        enrollments = db.scalars(
            select(Enrollment)
            .join(Campaign, Enrollment.campaign_id == Campaign.id)
            .where(Enrollment.contact_id == contact_id, Campaign.user_id == current_user.id)
        ).all()
        enr_ids = [e.id for e in enrollments]
        from ..models import ScheduledSend

        own_send_ids = (
            list(
                db.scalars(
                    select(ScheduledSend.id).where(ScheduledSend.enrollment_id.in_(enr_ids))
                ).all()
            )
            if enr_ids
            else []
        )
        if own_send_ids:
            events = db.scalars(
                select(Event)
                .where(
                    Event.contact_id == contact_id,
                    or_(Event.send_id.in_(own_send_ids), Event.send_id.is_(None)),
                )
                .order_by(Event.created_at.desc())
            ).all()
        else:
            events = db.scalars(
                select(Event)
                .where(Event.contact_id == contact_id, Event.send_id.is_(None))
                .order_by(Event.created_at.desc())
            ).all()
    return TimelineOut(
        events=[EventOut.model_validate(e) for e in events],
        enrollments=[EnrollmentOut.model_validate(e) for e in enrollments],
    )
