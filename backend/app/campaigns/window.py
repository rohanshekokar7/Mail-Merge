from __future__ import annotations

import random
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from ..config import settings
from ..models import User
from ..settings_store import resolve_scheduling, resolve_daily_send_cap
from ..maturing import (
    evaluate_user_maturity,
    user_sends_last_hour,
    user_sends_today,
)


def _is_in_window_local(now_local: datetime, sched: dict) -> bool:
    if sched["weekdays_only"] and now_local.weekday() >= 5:
        return False
    if now_local.hour < sched["hour_start"] or now_local.hour >= sched["hour_end"]:
        return False
    return True


def is_in_window(now_utc: datetime | None = None, db: Session | None = None) -> bool:
    """Check whether the given (or current) UTC time falls within the sending window."""
    sched = resolve_scheduling(db)
    if not sched["enabled"]:
        return True
    if now_utc is None:
        now_utc = datetime.now(timezone.utc)
    elif now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=timezone.utc)
    return _is_in_window_local(now_utc.astimezone(ZoneInfo(sched["timezone"])), sched)


def _next_window_start_local(after_local: datetime, sched: dict) -> datetime:
    """Return next valid window-start datetime (local tz), at or after `after_local`."""
    start_h = sched["hour_start"]
    end_h = sched["hour_end"]
    weekdays_only = sched["weekdays_only"]

    candidate = after_local
    if _is_in_window_local(candidate, sched):
        return candidate

    base = candidate.replace(minute=0, second=0, microsecond=0)
    if candidate.hour < start_h and (not weekdays_only or candidate.weekday() < 5):
        return base.replace(hour=start_h)

    day = (base + timedelta(days=1)).replace(hour=start_h)
    for _ in range(14):
        if not weekdays_only or day.weekday() < 5:
            if start_h < end_h:
                return day
        day = day + timedelta(days=1)
    return day


def next_in_window(dt_utc: datetime, db: Session | None = None) -> datetime:
    """If `dt_utc` is outside the send window, roll forward to the next valid in-window slot.

    Applies a random offset across the FULL configured window width so a narrow
    window (e.g. 9-10) still gets sends spread within it rather than all stacking
    at 09:xx.
    Returns a naive UTC datetime to match existing storage convention.
    """
    sched = resolve_scheduling(db)
    if not sched["enabled"]:
        return dt_utc.replace(tzinfo=None) if dt_utc.tzinfo else dt_utc

    tz = ZoneInfo(sched["timezone"])
    if dt_utc.tzinfo is None:
        aware = dt_utc.replace(tzinfo=timezone.utc)
    else:
        aware = dt_utc.astimezone(timezone.utc)

    local = aware.astimezone(tz)
    if _is_in_window_local(local, sched):
        return aware.astimezone(timezone.utc).replace(tzinfo=None)

    next_start_local = _next_window_start_local(local, sched)
    window_minutes = max(1, (sched["hour_end"] - sched["hour_start"]) * 60)
    jitter_minutes = random.randint(0, window_minutes - 1)
    next_start_local = next_start_local.replace(minute=0, second=0, microsecond=0) + timedelta(minutes=jitter_minutes)

    return next_start_local.astimezone(timezone.utc).replace(tzinfo=None)


def window_status(db: Session | None = None) -> dict:
    """Return current window status for health endpoints."""
    sched = resolve_scheduling(db)
    now_utc = datetime.now(timezone.utc)
    tz = ZoneInfo(sched["timezone"])
    now_local = now_utc.astimezone(tz)
    in_window = (
        True if not sched["enabled"] else _is_in_window_local(now_local, sched)
    )

    if not sched["enabled"]:
        next_start_iso = now_local.isoformat()
    else:
        next_start_local = _next_window_start_local(now_local, sched)
        next_start_iso = next_start_local.isoformat()

    return {
        "in_window": in_window,
        "next_window_start": next_start_iso,
        "timezone": sched["timezone"],
        "enabled": sched["enabled"],
        "hour_start": sched["hour_start"],
        "hour_end": sched["hour_end"],
        "weekdays_only": sched["weekdays_only"],
    }


