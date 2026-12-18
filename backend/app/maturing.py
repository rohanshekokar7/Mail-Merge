"""Account maturing & hourly safe-sending quota engine.

Rules:
- Day 1 initial daily limit for every new user: 20 mails/day.
- Each elapsed day:
    * If the user hit their daily limit on that day (sent >= limit): next increment is +20.
    * If the user did not use or did not hit their daily limit: next increment is +10.
- Daily limit caps at 300 mails/day.
- Safe sending hourly cap remains strictly enforced at <= 25 mails per rolling 60 minutes.
"""
from __future__ import annotations

from datetime import date, datetime, time as dtime, timedelta, timezone
from typing import Any, Optional
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .cache import get_or_hydrate_hourly_send_count
from .config import settings
from .models import Campaign, Enrollment, ScheduledSend, SendStatus, User
from .settings_store import resolve_daily_send_cap, resolve_scheduling


def _resolve_tz(db: Optional[Session]) -> ZoneInfo:
    try:
        tz_name = resolve_scheduling(db).get("timezone") or settings.SEND_TIMEZONE
        return ZoneInfo(tz_name)
    except Exception:
        return ZoneInfo("Asia/Kolkata")


def _to_aware_utc(dt: Optional[datetime]) -> datetime:
    if dt is None:
        return datetime.now(timezone.utc)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _user_sent_timestamps_between(
    db: Session,
    user_id: Optional[int],
    start_naive_utc: datetime,
    end_naive_utc: Optional[datetime] = None,
) -> list[datetime]:
    q = (
        select(ScheduledSend.sent_at)
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .where(
            ScheduledSend.status == SendStatus.sent,
            ScheduledSend.sent_at.isnot(None),
            ScheduledSend.sent_at >= start_naive_utc,
        )
    )
    if end_naive_utc is not None:
        q = q.where(ScheduledSend.sent_at < end_naive_utc)
    if user_id is not None:
        q = q.where(Campaign.user_id == user_id)
    return [ts for ts in db.scalars(q).all() if ts is not None]


def user_sends_today(
    db: Session,
    user_id: Optional[int],
    now_utc: Optional[datetime] = None,
) -> int:
    tz = _resolve_tz(db)
    now_aware = _to_aware_utc(now_utc)
    today_local = now_aware.astimezone(tz).date()
    start_local = datetime.combine(today_local, dtime.min, tzinfo=tz)
    start_naive_utc = start_local.astimezone(timezone.utc).replace(tzinfo=None)

    q = (
        select(func.count(ScheduledSend.id))
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .where(
            ScheduledSend.status == SendStatus.sent,
            ScheduledSend.sent_at >= start_naive_utc,
        )
    )
    if user_id is not None:
        q = q.where(Campaign.user_id == user_id)
    return int(db.scalar(q) or 0)


def user_sends_last_hour(
    db: Session,
    user_id: Optional[int],
    now_utc: Optional[datetime] = None,
) -> int:
    now_aware = _to_aware_utc(now_utc)
    one_hour_ago_naive = (now_aware - timedelta(hours=1)).replace(tzinfo=None)

    # Use Redis / in-memory sliding-window ZSET when checking real-time rate limit
    if now_utc is None:
        now_ep = now_aware.timestamp()

        def _hydrate() -> list[float]:
            rows = _user_sent_timestamps_between(db, user_id, one_hour_ago_naive)
            return [ts.replace(tzinfo=timezone.utc).timestamp() for ts in rows]

        return get_or_hydrate_hourly_send_count(user_id, now_ep, _hydrate)

    q = (
        select(func.count(ScheduledSend.id))
        .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
        .join(Campaign, Enrollment.campaign_id == Campaign.id)
        .where(
            ScheduledSend.status == SendStatus.sent,
            ScheduledSend.sent_at >= one_hour_ago_naive,
        )
    )
    if user_id is not None:
        q = q.where(Campaign.user_id == user_id)
    return int(db.scalar(q) or 0)


