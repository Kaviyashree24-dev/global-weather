"""SQLite database setup and parameterized query helpers."""

import os
import sqlite3

from werkzeug.security import check_password_hash, generate_password_hash

import config


def get_connection():
    """Open a SQLite connection with foreign keys enabled and dict-like rows."""
    os.makedirs(os.path.dirname(config.DB_PATH), exist_ok=True)
    conn = sqlite3.connect(config.DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    """Create tables for users, favourites, and search history if missing."""
    with get_connection() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS favourites (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                region TEXT NOT NULL DEFAULT '',
                country TEXT NOT NULL DEFAULT '',
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(user_id, latitude, longitude),
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS search_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                region TEXT NOT NULL DEFAULT '',
                country TEXT NOT NULL DEFAULT '',
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                searched_at TEXT NOT NULL DEFAULT (datetime('now')),
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS push_subscriptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                endpoint TEXT NOT NULL UNIQUE,
                p256dh TEXT NOT NULL,
                auth TEXT NOT NULL,
                place_name TEXT NOT NULL DEFAULT 'Your location',
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                active INTEGER NOT NULL DEFAULT 1,
                last_alert_key TEXT NOT NULL DEFAULT '',
                last_alert_at TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS user_preferences (
                user_id INTEGER PRIMARY KEY,
                temp_unit TEXT NOT NULL DEFAULT 'C',
                wind_unit TEXT NOT NULL DEFAULT 'kmh',
                heavy_rain_mm REAL NOT NULL DEFAULT 64.5,
                heat_temp_c REAL NOT NULL DEFAULT 40.0,
                strong_wind_kmh REAL NOT NULL DEFAULT 40.0,
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS prediction_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                place_name TEXT NOT NULL,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                made_date TEXT NOT NULL,
                target_date TEXT NOT NULL,
                rf_temp_max REAL,
                rf_temp_min REAL,
                rf_rain_yes INTEGER,
                rf_rain_prob INTEGER,
                om_temp_max REAL,
                om_temp_min REAL,
                om_rain_mm REAL,
                om_rain_yes INTEGER,
                om_rain_prob INTEGER,
                rain_threshold_mm REAL NOT NULL DEFAULT 1.0,
                actual_temp_max REAL,
                actual_temp_min REAL,
                actual_rain_mm REAL,
                actual_rain_yes INTEGER,
                actual_source TEXT,
                recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
                verified_at TEXT,
                UNIQUE(latitude, longitude, target_date)
            );

            CREATE TABLE IF NOT EXISTS rain_reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                is_raining INTEGER NOT NULL,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                forecast_rain_chance INTEGER,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_rain_reports_created ON rain_reports (created_at);
            CREATE INDEX IF NOT EXISTS idx_rain_reports_user_created ON rain_reports (user_id, created_at);

            CREATE TABLE IF NOT EXISTS login_attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                attempt_key TEXT NOT NULL,
                failed_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_login_attempts_key_time ON login_attempts (attempt_key, failed_at);

            CREATE TABLE IF NOT EXISTS nila_usage (
                user_id INTEGER NOT NULL,
                day_utc TEXT NOT NULL,
                count INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (user_id, day_utc),
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            );
            """
        )


# ---------- Users ----------

def create_user(username, email, password):
    """Create a user with a Werkzeug-hashed password. Returns (user_dict, error)."""
    password_hash = generate_password_hash(password)
    try:
        with get_connection() as conn:
            cur = conn.execute(
                "INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)",
                (username, email, password_hash),
            )
            user_id = cur.lastrowid
        return {"id": user_id, "username": username, "email": email}, None
    except sqlite3.IntegrityError:
        return None, "An account with that username or email already exists."


def authenticate_user(identifier, password):
    """Verify username/email and password hash. Returns user dict or None."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT id, username, email, password_hash FROM users WHERE username = ? OR email = ?",
            (identifier, identifier),
        ).fetchone()
    if row is None:
        return None
    if not check_password_hash(row["password_hash"], password):
        return None
    return {"id": row["id"], "username": row["username"], "email": row["email"]}


def get_user_by_id(user_id):
    """Return public user info for a session user_id, or None."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT id, username, email, created_at FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
    return dict(row) if row else None


def get_account_summary(user_id):
    """Return public account details plus saved places and history counts."""
    with get_connection() as conn:
        user = conn.execute(
            "SELECT id, username, email, created_at FROM users WHERE id = ?",
            (int(user_id),),
        ).fetchone()
        if user is None:
            return None
        fav_count = conn.execute(
            "SELECT COUNT(*) AS cnt FROM favourites WHERE user_id = ?",
            (int(user_id),),
        ).fetchone()["cnt"]
        hist_count = conn.execute(
            "SELECT COUNT(*) AS cnt FROM search_history WHERE user_id = ?",
            (int(user_id),),
        ).fetchone()["cnt"]
    return {
        "id": user["id"],
        "username": user["username"],
        "email": user["email"],
        "created_at": user["created_at"],
        "favourites_count": int(fav_count),
        "history_count": int(hist_count),
    }


def delete_user_account(user_id, password):
    """Verify current password hash, then permanently delete user and cascaded data.

    Returns (deleted: bool, error_code: str | None).
    """
    with get_connection() as conn:
        row = conn.execute(
            "SELECT id, password_hash FROM users WHERE id = ?",
            (int(user_id),),
        ).fetchone()
        if row is None:
            return False, "not_found"
        if not check_password_hash(row["password_hash"], password):
            return False, "wrong_password"
        conn.execute("DELETE FROM users WHERE id = ?", (int(user_id),))
    return True, None


def _prune_old_login_attempts(conn, cutoff_iso):
    conn.execute("DELETE FROM login_attempts WHERE failed_at < ?", (cutoff_iso,))


def get_login_lockout_info(keys_and_limits, lockout_minutes=None):
    """Check whether any (attempt_key, max_attempts) pair exceeded its recent failure limit.

    Returns (locked: bool, retry_after_seconds: int, remaining_attempts: int).
    """
    from datetime import datetime, timedelta, timezone

    minutes = int(lockout_minutes or config.LOGIN_LOCKOUT_MINUTES)
    now_utc = datetime.now(timezone.utc)
    cutoff_dt = now_utc - timedelta(minutes=minutes)
    cutoff_iso = cutoff_dt.isoformat(timespec="seconds")

    min_remaining = None
    max_retry_seconds = 0
    locked = False

    with get_connection() as conn:
        _prune_old_login_attempts(conn, cutoff_iso)
        for attempt_key, max_attempts in keys_and_limits:
            rows = conn.execute(
                """
                SELECT failed_at FROM login_attempts
                WHERE attempt_key = ? AND failed_at >= ?
                ORDER BY failed_at ASC
                """,
                (attempt_key, cutoff_iso),
            ).fetchall()
            count = len(rows)
            rem = max(0, int(max_attempts) - count)
            if min_remaining is None or rem < min_remaining:
                min_remaining = rem
            if count >= int(max_attempts):
                locked = True
                oldest_str = rows[0]["failed_at"]
                try:
                    oldest_dt = datetime.fromisoformat(oldest_str)
                    if oldest_dt.tzinfo is None:
                        oldest_dt = oldest_dt.replace(tzinfo=timezone.utc)
                    unlock_dt = oldest_dt + timedelta(minutes=minutes)
                    secs = max(1, int((unlock_dt - now_utc).total_seconds()))
                except ValueError:
                    secs = minutes * 60
                if secs > max_retry_seconds:
                    max_retry_seconds = secs

    return locked, max_retry_seconds, (min_remaining if min_remaining is not None else 0)


def record_login_failure(attempt_keys):
    """Record one failed sign-in attempt for each tracking key."""
    from datetime import datetime, timezone

    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with get_connection() as conn:
        for attempt_key in attempt_keys:
            conn.execute(
                "INSERT INTO login_attempts (attempt_key, failed_at) VALUES (?, ?)",
                (attempt_key, now_iso),
            )


def clear_login_failures(attempt_key):
    """Clear stored failures for a specific key after a successful sign-in."""
    with get_connection() as conn:
        conn.execute("DELETE FROM login_attempts WHERE attempt_key = ?", (attempt_key,))


# ---------- Favourites (scoped per user_id) ----------

def list_favourites(user_id):
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, name, region, country, latitude, longitude, created_at
            FROM favourites
            WHERE user_id = ?
            ORDER BY created_at DESC, id DESC
            """,
            (user_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def add_favourite(user_id, name, region, country, latitude, longitude):
    lat = round(float(latitude), 4)
    lon = round(float(longitude), 4)
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT id, name, region, country, latitude, longitude FROM favourites WHERE user_id = ? AND latitude = ? AND longitude = ?",
            (user_id, lat, lon),
        ).fetchone()
        if existing:
            return dict(existing), False

        cur = conn.execute(
            """
            INSERT INTO favourites (user_id, name, region, country, latitude, longitude)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (user_id, name, region, country, lat, lon),
        )
        fav_id = cur.lastrowid
    return {
        "id": fav_id,
        "name": name,
        "region": region,
        "country": country,
        "latitude": lat,
        "longitude": lon,
    }, True


def delete_favourite(user_id, fav_id):
    """Delete a favourite only if it belongs to user_id."""
    with get_connection() as conn:
        cur = conn.execute(
            "DELETE FROM favourites WHERE id = ? AND user_id = ?",
            (fav_id, user_id),
        )
    return cur.rowcount > 0


# ---------- Search history (scoped per user_id) ----------

def record_search(user_id, name, region, country, latitude, longitude):
    lat = round(float(latitude), 4)
    lon = round(float(longitude), 4)
    with get_connection() as conn:
        # Avoid back-to-back duplicate rows when refreshing the same place
        last = conn.execute(
            """
            SELECT id, latitude, longitude
            FROM search_history
            WHERE user_id = ?
            ORDER BY id DESC
            LIMIT 1
            """,
            (user_id,),
        ).fetchone()
        if last and last["latitude"] == lat and last["longitude"] == lon:
            conn.execute(
                "UPDATE search_history SET searched_at = datetime('now'), name = ?, region = ?, country = ? WHERE id = ? AND user_id = ?",
                (name, region, country, last["id"], user_id),
            )
            return

        conn.execute(
            """
            INSERT INTO search_history (user_id, name, region, country, latitude, longitude)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (user_id, name, region, country, lat, lon),
        )
        # Keep the 30 most recent entries per user
        conn.execute(
            """
            DELETE FROM search_history
            WHERE user_id = ? AND id NOT IN (
                SELECT id FROM search_history WHERE user_id = ? ORDER BY id DESC LIMIT 30
            )
            """,
            (user_id, user_id),
        )


def list_history(user_id, limit=25):
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, name, region, country, latitude, longitude, searched_at
            FROM search_history
            WHERE user_id = ?
            ORDER BY searched_at DESC, id DESC
            LIMIT ?
            """,
            (user_id, limit),
        ).fetchall()
    return [dict(r) for r in rows]


def clear_history(user_id):
    with get_connection() as conn:
        conn.execute("DELETE FROM search_history WHERE user_id = ?", (user_id,))


# ---------- Web Push rain alert subscriptions ----------

def save_push_subscription(endpoint, p256dh, auth, place_name, latitude, longitude):
    lat = round(float(latitude), 4)
    lon = round(float(longitude), 4)
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO push_subscriptions (endpoint, p256dh, auth, place_name, latitude, longitude, active)
            VALUES (?, ?, ?, ?, ?, ?, 1)
            ON CONFLICT(endpoint) DO UPDATE SET
                p256dh = excluded.p256dh,
                auth = excluded.auth,
                place_name = excluded.place_name,
                latitude = excluded.latitude,
                longitude = excluded.longitude,
                active = 1
            """,
            (endpoint, p256dh, auth, place_name[:80], lat, lon),
        )


