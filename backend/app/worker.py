"""ARQ Distributed Worker Entrypoint (`python -m arq app.worker.WorkerSettings`).

Executes email dispatches, scheduled send queue ticks, reply polling, Google Sheets
live writebacks, and nightly SQLite backups out-of-process over Redis.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any

from arq import cron
from arq.connections import RedisSettings

from .backup import backup_job
from .cache import get_redis_client
from .campaigns.scheduler import poll_replies_job, tick_send_queue
from .config import settings
from .logging_setup import configure_logging
from .task_queue import WORKER_HEARTBEAT_KEY, execute_single_send_sync

configure_logging()
logger = logging.getLogger("app.worker")


def _publish_heartbeat() -> None:
    client = get_redis_client()
    if client is not None:
        try:
            client.setex(WORKER_HEARTBEAT_KEY, 120, "online")
        except Exception:
            pass


async def startup(ctx: dict[str, Any]) -> None:
    await asyncio.to_thread(_publish_heartbeat)
    logger.info("ARQ distributed worker started (redis=%s)", settings.REDIS_URL)


async def shutdown(ctx: dict[str, Any]) -> None:
    client = get_redis_client()
    if client is not None:
        try:
            await asyncio.to_thread(client.delete, WORKER_HEARTBEAT_KEY)
        except Exception:
            pass
    logger.info("ARQ distributed worker stopped.")


async def worker_heartbeat_task(ctx: dict[str, Any]) -> str:
    await asyncio.to_thread(_publish_heartbeat)
    return "ok"


async def dispatch_single_send_task(
    ctx: dict[str, Any],
    send_id: int,
    enforce_rate_limits: bool = True,
) -> dict[str, Any]:
    return await asyncio.to_thread(execute_single_send_sync, send_id, enforce_rate_limits)


async def tick_send_queue_task(ctx: dict[str, Any]) -> str:
    await asyncio.to_thread(_publish_heartbeat)
    await asyncio.to_thread(tick_send_queue)
    return "tick_done"


async def poll_replies_task(ctx: dict[str, Any]) -> str:
    await asyncio.to_thread(poll_replies_job)
    return "poll_done"


async def nightly_backup_task(ctx: dict[str, Any]) -> str:
    await asyncio.to_thread(backup_job)
    return "backup_done"


async def sync_google_sheet_task(ctx: dict[str, Any], campaign_id: int) -> dict[str, Any]:
    from .gmail.sheets import sync_campaign_sheet_by_id

    return await asyncio.to_thread(sync_campaign_sheet_by_id, campaign_id)


class WorkerSettings:
    redis_settings = RedisSettings.from_dsn(settings.REDIS_URL or "redis://localhost:6379/0")
    on_startup = startup
    on_shutdown = shutdown
    max_jobs = 10
    job_timeout = 180
    functions = [
        dispatch_single_send_task,
        tick_send_queue_task,
        poll_replies_task,
        nightly_backup_task,
        sync_google_sheet_task,
        worker_heartbeat_task,
    ]
    cron_jobs = [
        cron(worker_heartbeat_task, second=0),
        cron(tick_send_queue_task, second=10),
        cron(poll_replies_task, second=35),
        cron(nightly_backup_task, hour=settings.BACKUP_HOUR_UTC, minute=0),
    ]