def compute_safe_schedule_plan(
    db: Session | None,
    total_count: int,
    sent_today: int | None = None,
    now_utc: datetime | None = None,
    safe_batch: int | None = None,
    batch_gap_minutes: int = 60,
    user: User | None = None,
    sent_last_hour: int | None = None,
    allow_immediate: bool = True,
) -> dict:
    """Compute exact office-hours-aware send slots and completion estimate.

    Enforces:
    - Per-user Account Maturing daily limit (20/day -> +10/+20 -> 300/day max)
    - Hourly Safe Sending ceiling (max 25 mails per rolling 60-minute hour)
    """
    sched = resolve_scheduling(db)
    hourly_cap = max(1, safe_batch or settings.HOURLY_SEND_CAP)
    tz = ZoneInfo(sched["timezone"])

    if now_utc is None:
        now_aware = datetime.now(timezone.utc)
    elif now_utc.tzinfo is None:
        now_aware = now_utc.replace(tzinfo=timezone.utc)
    else:
        now_aware = now_utc.astimezone(timezone.utc)

    if db is not None and user is not None:
        daily_cap = max(1, evaluate_user_maturity(db, user, now_utc=now_aware))
        if sent_today is None:
            sent_today = user_sends_today(db, user.id, now_utc=now_aware)
        if sent_last_hour is None:
            sent_last_hour = user_sends_last_hour(db, user.id, now_utc=now_aware)
    else:
        daily_cap = max(1, resolve_daily_send_cap(db))
        if sent_today is None:
            sent_today = user_sends_today(db, None, now_utc=now_aware) if db is not None else 0
        if sent_last_hour is None:
            sent_last_hour = user_sends_last_hour(db, None, now_utc=now_aware) if db is not None else 0

    now_local = now_aware.astimezone(tz)
    in_window_now = True if not sched["enabled"] else _is_in_window_local(now_local, sched)
    remaining_today = max(0, daily_cap - sent_today)
    remaining_this_hour = max(0, min(remaining_today, hourly_cap - sent_last_hour))
    max_cap = settings.MATURITY_MAX_CAP
    active_inc = settings.MATURITY_ACTIVE_INCREMENT
    passive_inc = settings.MATURITY_PASSIVE_INCREMENT

    if total_count <= 0:
        return {
            "total_recipients": 0,
            "immediate_count": 0,
            "queued_count": 0,
            "daily_cap": daily_cap,
            "max_daily_cap": max_cap,
            "hourly_cap": hourly_cap,
            "sent_today": sent_today,
            "sent_last_hour": sent_last_hour,
            "remaining_today": remaining_today,
            "remaining_this_hour": remaining_this_hour,
            "safe_batch_size": hourly_cap,
            "in_office_hours_now": in_window_now,
            "office_hours_label": f"{sched['hour_start']:02d}:00–{sched['hour_end']:02d}:00 {sched['timezone']}"
            + (" (Mon–Fri)" if sched["weekdays_only"] else " (Daily)"),
            "first_send_label": None,
            "estimated_days": 0,
            "estimated_completion_at": None,
            "estimated_completion_label": None,
            "estimated_duration_label": "0 emails",
            "scheduled_slots_utc": [],
        }

    # Immediate safe burst strictly requires:
    # 1. allow_immediate=True
    # 2. Current time is inside corporate working hours (`in_window_now`)
    # 3. User has remaining daily matured quota AND remaining 25/hr rolling quota
    if allow_immediate and in_window_now and remaining_this_hour > 0:
        immediate_count = min(total_count, remaining_this_hour)
    else:
        immediate_count = 0

    queued_count = total_count - immediate_count
    scheduled_slots_utc: list[datetime] = []
    used_on_day: dict = {now_local.date(): sent_today + immediate_count}
    cap_for_day: dict = {now_local.date(): daily_cap}

    def _get_day_cap(target_day) -> int:
        if target_day in cap_for_day:
            return cap_for_day[target_day]
        # Walk forward from latest known day applying maturing rules (+20 if hit, +10 otherwise)
        known_days = sorted(cap_for_day.keys())
        last_d = known_days[-1]
        cur_c = cap_for_day[last_d]
        if user is None:
            cap_for_day[target_day] = cur_c
            return cur_c
        d_iter = last_d
        while d_iter < target_day:
            used_d = used_on_day.get(d_iter, 0)
            if cur_c < max_cap:
                cur_c = min(max_cap, cur_c + (active_inc if used_d >= cur_c else passive_inc))
            d_iter = d_iter + timedelta(days=1)
            cap_for_day[d_iter] = cur_c
        return cap_for_day[target_day]

    # Wait 60 minutes after an immediate burst (or if current hour budget is already exhausted while in-window)
    if immediate_count > 0 or (allow_immediate and in_window_now and remaining_this_hour == 0):
        cursor_local = now_local + timedelta(minutes=batch_gap_minutes)
    else:
        cursor_local = now_local

    batch_pos = 0
    last_local = now_local + timedelta(seconds=immediate_count * 9)

    for _ in range(queued_count):
        if sched["enabled"]:
            cursor_local = _next_window_start_local(cursor_local, sched)
            while used_on_day.get(cursor_local.date(), 0) >= _get_day_cap(cursor_local.date()):
                next_day = (cursor_local + timedelta(days=1)).replace(
                    hour=sched["hour_start"], minute=0, second=0, microsecond=0
                )
                cursor_local = _next_window_start_local(next_day, sched)
                batch_pos = 0
        else:
            while used_on_day.get(cursor_local.date(), 0) >= _get_day_cap(cursor_local.date()):
                cursor_local = (cursor_local + timedelta(days=1)).replace(
                    hour=0, minute=0, second=0, microsecond=0
                )
                batch_pos = 0

        slot_local = cursor_local + timedelta(seconds=batch_pos * 15)
        if sched["enabled"] and slot_local.hour >= sched["hour_end"]:
            next_day = (cursor_local + timedelta(days=1)).replace(
                hour=sched["hour_start"], minute=0, second=0, microsecond=0
            )
            cursor_local = _next_window_start_local(next_day, sched)
            while used_on_day.get(cursor_local.date(), 0) >= _get_day_cap(cursor_local.date()):
                next_day = (cursor_local + timedelta(days=1)).replace(
                    hour=sched["hour_start"], minute=0, second=0, microsecond=0
                )
                cursor_local = _next_window_start_local(next_day, sched)
            batch_pos = 0
            slot_local = cursor_local

        scheduled_slots_utc.append(slot_local.astimezone(timezone.utc).replace(tzinfo=None))
        last_local = slot_local
        used_on_day[cursor_local.date()] = used_on_day.get(cursor_local.date(), 0) + 1

        batch_pos += 1
        if batch_pos >= hourly_cap:
            batch_pos = 0
            cursor_local = cursor_local + timedelta(minutes=batch_gap_minutes)

    active_days = sum(1 for v in used_on_day.values() if v > 0)
    if queued_count == 0:
        mins = max(1, round((immediate_count * 9) / 60))
        duration_label = f"~{mins} min (immediate safe batch)"
    elif active_days <= 1:
        total_mins = max(1, int((last_local - now_local).total_seconds() // 60))
        hrs, rem_m = divmod(total_mins, 60)
        duration_label = f"~{hrs}h {rem_m}m today (max {hourly_cap}/hr)" if hrs else f"~{rem_m} min today"
    else:
        duration_label = f"~{active_days} days (limit {daily_cap}/day today, max {hourly_cap}/hr)"

    office_hours_label = (
        f"{sched['hour_start']:02d}:00–{sched['hour_end']:02d}:00 {sched['timezone']}"
        + (" (Mon–Fri)" if sched["weekdays_only"] else " (Daily)")
        if sched["enabled"]
        else "24/7 (no office-hours restriction)"
    )

    first_slot_local = (
        now_local
        if immediate_count > 0
        else (
            scheduled_slots_utc[0].replace(tzinfo=timezone.utc).astimezone(tz)
            if scheduled_slots_utc
            else now_local
        )
    )

    return {
        "total_recipients": total_count,
        "immediate_count": immediate_count,
        "queued_count": queued_count,
        "daily_cap": daily_cap,
        "max_daily_cap": max_cap,
        "hourly_cap": hourly_cap,
        "sent_today": sent_today,
        "sent_last_hour": sent_last_hour,
        "remaining_today": remaining_today,
        "remaining_this_hour": remaining_this_hour,
        "safe_batch_size": hourly_cap,
        "in_office_hours_now": in_window_now,
        "office_hours_label": office_hours_label,
        "first_send_label": first_slot_local.strftime("%a, %b %d at %I:%M %p"),
        "estimated_days": active_days,
        "estimated_completion_at": last_local.isoformat(),
        "estimated_completion_label": last_local.strftime("%a, %b %d at %I:%M %p"),
        "estimated_duration_label": duration_label,
        "scheduled_slots_utc": scheduled_slots_utc,
    }
