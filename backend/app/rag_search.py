"""Hybrid Semantic RAG Search Engine for E-Cell IIT Kharagpur MailMerge Portal.

Combines:
1. 22-dimension Latent Domain & Outreach Concept Embeddings (bridging semantic intent
   even with zero keyword overlap, e.g. 'shark tank pitch money' -> Million-At-Stake,
   'audio interview show' -> Entrepre-On-Air, 'green climate talk' -> GES Sustainability,
   'former kgp student founder' -> KEM Alumni).
2. 256-dimension L2-normalized Character N-Gram Subword Cosine Embeddings (capturing
   morphological variants and typos like 'empresrio', 'entreprenuer', 'mentrship').
3. Field-weighted Okapi BM25 Lexical Scoring + Fuzzy Edit-Distance Token Matching.
4. Context-Chunk Passage Extraction + Grounded RAG Answer Synthesis across Templates,
   Campaigns, Contacts, Inbox Replies, Drafts, and Sent Mails.
"""
from __future__ import annotations

from collections import Counter
import difflib
import html
import math
import re
from typing import Any, Optional
from sqlalchemy import select
from sqlalchemy.orm import Session

from .auth_utils import SUPER_ADMIN_EMAIL, contact_visibility_clause
from .models import (
    Campaign,
    Contact,
    Enrollment,
    Event,
    EventType,
    MailMergeDraft,
    ScheduledSend,
    Template,
    User,
    UserRole,
)

_WORD_RE = re.compile(r"[a-z0-9]+")
_GENERATED_MERGE_TPL_RE = re.compile(r"^Mail Merge: .* \[[0-9a-f]{8}\]$")

STOPWORDS: frozenset[str] = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "have",
    "he", "in", "is", "it", "its", "of", "on", "or", "that", "the", "to", "was",
    "were", "will", "with", "we", "you", "your", "our", "this", "these", "those",
    "can", "could", "would", "should", "may", "might", "i", "me", "my", "us",
    "am", "do", "does", "did", "about", "into", "through", "over", "under",
})

