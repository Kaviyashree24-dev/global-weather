"""Standalone script to download Open-Meteo history and train Random Forest models.

Run from weather_app/:
    .venv/bin/python train_model.py

Re-download the local historical CSV:
    .venv/bin/python train_model.py --refresh
"""

import argparse
from datetime import date, timedelta
import json
import os
import time

import joblib
import numpy as np
import pandas as pd
import requests
from sklearn.ensemble import RandomForestClassifier, RandomForestRegressor
from sklearn.inspection import permutation_importance
from sklearn.metrics import accuracy_score, mean_absolute_error, precision_score, recall_score

import config

DATA_DIR = os.path.join(config.BASE_DIR, "data")
CITY_CACHE_DIR = os.path.join(DATA_DIR, "city_cache")
MODELS_DIR = os.path.join(config.BASE_DIR, "models")
HISTORY_CSV = os.path.join(DATA_DIR, "training_history.csv")

# Rain label threshold (mm/day): >= 1.0 mm counts as a rainy day
RAIN_THRESHOLD_MM = 1.0

# 6 full years (5 years for training + newest year for testing)
START_DATE = date(2021, 1, 1)

# Diverse cities across climate zones, latitudes, elevations, and hemispheres
TRAINING_LOCATIONS = [
    {"name": "Bengaluru", "country": "India", "climate": "Tropical plateau", "lat": 12.9716, "lon": 77.5946},
    {"name": "Mumbai", "country": "India", "climate": "Tropical monsoon", "lat": 19.0760, "lon": 72.8777},
    {"name": "New Delhi", "country": "India", "climate": "Subtropical semi-arid", "lat": 28.6139, "lon": 77.2090},
    {"name": "Singapore", "country": "Singapore", "climate": "Equatorial rainforest", "lat": 1.3521, "lon": 103.8198},
    {"name": "Tokyo", "country": "Japan", "climate": "Humid subtropical", "lat": 35.6762, "lon": 139.6503},
    {"name": "Beijing", "country": "China", "climate": "Continental monsoon", "lat": 39.9042, "lon": 116.4074},
    {"name": "Dubai", "country": "UAE", "climate": "Hot desert", "lat": 25.2048, "lon": 55.2708},
    {"name": "Nairobi", "country": "Kenya", "climate": "Subtropical highland", "lat": -1.2921, "lon": 36.8219},
    {"name": "London", "country": "UK", "climate": "Oceanic temperate", "lat": 51.5072, "lon": -0.1276},
    {"name": "Berlin", "country": "Germany", "climate": "Humid continental", "lat": 52.5200, "lon": 13.4050},
    {"name": "Oslo", "country": "Norway", "climate": "Cold temperate", "lat": 59.9139, "lon": 10.7522},
    {"name": "Reykjavik", "country": "Iceland", "climate": "Subpolar oceanic", "lat": 64.1466, "lon": -21.9426},
    {"name": "New York", "country": "USA", "climate": "Humid subtropical", "lat": 40.7128, "lon": -74.0060},
    {"name": "Phoenix", "country": "USA", "climate": "Hot desert", "lat": 33.4484, "lon": -112.0740},
    {"name": "Denver", "country": "USA", "climate": "High-altitude semi-arid", "lat": 39.7392, "lon": -104.9903},
    {"name": "Sydney", "country": "Australia", "climate": "Southern temperate coastal", "lat": -33.8688, "lon": 151.2093},
]

# Held completely out of training to evaluate performance on new locations
HOLDOUT_LOCATIONS = [
    {"name": "Mysuru", "country": "India", "climate": "Tropical plateau", "lat": 12.2979, "lon": 76.6393},
    {"name": "Madrid", "country": "Spain", "climate": "Mediterranean", "lat": 40.4168, "lon": -3.7038},
    {"name": "Chicago", "country": "USA", "climate": "Humid continental", "lat": 41.8781, "lon": -87.6298},
    {"name": "Cape Town", "country": "South Africa", "climate": "Southern Mediterranean", "lat": -33.9249, "lon": 18.4241},
]

