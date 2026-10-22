from __future__ import annotations

import logging
import re
from functools import lru_cache
from typing import Any, Optional
from email_validator import validate_email, EmailNotValidError

logger = logging.getLogger("app")

# Common domain typos made in contact CSV lists
COMMON_DOMAIN_TYPOS: dict[str, str] = {
    "gmai.com": "gmail.com",
    "gamil.com": "gmail.com",
    "gmial.com": "gmail.com",
    "gmaill.com": "gmail.com",
    "gmai.co": "gmail.com",
    "gmail.co": "gmail.com",
    "yaho.com": "yahoo.com",
    "yahooo.com": "yahoo.com",
    "yaho.co": "yahoo.com",
    "hotmial.com": "hotmail.com",
    "hotmaill.com": "hotmail.com",
    "hotmaik.com": "hotmail.com",
    "outlok.com": "outlook.com",
    "outloo.com": "outlook.com",
    "outlock.com": "outlook.com",
    "iclud.com": "icloud.com",
    "iclou.com": "icloud.com",
}

# High-risk spam keywords and patterns
SPAM_TRIGGER_PATTERNS = [
    (r"\b100%\s+free\b", "Claims '100% free'"),
    (r"\b100%\s+guaranteed\b", "Claims '100% guaranteed'"),
    (r"\bact\s+now\b", "High-pressure phrase 'act now'"),
    (r"\bexclusive\s+deal\b", "High-pressure phrase 'exclusive deal'"),
    (r"\bmake\s+money\b", "Financial promise 'make money'"),
    (r"\bearn\s+\$\b", "Financial promise 'earn $'"),
    (r"\binstant\s+cash\b", "Financial promise 'instant cash'"),
    (r"\bno\s+obligation\b", "High-risk marketing cliché 'no obligation'"),
    (r"\brisk[-\s]free\b", "High-risk marketing cliché 'risk-free'"),
    (r"\burgent\s+response\b", "Artificial urgency 'urgent response'"),
    (r"\bwinner\b", "Spam filter keyword 'winner'"),
    (r"\bcongratulations\b", "Spam filter keyword 'congratulations'"),
    (r"\bapply\s+now\b", "High-pressure CTA 'apply now'"),
    (r"\bcredit\s+card\b", "Sensitive keyword 'credit card'"),
]


@lru_cache(maxsize=4096)
def _check_domain_deliverability(domain: str) -> tuple[bool, Optional[str]]:
    """Check whether a domain has active MX records or can accept email.
    
    Uses lru_cache so checking 200 emails sharing identical domains (e.g. gmail.com)
    executes in sub-millisecond memory lookups.
    """
    dummy_email = f"deliverability_probe@{domain}"
    try:
        # validate_email with check_deliverability=True executes DNS MX & A checks
        validate_email(dummy_email, check_deliverability=True)
        return True, None
    except EmailNotValidError as e:
        return False, str(e)
    except Exception as e:
        logger.debug("DNS check error for domain %s: %s", domain, e)
        return False, f"DNS resolution failed: {e}"


def verify_single_email(raw_email: str) -> dict[str, Any]:
    """Perform pre-flight verification on a single email address:
    1. Syntax structure
    2. Common typo detection
    3. DNS MX-record check
    4. Normalization
    """
    cleaned = (raw_email or "").strip().lower()

    if not cleaned:
        return {
            "email": raw_email,
            "normalized_email": "",
            "is_valid": False,
            "status": "undeliverable",
            "reason": "Email address is empty",
            "suggestion": None,
        }

    # Basic regex pre-check for blatant issues (e.g. spaces, missing @)
    if " " in cleaned or "@" not in cleaned:
        return {
            "email": raw_email,
            "normalized_email": cleaned,
            "is_valid": False,
            "status": "undeliverable",
            "reason": "Invalid email format (missing '@' or contains spaces)",
            "suggestion": None,
        }

    local_part, sep, domain = cleaned.partition("@")
    domain = domain.strip().lower()

    # Check for domain typo
    suggestion = None
    if domain in COMMON_DOMAIN_TYPOS:
        suggested_domain = COMMON_DOMAIN_TYPOS[domain]
        suggestion = f"{local_part}@{suggested_domain}"

    # Syntax check via email-validator
    try:
        parsed = validate_email(cleaned, check_deliverability=False)
        normalized = parsed.normalized
        norm_local, norm_domain = normalized.split("@", 1)
    except EmailNotValidError as e:
        return {
            "email": raw_email,
            "normalized_email": cleaned,
            "is_valid": False,
            "status": "undeliverable",
            "reason": f"Syntax error: {e}",
            "suggestion": suggestion,
        }

    # If domain has known typo, mark with warning
    if suggestion:
        # Check if the corrected suggestion is valid
        is_mx_ok, mx_err = _check_domain_deliverability(COMMON_DOMAIN_TYPOS[domain])
        return {
            "email": raw_email,
            "normalized_email": normalized,
            "is_valid": False,
            "status": "typo_detected",
            "reason": f"Common domain typo detected: '@{domain}' looks like '@{COMMON_DOMAIN_TYPOS[domain]}'",
            "suggestion": suggestion,
        }

    # Check DNS MX deliverability
    is_deliverable, error_msg = _check_domain_deliverability(norm_domain)
    if not is_deliverable:
        return {
            "email": raw_email,
            "normalized_email": normalized,
            "is_valid": False,
            "status": "undeliverable",
            "reason": f"No active mail server found: {error_msg}",
            "suggestion": None,
        }

    return {
        "email": raw_email,
        "normalized_email": normalized,
        "is_valid": True,
        "status": "deliverable",
        "reason": "Valid syntax and active MX mail server confirmed",
        "suggestion": None,
    }