# Latent Semantic Concept Dimensions: (concept_id, human_label, weighted_trigger_terms)
SEMANTIC_CONCEPTS: list[tuple[str, str, tuple[str, ...]]] = [
    (
        "investor_fundraising",
        "Investor & Fundraising (MAS / VC)",
        (
            "investor", "investors", "vc", "vcs", "venture", "capital", "capitalist",
            "angel", "angels", "funding", "fundraising", "fund", "funds", "invest",
            "investment", "pitch", "pitching", "shark", "tank", "million", "stake",
            "mas", "diligence", "negotiate", "valuation", "seed", "equity", "panel",
            "raise", "money", "financier", "syndicate", "portfolio",
        ),
    ),
    (
        "empresario_competition",
        "Empresario & B-Model Competition (CnA)",
        (
            "empresario", "competition", "competitions", "business", "model", "bmodel",
            "bplan", "contest", "prize", "pool", "track", "tracks", "registrations",
            "finale", "associating", "incentives", "accelerator", "challenge",
        ),
    ),
    (
        "ssp_startup_services",
        "Startup Services Program (SSP / Perks)",
        (
            "ssp", "service", "services", "hosting", "website", "legal", "financial",
            "coworking", "cloud", "credits", "aws", "saas", "discount", "discounted",
            "free", "perks", "fledgling", "catalyst", "portal", "infrastructure",
        ),
    ),
    (
        "cna_associations",
        "Associations & Partnerships (CnA)",
        (
            "cna", "association", "associations", "associate", "partner", "partnership",
            "partnerships", "collaborate", "collaboration", "deliverables", "branding",
            "publicity", "sponsor", "sponsorship", "barter", "media", "logo", "hyperlinked",
            "proposal", "mou", "outreach", "banners", "standees",
        ),
    ),
    (
        "sna_alumni_kem",
        "Alumni Relations & KEM (SnA)",
        (
            "sna", "alumni", "alumnus", "alumna", "kem", "kgpian", "kgpians", "alma",
            "mater", "grad", "graduate", "graduates", "batch", "homecoming", "reunion",
            "meet", "meetup", "chapter", "senior", "network", "legacy",
        ),
    ),
    (
        "ges_speaker_summit",
        "GES Guest Speaker & Summit (Events)",
        (
            "ges", "global", "summit", "speaker", "speakers", "keynote", "guest",
            "fireside", "luminary", "luminaries", "talk", "lecture", "address",
            "session", "distinguished", "stage", "lineup", "agenda", "conclave",
        ),
    ),
    (
        "domain_technology",
        "Technology, AI & DeepTech",
        (
            "technology", "tech", "ai", "artificial", "intelligence", "ml", "machine",
            "learning", "deeptech", "software", "engineering", "computing", "data",
            "cybersecurity", "robotics", "semiconductor", "quantum", "developer", "cto",
        ),
    ),
    (
        "domain_sustainability",
        "Sustainability, Climate & CleanTech",
        (
            "sustainability", "sustainable", "climate", "cleantech", "green", "energy",
            "renewable", "solar", "ev", "mobility", "esg", "environment", "environmental",
            "carbon", "circular", "impact", "social", "ecology", "waste", "netzero",
        ),
    ),
    (
        "domain_entrepreneurship",
        "Entrepreneurship & Founder Journey",
        (
            "entrepreneurship", "entrepreneur", "entrepreneurs", "entrepreneurial",
            "founder", "founders", "cofounder", "startup", "startups", "enterprise",
            "enterprises", "unicorn", "bootstrapped", "venture", "ventures", "journey",
            "building", "scale", "scaling", "ecosystem", "innovation",
        ),
    ),
    (
        "domain_corporate",
        "Corporate, CXO & Industry Leadership",
        (
            "corporate", "corporates", "cxo", "ceo", "cfo", "coo", "md", "director",
            "executive", "leadership", "industry", "enterprise", "banking", "bank",
            "finance", "bfsi", "consulting", "governance", "board", "chairperson",
        ),
    ),
    (
        "domain_product",
        "Product Management, Design & UX",
        (
            "product", "products", "cpo", "pm", "ux", "ui", "design", "consumer",
            "user", "roadmap", "feature", "prototype", "adoption", "retention",
            "experience", "craft", "hardware",
        ),
    ),
    (
        "domain_marketing",
        "Marketing, Brand & Growth",
        (
            "marketing", "cmo", "brand", "branding", "growth", "gtm", "market",
            "storytelling", "advertising", "pr", "communications", "campaign",
            "acquisition", "audience", "viral", "content", "digital", "distribution",
        ),
    ),
    (
        "eoa_podcast",
        "Entrepre-On-Air Podcast (EOA)",
        (
            "eoa", "entrepre", "air", "entrepreonair", "podcast", "episode", "interview",
            "conversational", "audio", "video", "show", "recording", "recorded",
            "listeners", "broadcast", "spotify", "youtube", "questions", "host",
        ),
    ),
    (
        "sbc_bootcamp_mentorship",
        "Startup Boot Camp & Mentorship (SBC)",
        (
            "sbc", "boot", "camp", "bootcamp", "mentor", "mentors", "mentorship",
            "mentoring", "guidance", "coach", "coaching", "advisory", "advisor",
            "rounds", "evaluation", "evaluations", "judge", "judges", "jury", "refine",
        ),
    ),
    (
        "followup_sequence",
        "Follow-Up & Availability Reminders",
        (
            "follow", "followup", "followups", "reminder", "gentle", "checkin",
            "polite", "bump", "nudge", "final", "availability", "update", "confirm",
            "confirmation", "schedule", "awaiting", "response",
        ),
    ),
    (
        "engagement_replied_positive",
        "Replies, Interested & Conversions",
        (
            "reply", "replied", "replies", "inbox", "interested", "registered",
            "converted", "positive", "confirmed", "onboard", "meeting", "call",
            "accepted", "thread", "conversation",
        ),
    ),
    (
        "engagement_opened_clicked",
        "Opened / Seen & Link Clicks",
        (
            "open", "opened", "opens", "seen", "read", "viewed", "view",
            "click", "clicked", "clicks", "visited", "engaged",
        ),
    ),
    (
        "delivery_issues",
        "Bounces, Failures & Unsubscribes",
        (
            "bounce", "bounced", "bounces", "fail", "failed", "failure", "error",
            "invalid", "undeliverable", "rejected", "spam", "blocked",
            "unsubscribe", "unsubscribed", "optout", "lost",
        ),
    ),
    (
        "queue_and_drafts",
        "Scheduled Queue & Saved Drafts",
        (
            "schedule", "scheduled", "queue", "queued", "pending", "upcoming",
            "later", "tomorrow", "draft", "drafts", "unsent", "saved", "wip",
        ),
    ),
]


_HTML_SCRIPT_STYLE_RE = re.compile(r"<(?:script|style)[^>]*>.*?</(?:script|style)>", re.IGNORECASE | re.DOTALL)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


def _strip_html_to_text(raw: Optional[str]) -> str:
    if not raw:
        return ""
    if "<" not in raw and "&" not in raw:
        return _WS_RE.sub(" ", raw).strip()
    cleaned = _HTML_SCRIPT_STYLE_RE.sub(" ", raw)
    cleaned = _HTML_TAG_RE.sub(" ", cleaned)
    return _WS_RE.sub(" ", html.unescape(cleaned)).strip()