FEATURE_COLUMNS = [
    "latitude",
    "longitude",
    "elevation",
    "month",
    "day_of_year",
    "temp_max_lag0",
    "temp_min_lag0",
    "humidity_lag0",
    "pressure_lag0",
    "wind_lag0",
    "rain_lag0",
    "temp_max_lag1",
    "temp_min_lag1",
    "humidity_lag1",
    "pressure_lag1",
    "wind_lag1",
    "rain_lag1",
    "temp_max_lag2",
    "temp_min_lag2",
    "humidity_lag2",
    "pressure_lag2",
    "wind_lag2",
    "rain_lag2",
]


def _city_slug(name):
    return "".join(ch.lower() if ch.isalnum() else "_" for ch in name).strip("_")


def _download_city(city, split_role, end_date):
    """Fetch daily archive records for a single location with 429 rate-limit backoff."""
    params = {
        "latitude": city["lat"],
        "longitude": city["lon"],
        "start_date": START_DATE.isoformat(),
        "end_date": end_date.isoformat(),
        "daily": (
            "temperature_2m_max,temperature_2m_min,precipitation_sum,"
            "wind_speed_10m_max,relative_humidity_2m_mean,pressure_msl_mean"
        ),
        "timezone": "UTC",
    }
    waits = [15, 30, 50, 65]
    for attempt in range(len(waits) + 1):
        try:
            resp = requests.get(config.ARCHIVE_URL, params=params, timeout=30)
            if resp.status_code == 429:
                if attempt == len(waits):
                    resp.raise_for_status()
                retry_after = resp.headers.get("Retry-After")
                delay = int(retry_after) if (retry_after and retry_after.isdigit()) else waits[attempt]
                print(f"    Rate limited (429) on {city['name']}; waiting {delay}s before retry...")
                time.sleep(delay)
                continue
            resp.raise_for_status()
            payload = resp.json()
            daily = payload.get("daily", {})
            return pd.DataFrame(
                {
                    "city": city["name"],
                    "country": city["country"],
                    "climate": city["climate"],
                    "split_role": split_role,
                    "latitude": round(float(payload.get("latitude", city["lat"])), 4),
                    "longitude": round(float(payload.get("longitude", city["lon"])), 4),
                    "elevation": float(payload.get("elevation", 0.0)),
                    "date": daily.get("time", []),
                    "temp_max": daily.get("temperature_2m_max", []),
                    "temp_min": daily.get("temperature_2m_min", []),
                    "humidity": daily.get("relative_humidity_2m_mean", []),
                    "pressure": daily.get("pressure_msl_mean", []),
                    "wind": daily.get("wind_speed_10m_max", []),
                    "rain": daily.get("precipitation_sum", []),
                }
            )
        except requests.RequestException as exc:
            if attempt == len(waits):
                raise RuntimeError(f"Failed to download {city['name']}: {exc}") from exc
            time.sleep(waits[attempt])


def load_or_download_history(refresh=False):
    """Load saved historical CSV if present, otherwise download with per-city cache."""
    os.makedirs(CITY_CACHE_DIR, exist_ok=True)
    if os.path.exists(HISTORY_CSV) and not refresh:
        print(f"Using saved dataset: {HISTORY_CSV}")
        return pd.read_csv(HISTORY_CSV)

    # Account for Open-Meteo archive lag (~5 days)
    end_date = date.today() - timedelta(days=5)
    print(f"Downloading Open-Meteo daily history ({START_DATE} to {end_date})...")

    frames = []
    all_cities = [(c, "train_city") for c in TRAINING_LOCATIONS] + [
        (c, "holdout_city") for c in HOLDOUT_LOCATIONS
    ]
    for idx, (city, role) in enumerate(all_cities, start=1):
        cache_path = os.path.join(CITY_CACHE_DIR, f"{_city_slug(city['name'])}.csv")
        if os.path.exists(cache_path) and not refresh:
            print(f"  [{idx}/{len(all_cities)}] {city['name']} (cached)")
            frames.append(pd.read_csv(cache_path))
            continue

        print(f"  [{idx}/{len(all_cities)}] {city['name']}, {city['country']} ({role})")
        city_df = _download_city(city, role, end_date)
        city_df.to_csv(cache_path, index=False)
        frames.append(city_df)
        time.sleep(1.8)

    combined = pd.concat(frames, ignore_index=True)
    combined.to_csv(HISTORY_CSV, index=False)
    print(f"Saved {len(combined):,} daily rows to {HISTORY_CSV}")
    return combined


