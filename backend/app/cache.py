"""Redis caching, sliding-window rate-limit state, and distributed locks.

Connects to `settings.REDIS_URL` when available and automatically degrades to a
thread-safe TTL in-memory store when Redis is unreachable (e.g., local single-process
development without a running Redis daemon). Periodically re-probes Redis if offline.
"""
from __future__ import annotations

import hashlib
import json
import logging
import secrets
import threading
import time
from typing import Any, Callable, Optional

import redis

from .config import settings

logger = logging.getLogger("app.cache")

_REDIS_CLIENT: Optional[redis.Redis] = None
_REDIS_LAST_FAIL_TS: float = 0.0
_REDIS_RETRY_COOLDOWN_SEC: float = 15.0
_CLIENT_INIT_LOCK = threading.Lock()

_RELEASE_LOCK_LUA = """
if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
else
    return 0
end
"""


class _MemoryFallbackStore:
    """Thread-safe TTL key/value, ZSET sliding-window, and lock fallback."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._kv: dict[str, tuple[float, str]] = {}
        self._zsets: dict[str, tuple[float, list[tuple[float, str]]]] = {}
        self._locks: dict[str, tuple[float, str]] = {}

    def get(self, key: str) -> Optional[str]:
        now = time.time()
        with self._lock:
            entry = self._kv.get(key)
            if not entry:
                return None
            exp, val = entry
            if exp and exp <= now:
                self._kv.pop(key, None)
                return None
            return val

    def set(self, key: str, value: str, ttl: int) -> None:
        exp = time.time() + max(1, ttl)
        with self._lock:
            self._kv[key] = (exp, value)

    def delete(self, key: str) -> int:
        with self._lock:
            existed = 1 if key in self._kv else 0
            self._kv.pop(key, None)
            self._zsets.pop(key, None)
            return existed

    def delete_prefix(self, prefix: str) -> int:
        with self._lock:
            keys = [k for k in self._kv if k.startswith(prefix)]
            for k in keys:
                self._kv.pop(k, None)
            return len(keys)

    def incr_window(self, key: str, window_sec: int) -> tuple[int, int]:
        now = time.time()
        with self._lock:
            entry = self._kv.get(key)
            if not entry or entry[0] <= now:
                exp = now + window_sec
                self._kv[key] = (exp, "1")
                return 1, window_sec
            exp, raw = entry
            nxt = int(raw) + 1
            self._kv[key] = (exp, str(nxt))
            return nxt, max(1, int(exp - now))

    def zadd_and_count(
        self,
        key: str,
        min_score: float,
        new_items: list[tuple[float, str]],
        ttl: int,
    ) -> int:
        now = time.time()
        with self._lock:
            entry = self._zsets.get(key)
            items = [] if (not entry or entry[0] <= now) else list(entry[1])
            items = [(sc, mem) for sc, mem in items if sc >= min_score]
            existing_members = {mem for _, mem in items}
            for sc, mem in new_items:
                if sc >= min_score and mem not in existing_members:
                    items.append((sc, mem))
                    existing_members.add(mem)
            self._zsets[key] = (now + ttl, items)
            return len(items)

    def zcount_only(self, key: str, min_score: float) -> Optional[int]:
        now = time.time()
        with self._lock:
            entry = self._zsets.get(key)
            if not entry or entry[0] <= now:
                self._zsets.pop(key, None)
                return None
            items = [(sc, mem) for sc, mem in entry[1] if sc >= min_score]
            self._zsets[key] = (entry[0], items)
            return len(items)

    def acquire_lock(self, key: str, token: str, ttl: int) -> bool:
        now = time.time()
        with self._lock:
            cur = self._locks.get(key)
            if cur and cur[0] > now:
                return False
            self._locks[key] = (now + ttl, token)
            return True

    def release_lock(self, key: str, token: str) -> bool:
        with self._lock:
            cur = self._locks.get(key)
            if cur and cur[1] == token:
                self._locks.pop(key, None)
                return True
            return False


_MEM = _MemoryFallbackStore()


def get_redis_client() -> Optional[redis.Redis]:
    """Return a live Redis client if reachable, or None to trigger memory fallback."""
    global _REDIS_CLIENT, _REDIS_LAST_FAIL_TS
    url = (settings.REDIS_URL or "").strip()
    if not url:
        return None

    now = time.monotonic()
    if _REDIS_CLIENT is not None:
        return _REDIS_CLIENT
    if _REDIS_LAST_FAIL_TS and (now - _REDIS_LAST_FAIL_TS) < _REDIS_RETRY_COOLDOWN_SEC:
        return None

    with _CLIENT_INIT_LOCK:
        if _REDIS_CLIENT is not None:
            return _REDIS_CLIENT
        if _REDIS_LAST_FAIL_TS and (time.monotonic() - _REDIS_LAST_FAIL_TS) < _REDIS_RETRY_COOLDOWN_SEC:
            return None
        try:
            client = redis.Redis.from_url(
                url,
                decode_responses=True,
                socket_connect_timeout=0.75,
                socket_timeout=1.25,
                health_check_interval=30,
            )
            client.ping()
            _REDIS_CLIENT = client
            _REDIS_LAST_FAIL_TS = 0.0
            import re as _re
            safe_url = _re.sub(r"(rediss?://[^:/@\s]*:)([^@\s]+)(@)", r"\1[REDACTED]\3", url)
            logger.info("Connected to Redis cache/rate-limit store at %s", safe_url)
            return _REDIS_CLIENT
        except Exception as exc:
            _REDIS_LAST_FAIL_TS = time.monotonic()
            logger.debug("Redis unavailable (%s); using in-memory fallback store.", exc)
            return None


def _mark_redis_down() -> None:
    global _REDIS_CLIENT, _REDIS_LAST_FAIL_TS
    _REDIS_CLIENT = None
    _REDIS_LAST_FAIL_TS = time.monotonic()


def cache_status() -> dict[str, Any]:
    client = get_redis_client()
    if client is not None:
        try:
            client.ping()
            return {
                "backend": "redis",
                "redis_connected": True,
                "redis_url_configured": bool(settings.REDIS_URL),
            }
        except Exception:
            _mark_redis_down()
    return {
        "backend": "memory_fallback",
        "redis_connected": False,
        "redis_url_configured": bool(settings.REDIS_URL),
    }


def make_cache_key(namespace: str, payload: Any) -> str:
    serialized = json.dumps(payload, sort_keys=True, default=str)
    digest = hashlib.sha256(serialized.encode("utf-8")).hexdigest()[:20]
    return f"mm:cache:{namespace}:{digest}"


def cache_get_json(key: str) -> Any:
    client = get_redis_client()
    raw: Optional[str] = None
    if client is not None:
        try:
            raw = client.get(key)
        except Exception:
            _mark_redis_down()
            raw = _MEM.get(key)
    else:
        raw = _MEM.get(key)

    if raw is None:
        return None
    try:
        return json.loads(raw)
    except Exception:
        return None


def cache_set_json(key: str, value: Any, ttl_seconds: int = 30) -> None:
    try:
        raw = json.dumps(value, default=str)
    except Exception:
        return
    ttl = max(1, int(ttl_seconds))
    client = get_redis_client()
    if client is not None:
        try:
            client.setex(key, ttl, raw)
            return
        except Exception:
            _mark_redis_down()
    _MEM.set(key, raw, ttl)


def cache_delete(key: str) -> None:
    client = get_redis_client()
    if client is not None:
        try:
            client.delete(key)
        except Exception:
            _mark_redis_down()
    _MEM.delete(key)


def cache_invalidate_prefix(prefix: str) -> int:
    deleted = _MEM.delete_prefix(prefix)
    client = get_redis_client()
    if client is not None:
        try:
            batch: list[str] = []
            for k in client.scan_iter(match=f"{prefix}*", count=200):
                batch.append(k)
                if len(batch) >= 200:
                    deleted += int(client.delete(*batch) or 0)
                    batch.clear()
            if batch:
                deleted += int(client.delete(*batch) or 0)
        except Exception:
            _mark_redis_down()
    return deleted


def invalidate_analytics_cache() -> None:
    """Clear cached dashboard, analytics, and campaign summary snapshots after writes."""
    cache_invalidate_prefix("mm:cache:analytics:")
    cache_invalidate_prefix("mm:cache:dashboard:")
    cache_invalidate_prefix("mm:cache:campaigns:")


def rate_limit_allow(
    bucket: str,
    limit: int,
    window_seconds: int = 60,
) -> tuple[bool, int, int]:
    """Increment rate-limit counter for `bucket`.

    Returns (allowed, current_count, retry_after_seconds).
    """
    key = f"mm:rl:{bucket}"
    win = max(1, int(window_seconds))
    client = get_redis_client()
    if client is not None:
        try:
            # Atomic INCR + EXPIRE via Lua prevents permanent keys if connection drops mid-pipeline
            lua = (
                "local c = redis.call('INCR', KEYS[1]); "
                "if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]); end; "
                "local t = redis.call('TTL', KEYS[1]); "
                "if t < 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]); t = tonumber(ARGV[1]); end; "
                "return {c, t}"
            )
            count_val, ttl_val = client.eval(lua, 1, key, win)
            count = int(count_val)
            ttl = int(ttl_val)
            return count <= limit, count, max(1, ttl)
        except Exception:
            _mark_redis_down()

    count, ttl = _MEM.incr_window(key, win)
    return count <= limit, count, ttl


def record_hourly_send_timestamp(
    user_id: Optional[int],
    ts_epoch: Optional[float] = None,
    member_id: Optional[str] = None,
) -> None:
    """Record a completed send timestamp into the user's rolling 60-min ZSET."""
    uid_key = str(user_id) if user_id is not None else "global"
    zkey = f"mm:rl:hourly_sends:{uid_key}"
    now_ts = ts_epoch if ts_epoch is not None else time.time()
    cutoff = now_ts - 3600.0
    member = member_id or f"{now_ts:.6f}:{secrets.token_hex(4)}"

    client = get_redis_client()
    if client is not None:
        try:
            pipe = client.pipeline()
            pipe.zremrangebyscore(zkey, "-inf", cutoff)
            pipe.zadd(zkey, {member: now_ts})
            pipe.expire(zkey, 3700)
            pipe.execute()
            return
        except Exception:
            _mark_redis_down()

    _MEM.zadd_and_count(zkey, cutoff, [(now_ts, member)], ttl=3700)