def _stem_token(tok: str) -> str:
    """Fast deterministic English suffix stemmer for search normalization."""
    if len(tok) <= 3:
        return tok
    if tok.endswith("ies") and len(tok) > 4:
        return tok[:-3] + "y"
    if tok.endswith("ing") and len(tok) > 5:
        base = tok[:-3]
        if len(base) >= 3 and base[-1] == base[-2]:
            base = base[:-1]
        return base
    if tok.endswith("tion") and len(tok) > 5:
        return tok[:-3]
    if tok.endswith("ment") and len(tok) > 6:
        return tok[:-4]
    if tok.endswith("ness") and len(tok) > 6:
        return tok[:-4]
    if tok.endswith("ers") and len(tok) > 5:
        return tok[:-3]
    if tok.endswith("er") and len(tok) > 5:
        return tok[:-2]
    if tok.endswith("ed") and len(tok) > 4:
        return tok[:-2]
    if tok.endswith("es") and len(tok) > 4:
        return tok[:-2]
    if tok.endswith("s") and not tok.endswith("ss") and len(tok) > 3:
        return tok[:-1]
    return tok


def _tokenize(text: str) -> list[str]:
    low = (text or "").lower()
    raw_tokens = _WORD_RE.findall(low)
    out: list[str] = []
    for t in raw_tokens:
        if t in STOPWORDS:
            continue
        out.append(t)
        stemmed = _stem_token(t)
        if stemmed != t and stemmed not in STOPWORDS:
            out.append(stemmed)
    return out


# Pre-compute stemmed trigger lookup for fast concept projection
_CONCEPT_STEM_WEIGHTS: list[tuple[str, str, dict[str, float]]] = []
for _cid, _clabel, _terms in SEMANTIC_CONCEPTS:
    w_map: dict[str, float] = {}
    for idx, term in enumerate(_terms):
        # Earlier terms in a concept tuple carry slightly stronger specificity
        weight = 1.35 if idx < 5 else 1.0
        w_map[term] = max(w_map.get(term, 0.0), weight)
        st = _stem_token(term)
        w_map[st] = max(w_map.get(st, 0.0), weight * 0.92)
    _CONCEPT_STEM_WEIGHTS.append((_cid, _clabel, w_map))


def _compute_concept_vector(
    tokens: list[str],
    raw_low: str,
    allow_fuzzy: bool = False,
) -> tuple[list[float], list[str]]:
    """Project token stream into L2-normalized semantic concept space."""
    if not tokens:
        return [0.0] * len(_CONCEPT_STEM_WEIGHTS), []

    tok_counts = Counter(tokens)
    # Multi-word phrase boosts
    phrase_boosts: dict[str, float] = {}
    if "shark tank" in raw_low or "million at stake" in raw_low or "million-at-stake" in raw_low:
        phrase_boosts["investor_fundraising"] = 3.0
    if "on air" in raw_low or "on-air" in raw_low or "podcast" in raw_low:
        phrase_boosts["eoa_podcast"] = 3.0
    if "boot camp" in raw_low or "bootcamp" in raw_low:
        phrase_boosts["sbc_bootcamp_mentorship"] = 3.0
    if "startup services" in raw_low or "service partner" in raw_low:
        phrase_boosts["ssp_startup_services"] = 3.0
    if "entrepreneurs meet" in raw_low or "alumni" in raw_low:
        phrase_boosts["sna_alumni_kem"] = 2.6
    if "guest speaker" in raw_low or "entrepreneurship summit" in raw_low:
        phrase_boosts["ges_speaker_summit"] = 2.6
    if "follow up" in raw_low or "follow-up" in raw_low or "gentle reminder" in raw_low:
        phrase_boosts["followup_sequence"] = 2.5

    vec: list[float] = []
    scored_labels: list[tuple[float, str]] = []

    for cid, clabel, w_map in _CONCEPT_STEM_WEIGHTS:
        score = phrase_boosts.get(cid, 0.0)
        for tok, cnt in tok_counts.items():
            w = w_map.get(tok)
            if w:
                score += w * (1.0 + math.log1p(cnt - 1) * 0.35)
            elif allow_fuzzy and len(tok) >= 5:
                # Typo-resilient fuzzy match against primary concept triggers (query tokens only)
                for trig, tw in list(w_map.items())[:10]:
                    if len(trig) >= 5 and abs(len(trig) - len(tok)) <= 2 and trig[0] == tok[0]:
                        ratio = difflib.SequenceMatcher(None, tok, trig).ratio()
                        if ratio >= 0.84:
                            score += tw * 0.75
                            break
        vec.append(score)
        if score >= 0.9:
            scored_labels.append((score, clabel))

    norm = math.sqrt(sum(v * v for v in vec))
    if norm > 0:
        vec = [v / norm for v in vec]

    scored_labels.sort(key=lambda x: x[0], reverse=True)
    top_labels = [lbl for _, lbl in scored_labels[:3]]
    return vec, top_labels


