"""Small thread-safe in-memory TTL cache for Open-Meteo API responses."""

import threading
import time

_STORE = {}
_LOCK = threading.Lock()
_MAX_ENTRIES = 256


def get_cached(key):
    """Return cached value if present and not expired, otherwise None."""
    now = time.monotonic()
    with _LOCK:
        entry = _STORE.get(key)
        if not entry:
            return None
        expires_at, value = entry
        if now >= expires_at:
            _STORE.pop(key, None)
            return None
        return value


def set_cached(key, value, ttl_seconds):
    """Store value with a TTL in seconds, pruning old entries if cache grows large."""
    expires_at = time.monotonic() + ttl_seconds
    with _LOCK:
        if len(_STORE) >= _MAX_ENTRIES:
            now = time.monotonic()
            expired = [k for k, (exp, _v) in _STORE.items() if now >= exp]
            for k in expired:
                _STORE.pop(k, None)
            if len(_STORE) >= _MAX_ENTRIES:
                # Drop the earliest-expiring entry
                oldest_key = min(_STORE, key=lambda k: _STORE[k][0])
                _STORE.pop(oldest_key, None)
        _STORE[key] = (expires_at, value)
