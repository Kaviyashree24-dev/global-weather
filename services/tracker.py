"""Daily prediction accuracy tracker: saves tomorrow's predictions once and verifies later.

Can also be run manually or from OS cron:
    .venv/bin/python -m services.tracker
"""

from datetime import date, timedelta
import logging

import requests

import config
import database
from services.predictor import predict_tomorrow

logger = logging.getLogger(__name__)


def _fetch_recorded_day(lat, lon, target_date_str):
    """Fetch finalized daily weather estimate for a past target date from Open-Meteo."""
    target_d = date.fromisoformat(target_date_str)
    today_d = date.today()
    days_ago = (today_d - target_d).days
    if days_ago < 1:
        return None

    # Open-Meteo Archive API lags roughly 5 days; use Forecast past_days for very recent days
    if days_ago >= 6:
        resp = requests.get(
            config.ARCHIVE_URL,
            params={
                "latitude": lat,
                "longitude": lon,
                "start_date": target_date_str,
                "end_date": target_date_str,
                "daily": "temperature_2m_max,temperature_2m_min,precipitation_sum",
                "timezone": "UTC",
            },
            timeout=config.REQUEST_TIMEOUT,
        )
        source = "Open-Meteo archive estimate"
    else:
        resp = requests.get(
            config.FORECAST_URL,
            params={
                "latitude": lat,
                "longitude": lon,
                "past_days": min(max(days_ago + 1, 2), 14),
                "forecast_days": 1,
                "daily": "temperature_2m_max,temperature_2m_min,precipitation_sum",
                "timezone": "UTC",
            },
            timeout=config.REQUEST_TIMEOUT,
        )
        source = "Open-Meteo recent estimate"

    resp.raise_for_status()
    daily = resp.json().get("daily", {})
    times = daily.get("time", [])
    if target_date_str not in times:
        return None

    idx = times.index(target_date_str)
    max_list = daily.get("temperature_2m_max", [])
    min_list = daily.get("temperature_2m_min", [])
    rain_list = daily.get("precipitation_sum", [])
    if idx >= len(max_list) or idx >= len(min_list) or idx >= len(rain_list):
        return None

    t_max = max_list[idx]
    t_min = min_list[idx]
    rain_mm = rain_list[idx]
    if t_max is None or t_min is None or rain_mm is None:
        return None

    return {
        "temp_max": round(float(t_max), 1),
        "temp_min": round(float(t_min), 1),
        "rain_mm": round(float(rain_mm), 1),
        "source": source,
    }


def save_daily_predictions():
    """Save tomorrow's RF and Open-Meteo predictions for each unique saved place (never overwrites)."""
    places = database.list_unique_saved_places()
    if not places:
        return {"places_tracked": 0, "saved": 0, "skipped_existing": 0, "errors": 0}

    made_date = date.today().isoformat()
    saved = 0
    skipped = 0
    errors = 0

    for place in places:
        try:
            pred = predict_tomorrow(place["latitude"], place["longitude"])
            rf = pred["model_prediction"]
            om = pred["open_meteo_forecast"]
            inserted = database.insert_prediction_log(
                {
                    "place_name": place["name"],
                    "latitude": place["latitude"],
                    "longitude": place["longitude"],
                    "made_date": made_date,
                    "target_date": pred["target_date"],
                    "rf_temp_max": rf.get("temp_max"),
                    "rf_temp_min": rf.get("temp_min"),
                    "rf_rain_yes": 1 if rf.get("rain_yes") else 0,
                    "rf_rain_prob": rf.get("rain_probability_pct"),
                    "om_temp_max": om.get("temp_max"),
                    "om_temp_min": om.get("temp_min"),
                    "om_rain_mm": om.get("rain_mm"),
                    "om_rain_yes": (1 if om.get("rain_yes") else 0) if om.get("rain_yes") is not None else None,
                    "om_rain_prob": om.get("rain_probability_pct"),
                    "rain_threshold_mm": pred.get("rain_threshold_mm", 1.0),
                }
            )
            if inserted:
                saved += 1
            else:
                skipped += 1
        except Exception as exc:
            errors += 1
            logger.warning("Could not log prediction for %s: %s", place.get("name"), exc)

    return {
        "places_tracked": len(places),
        "saved": saved,
        "skipped_existing": skipped,
        "errors": errors,
    }


def verify_past_predictions():
    """Compare stored past predictions whose target_date has ended against Open-Meteo estimates."""
    today_iso = date.today().isoformat()
    pending = database.list_unverified_prediction_logs(today_iso)
    if not pending:
        return {"verified": 0, "pending_checked": 0, "errors": 0}

    verified = 0
    errors = 0
    for row in pending:
        try:
            actual = _fetch_recorded_day(row["latitude"], row["longitude"], row["target_date"])
            if not actual:
                continue
            rain_yes = 1 if actual["rain_mm"] >= float(row["rain_threshold_mm"]) else 0
            updated = database.mark_prediction_verified(
                row["id"],
                actual["temp_max"],
                actual["temp_min"],
                actual["rain_mm"],
                rain_yes,
                actual["source"],
            )
            if updated:
                verified += 1
        except Exception as exc:
            errors += 1
            logger.warning(
                "Could not verify prediction %s (%s): %s",
                row.get("place_name"),
                row.get("target_date"),
                exc,
            )

    return {"verified": verified, "pending_checked": len(pending), "errors": errors}


