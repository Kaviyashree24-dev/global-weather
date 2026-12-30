"""Application configuration and Open-Meteo API endpoints."""

import os
import secrets

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
IS_VERCEL = bool(os.environ.get("VERCEL"))
DEFAULT_DB_PATH = "/tmp/weather.db" if IS_VERCEL else os.path.join(BASE_DIR, "data", "weather.db")
DB_PATH = os.environ.get("DB_PATH") or DEFAULT_DB_PATH

# Read secret key from the environment; fall back to a random key for local runs
SECRET_KEY = os.environ.get("SECRET_KEY") or secrets.token_hex(32)
APP_TITLE = "Global Intelligence and Weather Prediction"

# Open-Meteo public endpoints (no API key required)
GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
AIR_QUALITY_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"

REQUEST_TIMEOUT = 15

# Default city shown on first visit before the user picks a place
DEFAULT_LOCATION = {
    "name": "Bengaluru",
    "region": "Karnataka",
    "country": "India",
    "latitude": 12.9716,
    "longitude": 77.5946,
}

# App warning thresholds (not official government alerts).
# Edit these values to adjust when warnings are shown on Alerts and Home.
ALERT_THRESHOLDS = {
    "heavy_rain_mm": 64.5,   # daily rainfall total (mm)
    "heat_temp_c": 40.0,     # daily maximum temperature (°C)
    "strong_wind_kmh": 40.0, # daily maximum wind speed (km/h)
}

# Rain push notification settings (3-hour check every 30 minutes)
DEFAULT_VAPID_PATH = "/tmp/vapid_keys.json" if IS_VERCEL else os.path.join(BASE_DIR, "data", "vapid_keys.json")
VAPID_KEYS_PATH = os.environ.get("VAPID_KEYS_PATH") or DEFAULT_VAPID_PATH
VAPID_SUBJECT = os.environ.get("VAPID_SUBJECT", "mailto:alerts@example.com")
RAIN_ALERT_PROB_THRESHOLD = 60   # % rain chance
RAIN_ALERT_LOOKAHEAD_HOURS = 3   # check next 3 hourly forecast rows
RAIN_ALERT_CHECK_MINUTES = 30    # server check interval

# Open-Meteo global weather models compared on Insights (verified against live docs)
COMPARISON_MODELS = [
    {"id": "ecmwf_ifs", "label": "ECMWF IFS"},
    {"id": "gfs_seamless", "label": "NOAA GFS"},
    {"id": "icon_seamless", "label": "DWD ICON"},
]

# Simple rules for "Best time to go out" (evaluated on consecutive 2-hour slots)
ACTIVITY_RULES = {
    "travel": {
        "max_rain_chance": 35,   # %
        "max_rain_mm": 0.5,      # mm per hour
        "max_wind_kmh": 30,      # km/h
        "min_temp_c": 5,         # °C
        "max_temp_c": 38,        # °C
        "max_humidity": 90,      # %
        "start_hour": 6,         # 06:00 to 21:00
        "end_hour": 21,
        "prefer_temp_c": 24,
    },
    "walking": {
        "max_rain_chance": 25,
        "max_rain_mm": 0.2,
        "max_wind_kmh": 22,
        "min_temp_c": 12,
        "max_temp_c": 32,
        "max_humidity": 78,
        "start_hour": 5,         # 05:00 to 21:00
        "end_hour": 21,
        "prefer_temp_c": 21,
    },
    "drying_clothes": {
        "max_rain_chance": 15,
        "max_rain_mm": 0.0,
        "max_wind_kmh": 28,
        "min_temp_c": 18,
        "max_temp_c": 42,
        "max_humidity": 65,
        "start_hour": 8,         # daylight hours 08:00 to 17:00
        "end_hour": 17,
        "prefer_temp_c": 30,
    },
}

SUPPORTED_LANGUAGES = ("en", "ta")
DEFAULT_LANGUAGE = "en"

# Daily prediction accuracy tracker settings (runs via APScheduler in UTC)
TRACKER_MIN_RESULTS = 7
TRACKER_RUN_HOURS_UTC = "6,18"
TRACKER_RUN_MINUTE_UTC = 15

# Community rain reports on World Map (deleted after 1 hour; never used for model or alerts)
RAIN_REPORT_TTL_MINUTES = 60
RAIN_REPORT_COOLDOWN_MINUTES = 15

# Sign-in brute-force protection (failed attempts tracked in SQLite)
LOGIN_MAX_ATTEMPTS = 5
LOGIN_IP_MAX_ATTEMPTS = 10
LOGIN_LOCKOUT_MINUTES = 15

# Nila weather assistant (Gemini free tier; per signed-in user UTC day cap)
NILA_DAILY_LIMIT = 20

# Map forecast rain grid (batched single Open-Meteo call, heavily cached for free-tier limits)
RAIN_GRID_ROWS = 4
RAIN_GRID_COLS = 4
RAIN_GRID_CACHE_SECONDS = 1200   # 20 minutes per quantized viewport
RAIN_GRID_MAX_FETCHES_PER_MIN = 8