def verify_recipients_list(recipients: list[dict[str, Any]]) -> dict[str, Any]:
    """Batch verify a list of recipients from CSV or CRM.
    Identifies valid emails, dead domains (no MX), domain typos, and duplicates.
    """
    seen_emails: set[str] = set()
    deliverable: list[dict[str, Any]] = []
    typo_warnings: list[dict[str, Any]] = []
    undeliverable: list[dict[str, Any]] = []
    duplicates: list[dict[str, Any]] = []

    for r in recipients:
        raw_email = str(r.get("email") or "").strip()
        name = r.get("name")
        custom_fields = r.get("custom_fields", {})

        if not raw_email:
            continue

        lower_email = raw_email.lower()
        if lower_email in seen_emails:
            duplicates.append({
                "email": raw_email,
                "name": name,
                "reason": "Duplicate recipient in list",
            })
            continue

        seen_emails.add(lower_email)
        res = verify_single_email(raw_email)

        item = {
            "email": raw_email,
            "normalized_email": res["normalized_email"],
            "name": name,
            "custom_fields": custom_fields,
            "status": res["status"],
            "reason": res["reason"],
            "suggestion": res["suggestion"],
        }

        if res["status"] == "deliverable":
            deliverable.append(item)
        elif res["status"] == "typo_detected":
            typo_warnings.append(item)
        else:
            undeliverable.append(item)

    total_valid = len(deliverable)
    total_invalid = len(undeliverable) + len(typo_warnings)
    total_processed = len(deliverable) + len(undeliverable) + len(typo_warnings) + len(duplicates)

    # Estimate bounce risk percentage if sent as-is without cleaning
    bounce_risk_pct = round((total_invalid / max(total_processed, 1)) * 100, 1)

    return {
        "total_processed": total_processed,
        "deliverable_count": total_valid,
        "typo_count": len(typo_warnings),
        "undeliverable_count": len(undeliverable),
        "duplicate_count": len(duplicates),
        "bounce_risk_pct": bounce_risk_pct,
        "deliverable": deliverable,
        "typos": typo_warnings,
        "undeliverable": undeliverable,
        "duplicates": duplicates,
    }


def analyze_spam_risk(subject: str, body: str) -> dict[str, Any]:
    """Analyze subject line and body copy for spam filters triggers."""
    warnings: list[str] = []
    score = 0  # 0 is best, 100 is high spam risk

    # 1. Subject checks
    subj_clean = subject.strip()
    if subj_clean.isupper() and len(subj_clean) > 8:
        score += 30
        warnings.append("Subject line is in ALL CAPS. Spam filters aggressively flag capitalized subjects.")

    if subj_clean.count("!") >= 2:
        score += 20
        warnings.append("Subject line contains multiple exclamation marks ('!!').")

    if "$" in subj_clean or "€" in subj_clean:
        score += 15
        warnings.append("Currency symbols ($ / €) in the subject line increase spam probability.")

    if len(subj_clean) > 80:
        score += 10
        warnings.append("Subject line is unusually long (> 80 characters). Keep it concise.")

    # 2. Body checks
    body_lower = body.lower()

    # Trigger phrases check
    matches_found = []
    for pattern, description in SPAM_TRIGGER_PATTERNS:
        if re.search(pattern, body_lower):
            matches_found.append(description)
            score += 10

    if matches_found:
        warnings.append(f"Contains high-risk promotional wording: {', '.join(matches_found[:3])}")

    # Unsubscribe check
    if "unsubscribe" not in body_lower and "opt out" not in body_lower:
        score += 25
        warnings.append("No unsubscribe or opt-out notice detected. Modern email providers require clear opt-out language.")

    # Image-to-text / links check
    link_count = len(re.findall(r"https?://", body))
    if link_count > 6:
        score += 15
        warnings.append(f"High link density ({link_count} links detected). Cold outreach should minimize links.")

    score = min(score, 100)

    if score < 25:
        risk_level = "low"
    elif score < 50:
        risk_level = "medium"
    else:
        risk_level = "high"

    return {
        "spam_score": score,
        "risk_level": risk_level,
        "warnings": warnings,
        "has_unsubscribe": "unsubscribe" in body_lower or "opt out" in body_lower,
    }
