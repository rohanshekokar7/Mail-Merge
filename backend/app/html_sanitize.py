"""Allowlist HTML sanitization and strict URL / CSV safety helpers."""
from __future__ import annotations

import html as _html
import re
from html.parser import HTMLParser
from typing import Optional
from urllib.parse import urlparse

try:
    import bleach  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover - fallback if bleach is unavailable
    bleach = None

_ALLOWED_TAGS: frozenset[str] = frozenset({
    "a", "abbr", "b", "blockquote", "br", "code", "div", "em", "font",
    "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "li", "ol",
    "p", "pre", "s", "small", "span", "strike", "strong", "sub", "sup",
    "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul",
})

_DROP_CONTENT_TAGS: frozenset[str] = frozenset({
    "script", "style", "iframe", "object", "embed", "svg", "math", "form", "noscript",
})

_ALLOWED_ATTRS: dict[str, set[str]] = {
    "*": {"style", "class", "align", "dir", "title", "data-signature"},
    "a": {"href", "target", "rel"},
    "img": {"src", "alt", "width", "height", "border"},
    "font": {"color", "face", "size"},
    "table": {"width", "border", "cellpadding", "cellspacing", "bgcolor"},
    "td": {"width", "height", "colspan", "rowspan", "valign", "bgcolor"},
    "th": {"width", "height", "colspan", "rowspan", "valign", "bgcolor"},
}

_SAFE_DATA_IMAGE_RE = re.compile(
    r"^data:image/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$",
    re.IGNORECASE,
)

_UNSAFE_CSS_RE = re.compile(
    r"(?:expression\s*\(|url\s*\(|@import|behavior\s*:|-moz-binding|position\s*:\s*fixed)",
    re.IGNORECASE,
)

_CRLF_RE = re.compile(r"[\r\n\x00]+")


def strip_header_controls(value: Optional[str]) -> str:
    """Remove CR, LF, and NUL bytes to prevent email/HTTP header injection."""
    if not value:
        return ""
    return _CRLF_RE.sub(" ", str(value)).strip()


def is_safe_http_url(url: Optional[str], *, allow_mailto: bool = False) -> bool:
    """Return True only for well-formed http/https (and optionally mailto) URLs."""
    if not url or not isinstance(url, str):
        return False
    clean = url.strip()
    if not clean or any(ch in clean for ch in ("\r", "\n", "\x00")):
        return False
    if clean.startswith("//"):
        return False
    parsed = urlparse(clean)
    scheme = (parsed.scheme or "").lower()
    if allow_mailto and scheme == "mailto":
        return bool(parsed.path and "@" in parsed.path)
    if scheme not in {"http", "https"}:
        return False
    return bool(parsed.netloc and parsed.hostname)


def _is_safe_img_src(src: str) -> bool:
    clean = (src or "").strip()
    if is_safe_http_url(clean, allow_mailto=False):
        return True
    if clean.lower().startswith("cid:") and not any(c in clean for c in ("\r", "\n", "\x00")):
        return True
    if _SAFE_DATA_IMAGE_RE.match(clean):
        return True
    return False


def _sanitize_style(style_val: str) -> str:
    if not style_val or _UNSAFE_CSS_RE.search(style_val):
        return ""
    return style_val.strip()[:512]


class _FallbackHTMLSanitizer(HTMLParser):
    """Minimal allowlist HTML sanitizer used only if bleach is not installed."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self._parts: list[str] = []
        self._drop_depth = 0
        self._drop_tag_stack: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        if t in _DROP_CONTENT_TAGS:
            self._drop_depth += 1
            self._drop_tag_stack.append(t)
            return
        if self._drop_depth > 0 or t not in _ALLOWED_TAGS:
            return
        allowed = _ALLOWED_ATTRS.get("*", set()) | _ALLOWED_ATTRS.get(t, set())
        out_attrs: list[str] = []
        for k, v in attrs:
            kl = k.lower()
            if kl.startswith("on") or kl not in allowed:
                continue
            val = v or ""
            if kl == "href":
                if val.strip().startswith("#") or is_safe_http_url(val, allow_mailto=True):
                    pass
                else:
                    continue
            elif kl == "src" and t == "img":
                if not _is_safe_img_src(val):
                    continue
            elif kl == "style":
                val = _sanitize_style(val)
                if not val:
                    continue
            elif kl == "target" and val.lower() not in {"_blank", "_self"}:
                continue
            out_attrs.append(f'{kl}="{_html.escape(val, quote=True)}"')
        if t == "a" and any(a.startswith('target="_blank"') for a in out_attrs):
            if not any(a.startswith("rel=") for a in out_attrs):
                out_attrs.append('rel="noopener noreferrer"')
        attr_str = (" " + " ".join(out_attrs)) if out_attrs else ""
        if t in {"br", "hr", "img"}:
            self._parts.append(f"<{t}{attr_str}>")
        else:
            self._parts.append(f"<{t}{attr_str}>")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if self._drop_tag_stack and t == self._drop_tag_stack[-1]:
            self._drop_tag_stack.pop()
            self._drop_depth = max(0, self._drop_depth - 1)
            return
        if self._drop_depth > 0 or t not in _ALLOWED_TAGS or t in {"br", "hr", "img"}:
            return
        self._parts.append(f"</{t}>")

    def handle_data(self, data: str) -> None:
        if self._drop_depth == 0:
            self._parts.append(_html.escape(data, quote=False))

    def handle_entityref(self, name: str) -> None:
        if self._drop_depth == 0:
            self._parts.append(f"&{name};")

    def handle_charref(self, name: str) -> None:
        if self._drop_depth == 0:
            self._parts.append(f"&#{name};")

    def get_html(self) -> str:
        return "".join(self._parts)


def sanitize_email_html(raw_html: Optional[str]) -> str:
    """Sanitize email/template/signature HTML to prevent stored XSS while keeping email formatting."""
    if not raw_html:
        return ""
    # Always run through our strict parser for SVG/script content-drop + img data-URI safety +
    # safe CSS filtering (bleach strips data:image by default or keeps unsafe style props without css_sanitizer).
    parser = _FallbackHTMLSanitizer()
    parser.feed(str(raw_html))
    parser.close()
    return parser.get_html()


def sanitize_csv_cell(value: object) -> str:
    """Neutralize spreadsheet formula injection characters (CWE-1236)."""
    s = "" if value is None else str(value)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s
