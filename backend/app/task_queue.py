"""Distributed Task Queue Dispatcher (ARQ + Redis with Managed Executor Fallback).

Replaces raw `threading.Thread(..., daemon=True)` fire-and-forget threads with:
1. Durable Redis-backed ARQ jobs (`_defer_by` staggered human-like send pacing,
   deduplicated job IDs, out-of-process execution) whenever Redis + an active ARQ
   worker (`mm:worker:arq:heartbeat`) are online.
2. A bounded, graceful-shutdown `ThreadPoolExecutor` fallback when running solo
   (`uvicorn app.main:app`) without an external ARQ worker process, so local
   development and single-container deployments work with zero setup and never
   abruptly kill in-flight SMTP/HTTP operations on shutdown.
"""
from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import logging
import random
import threading
import time
from typing import Any, Callable, Optional

from arq.connections import ArqRedis, RedisSettings, create_pool

from .cache import get_redis_client
from .config import settings

logger = logging.getLogger("app.task_queue")

WORKER_HEARTBEAT_KEY = "mm:worker:arq:heartbeat"

_LOCAL_EXECUTOR = ThreadPoolExecutor(max_workers=4, thread_name_prefix="mm-task-worker")
_PENDING_TIMERS_LOCK = threading.Lock()
_PENDING_TIMERS: set[threading.Timer] = set()
_SHUTTING_DOWN = False


def is_arq_worker_online() -> bool:
    """Check whether at least one external ARQ worker has published a live heartbeat."""
    client = get_redis_client()
    if client is None:
        return False
    try:
        return bool(client.exists(WORKER_HEARTBEAT_KEY))
    except Exception:
        return False


def queue_status() -> dict[str, Any]:
    arq_online = is_arq_worker_online()
    with _PENDING_TIMERS_LOCK:
        scheduled_timers = len(_PENDING_TIMERS)
    return {
        "mode": "arq_redis" if arq_online else "managed_executor_fallback",
        "arq_worker_online": arq_online,
        "embedded_scheduler_disabled": bool(settings.DISABLE_EMBEDDED_SCHEDULER),
        "scheduled_local_timers": scheduled_timers,
    }


async def _enqueue_arq_jobs_async(
    jobs: list[tuple[str, tuple[Any, ...], dict[str, Any]]],
) -> bool:
    if not settings.REDIS_URL:
        return False
    pool: Optional[ArqRedis] = None
    try:
        redis_settings = RedisSettings.from_dsn(settings.REDIS_URL)
        pool = await create_pool(redis_settings)
        for func_name, args, kwargs in jobs:
            await pool.enqueue_job(func_name, *args, **kwargs)
        return True
    except Exception as exc:
        logger.warning("ARQ enqueue failed (%s); falling back to managed executor.", exc)
        return False
    finally:
        if pool is not None:
            try:
                await pool.aclose()
            except Exception:
                pass


def _enqueue_arq_jobs(
    jobs: list[tuple[str, tuple[Any, ...], dict[str, Any]]],
) -> bool:
    """Synchronously bridge job enqueueing into ARQ Redis pool."""
    if not is_arq_worker_online():
        return False
    try:
        # Run inside a dedicated short-lived event loop thread if called from within FastAPI's loop
        try:
            asyncio.get_running_loop()
            in_running_loop = True
        except RuntimeError:
            in_running_loop = False

        if not in_running_loop:
            return asyncio.run(_enqueue_arq_jobs_async(jobs))

        result_holder: list[bool] = [False]

        def _runner() -> None:
            result_holder[0] = asyncio.run(_enqueue_arq_jobs_async(jobs))

        t = threading.Thread(target=_runner, name="arq-enqueue-bridge")
        t.start()
        t.join(timeout=5.0)
        return result_holder[0]
    except Exception as exc:
        logger.warning("ARQ bridge error (%s); falling back to managed executor.", exc)
        return False