def build_supervised_table(df):
    """Build 3-day lag features to predict tomorrow's max temp, min temp, and rain."""
    df = df.copy()
    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values(["city", "date"]).reset_index(drop=True)

    rows = []
    for _city, group in df.groupby("city", sort=False):
        g = group.reset_index(drop=True)

        # Target date is tomorrow (row index shifted by -1)
        target_date = g["date"].shift(-1)
        g["target_date"] = target_date
        g["target_year"] = target_date.dt.year
        g["month"] = target_date.dt.month
        g["day_of_year"] = target_date.dt.day_of_year

        # Targets: tomorrow's max/min temp and rain yes/no
        g["target_temp_max"] = g["temp_max"].shift(-1)
        g["target_temp_min"] = g["temp_min"].shift(-1)
        g["target_rain_mm"] = g["rain"].shift(-1)
        g["target_rain"] = (g["target_rain_mm"] >= RAIN_THRESHOLD_MM).astype(int)

        # Last 3 days: lag0 = today, lag1 = yesterday, lag2 = 2 days ago
        for lag in (0, 1, 2):
            for col in ("temp_max", "temp_min", "humidity", "pressure", "wind", "rain"):
                g[f"{col}_lag{lag}"] = g[col].shift(lag)

        # Keep only consecutive daily records (no gap across missing dates)
        is_consecutive = (
            (g["date"] - g["date"].shift(1) == pd.Timedelta(days=1))
            & (g["date"] - g["date"].shift(2) == pd.Timedelta(days=2))
            & (g["target_date"] - g["date"] == pd.Timedelta(days=1))
        )
        g = g[is_consecutive].copy()
        rows.append(g)

    supervised = pd.concat(rows, ignore_index=True)
    needed_cols = FEATURE_COLUMNS + [
        "target_temp_max",
        "target_temp_min",
        "target_rain_mm",
        "target_rain",
        "target_year",
    ]
    before = len(supervised)
    supervised = supervised.dropna(subset=needed_cols).reset_index(drop=True)
    dropped = before - len(supervised)
    if dropped:
        print(f"Dropped {dropped:,} rows with missing sensor values.")
    return supervised


def evaluate_predictions(y_max, pred_max, y_min, pred_min, y_rain, pred_rain):
    """Compute honest MAE for temperatures and accuracy/precision/recall for rain."""
    return {
        "rows": int(len(y_max)),
        "rain_rate": round(float(np.mean(y_rain)), 4),
        "temp_max_mae": round(float(mean_absolute_error(y_max, pred_max)), 2),
        "temp_min_mae": round(float(mean_absolute_error(y_min, pred_min)), 2),
        "rain_accuracy": round(float(accuracy_score(y_rain, pred_rain)), 4),
        "rain_precision": round(float(precision_score(y_rain, pred_rain, zero_division=0)), 4),
        "rain_recall": round(float(recall_score(y_rain, pred_rain, zero_division=0)), 4),
    }