def get_or_hydrate_hourly_send_count(
    user_id: Optional[int],
    now_epoch: float,
    hydrate_epochs_fn: Callable[[], list[float]],
) -> int:
    """Read rolling 60-minute send count from Redis ZSET, hydrating from DB on cold miss."""
    uid_key = str(user_id) if user_id is not None else "global"
    zkey = f"mm:rl:hourly_sends:{uid_key}"
    init_flag = f"mm:rl:hourly_sends_init:{uid_key}"
    cutoff = now_epoch - 3600.0

    client = get_redis_client()
    if client is not None:
        try:
            if client.exists(init_flag):
                client.zremrangebyscore(zkey, "-inf", cutoff)
                return int(client.zcard(zkey) or 0)
            epochs = [ep for ep in hydrate_epochs_fn() if ep >= cutoff]
            pipe = client.pipeline()
            pipe.delete(zkey)
            if epochs:
                mapping = {f"db:{idx}:{ep:.3f}": ep for idx, ep in enumerate(epochs)}
                pipe.zadd(zkey, mapping)
                pipe.expire(zkey, 3700)
            pipe.setex(init_flag, 300, "1")
            pipe.execute()
            return len(epochs)
        except Exception:
            _mark_redis_down()

    cached_flag = _MEM.get(init_flag)
    if cached_flag is not None:
        cnt = _MEM.zcount_only(zkey, cutoff)
        return cnt if cnt is not None else 0

    epochs = [ep for ep in hydrate_epochs_fn() if ep >= cutoff]
    items = [(ep, f"db:{idx}:{ep:.3f}") for idx, ep in enumerate(epochs)]
    cnt = _MEM.zadd_and_count(zkey, cutoff, items, ttl=3700)
    _MEM.set(init_flag, "1", ttl=300)
    return cnt