def deactivate_push_subscription(endpoint):
    with get_connection() as conn:
        conn.execute(
            "UPDATE push_subscriptions SET active = 0 WHERE endpoint = ?",
            (endpoint,),
        )


def get_push_subscription(endpoint):
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM push_subscriptions WHERE endpoint = ?",
            (endpoint,),
        ).fetchone()
    return dict(row) if row else None


def list_active_push_subscriptions():
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM push_subscriptions WHERE active = 1"
        ).fetchall()
    return [dict(r) for r in rows]


def mark_push_alert_sent(endpoint, alert_key, sent_at_iso):
    with get_connection() as conn:
        conn.execute(
            "UPDATE push_subscriptions SET last_alert_key = ?, last_alert_at = ? WHERE endpoint = ?",
            (alert_key, sent_at_iso, endpoint),
        )


# ---------- User unit & alert preferences ----------

def get_user_preferences(user_id):
    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT temp_unit, wind_unit, heavy_rain_mm, heat_temp_c, strong_wind_kmh
            FROM user_preferences
            WHERE user_id = ?
            """,
            (user_id,),
        ).fetchone()
    if not row:
        return {
            "temp_unit": "C",
            "wind_unit": "kmh",
            "heavy_rain_mm": config.ALERT_THRESHOLDS["heavy_rain_mm"],
            "heat_temp_c": config.ALERT_THRESHOLDS["heat_temp_c"],
            "strong_wind_kmh": config.ALERT_THRESHOLDS["strong_wind_kmh"],
        }
    return dict(row)


def save_user_preferences(user_id, temp_unit, wind_unit, heavy_rain_mm, heat_temp_c, strong_wind_kmh):
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO user_preferences (user_id, temp_unit, wind_unit, heavy_rain_mm, heat_temp_c, strong_wind_kmh, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
            ON CONFLICT(user_id) DO UPDATE SET
                temp_unit = excluded.temp_unit,
                wind_unit = excluded.wind_unit,
                heavy_rain_mm = excluded.heavy_rain_mm,
                heat_temp_c = excluded.heat_temp_c,
                strong_wind_kmh = excluded.strong_wind_kmh,
                updated_at = datetime('now')
            """,
            (user_id, temp_unit, wind_unit, float(heavy_rain_mm), float(heat_temp_c), float(strong_wind_kmh)),
        )
    return get_user_preferences(user_id)