def evaluate_split(label, split_df, max_model, min_model, rain_model):
    """Compare Random Forest predictions against persistence baseline on a split."""
    X = split_df[FEATURE_COLUMNS]
    y_max = split_df["target_temp_max"].values
    y_min = split_df["target_temp_min"].values
    y_rain = split_df["target_rain"].values

    rf_metrics = evaluate_predictions(
        y_max,
        max_model.predict(X),
        y_min,
        min_model.predict(X),
        y_rain,
        rain_model.predict(X),
    )

    # Simple baseline: tomorrow will be the same as today (lag0)
    base_rain = (split_df["rain_lag0"].values >= RAIN_THRESHOLD_MM).astype(int)
    baseline_metrics = evaluate_predictions(
        y_max,
        split_df["temp_max_lag0"].values,
        y_min,
        split_df["temp_min_lag0"].values,
        y_rain,
        base_rain,
    )

    print(f"\n=== {label} ({rf_metrics['rows']:,} days, rainy rate {rf_metrics['rain_rate']*100:.1f}%) ===")
    print(
        f"  Random Forest -> Max MAE: {rf_metrics['temp_max_mae']}°C | "
        f"Min MAE: {rf_metrics['temp_min_mae']}°C | "
        f"Rain Acc: {rf_metrics['rain_accuracy']*100:.1f}%, "
        f"Prec: {rf_metrics['rain_precision']*100:.1f}%, "
        f"Rec: {rf_metrics['rain_recall']*100:.1f}%"
    )
    print(
        f"  Same-as-today -> Max MAE: {baseline_metrics['temp_max_mae']}°C | "
        f"Min MAE: {baseline_metrics['temp_min_mae']}°C | "
        f"Rain Acc: {baseline_metrics['rain_accuracy']*100:.1f}%, "
        f"Prec: {baseline_metrics['rain_precision']*100:.1f}%, "
        f"Rec: {baseline_metrics['rain_recall']*100:.1f}%"
    )

    return {"random_forest": rf_metrics, "baseline": baseline_metrics}


FEATURE_LABELS = {
    "latitude": "Latitude",
    "longitude": "Longitude",
    "elevation": "Elevation",
    "month": "Month",
    "day_of_year": "Day of the year",
    "temp_max_lag0": "Today's high temperature",
    "temp_min_lag0": "Today's low temperature",
    "humidity_lag0": "Today's humidity",
    "pressure_lag0": "Today's air pressure",
    "wind_lag0": "Today's wind speed",
    "rain_lag0": "Today's rain",
    "temp_max_lag1": "Yesterday's high temperature",
    "temp_min_lag1": "Yesterday's low temperature",
    "humidity_lag1": "Yesterday's humidity",
    "pressure_lag1": "Yesterday's air pressure",
    "wind_lag1": "Yesterday's wind speed",
    "rain_lag1": "Yesterday's rain",
    "temp_max_lag2": "High temperature (2 days ago)",
    "temp_min_lag2": "Low temperature (2 days ago)",
    "humidity_lag2": "Humidity (2 days ago)",
    "pressure_lag2": "Air pressure (2 days ago)",
    "wind_lag2": "Wind speed (2 days ago)",
    "rain_lag2": "Rain (2 days ago)",
}


def _top_permutation_items(model, X, y, scoring, unit, scale=1.0, n_repeats=5):
    """Return the top 5 inputs ranked by permutation importance on test data."""
    result = permutation_importance(
        model,
        X,
        y,
        scoring=scoring,
        n_repeats=n_repeats,
        random_state=42,
        n_jobs=-1,
    )
    ranked = sorted(
        zip(FEATURE_COLUMNS, result.importances_mean, result.importances_std),
        key=lambda item: item[1],
        reverse=True,
    )[:5]
    return [
        {
            "feature": col,
            "label": FEATURE_LABELS.get(col, col),
            "importance": round(float(mean_val) * scale, 3),
            "std": round(float(std_val) * scale, 3),
            "unit": unit,
        }
        for col, mean_val, std_val in ranked
    ]


def compute_feature_importance(test_df, max_model, min_model, rain_model, test_year, n_repeats=5):
    """Compute overall permutation importance for all three models on the newest test year."""
    X_test = test_df[FEATURE_COLUMNS]
    return {
        "method": "permutation_importance",
        "split": f"{test_year} test data (seen and held-out cities)",
        "rows": int(len(test_df)),
        "n_repeats": n_repeats,
        "max_temp": _top_permutation_items(
            max_model, X_test, test_df["target_temp_max"].values,
            scoring="neg_mean_absolute_error", unit="°C", scale=1.0, n_repeats=n_repeats,
        ),
        "min_temp": _top_permutation_items(
            min_model, X_test, test_df["target_temp_min"].values,
            scoring="neg_mean_absolute_error", unit="°C", scale=1.0, n_repeats=n_repeats,
        ),
        "rain": _top_permutation_items(
            rain_model, X_test, test_df["target_rain"].values,
            scoring="accuracy", unit="pct", scale=100.0, n_repeats=n_repeats,
        ),
    }