def _schedule_local_task(delay_seconds: float, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> None:
    if _SHUTTING_DOWN:
        return
    if delay_seconds <= 0.05:
        _LOCAL_EXECUTOR.submit(fn, *args, **kwargs)
        return

    timer_ref: list[Optional[threading.Timer]] = [None]

    def _fire() -> None:
        with _PENDING_TIMERS_LOCK:
            if timer_ref[0] is not None:
                _PENDING_TIMERS.discard(timer_ref[0])
        if not _SHUTTING_DOWN:
            _LOCAL_EXECUTOR.submit(fn, *args, **kwargs)

    tm = threading.Timer(delay_seconds, _fire)
    tm.daemon = False
    timer_ref[0] = tm
    with _PENDING_TIMERS_LOCK:
        _PENDING_TIMERS.add(tm)
    tm.start()


def execute_single_send_sync(send_id: int, enforce_rate_limits: bool = True) -> dict[str, Any]:
    """Execute one ScheduledSend safely with matured daily & 25/hr rate-limit checks,
    preserving reserved daily quota for due follow-up sends."""
    from .campaigns.scheduler import (
        count_due_today_followups,
        end_of_local_day_utc,
        send_one_now,
    )
    from .campaigns.window import is_in_window, next_in_window
    from .db import SessionLocal
    from .maturing import evaluate_user_maturity, user_sends_last_hour, user_sends_today
    from .models import ScheduledSend, SendStatus
    from .settings_store import resolve_daily_send_cap

    hourly_cap = max(1, settings.HOURLY_SEND_CAP)
    db = SessionLocal()
    try:
        if enforce_rate_limits:
            s_row = db.get(ScheduledSend, send_id)
            if not s_row or s_row.status != SendStatus.pending:
                return {"send_id": send_id, "outcome": "already_processed"}
            if not is_in_window(db=db):
                s_row.send_at = next_in_window(datetime.utcnow(), db=db)
                db.commit()
                return {"send_id": send_id, "outcome": "deferred_outside_office_hours"}
            camp_user = s_row.enrollment.campaign.user
            uid = camp_user.id if camp_user else None
            d_cap = (
                evaluate_user_maturity(db, camp_user)
                if camp_user is not None
                else resolve_daily_send_cap(db)
            )
            sent_today = user_sends_today(db, uid)
            is_followup = bool(s_row.step and s_row.step.order > 0)
            end_today = end_of_local_day_utc(db)
            reserved_fu = (
                0
                if is_followup
                else count_due_today_followups(db, uid, end_today_utc=end_today)
            )
            if sent_today + reserved_fu >= d_cap:
                s_row.send_at = next_in_window(end_today + timedelta(minutes=1), db=db)
                db.commit()
                return {"send_id": send_id, "outcome": "deferred_daily_cap"}
            if user_sends_last_hour(db, uid) >= hourly_cap:
                s_row.send_at = next_in_window(datetime.utcnow() + timedelta(minutes=60), db=db)
                db.commit()
                return {"send_id": send_id, "outcome": "deferred_hourly_cap"}

        res = send_one_now(db, send_id)
        return {"send_id": send_id, "outcome": res.status.value}
    except Exception as exc:
        logger.exception("Task queue failed send_id=%s", send_id)
        return {"send_id": send_id, "outcome": "failed", "error": str(exc)}
    finally:
        db.close()


def enqueue_send_batch(send_ids: list[int], enforce_rate_limits: bool = True) -> str:
    """Dispatch a batch of `ScheduledSend` IDs with staggered human-like jitter delays.

    Uses non-blocking `_defer_by` delayed jobs on ARQ + Redis when a worker is
    online, or staggered non-blocking timers on the managed executor otherwise.
    Returns the dispatch backend name (`'arq_redis'` or `'managed_executor'`).
    """
    if not send_ids:
        return "noop"

    lo = max(5, settings.SEND_JITTER_MIN_SECONDS)
    hi = max(12, settings.SEND_JITTER_MAX_SECONDS)
    a, b = sorted((lo, hi))

    delays: list[float] = []
    cumulative = 0.0
    for idx in range(len(send_ids)):
        delays.append(cumulative)
        if idx < len(send_ids) - 1 and (a > 0 or b > 0):
            cumulative += random.uniform(a, b)

    batch_nonce = int(time.time() * 1000)
    arq_jobs: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = [
        (
            "dispatch_single_send_task",
            (sid, enforce_rate_limits),
            {
                "_job_id": f"send:{sid}:{batch_nonce}",
                "_defer_by": timedelta(seconds=round(delay_sec, 2)),
            },
        )
        for sid, delay_sec in zip(send_ids, delays)
    ]

    if _enqueue_arq_jobs(arq_jobs):
        logger.info("Enqueued %d staggered sends to ARQ Redis queue", len(send_ids))
        return "arq_redis"

    logger.info("Scheduled %d staggered sends on managed task executor", len(send_ids))
    for sid, delay_sec in zip(send_ids, delays):
        _schedule_local_task(delay_sec, execute_single_send_sync, sid, enforce_rate_limits)
    return "managed_executor"


def enqueue_background_callable(
    arq_task_name: str,
    local_fn: Callable[..., Any],
    *args: Any,
    job_id: Optional[str] = None,
    defer_seconds: float = 0.0,
) -> str:
    """Enqueue a generic background task (e.g. Google Sheets writeback) via ARQ or executor."""
    kwargs: dict[str, Any] = {}
    if job_id:
        kwargs["_job_id"] = job_id
    if defer_seconds > 0:
        kwargs["_defer_by"] = timedelta(seconds=defer_seconds)

    if _enqueue_arq_jobs([(arq_task_name, args, kwargs)]):
        return "arq_redis"

    _schedule_local_task(defer_seconds, local_fn, *args)
    return "managed_executor"


def shutdown_task_executor(wait: bool = True) -> None:
    """Cancel pending delayed timers (leaving DB rows pending for next boot) and drain active sends."""
    global _SHUTTING_DOWN
    _SHUTTING_DOWN = True
    with _PENDING_TIMERS_LOCK:
        timers = list(_PENDING_TIMERS)
        _PENDING_TIMERS.clear()
    for tm in timers:
        tm.cancel()
    try:
        _LOCAL_EXECUTOR.shutdown(wait=wait, cancel_futures=True)
    except Exception:
        pass
