"""SQLite database setup and parameterized query helpers (no accounts or passwords)."""

import os
import sqlite3

import config


def get_connection():
    """Open a SQLite connection with dict-like rows."""
    os.makedirs(os.path.dirname(config.DB_PATH), exist_ok=True)
    conn = sqlite3.connect(config.DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    """Create non-account app tables and remove any legacy account/report tables."""
    with get_connection() as conn:
        conn.executescript(
            """
            DROP TABLE IF EXISTS favourites;
            DROP TABLE IF EXISTS search_history;
            DROP TABLE IF EXISTS user_preferences;
            DROP TABLE IF EXISTS rain_reports;
            DROP TABLE IF EXISTS login_attempts;
            DROP TABLE IF EXISTS nila_usage;
            DROP TABLE IF EXISTS users;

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

            CREATE TABLE IF NOT EXISTS nila_visitor_usage (
                visitor_key TEXT NOT NULL,
                day_utc TEXT NOT NULL,
                count INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (visitor_key, day_utc)
            );

            CREATE TABLE IF NOT EXISTS nila_global_usage (
                day_utc TEXT PRIMARY KEY,
                count INTEGER NOT NULL DEFAULT 0
            );
            """
        )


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


# ---------- Prediction accuracy tracker logs (immutable once written) ----------

def list_tracked_places():
    """Return default location plus any unique locations previously logged in prediction_logs."""
    seen = {}
    default_loc = config.DEFAULT_LOCATION
    d_lat = round(float(default_loc["latitude"]), 4)
    d_lon = round(float(default_loc["longitude"]), 4)
    seen[(d_lat, d_lon)] = {
        "name": default_loc["name"],
        "latitude": d_lat,
        "longitude": d_lon,
    }
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT MIN(name) AS name, ROUND(latitude, 4) AS latitude, ROUND(longitude, 4) AS longitude
            FROM (SELECT place_name AS name, latitude, longitude FROM prediction_logs)
            GROUP BY ROUND(latitude, 4), ROUND(longitude, 4)
            ORDER BY name ASC
            """
        ).fetchall()
    for r in rows:
        key = (float(r["latitude"]), float(r["longitude"]))
        if key not in seen:
            seen[key] = dict(r)
    return list(seen.values())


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


# ---------- Nila daily quota (anonymous visitor + overall app UTC day cap) ----------

def get_nila_quota(visitor_key, day_utc):
    """Return (visitor_used, global_used) for day_utc."""
    with get_connection() as conn:
        v_row = conn.execute(
            "SELECT count FROM nila_visitor_usage WHERE visitor_key = ? AND day_utc = ?",
            (visitor_key, day_utc),
        ).fetchone()
        g_row = conn.execute(
            "SELECT count FROM nila_global_usage WHERE day_utc = ?",
            (day_utc,),
        ).fetchone()
    return (int(v_row["count"]) if v_row else 0, int(g_row["count"]) if g_row else 0)


def increment_nila_quota(visitor_key, day_utc):
    """Atomically increment both visitor and global daily counts; return (visitor_used, global_used)."""
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO nila_visitor_usage (visitor_key, day_utc, count)
            VALUES (?, ?, 1)
            ON CONFLICT(visitor_key, day_utc) DO UPDATE SET count = count + 1
            """,
            (visitor_key, day_utc),
        )
        conn.execute(
            """
            INSERT INTO nila_global_usage (day_utc, count)
            VALUES (?, 1)
            ON CONFLICT(day_utc) DO UPDATE SET count = count + 1
            """,
            (day_utc,),
        )
        # Prune stale quota rows older than 7 days
        conn.execute(
            "DELETE FROM nila_visitor_usage WHERE day_utc < date(?, '-7 days')",
            (day_utc,),
        )
        conn.execute(
            "DELETE FROM nila_global_usage WHERE day_utc < date(?, '-7 days')",
            (day_utc,),
        )
        v_row = conn.execute(
            "SELECT count FROM nila_visitor_usage WHERE visitor_key = ? AND day_utc = ?",
            (visitor_key, day_utc),
        ).fetchone()
        g_row = conn.execute(
            "SELECT count FROM nila_global_usage WHERE day_utc = ?",
            (day_utc,),
        ).fetchone()
    return (int(v_row["count"]) if v_row else 1, int(g_row["count"]) if g_row else 1)
