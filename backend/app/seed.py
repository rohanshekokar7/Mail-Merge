from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from .ecell_templates import ECELL_TEMPLATES
from .models import Template


DEFAULT_TEMPLATES = [
    *ECELL_TEMPLATES,
    {
        "name": "Intro",
        "category": "General",
        "file_path": "intro.html",
        "subject_template": "Quick question, {{ name | default('there') }}",
    },
    {
        "name": "Follow-up",
        "category": "Follow-Up Sequences",
        "file_path": "followup.html",
        "subject_template": "Re: quick question",
    },
    {
        "name": "Breakup",
        "category": "Follow-Up Sequences",
        "file_path": "breakup.html",
        "subject_template": "Closing the loop",
    },
]


def seed_templates(db: Session) -> int:
    """Insert curated E-Cell IIT Kharagpur & default templates if not already present."""
    added = 0
    updated_categories = False
    for spec in DEFAULT_TEMPLATES:
        existing = db.scalar(select(Template).where(Template.name == spec["name"]))
        if existing:
            if spec.get("category") and (not existing.category or existing.category == "General"):
                if existing.category != spec["category"]:
                    existing.category = spec["category"]
                    updated_categories = True
            continue
        db.add(Template(**spec))
        added += 1
    if added or updated_categories:
        db.commit()
    return added
