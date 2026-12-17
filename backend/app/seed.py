from __future__ import annotations

import re
from sqlalchemy import select
from sqlalchemy.orm import Session

from .ecell_templates import ECELL_TEMPLATES
from .models import CampaignStep, Template

_GENERATED_MERGE_TPL_RE = re.compile(r"^Mail Merge: .* \[[0-9a-f]{8}\]$")

DEFAULT_TEMPLATES = list(ECELL_TEMPLATES)


def seed_templates(db: Session) -> int:
    """Ensure ONLY the 3 official portfolio template sets (CnA, SnA, Events) are active.

    - Removes all legacy/non-portfolio reusable templates (e.g. Intro, Follow-up, Breakup,
      and older non-portfolio templates). If a legacy template is referenced by an existing
      historical CampaignStep, it is safely archived under the generated-merge naming
      convention (`Mail Merge: Legacy ... [<8hex>]`) so foreign keys remain intact while
      `/api/templates` exposes strictly the 3 active portfolio sets.
    - Upserts and synchronizes all official portfolio templates and their embedded
      multi-step follow-up campaigns.
    """
    official_names = {spec["name"] for spec in DEFAULT_TEMPLATES}
    changed = False
    added = 0

    # 1. Purge or archive all legacy non-generated templates not in official_names
    all_existing = db.scalars(select(Template)).all()
    referenced_tpl_ids = set(
        db.scalars(select(CampaignStep.template_id).distinct()).all()
    )

    for tpl in all_existing:
        if tpl.name in official_names:
            continue
        if _GENERATED_MERGE_TPL_RE.match(tpl.name or ""):
            continue
        if tpl.id in referenced_tpl_ids:
            tpl.name = f"Mail Merge: Legacy {tpl.name} [{tpl.id:08x}]"
        else:
            db.delete(tpl)
        changed = True

    if changed:
        db.flush()

    # 2. Insert or synchronize official CnA, SnA, and Events portfolio templates
    for spec in DEFAULT_TEMPLATES:
        existing = db.scalar(select(Template).where(Template.name == spec["name"]))
        if existing:
            if existing.category != spec["category"]:
                existing.category = spec["category"]
                changed = True
            if existing.subject_template != spec["subject_template"]:
                existing.subject_template = spec["subject_template"]
                changed = True
            if existing.body != spec["body"]:
                existing.body = spec["body"]
                changed = True
            if (existing.follow_ups or []) != (spec.get("follow_ups") or []):
                existing.follow_ups = list(spec.get("follow_ups") or [])
                changed = True
            if existing.file_path != (spec.get("file_path") or ""):
                existing.file_path = spec.get("file_path") or ""
                changed = True
            continue

        db.add(
            Template(
                name=spec["name"],
                category=spec["category"],
                format=spec.get("format", "html"),
                file_path=spec.get("file_path", ""),
                subject_template=spec["subject_template"],
                body=spec["body"],
                follow_ups=list(spec.get("follow_ups") or []),
            )
        )
        added += 1
        changed = True

    if changed:
        db.commit()
    return added
