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
from jinja2.sandbox import ImmutableSandboxedEnvironment

# Matches single-brace `{choice1|choice2|...}` spintax blocks that contain at least
# one `|` and are NOT part of Jinja2 `{{ ... }}` or `{% ... %}` delimiters.
_SPINTAX_BLOCK_RE = re.compile(r"(?<!\{)\{([^{}|]+(?:\|[^{}]*)+)\}(?!\})")

# Detects variables guarded by explicit fallbacks so preview warnings don't nag
_FALLBACK_GUARDED_RE = re.compile(
    r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\|\s*(?:default|d|fallback|first_name)\b|\bor\b)",
)

_JINJA_KEYWORDS = {
    "or",
    "and",
    "not",
    "in",
    "is",
    "if",
    "else",
    "true",
    "false",
    "none",
}

# Matches leading column variable inside `{{ ... }}` before `}}`, `|`, or boolean/conditional keywords,
# allowing spaces/hyphens/slashes/casing like `{{ Company Name }}` or `{{ Company Name | default("Firm") }}`.
_PLACEHOLDER_VAR_RE = re.compile(
    r"(\{\{\s*)([A-Za-z_][A-Za-z0-9_ \-./]*?)(\s*(?:\||\}\}|\s+(?:or|and|if|else|in|is)\b))"
)

_COMMON_COLUMN_ALIASES: tuple[tuple[str, str], ...] = (
    ("company", "company_name"),
    ("firm", "firm_name"),
    ("startup", "startup_name"),
    ("organization", "organization_name"),
    ("speaker", "speaker_name"),
    ("investor", "investor_name"),
    ("poc", "poc_name"),
    ("founder", "founder_name"),
)


def normalize_var_key(raw_key: str) -> str:
    cleaned = re.sub(r"[^a-z0-9_]", "_", (raw_key or "").strip().lower())
    return re.sub(r"_+", "_", cleaned).strip("_")


def normalize_template_placeholders(template_str: str) -> str:
    """Normalize `{{ Column Name }}` / `{{ COMPANY }}` variable identifiers inside Jinja2 expressions
    into valid normalized snake_case identifiers so space-separated or mixed-case sheet headers work seamlessly."""
    if not template_str or "{{" not in template_str:
        return template_str

    def _rewrite(match: re.Match[str]) -> str:
        prefix, raw_var, suffix = match.group(1), match.group(2), match.group(3)
        tokens = raw_var.strip().split()
        if not tokens:
            return match.group(0)
        # Do not collapse if any whitespace-separated token is a Jinja2 operator/keyword
        if len(tokens) > 1 and any(tok.lower() in _JINJA_KEYWORDS for tok in tokens):
            return match.group(0)
        if len(tokens) == 1 and tokens[0].lower() in _JINJA_KEYWORDS:
            return match.group(0)
        norm = normalize_var_key(raw_var)
        if not norm or norm[0].isdigit():
            return match.group(0)
        return f"{prefix}{norm}{suffix}"

    return _PLACEHOLDER_VAR_RE.sub(_rewrite, template_str)


def enrich_render_context(ctx: dict[str, Any]) -> dict[str, Any]:
    """Return a copy of `ctx` enriched with normalized snake_case keys and non-destructive common aliases
    so `{{ Company }}`, `{{ company }}`, `{{ COMPANY }}`, and `{{ Company Name }}` all resolve reliably."""
    out: dict[str, Any] = {}
    for k, v in (ctx or {}).items():
        key_str = str(k)
        out[key_str] = v
        if key_str.startswith("_"):
            continue
        norm = normalize_var_key(key_str)
        if norm:
            existing = out.get(norm)
            if norm not in out or (
                (existing is None or str(existing).strip() == "")
                and v is not None
                and str(v).strip() != ""
            ):
                out[norm] = v
        low = key_str.strip().lower()
        if low and low.isidentifier() and low not in out:
            out[low] = v

    # Non-destructive bidirectional aliases (only fill missing/blank alias when counterpart is populated)
    for short_k, full_k in _COMMON_COLUMN_ALIASES:
        short_val = out.get(short_k)
        full_val = out.get(full_k)
        short_has = short_val is not None and str(short_val).strip() != ""
        full_has = full_val is not None and str(full_val).strip() != ""
        if full_has and short_k not in out:
            out[short_k] = full_val
        elif short_has and full_k not in out:
            out[full_k] = short_val

    return out


def smart_default(value: Any, default_value: Any = "", boolean: bool = False) -> Any:
    """Fallback when value is undefined, None, empty, or whitespace-only (preserves 0 and False)."""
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


