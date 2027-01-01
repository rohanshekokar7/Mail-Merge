from __future__ import annotations

import logging
import os
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import base64
import secrets as secrets_mod

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from .logging_setup import (
    configure_logging,
    format_request_body_for_log,
    is_sensitive_key,
    sanitize_payload_for_log,
)

configure_logging()
logger = logging.getLogger("app")

from .config import settings, validate_security_config
from .db import Base, engine, SessionLocal
from .migrations import apply_migrations
from .seed import seed_templates
from . import models  # noqa: F401  ensure models register
from .campaigns.scheduler import build_scheduler
from .campaigns.window import window_status

from .api import admin as admin_api
from .auth_utils import get_current_admin, seed_default_admin_if_empty
from .api import contacts as contacts_api
from .api import templates as templates_api
from .api import campaigns as campaigns_api
from .api import tracking as tracking_api
from .api import crm as crm_api
from .api import auth as auth_api
from .api import stats as stats_api
from .api import settings_api as settings_api_mod
from .api import mail_merge as mail_merge_api
from .api import search as search_api
from .gmail.auth import connection_ok
from .cache import cache_status
from .task_queue import queue_status, shutdown_task_executor
from .settings_store import resolve_email_creds
from .db import get_db
from fastapi import Depends
from sqlalchemy.orm import Session


@asynccontextmanager
async def lifespan(app: FastAPI):
    validate_security_config(settings)
    os.makedirs("data", exist_ok=True)
    Base.metadata.create_all(bind=engine)
    apply_migrations(engine)
    _db = SessionLocal()
    try:
        seed_templates(_db)
        seed_default_admin_if_empty(_db)
    finally:
        _db.close()
    scheduler = None
    if not settings.DISABLE_EMBEDDED_SCHEDULER:
        scheduler = build_scheduler()
        scheduler.start()
    app.state.scheduler = scheduler
    try:
        yield
    finally:
        if scheduler is not None:
            try:
                scheduler.shutdown(wait=False)
            except Exception:
                pass
        shutdown_task_executor(wait=True)


app = FastAPI(title="dripbox", lifespan=lifespan)

allowed_origins = {settings.BASE_URL.rstrip("/")}
if settings.ENVIRONMENT.lower() != "production":
    allowed_origins.add("http://localhost:5173")
extra_origins = (
    settings.ALLOWED_ORIGINS
    or settings.FRONTEND_URL
    or os.getenv("ALLOWED_ORIGINS")
    or os.getenv("FRONTEND_URL")
    or ""
)
for origin in extra_origins.split(","):
    clean = origin.strip().rstrip("/")
    if clean.startswith(("http://", "https://")):
        allowed_origins.add(clean)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(allowed_origins),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Requested-With"],
)


PUBLIC_PREFIXES = ("/t/o/", "/t/of/", "/t/c/", "/t/u/")


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return response


@app.middleware("http")
async def basic_auth_gate(request: Request, call_next):
    user = settings.BASIC_AUTH_USERNAME
    pwd = settings.BASIC_AUTH_PASSWORD
    if not user or not pwd:
        return await call_next(request)
    path = request.url.path
    if path == "/api/health" or any(path.startswith(p) for p in PUBLIC_PREFIXES):
        return await call_next(request)
    header = request.headers.get("authorization", "")
    if header.startswith("Basic "):
        try:
            decoded = base64.b64decode(header[6:].encode("utf-8")).decode("utf-8")
            u, _, p = decoded.partition(":")
            if secrets_mod.compare_digest(u, user) and secrets_mod.compare_digest(p, pwd):
                return await call_next(request)
        except Exception:
            pass
    return Response(
        status_code=401,
        content="Authentication required",
        headers={"WWW-Authenticate": 'Basic realm="Campaign Monitor"'},
    )


_SKIP_BODY_LOG_PREFIXES = ("/api/auth/", "/api/settings", "/api/mail-merge/parse", "/api/admin/users/import")
_MAX_BODY_LOG_BYTES = 64 * 1024


@app.middleware("http")
async def request_logging(request: Request, call_next):
    rid = uuid.uuid4().hex[:8]
    start = time.time()
    body_preview = ""
    path = request.url.path
    cl_raw = request.headers.get("content-length")
    try:
        cl = int(cl_raw) if cl_raw else 0
    except ValueError:
        cl = 0
    if (
        request.method in {"POST", "PUT", "PATCH", "DELETE"}
        and not any(path.startswith(p) for p in _SKIP_BODY_LOG_PREFIXES)
        and "multipart/form-data" not in (request.headers.get("content-type") or "").lower()
        and 0 <= cl <= _MAX_BODY_LOG_BYTES
    ):
        raw = await request.body()

        async def receive():
            return {"type": "http.request", "body": raw, "more_body": False}

        request._receive = receive  # type: ignore[attr-defined]
        body_preview = format_request_body_for_log(raw, path=path)
    logger.info(
        "REQ %s %s %s body=%s", rid, request.method, path, body_preview or "-"
    )
    try:
        response = await call_next(request)
    except Exception:
        logger.exception("ERR %s unhandled exception", rid)
        raise
    duration_ms = int((time.time() - start) * 1000)
    logger.info(
        "RES %s %s %s %d %dms", rid, request.method, path, response.status_code, duration_ms
    )
    return response


from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    safe_body = sanitize_payload_for_log(getattr(exc, "body", None))
    safe_errors = []
    for err in exc.errors():
        e_copy = dict(err)
        loc = e_copy.get("loc") or ()
        if any(is_sensitive_key(part) for part in loc):
            if "input" in e_copy:
                e_copy["input"] = "[REDACTED]"
        elif "input" in e_copy:
            e_copy["input"] = sanitize_payload_for_log(e_copy["input"])
        safe_errors.append(e_copy)
    logger.warning(
        "422 %s %s body=%s errors=%s",
        request.method,
        request.url.path,
        safe_body,
        safe_errors,
    )
    return JSONResponse(status_code=422, content={"detail": safe_errors})


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/health/infra")
def health_infra(_admin=Depends(get_current_admin)):
    return {
        "ok": True,
        "cache": cache_status(),
        "queue": queue_status(),
    }


@app.get("/api/health/window")
def health_window(_admin=Depends(get_current_admin)):
    return window_status()


@app.get("/api/health/email")
def health_email(_admin=Depends(get_current_admin), db: Session = Depends(get_db)):
    smtp_ok, imap_ok, error = connection_ok(db)
    creds = resolve_email_creds(db)
    return {
        "smtp_ok": smtp_ok,
        "imap_ok": imap_ok,
        "error": error,
        "sender_email": creds["sender_email"],
    }


app.include_router(contacts_api.router)
app.include_router(templates_api.router)
app.include_router(campaigns_api.router)
app.include_router(tracking_api.router)
app.include_router(crm_api.router)
app.include_router(auth_api.router)
app.include_router(stats_api.router)
app.include_router(settings_api_mod.router)
app.include_router(mail_merge_api.router)
app.include_router(admin_api.router)
app.include_router(search_api.router)


class SPAStaticFiles(StaticFiles):
    async def get_response(self, path, scope):
        if path.startswith("api/"):
            return JSONResponse(status_code=404, content={"detail": "Not found"})
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code != 404:
                raise
            return await super().get_response("index.html", scope)


_frontend_dist = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"
if _frontend_dist.exists():
    app.mount("/", SPAStaticFiles(directory=str(_frontend_dist), html=True), name="frontend")
