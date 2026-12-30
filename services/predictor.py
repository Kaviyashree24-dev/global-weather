"""Load saved Random Forest models and generate tomorrow's weather prediction."""

from datetime import datetime
import json
import os

import joblib
import pandas as pd
import requests

import config
from services.cache import get_cached, set_cached

MODELS_DIR = os.path.join(config.BASE_DIR, "models")
MAX_MODEL_PATH = os.path.join(MODELS_DIR, "temp_max_model.joblib")
MIN_MODEL_PATH = os.path.join(MODELS_DIR, "temp_min_model.joblib")
RAIN_MODEL_PATH = os.path.join(MODELS_DIR, "rain_model.joblib")
METRICS_PATH = os.path.join(MODELS_DIR, "metrics.json")

_CACHE = {
    "loaded": False,
    "mtime": None,
    "max_model": None,
    "min_model": None,
    "rain_model": None,
    "metrics": None,
}


def models_available():
    """Return True if all trained model files and metrics exist on disk."""
    return all(
        os.path.exists(p)
        for p in (MAX_MODEL_PATH, MIN_MODEL_PATH, RAIN_MODEL_PATH, METRICS_PATH)
    )


def _load_bundle():
    """Load saved models and metrics into memory, reloading only if files changed."""
    if not models_available():
        raise FileNotFoundError(
            "Saved model files were not found. Run 'python train_model.py' first."
        )

    latest_mtime = max(
        os.path.getmtime(p)
        for p in (MAX_MODEL_PATH, MIN_MODEL_PATH, RAIN_MODEL_PATH, METRICS_PATH)
    )
    if _CACHE["loaded"] and _CACHE["mtime"] == latest_mtime:
        return _CACHE

    _CACHE["max_model"] = joblib.load(MAX_MODEL_PATH)
    _CACHE["min_model"] = joblib.load(MIN_MODEL_PATH)
    _CACHE["rain_model"] = joblib.load(RAIN_MODEL_PATH)
    with open(METRICS_PATH, "r", encoding="utf-8") as fh:
        _CACHE["metrics"] = json.load(fh)
    _CACHE["mtime"] = latest_mtime
    _CACHE["loaded"] = True
    return _CACHE


def _get_val(daily, key, idx):
    values = daily.get(key, [])
    if idx < 0 or idx >= len(values):
        return None
    return values[idx]


