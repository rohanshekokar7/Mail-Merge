from __future__ import annotations

import imaplib
import smtplib
import socket
import ssl
from typing import Optional

from sqlalchemy.orm import Session

from ..auth_utils import normalize_mail_password
from ..settings_store import resolve_email_creds


class _IPv4SMTP(smtplib.SMTP):
    def _get_socket(self, host, port, timeout):
        addr = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)[0][4][0]
        return socket.create_connection((addr, port), timeout, self.source_address)


class _IPv4SMTP_SSL(smtplib.SMTP_SSL):
    def _get_socket(self, host, port, timeout):
        addr = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)[0][4][0]
        sock = socket.create_connection((addr, port), timeout, self.source_address)
        ctx = self.context or ssl.create_default_context()
        return ctx.wrap_socket(sock, server_hostname=host)


class _IPv4IMAP4_SSL(imaplib.IMAP4_SSL):
    def _create_socket(self, timeout=15):
        eff_timeout = timeout if timeout is not None else 15
        addr = socket.getaddrinfo(self.host, self.port, socket.AF_INET, socket.SOCK_STREAM)[0][4][0]
        sock = socket.create_connection((addr, self.port), eff_timeout)
        return self.ssl_context.wrap_socket(sock, server_hostname=self.host)


def format_mail_auth_error(protocol: str, exc: Exception, host: str = "") -> str:
    """Translate low-level smtplib/imaplib exceptions into clear, actionable guidance."""
    raw = str(exc)
    low = raw.lower()
    if (
        "application-specific password required" in low
        or "5.7.9" in low
        or "5.7.8" in low
        or "username and password not accepted" in low
        or "invalid credentials" in low
        or "authenticationfailed" in low
    ):
        return (
            f"{protocol}: Google rejected the password (regular Gmail passwords are not allowed for SMTP/IMAP). "
            "Recommended: click 'Connect Google' to use Google OAuth without any password, OR generate a 16-character "
            "Google App Password at https://myaccount.google.com/apppasswords (requires 2-Step Verification)."
        )
    if (
        "connection unexpectedly closed" in low
        or "timed out" in low
        or "connection refused" in low
        or "network is unreachable" in low
        or "connection reset" in low
    ):
        return (
            f"{protocol}: Outbound mail port to {host or 'mail server'} was closed or blocked by the hosting network ({raw}). "
            "Click 'Connect Google' to send and receive over HTTPS (port 443) via the Gmail API, which works on all cloud hosts."
        )
    return f"{protocol}: {raw}"


def open_authenticated_smtp(
    creds: dict,
    timeout: int = 20,
) -> smtplib.SMTP:
    """Open and authenticate an SMTP session with automatic port 587 <-> 465 SSL failover.

    - Port 465 uses implicit TLS (`SMTP_SSL`).
    - Port 587 uses `STARTTLS`.
    - On `smtp.gmail.com`, if the primary port is reset/closed by a firewall before login,
      automatically retries the alternate TLS port.
    """
    host = (creds.get("smtp_host") or "smtp.gmail.com").strip()
    primary_port = int(creds.get("smtp_port") or 587)
    use_tls = bool(creds.get("smtp_use_tls", True))
    username = (creds.get("smtp_username") or creds.get("sender_email") or "").strip()
    password = normalize_mail_password(creds.get("smtp_password"), host)

    if not username or not password:
        raise RuntimeError(
            "Email credentials are not configured yet. Click 'Connect Google' in Settings (recommended) or save a 16-character Google App Password."
        )

    attempts: list[tuple[int, bool]] = []
    if primary_port == 465:
        attempts.append((465, True))
        if "gmail.com" in host.lower():
            attempts.append((587, False))
    else:
        attempts.append((primary_port, False))
        if "gmail.com" in host.lower() and primary_port != 465:
            attempts.append((465, True))

    ssl_ctx = ssl.create_default_context()
    last_exc: Optional[Exception] = None

    for idx, (port, implicit_ssl) in enumerate(attempts):
        smtp: Optional[smtplib.SMTP] = None
        try:
            if implicit_ssl:
                smtp = _IPv4SMTP_SSL(host, port, timeout=timeout, context=ssl_ctx)
                smtp.ehlo()
            else:
                smtp = _IPv4SMTP(host, port, timeout=timeout)
                smtp.ehlo()
                if use_tls:
                    smtp.starttls(context=ssl_ctx)
                    smtp.ehlo()
            smtp.login(username, password)
            return smtp
        except smtplib.SMTPAuthenticationError as auth_exc:
            if smtp is not None:
                try:
                    smtp.close()
                except Exception:
                    pass
            # Auth rejection means socket reached Gmail fine, no need to try alternate port
            raise auth_exc
        except Exception as conn_exc:
            last_exc = conn_exc
            if smtp is not None:
                try:
                    smtp.close()
                except Exception:
                    pass
            if idx + 1 < len(attempts):
                continue
            raise conn_exc

    assert last_exc is not None
    raise last_exc


def connection_ok(
    db: Optional[Session] = None,
    creds: Optional[dict] = None,
) -> tuple[bool, bool, str | None]:
    """Probe SMTP + IMAP login. Returns (smtp_ok, imap_ok, error_msg)."""
    creds = creds or resolve_email_creds(db)
    smtp_host = (creds.get("smtp_host") or "smtp.gmail.com").strip()
    imap_host = (creds.get("imap_host") or "imap.gmail.com").strip()
    smtp_user = (creds.get("smtp_username") or "").strip()
    smtp_pw = normalize_mail_password(creds.get("smtp_password"), smtp_host)
    imap_user = (creds.get("imap_username") or smtp_user).strip()
    imap_pw = normalize_mail_password(creds.get("imap_password") or smtp_pw, imap_host)

    if not smtp_user or not smtp_pw:
        return (
            False,
            False,
            "No Google OAuth token or Google App Password saved for this account yet. Click 'Connect Google' (recommended) or enter a 16-character Google App Password.",
        )

    errors: list[str] = []
    smtp_ok = False
    try:
        probe_creds = dict(creds)
        probe_creds["smtp_password"] = smtp_pw
        smtp = open_authenticated_smtp(probe_creds, timeout=12)
        smtp_ok = True
        try:
            smtp.quit()
        except Exception:
            try:
                smtp.close()
            except Exception:
                pass
    except Exception as e:
        errors.append(format_mail_auth_error("SMTP", e, smtp_host))

    imap_ok = False
    try:
        imap = _IPv4IMAP4_SSL(imap_host, int(creds.get("imap_port") or 993), timeout=12)
        try:
            imap.login(imap_user, imap_pw)
            imap_ok = True
        finally:
            try:
                imap.logout()
            except Exception:
                pass
    except Exception as e:
        errors.append(format_mail_auth_error("IMAP", e, imap_host))

    err = " | ".join(errors) if errors else None
    return smtp_ok, imap_ok, err
