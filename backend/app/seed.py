from __future__ import annotations

import re
from sqlalchemy import select
from sqlalchemy.orm import Session

from .ecell_templates import ECELL_TEMPLATES
from .models import CampaignStep, Template

_GENERATED_MERGE_TPL_RE = re.compile(r"^Mail Merge: .* \[[0-9a-f]{8}\]$")

DEFAULT_TEMPLATES = list(ECELL_TEMPLATES)

# Explicit registry of retired system-seeded template names across historical releases.
# ONLY templates in this set (or marked `is_system=True` and removed from `DEFAULT_TEMPLATES`)
# are cleaned up on startup — custom user-created templates (`is_system=False`) are NEVER deleted!
RETIRED_SYSTEM_TEMPLATE_NAMES: frozenset[str] = frozenset(
    {
        # Legacy default starter templates
        "Intro",
        "Follow-up",
        "Breakup",
        # Retired v1 system-seeded templates
        "GES: Startup Camp & VC Connect Invite",
        "GES: Intern Carnival Startup Hiring Invite",
        "GES: Product Expo Campus Showcase",
        "Empresario: Global B-Model Pitching Invite",
        "LSM: Local Startups' Meet City Pitch Invite",
        "SSP & STARTIN: Startup Services & Talent Partnership",
        "GES: Keynote & Fireside Speaker Invitation",
        "GES: Sector Panel Discussion Invitation",
        "EAD: Pan-India City Guest Speaker Invitation",
        "Empresario: Grand Finale Jury & Mentor Invitation",
        "Million at Stake: Investor Jury & Live Deal Table",
        "Alumni Founder: GES Campus Homecoming & Talk",
        "Alumni Investor & VC: Startup Camp & Empresario Jury",
        "Alumni Mentorship: Cohort Office Hours for KGP Founders",
        "Alumni Warm Intro & Guidance Request",
        "EAD: Host College & Campus Association Proposal",
        "Incubator & Accelerator Partner: Empresario Track",
        "College E-Cell Delegation Invite for GES",
        "Media & Ecosystem Coverage Partnership (GES & Empresario)",
        "GES & Empresario: Corporate Title & Track Sponsorship",
        "Venture Capital & Angel Network Conclave Invite",
        "E-Cell Follow-up 1: Short 3-Day Thread Bump",
        "E-Cell Follow-up 2: Brochure & Schedule Check-in",
        "E-Cell Follow-up 3: Polite Closing the Loop",
        # Retired section-wise GES track templates (consolidated into single main GES Speaker template)
        "Events: GES Guest Speaker — Flagship Summit Invitation (General Keynote)",
        "Events: GES Guest Speaker — Technology & DeepTech Track",
        "Events: GES Guest Speaker — Sustainability & ClimateTech Track",
        "Events: GES Guest Speaker — Entrepreneurship & Founders Track",
        "Events: GES Guest Speaker — Corporate & Industry Leadership Track",
        "Events: GES Guest Speaker — Product & Consumer Innovation Track",
        "Events: GES Guest Speaker — Marketing, Brand & Growth Track",
    }
)


def seed_templates(db: Session) -> int:
    """Seed the official 3-portfolio E-Cell templates while strictly preserving custom user templates.

    Safety Guarantees:
    - Custom templates created or duplicated by users (`is_system=False`) are NEVER deleted
      or overwritten across server restarts, even when they are not attached to any campaign.
    - User edits to an official template (`PATCH /api/templates/{id}`, which sets `is_system=False`)
      are likewise preserved across restarts.
    - Only known retired system templates (`RETIRED_SYSTEM_TEMPLATE_NAMES` or `is_system=True`
      rows removed from `DEFAULT_TEMPLATES`) are retired (archived if FK-referenced by a
      historical CampaignStep, deleted otherwise).
    """
    official_names = {spec["name"] for spec in DEFAULT_TEMPLATES}
    changed = False
    added = 0

    all_existing = db.scalars(select(Template)).all()
    referenced_tpl_ids = set(
        db.scalars(select(CampaignStep.template_id).distinct()).all()
    )

    # 1. Retire ONLY known retired system templates (never user-created custom templates)
    for tpl in all_existing:
        if tpl.name in official_names:
            continue
        if _GENERATED_MERGE_TPL_RE.match(tpl.name or ""):
            continue
        is_retired_system = (tpl.name in RETIRED_SYSTEM_TEMPLATE_NAMES) or bool(tpl.is_system)
        if not is_retired_system:
            # Custom user-authored template -> strictly preserve!
            continue
        if tpl.id in referenced_tpl_ids:
            tpl.name = f"Mail Merge: Legacy {tpl.name} [{tpl.id:08x}]"
            tpl.is_system = False
        else:
            db.delete(tpl)
        changed = True

    if changed:
        db.flush()

    # 2. Insert missing official templates & keep unmodified system templates in sync
    for spec in DEFAULT_TEMPLATES:
        existing = db.scalar(select(Template).where(Template.name == spec["name"]))
        if existing:
            # Backfill is_system=True on unmodified system rows migrated from pre-flag schema
            if not existing.is_system and existing.body == spec["body"] and existing.subject_template == spec["subject_template"]:
                existing.is_system = True
                changed = True

            if existing.is_system:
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
                is_system=True,
            )
        )
        added += 1
        changed = True

    if changed:
        db.commit()
    return added
