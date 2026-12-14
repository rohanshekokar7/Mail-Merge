"""Spintax phrase variation resolver & blank-cell-aware Jinja2 fallback filters.

Supports:
1. Blank-cell-safe `default` / `d` / `fallback` filters:
     `{{ poc | default("there") }}` -> outputs `"there"` when `poc` is undefined,
     `None`, empty `""`, or whitespace-only `"   "` (unlike vanilla Jinja2 where
     `default("there")` without `, true` leaves `""` blank!).
2. Pythonic `or` fallbacks:
     `{{ poc or "Team" }}` -> outputs `"Team"` when `poc` is empty.
3. `first_name` convenience filter:
     `{{ name | first_name("there") }}` -> extracts first name (`"Rohan"` from
     `"Rohan Shekokar"`), falling back cleanly if blank or an email handle.
4. Deterministic-per-recipient Spintax variations:
     `{Quick question|Connecting from E-Cell IIT Kharagpur}` -> picks a natural
     variation seeded by recipient email + template context so 200 outgoing emails
     do not share an identical content hash in bulk spam classifiers.
"""
from __future__ import annotations

import hashlib
import random
import re
from typing import Any, Optional

from jinja2 import BaseLoader, Environment, FileSystemLoader, Undefined, select_autoescape

# Matches single-brace `{choice1|choice2|...}` spintax blocks that contain at least
# one `|` and are NOT part of Jinja2 `{{ ... }}` or `{% ... %}` delimiters.
_SPINTAX_BLOCK_RE = re.compile(r"(?<!\{)\{([^{}%|]+(?:\|[^{}%]*)+)\}(?!\})")

# Detects variables guarded by explicit fallbacks so preview warnings don't nag
_FALLBACK_GUARDED_RE = re.compile(
    r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\|\s*(?:default|d|fallback|first_name)\b|\bor\b)",
)


def smart_default(value: Any, default_value: Any = "", boolean: bool = True) -> Any:
    """Jinja2 `default` filter where `boolean=True` by default and whitespace counts as blank."""
    if isinstance(value, Undefined) or value is None:
        return default_value
    if isinstance(value, str) and value.strip() == "":
        return default_value
    if boolean and not value:
        return default_value
    return value


def first_name_filter(value: Any, default_value: str = "there") -> str:
    """Extract clean first name, falling back to `default_value` when blank or handle-like."""
    if isinstance(value, Undefined) or value is None:
        return default_value
    cleaned = str(value).strip()
    if not cleaned or "@" in cleaned:
        return default_value
    first = cleaned.split()[0].strip(",.;:")
    if not first or any(ch.isdigit() for ch in first):
        return default_value
    return first


def configure_jinja_env(env: Environment) -> Environment:
    env.filters["default"] = smart_default
    env.filters["d"] = smart_default
    env.filters["fallback"] = smart_default
    env.filters["first_name"] = first_name_filter
    return env


def build_string_jinja_env(autoescape: bool = False) -> Environment:
    env = Environment(
        loader=BaseLoader(),
        autoescape=select_autoescape(["html", "xml"]) if autoescape else False,
    )
    return configure_jinja_env(env)


def build_file_jinja_env(templates_dir: str) -> Environment:
    env = Environment(
        loader=FileSystemLoader(templates_dir),
        autoescape=select_autoescape(["html", "xml"]),
    )
    return configure_jinja_env(env)


def count_spintax_combinations(text: str) -> int:
    """Return multiplicative count of unique Spintax phrase combinations in `text`."""
    if not text or "{" not in text or "|" not in text:
        return 1
    total = 1
    for match in _SPINTAX_BLOCK_RE.finditer(text):
        options = [opt for opt in match.group(1).split("|") if opt.strip() != ""]
        if len(options) > 1:
            total *= len(options)
            if total > 100_000:
                return 100_000
    return total


def resolve_spintax(text: str, seed_key: Optional[str] = None) -> str:
    """Resolve all `{option1|option2|...}` Spintax blocks (including nested blocks)."""
    if not text or "{" not in text or "|" not in text:
        return text

    if seed_key:
        seed_int = int(hashlib.sha256(seed_key.encode("utf-8")).hexdigest()[:16], 16)
        rng = random.Random(seed_int)
    else:
        rng = random.Random()

    out = text
    for _ in range(5):
        if not _SPINTAX_BLOCK_RE.search(out):
            break

        def _pick(m: re.Match[str]) -> str:
            options = m.group(1).split("|")
            non_empty = [o for o in options if o != ""]
            pool = non_empty if non_empty else options
            return rng.choice(pool) if pool else ""

        out = _SPINTAX_BLOCK_RE.sub(_pick, out)
    return out


def find_fallback_guarded_variables(template_str: str) -> set[str]:
    """Return variable names that already have an explicit `| default(...)` or `or` fallback."""
    if not template_str:
        return set()
    return set(_FALLBACK_GUARDED_RE.findall(template_str))
