"""Web Push rain notification service, VAPID key manager, and 30-minute scheduler."""

import base64
from datetime import datetime, timezone
import json
import logging
import os

from apscheduler.schedulers.background import BackgroundScheduler
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from pywebpush import WebPushException, webpush

import config
import database
from services.insights import humidity_label
from services.open_meteo import fetch_weather

logger = logging.getLogger(__name__)

_SCHEDULER = None


def _b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def get_or_create_vapid_keys():
    """Load VAPID keys from env vars or disk, generating ES256 keys on first run."""
    env_pub = os.environ.get("VAPID_PUBLIC_KEY")
    env_priv = os.environ.get("VAPID_PRIVATE_KEY")
    if env_pub and env_priv:
        return {"public_key": env_pub.strip(), "private_key": env_priv.strip()}

    if os.path.exists(config.VAPID_KEYS_PATH):
        with open(config.VAPID_KEYS_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if data.get("public_key") and data.get("private_key"):
            return data

    os.makedirs(os.path.dirname(config.VAPID_KEYS_PATH), exist_ok=True)
    private_key = ec.generate_private_key(ec.SECP256R1())
    raw_public = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )
    raw_private = private_key.private_numbers().private_value.to_bytes(32, "big")

    keys = {
        "public_key": _b64url(raw_public),
        "private_key": _b64url(raw_private),
    }
    with open(config.VAPID_KEYS_PATH, "w", encoding="utf-8") as fh:
        json.dump(keys, fh, indent=2)
    try:
        os.chmod(config.VAPID_KEYS_PATH, 0o600)
    except OSError:
        pass
    return keys


def check_upcoming_rain(hourly_rows, place_name, lat, lon):
    """Return a rain alert dict if rain probability >= threshold within the next 3 hours.

    Never triggers from humidity alone; humidity is only included as extra context.
    """
    threshold = config.RAIN_ALERT_PROB_THRESHOLD
    lookahead = config.RAIN_ALERT_LOOKAHEAD_HOURS
    window = (hourly_rows or [])[:lookahead]

    for row in window:
        chance = row.get("rain_chance")
        if chance is not None and chance >= threshold:
            rain_mm = row.get("rain_mm")
            humidity = row.get("humidity")
            h_label = humidity_label(humidity)
            time_label = row.get("label") or (row.get("time", "")[11:16])
            rain_amount_text = f" ({rain_mm} mm)" if rain_mm is not None and rain_mm > 0 else ""
            humidity_text = (
                f"Humidity {humidity}% ({h_label})."
                if humidity is not None
                else "Humidity unavailable."
            )
            alert_key = f"{round(float(lat), 2)}:{round(float(lon), 2)}:{row.get('time', time_label)}"
            return {
                "alert_key": alert_key,
                "title": f"Rain expected in {place_name}",
                "body": f"{chance}% chance{rain_amount_text} around {time_label}. {humidity_text}",
                "expected_time": time_label,
                "rain_chance": chance,
                "rain_mm": rain_mm,
                "humidity": humidity,
                "humidity_label": h_label,
                "url": f"/?lat={lat}&lon={lon}&name={place_name}",
                "tag": f"giwp-rain-{round(float(lat), 2)}-{round(float(lon), 2)}",
            }
    return None


def send_web_push(sub_record, payload):
    """Send a JSON payload to one Web Push subscription. Returns (ok, error_message)."""
    keys = get_or_create_vapid_keys()
    subscription_info = {
        "endpoint": sub_record["endpoint"],
        "keys": {
            "p256dh": sub_record["p256dh"],
            "auth": sub_record["auth"],
        },
    }
    try:
        webpush(
            subscription_info=subscription_info,
            data=json.dumps(payload),
            vapid_private_key=keys["private_key"],
            vapid_claims={"sub": config.VAPID_SUBJECT},
            timeout=10,
        )
        return True, None
    except WebPushException as exc:
        status = getattr(getattr(exc, "response", None), "status_code", None)
        if status in (404, 410):
            # Browser revoked or expired this subscription
            database.deactivate_push_subscription(sub_record["endpoint"])
        return False, f"Push service returned HTTP {status}." if status else str(exc)
    except Exception as exc:  # pragma: no cover - defensive guard for background job
        return False, str(exc)


def send_sample_notification(endpoint):
    """Send a real Web Push sample notification for testing."""
    sub = database.get_push_subscription(endpoint)
    if not sub or not sub.get("active"):
        return False, "No active rain alert subscription found for this browser."

    place = sub.get("place_name") or "your location"
    payload = {
        "title": f"Sample rain alert — {place}",
        "body": "Test notification: real alerts trigger only when rain chance is 60% or higher in the next 3 hours.",
        "url": f"/?lat={sub['latitude']}&lon={sub['longitude']}&name={place}",
        "tag": "giwp-sample-rain-alert",
    }
    return send_web_push(sub, payload)


def run_rain_alert_check():
    """Scheduled 30-minute check across all active push subscriptions."""
    subs = database.list_active_push_subscriptions()
    if not subs:
        return {"checked": 0, "sent": 0}

    sent = 0
    for sub in subs:
        try:
            weather = fetch_weather(sub["latitude"], sub["longitude"])
            alert = check_upcoming_rain(
                weather.get("hourly", []),
                sub.get("place_name") or "Your location",
                sub["latitude"],
                sub["longitude"],
            )
            if not alert:
                continue

            # Deduplicate: skip if this exact rain hour was already sent
            if sub.get("last_alert_key") == alert["alert_key"]:
                continue

            ok, _err = send_web_push(sub, alert)
            if ok:
                now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
                database.mark_push_alert_sent(sub["endpoint"], alert["alert_key"], now_iso)
                sent += 1
        except Exception as exc:
            logger.warning("Rain alert check failed for %s: %s", sub.get("place_name"), exc)

    return {"checked": len(subs), "sent": sent}


def start_scheduler():
    """Start background jobs once per process: 30-min rain alerts and daily accuracy tracker."""
    global _SCHEDULER
    if _SCHEDULER is not None and _SCHEDULER.running:
        return _SCHEDULER

    from services.tracker import run_accuracy_tracker_job
    from datetime import datetime, timedelta, timezone

    def _prune_rain_reports():
        cutoff = (datetime.now(timezone.utc) - timedelta(minutes=config.RAIN_REPORT_TTL_MINUTES)).isoformat(timespec="seconds")
        database.delete_expired_rain_reports(cutoff)

    scheduler = BackgroundScheduler(daemon=True)
    scheduler.add_job(
        run_rain_alert_check,
        trigger="interval",
        minutes=config.RAIN_ALERT_CHECK_MINUTES,
        id="giwp_rain_alert_check",
        replace_existing=True,
    )
    scheduler.add_job(
        run_accuracy_tracker_job,
        trigger="cron",
        hour=config.TRACKER_RUN_HOURS_UTC,
        minute=config.TRACKER_RUN_MINUTE_UTC,
        timezone="UTC",
        id="giwp_daily_accuracy_tracker",
        replace_existing=True,
        misfire_grace_time=3600,
    )
    scheduler.add_job(
        _prune_rain_reports,
        trigger="interval",
        minutes=15,
        id="giwp_prune_rain_reports",
        replace_existing=True,
    )
    scheduler.start()
    _SCHEDULER = scheduler
    return scheduler