def evaluate_user_maturity(
    db: Session,
    user: Optional[User],
    now_utc: Optional[datetime] = None,
    commit: bool = True,
    include_override: bool = True,
) -> int:
    """Evaluate and advance `user.daily_limit` up to `today_local`, persisting updates.

    Always maintains the underlying normal matured limit (`user.daily_limit`) so that
    clearing an admin override ("Back to Normal") immediately restores the user's true
    matured limit. When `include_override=True` (default) and `user.custom_daily_limit`
    is set, returns the admin-assigned custom daily limit.
    """
    initial_cap = settings.MATURITY_INITIAL_CAP
    passive_inc = settings.MATURITY_PASSIVE_INCREMENT
    active_inc = settings.MATURITY_ACTIVE_INCREMENT
    max_cap = settings.MATURITY_MAX_CAP

    if user is None:
        return min(max_cap, max(initial_cap, resolve_daily_send_cap(db)))

    tz = _resolve_tz(db)
    now_aware = _to_aware_utc(now_utc)
    today_local = now_aware.astimezone(tz).date()

    created_aware = _to_aware_utc(user.created_at) if user.created_at else now_aware
    created_local_date = created_aware.astimezone(tz).date()

    parsed_last: Optional[date] = None
    if user.limit_last_evaluated_date:
        try:
            parsed_last = date.fromisoformat(user.limit_last_evaluated_date.strip())
        except ValueError:
            parsed_last = None

    if parsed_last is None:
        last_date = min(created_local_date, today_local)
        cur_limit = max(initial_cap, min(max_cap, int(user.daily_limit or initial_cap)))
    else:
        last_date = parsed_last
        cur_limit = max(initial_cap, min(max_cap, int(user.daily_limit or initial_cap)))

    dirty = (
        user.daily_limit != cur_limit
        or user.limit_last_evaluated_date != today_local.isoformat()
    )

    if last_date < today_local and cur_limit < max_cap:
        start_local = datetime.combine(last_date, dtime.min, tzinfo=tz)
        end_local = datetime.combine(today_local, dtime.min, tzinfo=tz)
        start_naive_utc = start_local.astimezone(timezone.utc).replace(tzinfo=None)
        end_naive_utc = end_local.astimezone(timezone.utc).replace(tzinfo=None)

        timestamps = _user_sent_timestamps_between(
            db, user.id, start_naive_utc, end_naive_utc
        )
        counts_by_day: dict[date, int] = {}
        for ts in timestamps:
            ts_local_day = ts.replace(tzinfo=timezone.utc).astimezone(tz).date()
            counts_by_day[ts_local_day] = counts_by_day.get(ts_local_day, 0) + 1

        cursor_day = last_date
        while cursor_day < today_local and cur_limit < max_cap:
            sent_on_day = counts_by_day.get(cursor_day, 0)
            if sent_on_day >= cur_limit:
                cur_limit = min(max_cap, cur_limit + active_inc)
            else:
                cur_limit = min(max_cap, cur_limit + passive_inc)
            cursor_day += timedelta(days=1)
        dirty = True

    if dirty:
        user.daily_limit = cur_limit
        user.limit_last_evaluated_date = today_local.isoformat()
        if commit:
            db.commit()
        else:
            db.flush()

    if include_override and user.custom_daily_limit is not None and int(user.custom_daily_limit) >= 1:
        return int(user.custom_daily_limit)

    return cur_limit


def get_user_maturity_status(
    db: Session,
    user: Optional[User],
    now_utc: Optional[datetime] = None,
) -> dict[str, Any]:
    """Return full account maturing & hourly safe-sending telemetry for UI & APIs."""
    tz = _resolve_tz(db)
    now_aware = _to_aware_utc(now_utc)
    today_local = now_aware.astimezone(tz).date()

    normal_daily_limit = evaluate_user_maturity(
        db, user, now_utc=now_aware, commit=True, include_override=False
    )
    custom_limit = (
        int(user.custom_daily_limit)
        if (user is not None and user.custom_daily_limit is not None and int(user.custom_daily_limit) >= 1)
        else None
    )
    daily_limit = custom_limit if custom_limit is not None else normal_daily_limit
    is_custom_limit = custom_limit is not None

    hourly_limit = max(1, int(settings.HOURLY_SEND_CAP))
    max_cap = settings.MATURITY_MAX_CAP
    passive_inc = settings.MATURITY_PASSIVE_INCREMENT
    active_inc = settings.MATURITY_ACTIVE_INCREMENT

    uid = user.id if user else None
    sent_today = user_sends_today(db, uid, now_utc=now_aware)
    sent_last_hour = user_sends_last_hour(db, uid, now_utc=now_aware)

    remaining_today = max(0, daily_limit - sent_today)
    remaining_this_hour = max(0, min(remaining_today, hourly_limit - sent_last_hour))
    hit_daily_limit_today = sent_today >= daily_limit

    if is_custom_limit:
        next_increment = 0
        projected_tomorrow_limit = daily_limit
    elif normal_daily_limit >= max_cap:
        next_increment = 0
        projected_tomorrow_limit = max_cap
    else:
        next_increment = active_inc if (sent_today >= normal_daily_limit) else passive_inc
        projected_tomorrow_limit = min(max_cap, normal_daily_limit + next_increment)

    if user and user.created_at:
        created_day = _to_aware_utc(user.created_at).astimezone(tz).date()
        account_age_days = max(1, (today_local - created_day).days + 1)
    else:
        account_age_days = 1

    return {
        "daily_limit": daily_limit,
        "normal_daily_limit": normal_daily_limit,
        "custom_daily_limit": custom_limit,
        "is_custom_limit": is_custom_limit,
        "initial_limit": settings.MATURITY_INITIAL_CAP,
        "max_daily_limit": max_cap,
        "passive_daily_increment": passive_inc,
        "active_daily_increment": active_inc,
        "sent_today": sent_today,
        "remaining_today": remaining_today,
        "hourly_limit": hourly_limit,
        "sent_last_hour": sent_last_hour,
        "remaining_this_hour": remaining_this_hour,
        "hit_daily_limit_today": hit_daily_limit_today,
        "next_increment": next_increment,
        "projected_tomorrow_limit": projected_tomorrow_limit,
        "tomorrow_if_passive": daily_limit if is_custom_limit else min(max_cap, normal_daily_limit + passive_inc),
        "tomorrow_if_active": daily_limit if is_custom_limit else min(max_cap, normal_daily_limit + active_inc),
        "maturity_pct": min(100.0, round((daily_limit / max_cap) * 100, 1)),
        "is_fully_matured": normal_daily_limit >= max_cap,
        "account_age_days": account_age_days,
        "timezone": str(tz),
    }
