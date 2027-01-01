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
    ("users", "designation", "VARCHAR(64) NOT NULL DEFAULT 'associate_manager'"),
    ("users", "portfolio", "VARCHAR(128)"),
    ("templates", "created_by_user_id", "INTEGER"),
    ("users", "email_verified", "BOOLEAN NOT NULL DEFAULT 1"),
    ("users", "token_version", "INTEGER NOT NULL DEFAULT 0"),
    ("scheduled_sends", "claimed_at", "TIMESTAMP"),
    ("scheduled_sends", "attempt_token", "VARCHAR(64)"),
    ("scheduled_sends", "gmail_api_id", "VARCHAR(128)"),
]


def _dialect_coldef(coldef: str, dialect_name: str) -> str:
    if dialect_name == "postgresql":
        return (
            coldef
            .replace("BOOLEAN NOT NULL DEFAULT 0", "BOOLEAN NOT NULL DEFAULT FALSE")
            .replace("BOOLEAN NOT NULL DEFAULT 1", "BOOLEAN NOT NULL DEFAULT TRUE")
            .replace("DATETIME", "TIMESTAMP")
        )
    return coldef


def apply_migrations(engine: Engine) -> None:
    insp = inspect(engine)
    dialect_name = engine.dialect.name
    with engine.begin() as conn:
        for table, column, coldef in _ADDITIVE:
            if not insp.has_table(table):
                continue
            cols = {c["name"] for c in insp.get_columns(table)}
            if column in cols:
                continue
            ddl_def = _dialect_coldef(coldef, dialect_name)
            logger.info("migrations: ALTER %s ADD %s %s", table, column, ddl_def)
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl_def}"))

        # Create helpful missing indexes idempotently
        _INDEX_DDL = [
            "CREATE INDEX IF NOT EXISTS ix_scheduled_sends_status_send_at ON scheduled_sends (status, send_at)",
            "CREATE INDEX IF NOT EXISTS ix_scheduled_sends_enrollment_id ON scheduled_sends (enrollment_id)",
            "CREATE INDEX IF NOT EXISTS ix_scheduled_sends_gmail_api_id ON scheduled_sends (gmail_api_id)",
            "CREATE INDEX IF NOT EXISTS ix_enrollments_campaign_id ON enrollments (campaign_id)",
            "CREATE INDEX IF NOT EXISTS ix_enrollments_contact_id ON enrollments (contact_id)",
            "CREATE INDEX IF NOT EXISTS ix_events_contact_id ON events (contact_id)",
            "CREATE INDEX IF NOT EXISTS ix_events_send_id_type ON events (send_id, type)",
            "CREATE INDEX IF NOT EXISTS ix_tracking_tokens_send_id ON tracking_tokens (send_id)",
            "CREATE INDEX IF NOT EXISTS ix_campaigns_user_id ON campaigns (user_id)",
            "CREATE INDEX IF NOT EXISTS ix_contacts_user_id ON contacts (user_id)",
        ]
        for idx_sql in _INDEX_DDL:
            try:
                conn.execute(text(idx_sql))
            except Exception as exc:
                logger.debug("migrations: skipping index (%s): %s", idx_sql, exc)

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

        # Normalize legacy/typo portfolio names (e.g. "Web Devlopment" -> "Web")
        if insp.has_table("users"):
            from .auth_utils import normalize_portfolios
            rows = conn.execute(text("SELECT id, portfolio FROM users WHERE portfolio IS NOT NULL")).fetchall()
            for row_id, raw_port in rows:
                norm_port = normalize_portfolios(raw_port)
                if norm_port != raw_port:
                    conn.execute(
                        text("UPDATE users SET portfolio = :p WHERE id = :id"),
                        {"p": norm_port, "id": row_id},
                    )
        if insp.has_table("templates"):
            from .auth_utils import normalize_portfolio
            trows = conn.execute(text("SELECT id, category FROM templates WHERE category IS NOT NULL")).fetchall()
            for row_id, raw_cat in trows:
                norm_cat = normalize_portfolio(raw_cat)
                if norm_cat and norm_cat != raw_cat:
                    conn.execute(
                        text("UPDATE templates SET category = :c WHERE id = :id"),
                        {"c": norm_cat, "id": row_id},
                    )

        # file_path was NOT NULL in original schema. SQLite can't drop NOT NULL
        # cleanly, so we just stop enforcing it at the ORM layer; existing rows
        # are unaffected, new in-DB-body templates pass an empty string.
