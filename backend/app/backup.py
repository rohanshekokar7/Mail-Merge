"""Nightly SQLite snapshot job.

Uses sqlite3's online backup API into a private temp file, verifies integrity,
atomically renames into place, and retains the latest BACKUP_RETAIN snapshots.
"""
from __future__ import annotations

import logging
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from .cache import acquire_distributed_lock, release_distributed_lock
from .config import settings

logger = logging.getLogger(__name__)


def _db_path() -> Path:
    url = settings.DATABASE_URL.split("?", 1)[0]
    prefix = "sqlite:///"
    if not url.startswith(prefix):
        raise RuntimeError(f"backup only supports sqlite URLs, got: {url}")
    raw = url[len(prefix):]
    if raw in ("", ":memory:"):
        raise RuntimeError("cannot back up an in-memory sqlite database")
    return Path(raw)


def backup_once() -> Path:
    src = _db_path()
    if not src.exists():
        raise FileNotFoundError(f"sqlite db not found: {src}")
    dest_dir = Path(settings.BACKUP_DIR)
    dest_dir.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(dest_dir, 0o700)
    except OSError:
        pass
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S_%fZ")
    dest = dest_dir / f"app-{ts}.db"
    tmp = dest_dir / f".app-{ts}.db.tmp"
    src_conn = sqlite3.connect(str(src))
    try:
        dest_conn = sqlite3.connect(str(tmp))
        try:
            src_conn.backup(dest_conn)
            chk = dest_conn.execute("PRAGMA integrity_check").fetchone()
            if not chk or str(chk[0]).lower() != "ok":
                raise RuntimeError(f"backup integrity check failed: {chk}")
        finally:
            dest_conn.close()
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    finally:
        src_conn.close()
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, dest)
    keep = max(1, int(settings.BACKUP_RETAIN or 1))
    _prune(dest_dir, keep)
    logger.info("backup: wrote %s (retained latest %d)", dest, keep)
    return dest


def _prune(dest_dir: Path, retain: int) -> None:
    keep = max(1, retain)
    files = sorted((p for p in dest_dir.glob("app-*.db")), key=lambda p: p.name, reverse=True)
    for old in files[keep:]:
        try:
            os.remove(old)
        except OSError:
            pass


def backup_job() -> None:
    if not settings.BACKUP_ENABLED:
        return
    tok = acquire_distributed_lock("nightly_backup", ttl_seconds=600)
    if not tok:
        return
    try:
        backup_once()
    except Exception:
        logger.exception("backup: failed")
    finally:
        release_distributed_lock("nightly_backup", tok)