_NGRAM_DIM = 192


def _compute_subword_vector(text: str) -> list[float]:
    """256/192-dim L2-normalized character 3-gram subword hash embedding."""
    cleaned = re.sub(r"[^a-z0-9 ]+", " ", (text or "").lower())
    cleaned = re.sub(r"\s+", " ", cleaned).strip()[:900]
    vec = [0.0] * _NGRAM_DIM
    if len(cleaned) < 3:
        return vec
    padded = f" {cleaned} "
    for i in range(len(padded) - 2):
        gram = padded[i : i + 3]
        # Deterministic FNV-1a 32-bit hash (Python's built-in hash() is randomized per process)
        h = 2166136261
        for ch in gram:
            h ^= ord(ch)
            h = (h * 16777619) & 0xFFFFFFFF
        bucket = h % _NGRAM_DIM
        sign = 1.0 if ((h >> 16) & 1) == 0 else -1.0
        vec[bucket] += sign
    norm = math.sqrt(sum(v * v for v in vec))
    if norm > 0:
        vec = [v / norm for v in vec]
    return vec


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    return max(0.0, min(1.0, dot))


def _extract_best_snippet(body_text: str, query_tokens: set[str], max_len: int = 190) -> str:
    """Select the sentence/chunk from body_text with highest overlap to query tokens."""
    clean = (body_text or "").strip()
    if not clean:
        return ""
    if len(clean) <= max_len:
        return clean

    chunks = [c.strip() for c in re.split(r"(?<=[.!?])\s+|\n+", clean) if c.strip()]
    if not chunks:
        return clean[:max_len].rstrip() + "..."

    best_chunk = chunks[0]
    best_score = -1.0
    for idx, ch in enumerate(chunks[:25]):
        ch_toks = set(_tokenize(ch))
        overlap = len(ch_toks & query_tokens)
        # Prefer informative chunks near the top when tied
        sc = overlap * 3.0 - (idx * 0.05) + (0.2 if len(ch) > 45 else 0.0)
        if sc > best_score:
            best_score = sc
            best_chunk = ch

    if len(best_chunk) > max_len:
        return best_chunk[: max_len - 3].rstrip() + "..."
    return best_chunk


