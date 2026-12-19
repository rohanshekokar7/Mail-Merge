"""Lightweight runtime SQLite migrations.

We're not on Alembic. This module inspects the live DB at startup and applies
ALTER TABLE add-column statements for any columns missing on existing prod
databases. Idempotent; safe to call on every boot.
"""
from __future__ import annotations

import logging
from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

logger = logging.getLogger(__name__)


# (table, column, "<col-def>") — col-def must be a valid SQLite type/default
_ADDITIVE: list[tuple[str, str, str]] = [
    ("templates", "body", "TEXT"),
    ("templates", "format", "VARCHAR(16) NOT NULL DEFAULT 'html'"),
    ("enrollments", "stage", "VARCHAR(32) NOT NULL DEFAULT 'pending'"),
    ("campaigns", "thread_emails", "BOOLEAN NOT NULL DEFAULT 0"),
    ("campaigns", "user_id", "INTEGER"),
    ("campaigns", "attachments", "TEXT"),
    ("scheduled_sends", "sent_subject", "TEXT"),
    ("users", "google_refresh_token", "VARCHAR(512)"),
    ("users", "google_access_token", "VARCHAR(1024)"),
    ("users", "daily_limit", "INTEGER NOT NULL DEFAULT 20"),
    ("users", "limit_last_evaluated_date", "VARCHAR(16)"),
    ("campaigns", "sheet_url", "TEXT"),
    ("campaigns", "sheet_id", "VARCHAR(255)"),
    ("campaigns", "sheet_gid", "VARCHAR(64)"),
    ("campaigns", "sheet_sync_enabled", "BOOLEAN NOT NULL DEFAULT 0"),
    ("campaigns", "sheet_last_synced_at", "DATETIME"),
    ("campaigns", "sheet_sync_error", "TEXT"),
    ("mail_merge_drafts", "sheet_sync_enabled", "BOOLEAN NOT NULL DEFAULT 0"),
    ("campaign_steps", "condition", "VARCHAR(32) NOT NULL DEFAULT 'no_reply'"),
    ("mail_merge_drafts", "follow_ups", "TEXT"),
    ("templates", "category", "VARCHAR(64) NOT NULL DEFAULT 'General'"),
    ("templates", "follow_ups", "TEXT"),
    ("users", "custom_daily_limit", "INTEGER"),
    ("templates", "is_system", "BOOLEAN NOT NULL DEFAULT 0"),
    ("contacts", "user_id", "INTEGER"),
    ("campaigns", "source_type", "VARCHAR(32)"),
    ("campaigns", "source_name", "VARCHAR(255)"),
    ("campaigns", "source_data", "TEXT"),
]


def apply_migrations(engine: Engine) -> None:
    insp = inspect(engine)
    with engine.begin() as conn:
        for table, column, coldef in _ADDITIVE:
            if not insp.has_table(table):
                continue
            cols = {c["name"] for c in insp.get_columns(table)}
            if column in cols:
                continue
            logger.info("migrations: ALTER %s ADD %s %s", table, column, coldef)
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {coldef}"))

        # One-shot: collapse legacy ContactStage values stored on enrollments.stage
        # into the new RecipientStage enum (pending/sent/opened/replied).
        if insp.has_table("enrollments"):
            stage_map = {
                "new": "pending",
                "contacted": "sent",
                "interested": "replied",
                "registered": "replied",
                "lost": "sent",
            }
            for old, new in stage_map.items():
                conn.execute(
                    text("UPDATE enrollments SET stage = :new WHERE stage = :old"),
                    {"new": new, "old": old},
                )

        # file_path was NOT NULL in original schema. SQLite can't drop NOT NULL
        # cleanly, so we just stop enforcing it at the ORM layer; existing rows
        # are unaffected, new in-DB-body templates pass an empty string.
