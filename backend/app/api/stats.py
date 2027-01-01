from __future__ import annotations

from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select, func, distinct, case, or_
from sqlalchemy.orm import Session

from ..auth_utils import SUPER_ADMIN_EMAILS, contact_visibility_clause, get_current_user
from ..cache import cache_get_json, cache_set_json, make_cache_key
from ..db import get_db
from ..models import (
    Campaign,
    CampaignStatus,
    Contact,
    ContactStage,
    Enrollment,
    Event,
    EventType,
    RecipientStage,
    ScheduledSend,
    SendStatus,
    User,
    UserRole,
)


router = APIRouter(prefix="/api/stats", tags=["stats"])


@router.get("/dashboard")
def dashboard(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    is_admin = current_user.role == UserRole.admin
    cache_key = (
        "mm:cache:dashboard:summary:admin"
        if is_admin
        else f"mm:cache:dashboard:summary:u:{current_user.id}"
    )
    cached = cache_get_json(cache_key)
    if isinstance(cached, dict) and "stage_counts" in cached:
        return cached

    vis = contact_visibility_clause(current_user)
    per_stage: dict[str, int] = {}
    for s in ContactStage:
        sq = select(func.count(Contact.id)).where(Contact.stage == s)
        if vis is not None:
            sq = sq.where(vis)
        per_stage[s.value] = db.scalar(sq) or 0

    start_today = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    sends_today_q = (
        select(func.count(ScheduledSend.id))
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .where(
            ScheduledSend.status == SendStatus.sent,
            ScheduledSend.sent_at >= start_today,
        )
    )
    if not is_admin:
        sends_today_q = sends_today_q.where(Campaign.user_id == current_user.id)
    sends_today = db.scalar(sends_today_q) or 0

    seven_days_ago = datetime.utcnow() - timedelta(days=7)

    def _ev(t: EventType) -> int:
        eq = (
            select(func.count(Event.id))
            .outerjoin(ScheduledSend, Event.send_id == ScheduledSend.id)
            .outerjoin(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .outerjoin(Campaign, Enrollment.campaign_id == Campaign.id)
            .where(Event.type == t, Event.created_at >= seven_days_ago)
        )
        if not is_admin:
            eq = eq.where(Campaign.user_id == current_user.id)
        return db.scalar(eq) or 0

    upcoming_q = (
        select(func.count(ScheduledSend.id))
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .where(ScheduledSend.status == SendStatus.pending)
    )
    if not is_admin:
        upcoming_q = upcoming_q.where(Campaign.user_id == current_user.id)
    upcoming = db.scalar(upcoming_q) or 0

    result = {
        "stage_counts": per_stage,
        "sends_today": sends_today,
        "opens_7d": _ev(EventType.opened),
        "clicks_7d": _ev(EventType.clicked),
        "replies_7d": _ev(EventType.replied),
        "upcoming_queue_count": upcoming,
    }
    cache_set_json(cache_key, result, ttl_seconds=15)
    return result


def _parse_iso_date(val: Optional[str], end_of_day: bool = False) -> Optional[datetime]:
    if not val or not val.strip():
        return None
    clean = val.strip()
    try:
        if len(clean) == 10:
            dt = datetime.strptime(clean, "%Y-%m-%d")
            if end_of_day:
                return dt.replace(hour=23, minute=59, second=59, microsecond=999999)
            return dt
        parsed = datetime.fromisoformat(clean.replace("Z", "+00:00"))
        if parsed.tzinfo is not None:
            from datetime import timezone
            parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
        return parsed
    except Exception:
        return None


@router.get("/analytics")
def analytics(
    days: Optional[int] = Query(30, description="Lookback window in days (0 or omit for all-time)"),
    date_from: Optional[str] = Query(None, description="Start date YYYY-MM-DD"),
    date_to: Optional[str] = Query(None, description="End date YYYY-MM-DD"),
    campaign_id: Optional[int] = Query(None),
    user_id: Optional[int] = Query(None, description="Filter analytics by team member user_id"),
    status: Optional[CampaignStatus] = Query(None),
    stage: Optional[ContactStage] = Query(None),
    delivery_status: Optional[SendStatus] = Query(None),
    source: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Comprehensive analytics endpoint supporting multi-dimensional filtering and strict user scoping."""
    is_admin = current_user.role == UserRole.admin
    # Standard members are strictly scoped to their own outreach records
    if not is_admin:
        user_id = current_user.id

    analytics_cache_key = make_cache_key(
        "analytics",
        {
            "viewer_role": "admin" if is_admin else f"u:{current_user.id}",
            "days": days,
            "date_from": date_from,
            "date_to": date_to,
            "campaign_id": campaign_id,
            "user_id": user_id,
            "status": status.value if status else None,
            "stage": stage.value if stage else None,
            "delivery_status": delivery_status.value if delivery_status else None,
            "source": source,
            "search": search,
        },
    )
    cached_analytics = cache_get_json(analytics_cache_key)
    if isinstance(cached_analytics, dict) and "kpis" in cached_analytics:
        return cached_analytics

    now = datetime.utcnow()
    start_dt = _parse_iso_date(date_from, end_of_day=False)
    end_dt = _parse_iso_date(date_to, end_of_day=True)

    if start_dt is None and days and days > 0:
        start_dt = (now - timedelta(days=days - 1)).replace(
            hour=0, minute=0, second=0, microsecond=0
        )
    if end_dt is None:
        end_dt = now

    search_term = (search or "").strip()
    like_expr = f"%{search_term}%" if search_term else None

    # Filter options for dropdowns (scoped to current_user unless admin)
    camp_opts_q = select(Campaign.id, Campaign.name, Campaign.status, Campaign.user_id).order_by(
        Campaign.created_at.desc()
    )
    if not is_admin:
        camp_opts_q = camp_opts_q.where(Campaign.user_id == current_user.id)
    all_campaigns = db.execute(camp_opts_q).all()

    users_opts_q = select(User.id, User.name, User.email, User.role).where(
        func.lower(User.email).notin_(SUPER_ADMIN_EMAILS)
    )
    if not is_admin:
        users_opts_q = users_opts_q.where(User.id == current_user.id)
    all_users = db.execute(users_opts_q.order_by(User.name.asc())).all()

    src_opts_q = select(Contact.source).where(Contact.source.is_not(None))
    vis_clause = contact_visibility_clause(current_user)
    if vis_clause is not None:
        src_opts_q = src_opts_q.where(vis_clause)
    all_sources = sorted(
        s for s in db.scalars(src_opts_q.distinct()).all() if s
    )

    # Helper to apply common joins & filters on ScheduledSend -> Enrollment -> Campaign + Contact
    def _apply_send_filters(stmt, apply_date: bool = True):
        if user_id is not None:
            stmt = stmt.where(Campaign.user_id == user_id)
        if campaign_id is not None:
            stmt = stmt.where(Campaign.id == campaign_id)
        if status is not None:
            stmt = stmt.where(Campaign.status == status)
        if stage is not None:
            stmt = stmt.where(Contact.stage == stage)
        if delivery_status is not None:
            stmt = stmt.where(ScheduledSend.status == delivery_status)
        if source:
            stmt = stmt.where(Contact.source == source)
        if like_expr:
            stmt = stmt.where(
                or_(
                    Campaign.name.ilike(like_expr),
                    Contact.email.ilike(like_expr),
                    Contact.name.ilike(like_expr),
                )
            )
        if apply_date:
            ts_col = func.coalesce(ScheduledSend.sent_at, ScheduledSend.send_at)
            if start_dt is not None:
                stmt = stmt.where(ts_col >= start_dt)
            if end_dt is not None and date_to:
                stmt = stmt.where(ts_col <= end_dt)
        return stmt

    # 1. Core Send KPIs
    send_agg_q = _apply_send_filters(
        select(
            func.count(ScheduledSend.id),
            func.sum(case((ScheduledSend.status == SendStatus.sent, 1), else_=0)),
            func.sum(case((ScheduledSend.status == SendStatus.pending, 1), else_=0)),
            func.sum(case((ScheduledSend.status == SendStatus.failed, 1), else_=0)),
            func.sum(case((ScheduledSend.status == SendStatus.skipped, 1), else_=0)),
            func.count(distinct(Contact.id)),
            func.count(distinct(Campaign.id)),
            func.count(
                distinct(
                    case((Contact.unsubscribed.is_(True), Contact.id), else_=None)
                )
            ),
        )
        .select_from(ScheduledSend)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .join(Contact, Enrollment.contact_id == Contact.id)
    )
    (
        total_sends,
        sent_count,
        pending_count,
        failed_count,
        skipped_count,
        matched_contacts,
        matched_campaigns,
        unsubscribed_count,
    ) = db.execute(send_agg_q).one()

    total_sends = int(total_sends or 0)
    sent_count = int(sent_count or 0)
    pending_count = int(pending_count or 0)
    failed_count = int(failed_count or 0)
    skipped_count = int(skipped_count or 0)
    matched_contacts = int(matched_contacts or 0)
    matched_campaigns = int(matched_campaigns or 0)
    unsubscribed_count = int(unsubscribed_count or 0)

    start_today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    sends_today_q = _apply_send_filters(
        select(func.count(ScheduledSend.id))
        .select_from(ScheduledSend)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .join(Contact, Enrollment.contact_id == Contact.id)
        .where(ScheduledSend.status == SendStatus.sent, ScheduledSend.sent_at >= start_today),
        apply_date=False,
    )
    sends_today = int(db.scalar(sends_today_q) or 0)

    # 2. Event KPIs (opens, clicks, replies, bounces) under the exact same filters
    def _apply_event_filters(stmt):
        if user_id is not None:
            stmt = stmt.where(Campaign.user_id == user_id)
        if campaign_id is not None:
            stmt = stmt.where(Campaign.id == campaign_id)
        if status is not None:
            stmt = stmt.where(Campaign.status == status)
        if stage is not None:
            stmt = stmt.where(Contact.stage == stage)
        if delivery_status is not None:
            stmt = stmt.where(ScheduledSend.status == delivery_status)
        if source:
            stmt = stmt.where(Contact.source == source)
        if like_expr:
            stmt = stmt.where(
                or_(
                    Campaign.name.ilike(like_expr),
                    Contact.email.ilike(like_expr),
                    Contact.name.ilike(like_expr),
                )
            )
        if start_dt is not None:
            stmt = stmt.where(Event.created_at >= start_dt)
        if end_dt is not None and date_to:
            stmt = stmt.where(Event.created_at <= end_dt)
        return stmt

    ev_agg_rows = db.execute(
        _apply_event_filters(
            select(
                Event.type,
                func.count(Event.id),
                func.count(distinct(Event.contact_id)),
            )
            .select_from(Event)
            .join(ScheduledSend, Event.send_id == ScheduledSend.id)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .join(Campaign, Enrollment.campaign_id == Campaign.id)
            .join(Contact, Event.contact_id == Contact.id)
            .group_by(Event.type)
        )
    ).all()
    ev_totals: dict[EventType, tuple[int, int]] = {
        etype: (int(tot or 0), int(uniq or 0)) for etype, tot, uniq in ev_agg_rows
    }

    total_opens, unique_opens = ev_totals.get(EventType.opened, (0, 0))
    total_clicks, unique_clicks = ev_totals.get(EventType.clicked, (0, 0))
    total_replies, unique_replies = ev_totals.get(EventType.replied, (0, 0))
    bounced_events, _ = ev_totals.get(EventType.bounced, (0, 0))
    bounced_total = bounced_events + failed_count

    def _pct(num: int, denom: int) -> float:
        return round((num / denom) * 100.0, 1) if denom > 0 else 0.0

    # 3. Contact Stage Breakdown (filtered)
    contact_stage_q = select(Contact.stage, func.count(distinct(Contact.id))).select_from(Contact)
    if campaign_id is not None or user_id is not None or status is not None or delivery_status is not None:
        contact_stage_q = (
            contact_stage_q
            .join(Enrollment, Enrollment.contact_id == Contact.id)
            .join(Campaign, Enrollment.campaign_id == Campaign.id)
            .outerjoin(ScheduledSend, ScheduledSend.enrollment_id == Enrollment.id)
        )
        if user_id is not None:
            contact_stage_q = contact_stage_q.where(Campaign.user_id == user_id)
        if campaign_id is not None:
            contact_stage_q = contact_stage_q.where(Campaign.id == campaign_id)
        if status is not None:
            contact_stage_q = contact_stage_q.where(Campaign.status == status)
        if delivery_status is not None:
            contact_stage_q = contact_stage_q.where(ScheduledSend.status == delivery_status)
    if stage is not None:
        contact_stage_q = contact_stage_q.where(Contact.stage == stage)
    if source:
        contact_stage_q = contact_stage_q.where(Contact.source == source)
    if like_expr:
        contact_stage_q = contact_stage_q.where(
            or_(Contact.email.ilike(like_expr), Contact.name.ilike(like_expr))
        )
    contact_stage_rows = db.execute(contact_stage_q.group_by(Contact.stage)).all()
    stage_counts: dict[str, int] = {s.value: 0 for s in ContactStage}
    for st_enum, cnt in contact_stage_rows:
        key = st_enum.value if hasattr(st_enum, "value") else str(st_enum)
        stage_counts[key] = int(cnt or 0)

    # 4. Recipient Funnel Breakdown (Enrollment stages)
    enr_stage_q = (
        select(Enrollment.stage, func.count(distinct(Enrollment.id)))
        .select_from(Enrollment)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .join(Contact, Enrollment.contact_id == Contact.id)
        .outerjoin(ScheduledSend, ScheduledSend.enrollment_id == Enrollment.id)
    )
    if user_id is not None:
        enr_stage_q = enr_stage_q.where(Campaign.user_id == user_id)
    if campaign_id is not None:
        enr_stage_q = enr_stage_q.where(Campaign.id == campaign_id)
    if status is not None:
        enr_stage_q = enr_stage_q.where(Campaign.status == status)
    if stage is not None:
        enr_stage_q = enr_stage_q.where(Contact.stage == stage)
    if delivery_status is not None:
        enr_stage_q = enr_stage_q.where(ScheduledSend.status == delivery_status)
    if source:
        enr_stage_q = enr_stage_q.where(Contact.source == source)
    if like_expr:
        enr_stage_q = enr_stage_q.where(
            or_(
                Campaign.name.ilike(like_expr),
                Contact.email.ilike(like_expr),
                Contact.name.ilike(like_expr),
            )
        )
    if start_dt is not None:
        enr_stage_q = enr_stage_q.where(Enrollment.enrolled_at >= start_dt)
    if end_dt is not None and date_to:
        enr_stage_q = enr_stage_q.where(Enrollment.enrolled_at <= end_dt)

    recipient_stage_counts: dict[str, int] = {s.value: 0 for s in RecipientStage}
    for rst, cnt in db.execute(enr_stage_q.group_by(Enrollment.stage)).all():
        key = rst.value if hasattr(rst, "value") else str(rst)
        recipient_stage_counts[key] = int(cnt or 0)

    # 5. Daily Time Series (sent, opened, clicked, replied, failed)
    series_start = start_dt or (now - timedelta(days=29)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    series_end = end_dt
    span_days = max(1, min(180, (series_end.date() - series_start.date()).days + 1))
    day_buckets: dict[str, dict[str, int]] = {}
    for offset in range(span_days):
        d_str = (series_end.date() - timedelta(days=span_days - 1 - offset)).isoformat()
        day_buckets[d_str] = {
            "sent": 0,
            "opened": 0,
            "clicked": 0,
            "replied": 0,
            "failed": 0,
        }

    daily_send_rows = db.execute(
        _apply_send_filters(
            select(
                func.date(func.coalesce(ScheduledSend.sent_at, ScheduledSend.send_at)),
                ScheduledSend.status,
                func.count(ScheduledSend.id),
            )
            .select_from(ScheduledSend)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .join(Campaign, Enrollment.campaign_id == Campaign.id)
            .join(Contact, Enrollment.contact_id == Contact.id)
            .where(func.coalesce(ScheduledSend.sent_at, ScheduledSend.send_at) >= series_start)
            .group_by(
                func.date(func.coalesce(ScheduledSend.sent_at, ScheduledSend.send_at)),
                ScheduledSend.status,
            ),
            apply_date=False,
        )
    ).all()
    for d_key, s_st, cnt in daily_send_rows:
        d_str = str(d_key or "")
        if d_str in day_buckets:
            if s_st == SendStatus.sent:
                day_buckets[d_str]["sent"] += int(cnt or 0)
            elif s_st == SendStatus.failed:
                day_buckets[d_str]["failed"] += int(cnt or 0)

    daily_ev_rows = db.execute(
        _apply_event_filters(
            select(
                func.date(Event.created_at),
                Event.type,
                func.count(Event.id),
            )
            .select_from(Event)
            .join(ScheduledSend, Event.send_id == ScheduledSend.id)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .join(Campaign, Enrollment.campaign_id == Campaign.id)
            .join(Contact, Event.contact_id == Contact.id)
            .where(
                Event.created_at >= series_start,
                Event.type.in_([EventType.opened, EventType.clicked, EventType.replied]),
            )
            .group_by(func.date(Event.created_at), Event.type)
        )
    ).all()
    for d_key, etype, cnt in daily_ev_rows:
        d_str = str(d_key or "")
        if d_str in day_buckets:
            if etype == EventType.opened:
                day_buckets[d_str]["opened"] += int(cnt or 0)
            elif etype == EventType.clicked:
                day_buckets[d_str]["clicked"] += int(cnt or 0)
            elif etype == EventType.replied:
                day_buckets[d_str]["replied"] += int(cnt or 0)

    daily_series = [{"date": d, **vals} for d, vals in day_buckets.items()]

    # 6. Per-Campaign Filtered Performance Table
    camp_q = select(Campaign, User).outerjoin(User, Campaign.user_id == User.id)
    if user_id is not None:
        camp_q = camp_q.where(Campaign.user_id == user_id)
    if campaign_id is not None:
        camp_q = camp_q.where(Campaign.id == campaign_id)
    if status is not None:
        camp_q = camp_q.where(Campaign.status == status)
    if start_dt is not None and not (stage or source or delivery_status):
        # Include campaigns created or active within range
        active_cids = select(distinct(Enrollment.campaign_id)).join(
            ScheduledSend, ScheduledSend.enrollment_id == Enrollment.id
        ).where(func.coalesce(ScheduledSend.sent_at, ScheduledSend.send_at) >= start_dt)
        camp_q = camp_q.where(or_(Campaign.created_at >= start_dt, Campaign.id.in_(active_cids)))

    campaigns_list = db.execute(camp_q.order_by(Campaign.created_at.desc()).limit(100)).all()
    campaigns_breakdown = []

    for c_obj, u_obj in campaigns_list:
        c_send_q = _apply_send_filters(
            select(
                func.count(distinct(Enrollment.id)),
                func.sum(case((ScheduledSend.status == SendStatus.sent, 1), else_=0)),
                func.sum(case((ScheduledSend.status == SendStatus.pending, 1), else_=0)),
                func.sum(case((ScheduledSend.status == SendStatus.failed, 1), else_=0)),
            )
            .select_from(Enrollment)
            .join(Campaign, Enrollment.campaign_id == Campaign.id)
            .join(Contact, Enrollment.contact_id == Contact.id)
            .outerjoin(ScheduledSend, ScheduledSend.enrollment_id == Enrollment.id)
            .where(Campaign.id == c_obj.id)
        )
        c_enr, c_sent, c_pend, c_fail = db.execute(c_send_q).one()
        c_enr = int(c_enr or 0)
        c_sent = int(c_sent or 0)
        c_pend = int(c_pend or 0)
        c_fail = int(c_fail or 0)

        if (stage is not None or source or delivery_status is not None or like_expr) and c_enr == 0:
            if not (like_expr and search_term.lower() in c_obj.name.lower()):
                continue

        c_ev_rows = db.execute(
            _apply_event_filters(
                select(Event.type, func.count(distinct(Event.contact_id)))
                .select_from(Event)
                .join(ScheduledSend, Event.send_id == ScheduledSend.id)
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .join(Contact, Event.contact_id == Contact.id)
                .where(
                    Campaign.id == c_obj.id,
                    Event.type.in_([EventType.opened, EventType.clicked, EventType.replied]),
                )
                .group_by(Event.type)
            )
        ).all()
        c_evs = {et: int(cnt or 0) for et, cnt in c_ev_rows}
        c_opens = c_evs.get(EventType.opened, 0)
        c_clicks = c_evs.get(EventType.clicked, 0)
        c_replies = c_evs.get(EventType.replied, 0)

        campaigns_breakdown.append({
            "id": c_obj.id,
            "name": c_obj.name,
            "status": c_obj.status.value if hasattr(c_obj.status, "value") else str(c_obj.status),
            "created_at": c_obj.created_at.isoformat() if c_obj.created_at else "",
            "owner_name": (u_obj.name if u_obj else None) or "Workspace",
            "owner_email": u_obj.email if u_obj else None,
            "enrolled": c_enr,
            "sent": c_sent,
            "pending": c_pend,
            "failed": c_fail,
            "opens": c_opens,
            "clicks": c_clicks,
            "replies": c_replies,
            "open_rate": _pct(c_opens, c_sent),
            "click_rate": _pct(c_clicks, c_sent),
            "reply_rate": _pct(c_replies, c_sent),
        })

    # 7. Recent Filtered Engagement Stream
    recent_q = _apply_event_filters(
        select(Event, Contact, Campaign)
        .select_from(Event)
        .join(Contact, Event.contact_id == Contact.id)
        .outerjoin(ScheduledSend, Event.send_id == ScheduledSend.id)
        .outerjoin(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .outerjoin(Campaign, Enrollment.campaign_id == Campaign.id)
        .order_by(Event.created_at.desc())
        .limit(40)
    )
    recent_activity = [
        {
            "id": ev.id,
            "type": ev.type.value if hasattr(ev.type, "value") else str(ev.type),
            "created_at": ev.created_at.isoformat(),
            "contact_id": ct.id,
            "contact_email": ct.email,
            "contact_name": ct.name,
            "campaign_id": cp.id if cp else None,
            "campaign_name": cp.name if cp else None,
            "snippet": (ev.data or {}).get("snippet") if isinstance(ev.data, dict) else None,
        }
        for ev, ct, cp in db.execute(recent_q).all()
    ]

    tot_ct_q = select(func.count(Contact.id))
    if vis_clause is not None:
        tot_ct_q = tot_ct_q.where(vis_clause)
    total_contacts_global = int(db.scalar(tot_ct_q) or 0)

    tot_cp_q = select(func.count(Campaign.id))
    if not is_admin:
        tot_cp_q = tot_cp_q.where(Campaign.user_id == current_user.id)
    total_campaigns_global = int(db.scalar(tot_cp_q) or 0)

    # 8. Per-Member Performance Breakdown (aggregated from matched campaigns)
    member_agg: dict[str, dict] = {}
    for cid, cname, cst, cuid in all_campaigns:
        pass
    for u_id, u_name, u_email, u_role in all_users:
        if user_id is not None and u_id != user_id:
            continue
        member_agg[str(u_id)] = {
            "user_id": u_id,
            "name": u_name,
            "email": u_email,
            "role": u_role.value if hasattr(u_role, "value") else str(u_role),
            "campaigns": 0,
            "enrolled": 0,
            "sent": 0,
            "pending": 0,
            "failed": 0,
            "opens": 0,
            "clicks": 0,
            "replies": 0,
            "open_rate": 0.0,
            "click_rate": 0.0,
            "reply_rate": 0.0,
        }
    for cb in campaigns_breakdown:
        owner_em = (cb.get("owner_email") or "").lower()
        target_key = None
        for k, mv in member_agg.items():
            if mv["email"].lower() == owner_em:
                target_key = k
                break
        if target_key:
            mv = member_agg[target_key]
            mv["campaigns"] += 1
            mv["enrolled"] += cb["enrolled"]
            mv["sent"] += cb["sent"]
            mv["pending"] += cb["pending"]
            mv["failed"] += cb["failed"]
            mv["opens"] += cb["opens"]
            mv["clicks"] += cb["clicks"]
            mv["replies"] += cb["replies"]
    members_breakdown = []
    for mv in member_agg.values():
        mv["open_rate"] = _pct(mv["opens"], mv["sent"])
        mv["click_rate"] = _pct(mv["clicks"], mv["sent"])
        mv["reply_rate"] = _pct(mv["replies"], mv["sent"])
        members_breakdown.append(mv)
    members_breakdown.sort(key=lambda x: (x["sent"], x["campaigns"]), reverse=True)

    payload_out = {
        "kpis": {
            "total_campaigns": matched_campaigns if (campaign_id or user_id or status or like_expr) else total_campaigns_global,
            "total_contacts": matched_contacts if (campaign_id or user_id or stage or source or like_expr) else total_contacts_global,
            "total_sends": total_sends,
            "sent_count": sent_count,
            "pending_count": pending_count,
            "failed_count": failed_count,
            "skipped_count": skipped_count,
            "sends_today": sends_today,
            "unique_opens": unique_opens,
            "total_opens": total_opens,
            "unique_clicks": unique_clicks,
            "total_clicks": total_clicks,
            "unique_replies": unique_replies,
            "total_replies": total_replies,
            "bounced_count": bounced_total,
            "unsubscribed_count": unsubscribed_count,
            "open_rate": _pct(unique_opens, sent_count),
            "click_rate": _pct(unique_clicks, sent_count),
            "reply_rate": _pct(unique_replies, sent_count),
            "bounce_rate": _pct(bounced_total, total_sends or sent_count),
            "delivery_rate": _pct(sent_count, sent_count + failed_count),
        },
        "stage_counts": stage_counts,
        "recipient_stage_counts": recipient_stage_counts,
        "daily_series": daily_series,
        "campaigns_breakdown": campaigns_breakdown,
        "members_breakdown": members_breakdown,
        "recent_activity": recent_activity,
        "filter_options": {
            "campaigns": [
                {
                    "id": cid,
                    "name": cname,
                    "status": cst.value if hasattr(cst, "value") else str(cst),
                    "user_id": cuid,
                }
                for cid, cname, cst, cuid in all_campaigns
            ],
            "users": [
                {
                    "id": u_id,
                    "name": u_name,
                    "email": u_email,
                    "role": u_role.value if hasattr(u_role, "value") else str(u_role),
                }
                for u_id, u_name, u_email, u_role in all_users
            ],
            "sources": all_sources,
        },
    }
    cache_set_json(analytics_cache_key, payload_out, ttl_seconds=20)
    return payload_out