def _build_corpus(
    db: Session,
    current_user: Optional[User],
    allowed_types: set[str],
) -> list[dict[str, Any]]:
    # Defense-in-depth: never return workspace records without an authenticated user
    if current_user is None:
        return []

    is_admin = current_user.role == UserRole.admin
    is_viewer_super = current_user.email.strip().lower() == SUPER_ADMIN_EMAIL
    uid = current_user.id
    docs: list[dict[str, Any]] = []

    confidential_cmr_uids: set[int] = set()
    if is_admin:
        from .auth_utils import is_confidential_cmr_am
        for u_row in db.scalars(select(User).where(User.designation == "associate_manager")).all():
            if u_row.id != uid and is_confidential_cmr_am(u_row):
                confidential_cmr_uids.add(u_row.id)

    # 1. Portfolio Templates (scoped by user portfolio & hierarchy)
    if "template" in allowed_types:
        from .auth_utils import can_view_template
        tpls = db.scalars(select(Template).order_by(Template.id.asc())).all()
        for t in tpls:
            if _GENERATED_MERGE_TPL_RE.match(t.name or ""):
                continue
            if not can_view_template(current_user, t.category):
                continue
            body_txt = _strip_html_to_text(t.body)
            fu_list = t.follow_ups if isinstance(getattr(t, "follow_ups", None), list) else []
            fu_texts = " ".join(
                f"{fu.get('subject_template', '')} {_strip_html_to_text(fu.get('body_template', ''))}"
                for fu in fu_list
                if isinstance(fu, dict)
            )
            cat = t.category or "General"
            docs.append({
                "id": f"template:{t.id}",
                "entity_type": "template",
                "entity_id": t.id,
                "title": t.name,
                "subtitle": f"{cat} • {t.subject_template}" + (f" (+{len(fu_list)} follow-ups)" if fu_list else ""),
                "body_text": f"{body_txt} {fu_texts}".strip(),
                "title_boost_text": f"{t.name} {cat} {t.subject_template}",
                "badge": cat.split("(")[0].strip() if "(" in cat else cat,
                "route": f"/templates?select={t.id}",
                "metadata": {
                    "template_id": t.id,
                    "category": cat,
                    "subject_template": t.subject_template,
                    "follow_ups_count": len(fu_list),
                },
            })

    # 2. Campaigns (strictly user's own campaigns unless admin)
    if "campaign" in allowed_types:
        cq = select(Campaign).order_by(Campaign.created_at.desc()).limit(250)
        if not is_admin:
            cq = cq.where(Campaign.user_id == uid)
        for c in db.scalars(cq).all():
            if c.user_id in confidential_cmr_uids:
                continue
            show_owner = bool(
                is_admin
                and c.user
                and (is_viewer_super or c.user.email.strip().lower() != SUPER_ADMIN_EMAIL)
            )
            owner_str = f"{c.user.name} {c.user.email}" if show_owner else ""
            step_texts: list[str] = []
            for st in (c.steps or [])[:4]:
                if st.template:
                    step_texts.append(
                        f"{st.template.subject_template} {_strip_html_to_text(st.template.body)[:400]}"
                    )
            enr_cnt = len(c.enrollments) if c.enrollments else 0
            st_val = c.status.value if hasattr(c.status, "value") else str(c.status)
            docs.append({
                "id": f"campaign:{c.id}",
                "entity_type": "campaign",
                "entity_id": c.id,
                "title": c.name,
                "subtitle": f"Campaign ({st_val}) • {enr_cnt} recipients"
                + (f" • Owner: {c.user.name}" if show_owner else ""),
                "body_text": f"{owner_str} {' '.join(step_texts)} {c.sheet_url or ''}".strip(),
                "title_boost_text": f"{c.name} {st_val} {owner_str}",
                "badge": st_val.capitalize(),
                "route": f"/campaigns/{c.id}",
                "metadata": {
                    "campaign_id": c.id,
                    "status": st_val,
                    "recipients": enr_cnt,
                    "owner_email": c.user.email if show_owner else None,
                },
            })

    # 3. CRM Contacts (strictly contacts owned by or enrolled in current_user's campaigns unless admin)
    if "contact" in allowed_types:
        ct_q = select(Contact).order_by(Contact.created_at.desc()).limit(400)
        vis_clause = contact_visibility_clause(current_user)
        if vis_clause is not None:
            ct_q = ct_q.where(vis_clause)
        contacts = db.scalars(ct_q).all()
        for ct in contacts:
            cf = ct.custom_fields if isinstance(ct.custom_fields, dict) else {}
            cf_pairs = " ".join(
                f"{k}: {v}"
                for k, v in cf.items()
                if not str(k).startswith("_") and v is not None and str(v).strip()
            )
            st_val = ct.stage.value if hasattr(ct.stage, "value") else str(ct.stage)
            company = str(cf.get("company_name") or cf.get("company") or "").strip()
            docs.append({
                "id": f"contact:{ct.id}",
                "entity_type": "contact",
                "entity_id": ct.id,
                "title": f"{ct.name} ({company})" if (ct.name and company) else (ct.name or ct.email),
                "subtitle": f"{ct.email} • Stage: {st_val}" + (f" • Source: {ct.source}" if ct.source else ""),
                "body_text": f"{ct.email} {ct.name or ''} stage {st_val} {'unsubscribed opted out' if ct.unsubscribed else ''} {cf_pairs}".strip(),
                "title_boost_text": f"{ct.name or ''} {ct.email} {company} {st_val}",
                "badge": "Opted Out" if ct.unsubscribed else st_val.capitalize(),
                "route": f"/contacts/{ct.id}",
                "metadata": {
                    "contact_id": ct.id,
                    "email": ct.email,
                    "stage": st_val,
                },
            })

    # 4. Inbox Replies (strictly replies on current_user's campaigns unless admin)
    if "reply" in allowed_types:
        if is_admin:
            rq = (
                select(Event, Contact, ScheduledSend, Enrollment, Campaign)
                .join(Contact, Event.contact_id == Contact.id)
                .outerjoin(ScheduledSend, Event.send_id == ScheduledSend.id)
                .outerjoin(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .outerjoin(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Event.type == EventType.replied)
                .order_by(Event.created_at.desc())
                .limit(200)
            )
        else:
            rq = (
                select(Event, Contact, ScheduledSend, Enrollment, Campaign)
                .join(Contact, Event.contact_id == Contact.id)
                .join(ScheduledSend, Event.send_id == ScheduledSend.id)
                .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
                .join(Campaign, Enrollment.campaign_id == Campaign.id)
                .where(Event.type == EventType.replied, Campaign.user_id == uid)
                .order_by(Event.created_at.desc())
                .limit(200)
            )
        for ev, ct, _send, _enr, camp in db.execute(rq).all():
            if camp and camp.user_id in confidential_cmr_uids:
                continue
            ev_data = ev.data if isinstance(ev.data, dict) else {}
            subj = str(ev_data.get("subject") or (camp.name if camp else "Reply")).strip()
            body_txt = str(ev_data.get("body_text") or ev_data.get("snippet") or "").strip()
            st_val = ct.stage.value if hasattr(ct.stage, "value") else str(ct.stage)
            sender_lbl = f"{ct.name} <{ct.email}>" if ct.name else ct.email
            docs.append({
                "id": f"reply:{ev.id}",
                "entity_type": "reply",
                "entity_id": ev.id,
                "title": f"Reply from {ct.name or ct.email}: {subj}",
                "subtitle": f"{sender_lbl} • Stage: {st_val}" + (f" • {camp.name}" if camp else ""),
                "body_text": f"reply replied {st_val} {body_txt}",
                "title_boost_text": f"{ct.name or ''} {ct.email} {subj} reply {st_val}",
                "badge": "Inbox Reply",
                "route": f"/?folder=inbox&q={ct.email}",
                "metadata": {
                    "event_id": ev.id,
                    "contact_email": ct.email,
                    "campaign_id": camp.id if camp else None,
                },
            })

    # 5. Saved Mail Merge Drafts (strictly current_user's drafts unless admin)
    if "draft" in allowed_types:
        dq = select(MailMergeDraft).order_by(MailMergeDraft.updated_at.desc()).limit(120)
        if not is_admin:
            dq = dq.where(MailMergeDraft.user_id == uid)
        for d in db.scalars(dq).all():
            if d.user_id in confidential_cmr_uids:
                continue
            recips = d.recipients if isinstance(d.recipients, list) else []
            recip_preview = " ".join(
                f"{r.get('name', '')} {r.get('email', '')}"
                for r in recips[:25]
                if isinstance(r, dict)
            )
            body_txt = _strip_html_to_text(d.body)
            subj = (d.subject or "").strip() or "(Untitled Draft)"
            docs.append({
                "id": f"draft:{d.id}",
                "entity_type": "draft",
                "entity_id": d.id,
                "title": f"Draft: {subj}",
                "subtitle": f"{len(recips)} recipients" + (f" • Sheet/CSV: {d.source_name}" if d.source_name else ""),
                "body_text": f"draft unsent {d.source_name or ''} {body_txt} {recip_preview}".strip(),
                "title_boost_text": f"draft {subj} {d.source_name or ''}",
                "badge": "Draft",
                "route": f"/?folder=drafts&q={subj[:32]}",
                "metadata": {
                    "draft_id": d.id,
                    "recipients_count": len(recips),
                },
            })

    # 6. Individual Sent / Scheduled / Failed Mails (strictly current_user's campaigns unless admin)
    if "sent_mail" in allowed_types:
        sq = (
            select(ScheduledSend, Enrollment, Contact, Campaign, User)
            .join(Enrollment, ScheduledSend.enrollment_id == Enrollment.id)
            .join(Contact, Enrollment.contact_id == Contact.id)
            .join(Campaign, Enrollment.campaign_id == Campaign.id)
            .outerjoin(User, Campaign.user_id == User.id)
            .order_by(ScheduledSend.id.desc())
            .limit(300)
        )
        if not is_admin:
            sq = sq.where(Campaign.user_id == uid)
        for s, enr, ct, camp, usr in db.execute(sq).all():
            if camp and camp.user_id in confidential_cmr_uids:
                continue
            st_val = s.status.value if hasattr(s.status, "value") else str(s.status)
            enr_stage = enr.stage.value if hasattr(enr.stage, "value") else str(enr.stage)
            subj = s.sent_subject or camp.name
            show_usr = bool(
                is_admin
                and usr
                and (is_viewer_super or usr.email.strip().lower() != SUPER_ADMIN_EMAIL)
            )
            sender_info = f"{usr.name} {usr.email}" if show_usr else ""
            route = (
                f"/admin?tab=sends&send_id={s.id}"
                if is_admin
                else f"/campaigns/{camp.id}"
            )
            docs.append({
                "id": f"sent_mail:{s.id}",
                "entity_type": "sent_mail",
                "entity_id": s.id,
                "title": f"{subj} → {ct.name or ct.email}",
                "subtitle": f"Mail ({st_val} / {enr_stage}) • {ct.email}"
                + (f" • Sent by {usr.email}" if show_usr else f" • {camp.name}"),
                "body_text": f"{st_val} {enr_stage} {camp.name} {sender_info} {s.error or ''}".strip(),
                "title_boost_text": f"{subj} {ct.name or ''} {ct.email} {st_val} {enr_stage}",
                "badge": f"Mail: {st_val.capitalize()}",
                "route": route,
                "metadata": {
                    "send_id": s.id,
                    "campaign_id": camp.id,
                    "status": st_val,
                    "recipient_email": ct.email,
                },
            })

    return docs


def execute_semantic_rag_search(
    db: Session,
    query: str,
    current_user: Optional[User] = None,
    entity_types: Optional[list[str]] = None,
    limit: int = 25,
) -> dict[str, Any]:
    """Run Hybrid Semantic RAG Retrieval + Grounded Synthesis over the live workspace."""
    clean_q = (query or "").strip()
    all_types = {"template", "campaign", "contact", "reply", "draft", "sent_mail"}
    active_types = (
        {t.strip() for t in entity_types if t.strip() in all_types}
        if entity_types
        else all_types
    ) or all_types

    if not clean_q:
        return {
            "query": "",
            "rag_summary": "Type any topic, initiative (e.g. 'shark tank pitch', 'podcast', 'alumni', 'climate speaker'), contact, or campaign to search semantically.",
            "expanded_concepts": [],
            "total_matches": 0,
            "counts_by_type": {},
            "results": [],
        }

    corpus = _build_corpus(db, current_user, active_types)
    if not corpus:
        return {
            "query": clean_q,
            "rag_summary": f'No indexed workspace records found for "{clean_q}".',
            "expanded_concepts": [],
            "total_matches": 0,
            "counts_by_type": {},
            "results": [],
        }

    q_low = clean_q.lower()
    q_tokens_list = _tokenize(clean_q)
    if not q_tokens_list:
        q_tokens_list = _WORD_RE.findall(q_low)
    q_token_set = set(q_tokens_list)
    q_concept_vec, q_concept_labels = _compute_concept_vector(
        q_tokens_list, q_low, allow_fuzzy=True
    )
    q_has_concepts = any(v > 0 for v in q_concept_vec)
    q_subword_vec = _compute_subword_vector(clean_q)

    # Prepare document token frequencies & document frequencies for Okapi BM25
    doc_tokens: list[Counter[str]] = []
    doc_lengths: list[int] = []
    df_counts: Counter[str] = Counter()

    for doc in corpus:
        # Weight title/metadata tokens 3x in lexical representation
        combined = f"{doc['title_boost_text']} {doc['title_boost_text']} {doc['subtitle']} {doc['body_text']}"
        toks = _tokenize(combined)
        cnt = Counter(toks)
        doc_tokens.append(cnt)
        doc_lengths.append(max(1, len(toks)))
        for unique_t in cnt.keys():
            df_counts[unique_t] += 1

    n_docs = len(corpus)
    avg_dl = sum(doc_lengths) / max(1, n_docs)
    k1 = 1.5
    b = 0.75

    raw_bm25_scores: list[float] = []
    for idx in range(n_docs):
        cnt = doc_tokens[idx]
        dl = doc_lengths[idx]
        sc = 0.0
        for qt in q_token_set:
            tf = cnt.get(qt, 0)
            if tf <= 0:
                continue
            df = df_counts.get(qt, 0)
            idf = math.log(1.0 + (n_docs - df + 0.5) / (df + 0.5))
            denom = tf + k1 * (1.0 - b + b * (dl / avg_dl))
            sc += idf * ((tf * (k1 + 1.0)) / denom)
        raw_bm25_scores.append(sc)

    max_bm25 = max(raw_bm25_scores) if raw_bm25_scores else 0.0

    scored_results: list[dict[str, Any]] = []
    counts_by_type: dict[str, int] = {}

    for idx, doc in enumerate(corpus):
        full_low = f"{doc['title']} {doc['subtitle']} {doc['body_text']}".lower()
        title_low = f"{doc['title']} {doc['subtitle']}".lower()

        # 1. Normalized BM25 lexical relevance [0..1]
        bm25_norm = (raw_bm25_scores[idx] / max_bm25) if max_bm25 > 0 else 0.0

        # 2. Exact / substring phrase & token boost [0..1]
        exact_boost = 0.0
        if q_low in title_low:
            exact_boost = 1.0
        elif q_low in full_low:
            exact_boost = 0.8
        else:
            raw_words = [w for w in _WORD_RE.findall(q_low) if len(w) >= 2 and w not in STOPWORDS]
            if raw_words:
                hits = sum(1 for w in raw_words if w in full_low)
                if hits:
                    exact_boost = 0.65 * (hits / len(raw_words))

        # 3. Dense Semantic Concept Cosine Similarity [0..1]
        d_toks = list(doc_tokens[idx].elements())
        d_concept_vec, d_concept_labels = _compute_concept_vector(d_toks, full_low[:2000])
        concept_sim = _cosine(q_concept_vec, d_concept_vec) if q_has_concepts else 0.0

        # 4. Character N-Gram Subword Vector Cosine Similarity [0..1]
        d_sub_vec = _compute_subword_vector(f"{doc['title']} {doc['subtitle']}")
        subword_sim = _cosine(q_subword_vec, d_sub_vec)

        # 5. Fuzzy typo tolerance against title words [0..1]
        fuzzy_sim = 0.0
        if exact_boost == 0.0 and bm25_norm < 0.25:
            title_words = [w for w in _WORD_RE.findall(title_low) if len(w) >= 4]
            q_words = [w for w in _WORD_RE.findall(q_low) if len(w) >= 4]
            if title_words and q_words:
                best_word_ratios: list[float] = []
                for qw in q_words[:5]:
                    best_r = max(
                        (
                            difflib.SequenceMatcher(None, qw, tw).ratio()
                            for tw in title_words[:25]
                            if abs(len(tw) - len(qw)) <= 3
                        ),
                        default=0.0,
                    )
                    best_word_ratios.append(best_r)
                avg_r = sum(best_word_ratios) / len(best_word_ratios)
                if avg_r >= 0.76:
                    fuzzy_sim = avg_r

        # Hybrid RAG relevance fusion
        if q_has_concepts:
            hybrid = (
                0.40 * concept_sim
                + 0.28 * bm25_norm
                + 0.20 * exact_boost
                + 0.07 * subword_sim
                + 0.05 * fuzzy_sim
            )
            # Pure semantic match boost (when concept similarity is very strong >= 0.55 even with 0 literal words)
            if concept_sim >= 0.58 and hybrid < 0.52:
                hybrid = 0.45 + 0.35 * concept_sim
        else:
            hybrid = (
                0.42 * bm25_norm
                + 0.34 * exact_boost
                + 0.14 * subword_sim
                + 0.10 * fuzzy_sim
            )

        # Threshold gate to avoid noisy irrelevant matches
        min_gate = 0.18 if q_has_concepts else 0.16
        if exact_boost == 0.0 and bm25_norm == 0.0 and concept_sim < 0.34 and fuzzy_sim < 0.78 and subword_sim < 0.38:
            continue
        if hybrid < min_gate:
            continue

        # Slight priority tie-breaker for actionable Templates, Campaigns & Replies
        type_bonus = {
            "template": 0.025,
            "reply": 0.02,
            "campaign": 0.02,
            "contact": 0.015,
            "draft": 0.01,
            "sent_mail": 0.0,
        }.get(doc["entity_type"], 0.0)
        final_score = min(0.99, hybrid + type_bonus)

        shared_concepts = [c for c in q_concept_labels if c in d_concept_labels]
        if not shared_concepts and concept_sim >= 0.35:
            shared_concepts = d_concept_labels[:2]

        snippet = _extract_best_snippet(doc["body_text"], q_token_set) or doc["subtitle"]
        etype = doc["entity_type"]
        counts_by_type[etype] = counts_by_type.get(etype, 0) + 1

        # Calibrate human-friendly match percentage (62% - 99%)
        match_pct = min(99, max(62, int(round(56 + final_score * 44))))

        scored_results.append({
            "id": doc["id"],
            "entity_type": etype,
            "entity_id": doc["entity_id"],
            "title": doc["title"],
            "subtitle": doc["subtitle"],
            "snippet": snippet,
            "badge": doc["badge"],
            "score": round(final_score, 4),
            "match_pct": match_pct,
            "matched_concepts": shared_concepts,
            "route": doc["route"],
            "metadata": doc["metadata"],
        })

    scored_results.sort(key=lambda r: r["score"], reverse=True)
    top_results = scored_results[: max(1, min(limit, 60))]

    # Grounded RAG Synthesis Summary
    if not top_results:
        rag_summary = (
            f'No direct or semantic matches found for "{clean_q}". '
            "Try searching by portfolio (CnA, SnA, Events), theme (Investor, GES Speaker, Podcast, Boot Camp, Alumni), or contact name."
        )
    else:
        type_labels = {
            "template": "portfolio template",
            "campaign": "campaign",
            "contact": "contact",
            "reply": "inbox reply",
            "draft": "saved draft",
            "sent_mail": "dispatched mail",
        }
        parts = [
            f"{cnt} {type_labels.get(k, k)}{'s' if cnt != 1 else ''}"
            for k, cnt in counts_by_type.items()
            if cnt > 0
        ]
        top_first = top_results[0]
        concept_clause = (
            f" via semantic intent ({', '.join(q_concept_labels[:2])})"
            if q_concept_labels
            else ""
        )
        rag_summary = (
            f"Retrieved {len(scored_results)} relevant workspace match{'es' if len(scored_results) != 1 else ''}"
            f"{concept_clause} ({', '.join(parts[:4])}). "
            f'Best match: "{top_first["title"]}" ({top_first["match_pct"]}% relevance).'
        )

    return {
        "query": clean_q,
        "rag_summary": rag_summary,
        "expanded_concepts": q_concept_labels,
        "total_matches": len(scored_results),
        "counts_by_type": counts_by_type,
        "results": top_results,
    }
