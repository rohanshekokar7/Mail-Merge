import hashlib
import hmac
import logging
from typing import Optional

from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    ENVIRONMENT: str = "production"
    ALLOW_INSECURE_DEFAULTS: bool = False
    ALLOW_PASSWORD_SELF_REGISTER: bool = False

    DATABASE_URL: str = "sqlite:///./data/app.db"
    BASE_URL: str = "http://localhost:8000"
    FRONTEND_URL: str = ""
    ALLOWED_ORIGINS: str = ""
    TRUSTED_PROXIES: str = ""

    # Google OAuth2
    GOOGLE_CLIENT_ID: str = ""
    GOOGLE_CLIENT_SECRET: str = ""
    ALLOWED_EMAIL_DOMAINS: str = ""
    ALLOWED_GOOGLE_EMAILS: str = ""

    # Optional initial admin bootstrap (replaces hardcoded admin123 seed)
    INITIAL_ADMIN_EMAIL: str = ""
    INITIAL_ADMIN_PASSWORD: str = ""

    # Optional Fernet key for encrypting stored SMTP passwords & OAuth tokens at rest
    CREDENTIALS_ENCRYPTION_KEY: str = ""

    # SMTP (sending)
    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USERNAME: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_USE_TLS: bool = True
    ALLOWED_SMTP_HOSTS: str = ""

    # IMAP (reply polling)
    IMAP_HOST: str = "imap.gmail.com"
    IMAP_PORT: int = 993
    IMAP_USERNAME: Optional[str] = None
    IMAP_PASSWORD: Optional[str] = None

    # From header
    SENDER_EMAIL: Optional[str] = None
    SENDER_NAME: str = "Me"

    DAILY_SEND_CAP: int = 300
    HOURLY_SEND_CAP: int = 25
    MATURITY_INITIAL_CAP: int = 20
    MATURITY_PASSIVE_INCREMENT: int = 10
    MATURITY_ACTIVE_INCREMENT: int = 20
    MATURITY_MAX_CAP: int = 300
    REDIS_URL: str = "redis://localhost:6379/0"
    DKIM_SELECTOR: str = "google"
    DISABLE_EMBEDDED_SCHEDULER: bool = False

    TRACKING_SECRET: str = "change-me"
    AUTH_SECRET: str = ""
    UNSUBSCRIBE_SECRET: str = ""
    UNSUBSCRIBE_KEYWORD: str = "unsubscribe"

    # Basic auth gate for the UI + /api/*. Both blank disables it.
    BASIC_AUTH_USERNAME: str = ""
    BASIC_AUTH_PASSWORD: str = ""

    # Random delay between consecutive sends in a tick, to avoid looking automated. Set both to 0 to disable.
    SEND_JITTER_MIN_SECONDS: int = 2
    SEND_JITTER_MAX_SECONDS: int = 10
    # Per-send send_at jitter (minutes) applied at enrollment time so step send times aren't on round boundaries. 0 = no jitter.
    SEND_AT_JITTER_MINUTES: int = 30
    # Safety cap: max sends processed per tick to prevent a single tick from blocking too long.
    MAX_SENDS_PER_TICK: int = 5

    # Business-hours sending window. Sends are only dispatched within this window.
    # Reply polling is not affected.
    SEND_WINDOW_ENABLED: bool = True
    SEND_TIMEZONE: str = "Asia/Kolkata"  # IANA tz name
    SEND_HOUR_START: int = 9   # inclusive, 0-23
    SEND_HOUR_END: int = 18    # exclusive, 0-23
    SEND_WEEKDAYS_ONLY: bool = True

    # Nightly SQLite backup
    BACKUP_ENABLED: bool = True
    BACKUP_DIR: str = "data/backups"
    BACKUP_HOUR_UTC: int = 21   # 21:00 UTC = 02:30 IST
    BACKUP_RETAIN: int = 14     # keep N most recent snapshots

    @property
    def imap_username(self) -> str:
        return self.IMAP_USERNAME or self.SMTP_USERNAME

    @property
    def imap_password(self) -> str:
        return self.IMAP_PASSWORD or self.SMTP_PASSWORD

    @property
    def sender_email(self) -> str:
        return self.SENDER_EMAIL or self.SMTP_USERNAME

    @property
    def auth_secret(self) -> str:
        if (self.AUTH_SECRET or "").strip():
            return self.AUTH_SECRET.strip()
        return hmac.new(
            self.TRACKING_SECRET.encode("utf-8"), b"mailmerge-auth-key-v1", hashlib.sha256
        ).hexdigest()

    @property
    def unsubscribe_secret(self) -> str:
        if (self.UNSUBSCRIBE_SECRET or "").strip():
            return self.UNSUBSCRIBE_SECRET.strip()
        return hmac.new(
            self.TRACKING_SECRET.encode("utf-8"), b"mailmerge-unsub-key-v1", hashlib.sha256
        ).hexdigest()

    @property
    def oauth_state_secret(self) -> str:
        return hmac.new(
            self.auth_secret.encode("utf-8"), b"mailmerge-oauth-state-v1", hashlib.sha256
        ).hexdigest()


def validate_security_config(cfg: Settings) -> None:
    """Reject insecure placeholder secrets in production deployments."""
    weak = {"", "change-me", "changeme", "secret", "dev", "test"}
    ts = (cfg.TRACKING_SECRET or "").strip()
    is_weak = ts.lower() in weak or len(ts) < 32
    if is_weak:
        if cfg.ALLOW_INSECURE_DEFAULTS or cfg.ENVIRONMENT.lower() in {"dev", "development", "test"}:
            logger.warning(
                "SECURITY WARNING: TRACKING_SECRET is weak or default (%d chars). "
                "Set a 32+ char random secret in production.",
                len(ts),
            )
        else:
            raise RuntimeError(
                "TRACKING_SECRET must be set to a random value of at least 32 characters in production "
                "(generate with `openssl rand -hex 32`). Set ALLOW_INSECURE_DEFAULTS=true only for local dev."
            )
    if cfg.CREDENTIALS_ENCRYPTION_KEY:
        from cryptography.fernet import Fernet
        try:
            Fernet(cfg.CREDENTIALS_ENCRYPTION_KEY.encode("utf-8"))
        except Exception as exc:
            raise RuntimeError("CREDENTIALS_ENCRYPTION_KEY is not a valid Fernet key.") from exc


settings = Settings()