# ---------- Prediction accuracy tracker logs (immutable once written) ----------

def list_unique_saved_places():
    """Return unique saved places across all users' favourites."""
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT MIN(name) AS name, ROUND(latitude, 4) AS latitude, ROUND(longitude, 4) AS longitude
            FROM favourites
            GROUP BY ROUND(latitude, 4), ROUND(longitude, 4)
            ORDER BY name ASC
            """
        ).fetchall()
    return [dict(r) for r in rows]


def insert_prediction_log(entry):
    """Save tomorrow's prediction once. Never overwrites an existing (lat, lon, target_date) row."""
    lat = round(float(entry["latitude"]), 4)
    lon = round(float(entry["longitude"]), 4)
    with get_connection() as conn:
        cur = conn.execute(
            """
            INSERT OR IGNORE INTO prediction_logs (
                place_name, latitude, longitude, made_date, target_date,
                rf_temp_max, rf_temp_min, rf_rain_yes, rf_rain_prob,
                om_temp_max, om_temp_min, om_rain_mm, om_rain_yes, om_rain_prob,
                rain_threshold_mm
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry["place_name"][:80],
                lat,
                lon,
                entry["made_date"],
                entry["target_date"],
                entry["rf_temp_max"],
                entry["rf_temp_min"],
                entry["rf_rain_yes"],
                entry["rf_rain_prob"],
                entry["om_temp_max"],
                entry["om_temp_min"],
                entry["om_rain_mm"],
                entry["om_rain_yes"],
                entry["om_rain_prob"],
                float(entry.get("rain_threshold_mm", 1.0)),
            ),
        )
        return cur.rowcount > 0


def list_unverified_prediction_logs(before_date):
    """Return predictions whose target_date has passed and actual values are not stored yet."""
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT * FROM prediction_logs
            WHERE actual_temp_max IS NULL AND target_date < ?
            ORDER BY target_date ASC, id ASC
            """,
            (before_date,),
        ).fetchall()
    return [dict(r) for r in rows]