def invalidate_user_rate_cache(user_id: Optional[int]) -> None:
    uid_key = str(user_id) if user_id is not None else "global"
    cache_delete(f"mm:rl:hourly_sends:{uid_key}")
    cache_delete(f"mm:rl:hourly_sends_init:{uid_key}")


def acquire_distributed_lock(lock_name: str, ttl_seconds: int = 45) -> Optional[str]:
    """Acquire a distributed Redis mutex lock (or in-memory lock fallback).

    Returns lock token string if acquired, or None if held by another worker.
    """
    key = f"mm:lock:{lock_name}"
    token = secrets.token_hex(12)
    ttl = max(1, int(ttl_seconds))
    client = get_redis_client()
    if client is not None:
        try:
            ok = client.set(key, token, nx=True, ex=ttl)
            return token if ok else None
        except Exception:
            _mark_redis_down()
    return token if _MEM.acquire_lock(key, token, ttl) else None


def release_distributed_lock(lock_name: str, token: Optional[str]) -> None:
    if not token:
        return
    key = f"mm:lock:{lock_name}"
    client = get_redis_client()
    if client is not None:
        try:
            client.eval(_RELEASE_LOCK_LUA, 1, key, token)
            return
        except Exception:
            _mark_redis_down()
    _MEM.release_lock(key, token)