def main():
    parser = argparse.ArgumentParser(description="Train Random Forest weather models.")
    parser.add_argument("--refresh", action="store_true", help="Re-download historical CSV from Open-Meteo.")
    args = parser.parse_args()

    raw_df = load_or_download_history(refresh=args.refresh)
    data = build_supervised_table(raw_df)

    test_year = int(data["target_year"].max())
    train_years = sorted(int(y) for y in data["target_year"].unique() if y < test_year)

    train_df = data[(data["split_role"] == "train_city") & (data["target_year"] < test_year)].copy()
    test_seen_df = data[(data["split_role"] == "train_city") & (data["target_year"] == test_year)].copy()
    test_new_df = data[(data["split_role"] == "holdout_city") & (data["target_year"] == test_year)].copy()
    test_all_df = data[data["target_year"] == test_year].copy()

    print(
        f"\nTraining on {len(train_df):,} rows "
        f"({len(TRAINING_LOCATIONS)} cities, years {train_years[0]}-{train_years[-1]})..."
    )

    X_train = train_df[FEATURE_COLUMNS]

    max_model = RandomForestRegressor(
        n_estimators=100,
        max_depth=18,
        min_samples_leaf=3,
        random_state=42,
        n_jobs=-1,
    )
    min_model = RandomForestRegressor(
        n_estimators=100,
        max_depth=18,
        min_samples_leaf=3,
        random_state=42,
        n_jobs=-1,
    )
    rain_model = RandomForestClassifier(
        n_estimators=100,
        max_depth=16,
        min_samples_leaf=3,
        random_state=42,
        n_jobs=-1,
    )

    max_model.fit(X_train, train_df["target_temp_max"].values)
    min_model.fit(X_train, train_df["target_temp_min"].values)
    rain_model.fit(X_train, train_df["target_rain"].values)

    seen_eval = evaluate_split(
        f"Newest year ({test_year}), cities seen in training",
        test_seen_df,
        max_model,
        min_model,
        rain_model,
    )
    new_eval = evaluate_split(
        f"New locations ({test_year}), cities held out of training",
        test_new_df,
        max_model,
        min_model,
        rain_model,
    )

    print(f"\nComputing permutation importance on {len(test_all_df):,} test rows...")
    importance = compute_feature_importance(
        test_all_df, max_model, min_model, rain_model, test_year
    )

    os.makedirs(MODELS_DIR, exist_ok=True)
    joblib.dump(max_model, os.path.join(MODELS_DIR, "temp_max_model.joblib"), compress=3)
    joblib.dump(min_model, os.path.join(MODELS_DIR, "temp_min_model.joblib"), compress=3)
    joblib.dump(rain_model, os.path.join(MODELS_DIR, "rain_model.joblib"), compress=3)

    metrics = {
        "trained_at": date.today().isoformat(),
        "data_start": str(raw_df["date"].min()),
        "data_end": str(raw_df["date"].max()),
        "train_years": f"{train_years[0]}-{train_years[-1]}",
        "test_year": test_year,
        "rain_threshold_mm": RAIN_THRESHOLD_MM,
        "feature_columns": FEATURE_COLUMNS,
        "train_rows": int(len(train_df)),
        "train_cities": [f"{c['name']}, {c['country']}" for c in TRAINING_LOCATIONS],
        "holdout_cities": [f"{c['name']}, {c['country']}" for c in HOLDOUT_LOCATIONS],
        "test_seen_cities": seen_eval,
        "test_new_locations": new_eval,
        "feature_importance": importance,
    }

    metrics_path = os.path.join(MODELS_DIR, "metrics.json")
    with open(metrics_path, "w", encoding="utf-8") as fh:
        json.dump(metrics, fh, indent=2)

    print(f"\nSaved models and metrics to {MODELS_DIR}")


if __name__ == "__main__":
    main()
