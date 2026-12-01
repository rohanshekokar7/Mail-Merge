from __future__ import annotations

import imaplib
import smtplib
import socket
from typing import Optional

from sqlalchemy.orm import Session

from ..settings_store import resolve_email_creds


class _IPv4SMTP(smtplib.SMTP):
    def _get_socket(self, host, port, timeout):
        return socket.create_connection(
            (socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)[0][4][0], port),
            timeout,
            self.source_address,
        )


class _IPv4IMAP4_SSL(imaplib.IMAP4_SSL):
    def _create_socket(self, timeout):
        addr = socket.getaddrinfo(self.host, self.port, socket.AF_INET, socket.SOCK_STREAM)[0][4][0]
        sock = socket.create_connection((addr, self.port), timeout)
        return self.ssl_context.wrap_socket(sock, server_hostname=self.host)


def connection_ok(
    db: Optional[Session] = None,
    creds: Optional[dict] = None,
) -> tuple[bool, bool, str | None]:
    """Probe SMTP + IMAP login. Returns (smtp_ok, imap_ok, error_msg).

    Credentials are read fresh from the DB (with env fallback) on each call so
    edits in the UI take effect immediately.
    """
    creds = creds or resolve_email_creds(db)
    errors: list[str] = []

    smtp_ok = False
    if not creds["smtp_username"] or not creds["smtp_password"]:
        errors.append("SMTP credentials not configured")
    else:
        try:
            smtp = _IPv4SMTP(creds["smtp_host"], creds["smtp_port"], timeout=15)
            try:
                smtp.ehlo()
                if creds["smtp_use_tls"]:
                    smtp.starttls()
                    smtp.ehlo()
                smtp.login(creds["smtp_username"], creds["smtp_password"])
                smtp_ok = True
            finally:
                try:
                    smtp.quit()
                except Exception:
                    try:
                        smtp.close()
                    except Exception:
                        pass
        except Exception as e:
            errors.append(f"SMTP: {e}")

    imap_ok = False
    if not creds["imap_username"] or not creds["imap_password"]:
        errors.append("IMAP credentials not configured")
    else:
        try:
            imap = _IPv4IMAP4_SSL(creds["imap_host"], creds["imap_port"])
            try:
                imap.login(creds["imap_username"], creds["imap_password"])
                imap_ok = True
            finally:
                try:
                    imap.logout()
                except Exception:
                    pass
        except Exception as e:
            errors.append(f"IMAP: {e}")

    err = "; ".join(errors) if errors else None
    return smtp_ok, imap_ok, err