def predict_tomorrow(lat, lon):
    """Fetch the last 3 days + tomorrow's Open-Meteo forecast and run the saved models."""
    cache_key = ("predict", round(lat, 2), round(lon, 2))
    cached = get_cached(cache_key)
    if cached is not None:
        return cached

    bundle = _load_bundle()
    metrics = bundle["metrics"]
    rain_threshold = metrics.get("rain_threshold_mm", 1.0)
    feature_columns = metrics["feature_columns"]

    resp = requests.get(
        config.FORECAST_URL,
        params={
            "latitude": lat,
            "longitude": lon,
            "past_days": 3,
            "forecast_days": 2,
            "daily": (
                "temperature_2m_max,temperature_2m_min,precipitation_sum,"
                "precipitation_probability_max,wind_speed_10m_max,"
                "relative_humidity_2m_mean,pressure_msl_mean"
            ),
            "timezone": "auto",
        },
        timeout=config.REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    payload = resp.json()
    daily = payload.get("daily", {})
    times = daily.get("time", [])

    # Need at least 3 input days (lag2, lag1, lag0) plus tomorrow
    if len(times) < 4:
        raise ValueError("Not enough daily forecast records returned for this location.")

    tomorrow_idx = len(times) - 1
    lag_indices = [len(times) - 2, len(times) - 3, len(times) - 4]  # lag0, lag1, lag2

    tomorrow_date = datetime.strptime(times[tomorrow_idx], "%Y-%m-%d").date()
    row = {
        "latitude": round(float(payload.get("latitude", lat)), 4),
        "longitude": round(float(payload.get("longitude", lon)), 4),
        "elevation": float(payload.get("elevation", 0.0)),
        "month": tomorrow_date.month,
        "day_of_year": tomorrow_date.timetuple().tm_yday,
    }

    last_3_days = []
    for lag, idx in enumerate(lag_indices):
        vals = {
            "temp_max": _get_val(daily, "temperature_2m_max", idx),
            "temp_min": _get_val(daily, "temperature_2m_min", idx),
            "humidity": _get_val(daily, "relative_humidity_2m_mean", idx),
            "pressure": _get_val(daily, "pressure_msl_mean", idx),
            "wind": _get_val(daily, "wind_speed_10m_max", idx),
            "rain": _get_val(daily, "precipitation_sum", idx),
        }
        if any(v is None for v in vals.values()):
            raise ValueError(
                "Some recent temperature, humidity, pressure, wind, or rain readings are missing for this location."
            )
        for key, value in vals.items():
            row[f"{key}_lag{lag}"] = float(value)

        last_3_days.append(
            {
                "date": times[idx],
                "label": "Today" if lag == 0 else ("Yesterday" if lag == 1 else "2 days ago"),
                "temp_max": round(float(vals["temp_max"]), 1),
                "temp_min": round(float(vals["temp_min"]), 1),
                "humidity": round(float(vals["humidity"])),
                "pressure": round(float(vals["pressure"]), 1),
                "wind": round(float(vals["wind"]), 1),
                "rain": round(float(vals["rain"]), 1),
            }
        )

    X_row = pd.DataFrame([[row[col] for col in feature_columns]], columns=feature_columns)

    pred_max = round(float(bundle["max_model"].predict(X_row)[0]), 1)
    pred_min = round(float(bundle["min_model"].predict(X_row)[0]), 1)
    # Guard against minor independent-tree inversion (min > max)
    if pred_min > pred_max:
        pred_min, pred_max = pred_max, pred_min

    rain_pred = int(bundle["rain_model"].predict(X_row)[0])
    rain_proba = bundle["rain_model"].predict_proba(X_row)[0]
    rain_classes = list(bundle["rain_model"].classes_)
    rain_prob_pct = (
        round(float(rain_proba[rain_classes.index(1)]) * 100)
        if 1 in rain_classes
        else 0
    )

    om_max = _get_val(daily, "temperature_2m_max", tomorrow_idx)
    om_min = _get_val(daily, "temperature_2m_min", tomorrow_idx)
    om_rain_mm = _get_val(daily, "precipitation_sum", tomorrow_idx)
    om_rain_prob = _get_val(daily, "precipitation_probability_max", tomorrow_idx)

    today_row = last_3_days[0]

    result = {
        "location": {
            "latitude": row["latitude"],
            "longitude": row["longitude"],
            "elevation": round(row["elevation"]),
            "timezone": payload.get("timezone", ""),
        },
        "target_date": times[tomorrow_idx],
        "rain_threshold_mm": rain_threshold,
        "model_prediction": {
            "temp_max": pred_max,
            "temp_min": pred_min,
            "rain_yes": bool(rain_pred == 1),
            "rain_probability_pct": rain_prob_pct,
        },
        "open_meteo_forecast": {
            "temp_max": round(float(om_max), 1) if om_max is not None else None,
            "temp_min": round(float(om_min), 1) if om_min is not None else None,
            "rain_mm": round(float(om_rain_mm), 1) if om_rain_mm is not None else None,
            "rain_yes": (float(om_rain_mm) >= rain_threshold) if om_rain_mm is not None else None,
            "rain_probability_pct": round(float(om_rain_prob)) if om_rain_prob is not None else None,
        },
        "baseline_same_as_today": {
            "temp_max": today_row["temp_max"],
            "temp_min": today_row["temp_min"],
            "rain_yes": today_row["rain"] >= rain_threshold,
            "rain_mm": today_row["rain"],
        },
        "differences": {
            "temp_max_diff": round(pred_max - float(om_max), 1) if om_max is not None else None,
            "temp_min_diff": round(pred_min - float(om_min), 1) if om_min is not None else None,
        },
        "last_3_days": last_3_days,
        "metrics": metrics,
    }
    set_cached(cache_key, result, 300)
    return result