def build_string_jinja_env(autoescape: bool = False) -> ImmutableSandboxedEnvironment:
    env = ImmutableSandboxedEnvironment(
        loader=BaseLoader(),
        autoescape=select_autoescape(["html", "xml"]) if autoescape else False,
    )
    return configure_jinja_env(env)


def build_file_jinja_env(templates_dir: str) -> ImmutableSandboxedEnvironment:
    env = ImmutableSandboxedEnvironment(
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
    normalized = normalize_template_placeholders(template_str)
    return set(_FALLBACK_GUARDED_RE.findall(normalized))


_STRIPPED_INLINE_CSS_PROPS = {
    "color",
    "background",
    "background-color",
    "font",
    "font-family",
    "font-size",
    "font-weight",
    "line-height",
    "letter-spacing",
    "border",
    "border-top",
    "border-right",
    "border-bottom",
    "border-left",
    "border-radius",
    "padding",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "margin-left",
    "margin-right",
    "box-shadow",
    "vertical-align",
    "display",
}

_LEAKED_CHIP_STYLE_RE = re.compile(
    r"#0b57d0|rgb\(\s*11\s*,\s*87\s*,\s*208\s*\)|#eff6ff|rgb\(\s*239\s*,\s*246\s*,\s*255\s*\)|"
    r"#bfdbfe|ui-monospace|sfmono-regular|menlo|consolas",
    re.IGNORECASE,
)

_DEFAULT_EMAIL_TYPOGRAPHY_STYLE = (
    "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; "
    "font-size: 14.5px; line-height: 1.68; color: #1e293b;"
)


def _filter_inline_style(style_str: str) -> str:
    kept: list[str] = []
    for decl in (style_str or "").split(";"):
        part = decl.strip()
        if not part or ":" not in part:
            continue
        prop = part.split(":", 1)[0].strip().lower()
        if prop not in _STRIPPED_INLINE_CSS_PROPS:
            kept.append(part)
    return "; ".join(kept)


def sanitize_merge_variable_html(html: str) -> str:
    """Strip any inline blue color, background tint, monospace font, or font-size overrides
    wrapping `{{ column }}` merge variables (or leaked `.streak-token` spans) so rendered
    variables match the surrounding email's exact font, color, size, and weight."""
    if not html or ("<" not in html):
        return html

    from bs4 import BeautifulSoup

    soup = BeautifulSoup(html, "html.parser")

    # 1. Unwrap any residual editor chip spans (`data-token="true"` or `class="streak-token"`)
    for tok in list(soup.find_all("span")):
        classes = tok.get("class") or []
        if tok.get("data-token") or ("streak-token" in classes):
            tok.unwrap()

    # 1b. Unwrap <code>/<tt>/<kbd>/<samp> tags wrapping {{ ... }} merge variables
    for code_el in list(soup.find_all(["code", "tt", "kbd", "samp"])):
        ctxt = code_el.get_text() or ""
        if "{{" in ctxt and "}}" in ctxt:
            code_el.unwrap()

    # 2. Clean any `<span>` or `<font>` wrapping merge variables `{{ ... }}` or carrying leaked chip styles
    for el in list(soup.find_all(["span", "font"])):
        if el.find_parent("a") is not None:
            continue
        sig_parent = el.find_parent(attrs={"data-signature": "true"})
        if sig_parent is not None:
            continue

        txt = el.get_text() or ""
        style_val = str(el.get("style") or "")
        classes = el.get("class") or []
        has_merge_var = ("{{" in txt and "}}" in txt)
        has_leaked_chip = bool(_LEAKED_CHIP_STYLE_RE.search(style_val)) or ("streak-token" in classes)

        if has_merge_var or has_leaked_chip or el.name == "font":
            if style_val:
                cleaned_style = _filter_inline_style(style_val)
                if cleaned_style:
                    el["style"] = cleaned_style
                else:
                    del el["style"]
            if el.name == "font":
                for attr_k in ("color", "face", "size"):
                    if attr_k in el.attrs:
                        del el[attr_k]
            if "class" in el.attrs:
                rem_cls = [c for c in classes if c != "streak-token"]
                if rem_cls:
                    el["class"] = rem_cls
                else:
                    del el["class"]

        if not el.attrs:
            el.unwrap()

    return str(soup)


def ensure_uniform_email_html(html: str) -> str:
    """Ensure HTML email bodies without an outer typography wrapper still render with
    uniform sans-serif font, size, line-height, and slate-900 text color across clients."""
    if not html or not html.strip():
        return html
    stripped = html.lstrip()
    low = stripped[:240].lower()
    if low.startswith("<!doctype") or low.startswith("<html") or (
        low.startswith("<div") and "font-family" in low and "color" in low
    ):
        return html
    return f'<div style="{_DEFAULT_EMAIL_TYPOGRAPHY_STYLE}">{html}</div>'