def mark_prediction_verified(log_id, actual_temp_max, actual_temp_min, actual_rain_mm, actual_rain_yes, actual_source):
    """Record actual Open-Meteo estimate only if not yet verified; never modifies predictions."""
    with get_connection() as conn:
        cur = conn.execute(
            """
            UPDATE prediction_logs
            SET actual_temp_max = ?,
                actual_temp_min = ?,
                actual_rain_mm = ?,
                actual_rain_yes = ?,
                actual_source = ?,
                verified_at = datetime('now')
            WHERE id = ? AND actual_temp_max IS NULL
            """,
            (
                float(actual_temp_max),
                float(actual_temp_min),
                float(actual_rain_mm),
                int(actual_rain_yes),
                actual_source,
                int(log_id),
            ),
        )
        return cur.rowcount > 0


def list_prediction_logs(limit=120, lat=None, lon=None):
    """Return saved prediction logs newest first, optionally filtered by rounded coordinates."""
    with get_connection() as conn:
        if lat is not None and lon is not None:
            r_lat = round(float(lat), 4)
            r_lon = round(float(lon), 4)
            rows = conn.execute(
                """
                SELECT * FROM prediction_logs
                WHERE ABS(latitude - ?) < 0.05 AND ABS(longitude - ?) < 0.05
                ORDER BY target_date DESC, id DESC
                LIMIT ?
                """,
                (r_lat, r_lon, int(limit)),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM prediction_logs
                ORDER BY target_date DESC, id DESC
                LIMIT ?
                """,
                (int(limit),),
            ).fetchall()
    return [dict(r) for r in rows]


# ---------- Community rain reports (~1 km rounded, 1-hour expiry, anonymous) ----------

def delete_expired_rain_reports(cutoff_iso):
    """Permanently delete user rain reports older than cutoff_iso."""
    with get_connection() as conn:
        cur = conn.execute(
            "DELETE FROM rain_reports WHERE created_at < ?",
            (cutoff_iso,),
        )
        return cur.rowcount


def get_user_last_rain_report(user_id, since_iso):
    """Return the user's most recent report timestamp since since_iso, or None."""
    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT created_at FROM rain_reports
            WHERE user_id = ? AND created_at >= ?
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """,
            (int(user_id), since_iso),
        ).fetchone()
    return row["created_at"] if row else None


def create_rain_report(user_id, is_raining, lat, lon, forecast_rain_chance, created_at_iso):
    """Save an anonymous rain report rounded strictly to 2 decimal places (~1.1 km)."""
    rounded_lat = round(float(lat), 2)
    rounded_lon = round(float(lon), 2)
    chance = int(forecast_rain_chance) if forecast_rain_chance is not None else None
    with get_connection() as conn:
        cur = conn.execute(
            """
            INSERT INTO rain_reports (user_id, is_raining, latitude, longitude, forecast_rain_chance, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (int(user_id), 1 if is_raining else 0, rounded_lat, rounded_lon, chance, created_at_iso),
        )
        report_id = cur.lastrowid
    return {
        "id": report_id,
        "is_raining": bool(is_raining),
        "latitude": rounded_lat,
        "longitude": rounded_lon,
        "forecast_rain_chance": chance,
        "created_at": created_at_iso,
        "label": "Reported by users, not verified",
    }


def list_active_rain_reports(cutoff_iso):
    """Return non-expired reports without user_id or exact location."""
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, is_raining, latitude, longitude, forecast_rain_chance, created_at
            FROM rain_reports
            WHERE created_at >= ?
            ORDER BY created_at DESC, id DESC
            LIMIT 200
            """,
            (cutoff_iso,),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "is_raining": bool(r["is_raining"]),
            "latitude": r["latitude"],
            "longitude": r["longitude"],
            "forecast_rain_chance": r["forecast_rain_chance"],
            "created_at": r["created_at"],
            "label": "Reported by users, not verified",
        }
        for r in rows
    ]


# ---------- Nila daily quota (per user, UTC day) ----------

def get_nila_usage_count(user_id, day_utc):
    """Return how many Nila questions this user has sent on day_utc."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT count FROM nila_usage WHERE user_id = ? AND day_utc = ?",
            (int(user_id), day_utc),
        ).fetchone()
    return int(row["count"]) if row else 0


def increment_nila_usage(user_id, day_utc):
    """Increment and return today's Nila question count for this user."""
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO nila_usage (user_id, day_utc, count)
            VALUES (?, ?, 1)
            ON CONFLICT(user_id, day_utc) DO UPDATE SET count = count + 1
            """,
            (int(user_id), day_utc),
        )
        row = conn.execute(
            "SELECT count FROM nila_usage WHERE user_id = ? AND day_utc = ?",
            (int(user_id), day_utc),
        ).fetchone()
    return int(row["count"]) if row else 1