def run_accuracy_tracker_job():
    """Scheduled server job: lock in tomorrow's predictions and verify finished past days."""
    save_res = save_daily_predictions()
    verify_res = verify_past_predictions()
    return {
        "places_tracked": save_res["places_tracked"],
        "saved": save_res["saved"],
        "skipped_existing": save_res["skipped_existing"],
        "verified": verify_res["verified"],
        "pending_checked": verify_res["pending_checked"],
        "errors": save_res["errors"] + verify_res["errors"],
    }


def _compute_window_stats(rows, min_results):
    count = len(rows)
    if count < min_results:
        return {
            "has_enough_data": False,
            "count": count,
            "min_results": min_results,
            "rf_max_mae": None,
            "rf_min_mae": None,
            "rf_rain_accuracy": None,
            "om_max_mae": None,
            "om_min_mae": None,
            "om_rain_accuracy": None,
        }

    rf_max_errs = [
        abs(r["rf_temp_max"] - r["actual_temp_max"])
        for r in rows
        if r["rf_temp_max"] is not None and r["actual_temp_max"] is not None
    ]
    rf_min_errs = [
        abs(r["rf_temp_min"] - r["actual_temp_min"])
        for r in rows
        if r["rf_temp_min"] is not None and r["actual_temp_min"] is not None
    ]
    rf_rain_hits = [
        1 if int(r["rf_rain_yes"]) == int(r["actual_rain_yes"]) else 0
        for r in rows
        if r["rf_rain_yes"] is not None and r["actual_rain_yes"] is not None
    ]
    om_max_errs = [
        abs(r["om_temp_max"] - r["actual_temp_max"])
        for r in rows
        if r["om_temp_max"] is not None and r["actual_temp_max"] is not None
    ]
    om_min_errs = [
        abs(r["om_temp_min"] - r["actual_temp_min"])
        for r in rows
        if r["om_temp_min"] is not None and r["actual_temp_min"] is not None
    ]
    om_rain_hits = [
        1 if int(r["om_rain_yes"]) == int(r["actual_rain_yes"]) else 0
        for r in rows
        if r["om_rain_yes"] is not None and r["actual_rain_yes"] is not None
    ]

    def avg(vals, digits=2):
        return round(sum(vals) / len(vals), digits) if vals else None

    return {
        "has_enough_data": True,
        "count": count,
        "min_results": min_results,
        "rf_max_mae": avg(rf_max_errs, 2),
        "rf_min_mae": avg(rf_min_errs, 2),
        "rf_rain_accuracy": round((sum(rf_rain_hits) / len(rf_rain_hits)) * 100, 1) if rf_rain_hits else None,
        "om_max_mae": avg(om_max_errs, 2),
        "om_min_mae": avg(om_min_errs, 2),
        "om_rain_accuracy": round((sum(om_rain_hits) / len(om_rain_hits)) * 100, 1) if om_rain_hits else None,
    }


def get_tracker_summary(lat=None, lon=None):
    """Build 7-day and 30-day accuracy summaries plus chart series and recent saved logs."""
    min_results = config.TRACKER_MIN_RESULTS
    places = database.list_unique_saved_places()
    all_rows = database.list_prediction_logs(limit=120, lat=lat, lon=lon)

    verified_rows = [r for r in all_rows if r["actual_temp_max"] is not None]
    pending_rows = [r for r in all_rows if r["actual_temp_max"] is None]

    today_d = date.today()
    cutoff_7 = (today_d - timedelta(days=7)).isoformat()
    cutoff_30 = (today_d - timedelta(days=30)).isoformat()

    rows_7 = [r for r in verified_rows if r["target_date"] >= cutoff_7]
    rows_30 = [r for r in verified_rows if r["target_date"] >= cutoff_30]

    # Chronological series (oldest -> newest) for Chart.js once enough results exist
    chart_rows = sorted(rows_30, key=lambda r: (r["target_date"], r["place_name"]))
    daily_series = [
        {
            "date": r["target_date"],
            "place_name": r["place_name"],
            "rf_max_err": round(abs(r["rf_temp_max"] - r["actual_temp_max"]), 2)
            if r["rf_temp_max"] is not None
            else None,
            "om_max_err": round(abs(r["om_temp_max"] - r["actual_temp_max"]), 2)
            if r["om_temp_max"] is not None
            else None,
            "rf_rain_ok": int(r["rf_rain_yes"]) == int(r["actual_rain_yes"])
            if r["rf_rain_yes"] is not None and r["actual_rain_yes"] is not None
            else None,
            "om_rain_ok": int(r["om_rain_yes"]) == int(r["actual_rain_yes"])
            if r["om_rain_yes"] is not None and r["actual_rain_yes"] is not None
            else None,
        }
        for r in chart_rows
    ]

    return {
        "tracked_places_count": len(places),
        "verified_count": len(verified_rows),
        "pending_count": len(pending_rows),
        "min_results": min_results,
        "last_7_days": _compute_window_stats(rows_7, min_results),
        "last_30_days": _compute_window_stats(rows_30, min_results),
        "daily_series": daily_series,
        "recent_logs": all_rows[:15],
        "disclaimer": (
            "Recorded values are Open-Meteo estimates, not readings from a local weather station."
        ),
    }


if __name__ == "__main__":
    database.init_db()
    summary = run_accuracy_tracker_job()
    print("Accuracy tracker run complete:", summary)
