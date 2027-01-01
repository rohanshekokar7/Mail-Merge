"""Unit tests covering critical security, sanitization, crypto, and SSTI fixes."""
from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

# Ensure imports succeed even without a prod .env
os.environ.setdefault("ALLOW_INSECURE_DEFAULTS", "true")

from jinja2.exceptions import SecurityError  # noqa: E402

from app.campaigns.spintax import build_string_jinja_env  # noqa: E402
from app.config import Settings, validate_security_config  # noqa: E402
from app.html_sanitize import (  # noqa: E402
    is_safe_http_url,
    sanitize_csv_cell,
    sanitize_email_html,
    strip_header_controls,
)
from app.logging_setup import redact_log_text, sanitize_payload_for_log  # noqa: E402


class TestSecurityFixes(unittest.TestCase):
    def test_jinja_sandbox_blocks_ssti(self):
        env = build_string_jinja_env(autoescape=True)
        with self.assertRaises(SecurityError):
            env.from_string("{{ ().__class__.__mro__[1].__subclasses__() }}").render()
        with self.assertRaises(SecurityError):
            env.from_string("{{ ''.__class__.__base__ }}").render()

    def test_jinja_preserves_normal_merge_and_zero(self):
        env = build_string_jinja_env(autoescape=True)
        self.assertEqual(env.from_string("Hi {{ name | default('there') }}").render(name=""), "Hi there")
        self.assertEqual(env.from_string("Count: {{ n | default('none') }}").render(n=0), "Count: 0")
        self.assertEqual(env.from_string("Hi {{ name | first_name('Team') }}").render(name="Rohan Shekokar"), "Hi Rohan")

    def test_html_sanitizer_strips_xss_and_svg(self):
        dirty = (
            '<p onclick="alert(1)">Hello <a href="javascript:alert(2)">click</a>'
            '<script>alert(3)</script><svg onload=alert(4)></svg>'
            '<img src="data:image/svg+xml;base64,PHN2Zz4=">'
            '<img src="data:image/png;base64,iVBORw0KGgo=" alt="ok">'
            '<a href="https://example.com" target="_blank">safe</a></p>'
        )
        clean = sanitize_email_html(dirty)
        self.assertNotIn("script", clean.lower())
        self.assertNotIn("onclick", clean.lower())
        self.assertNotIn("javascript:", clean.lower())
        self.assertNotIn("svg", clean.lower())
        self.assertIn("data:image/png;base64,", clean)
        self.assertIn('rel="noopener noreferrer"', clean)
        self.assertIn("Hello", clean)

    def test_safe_url_validation(self):
        self.assertTrue(is_safe_http_url("https://mail.ecell-iitkgp.co.in/test"))
        self.assertTrue(is_safe_http_url("mailto:user@example.com", allow_mailto=True))
        self.assertFalse(is_safe_http_url("javascript:alert(1)"))
        self.assertFalse(is_safe_http_url("data:text/html,<script>alert(1)</script>"))
        self.assertFalse(is_safe_http_url("//evil.example"))
        self.assertFalse(is_safe_http_url("https://example.com\r\nInjected: 1"))

    def test_header_control_stripping(self):
        self.assertEqual(strip_header_controls("Hello\r\nBcc: evil@x.com"), "Hello Bcc: evil@x.com")

    def test_csv_formula_neutralization(self):
        self.assertEqual(sanitize_csv_cell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0")
        self.assertEqual(sanitize_csv_cell("+1234"), "'+1234")
        self.assertEqual(sanitize_csv_cell("-1"), "'-1")
        self.assertEqual(sanitize_csv_cell("@SUM(A1)"), "'@SUM(A1)")
        self.assertEqual(sanitize_csv_cell("normal text"), "normal text")

    def test_log_redaction_covers_auth_token_smtp_password_and_redis_url(self):
        s = (
            "GET /api/auth/google/login?auth_token=SECRET123&smtp_password=PW456 "
            "redis://:REDISPW@localhost:6379/0 "
            '{"client_secret": "GOCSPX-abc\\"def"}'
        )
        red = redact_log_text(s)
        self.assertNotIn("SECRET123", red)
        self.assertNotIn("PW456", red)
        self.assertNotIn("REDISPW", red)
        self.assertNotIn("GOCSPX-abc", red)

    def test_sanitize_payload_handles_deep_nesting(self):
        obj: object = {"secret": "top"}
        for _ in range(30):
            obj = {"nested": obj}
        out = sanitize_payload_for_log(obj)
        self.assertIn("TRUNCATED", str(out))

    def test_validate_security_config_rejects_default_in_prod(self):
        cfg = Settings(
            _env_file=None,
            ENVIRONMENT="production",
            ALLOW_INSECURE_DEFAULTS=False,
            TRACKING_SECRET="change-me",
        )
        with self.assertRaises(RuntimeError):
            validate_security_config(cfg)

        strong = Settings(
            _env_file=None,
            ENVIRONMENT="production",
            ALLOW_INSECURE_DEFAULTS=False,
            TRACKING_SECRET="a" * 64,
        )
        validate_security_config(strong)
        # Derived keys must be distinct from TRACKING_SECRET and each other
        self.assertNotEqual(strong.auth_secret, strong.TRACKING_SECRET)
        self.assertNotEqual(strong.unsubscribe_secret, strong.TRACKING_SECRET)
        self.assertNotEqual(strong.auth_secret, strong.unsubscribe_secret)
        self.assertNotEqual(strong.oauth_state_secret, strong.auth_secret)

    def test_fernet_crypto_roundtrip(self):
        from cryptography.fernet import Fernet
        from app import crypto

        orig_key = crypto.settings.CREDENTIALS_ENCRYPTION_KEY
        try:
            crypto.settings.CREDENTIALS_ENCRYPTION_KEY = Fernet.generate_key().decode("ascii")
            enc = crypto.encrypt_secret("my-super-secret-oauth-refresh-token")
            self.assertIsNotNone(enc)
            self.assertTrue(enc.startswith("enc:v1:"))
            self.assertNotIn("my-super-secret", enc)
            self.assertEqual(crypto.decrypt_secret(enc), "my-super-secret-oauth-refresh-token")
            # Legacy plaintext stays readable
            self.assertEqual(crypto.decrypt_secret("legacy-plain"), "legacy-plain")
        finally:
            crypto.settings.CREDENTIALS_ENCRYPTION_KEY = orig_key


if __name__ == "__main__":
    unittest.main()
