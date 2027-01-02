"""Helpers for querying Open-Meteo Geocoding, Forecast, and Air Quality APIs."""

from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
import math
import os
import threading
import time
import requests

import config
from services.cache import get_cached, set_cached

# Short cache lifetimes (seconds) so switching pages is fast while data stays fresh
CACHE_TTL_GEOCODE = 600
CACHE_TTL_WEATHER = 600
CACHE_TTL_HISTORY = 1800
CACHE_TTL_REVERSE = 86400  # 24 hours per rounded (~1 km) coordinate

# OpenStreetMap Nominatim reverse geocoding (strict 1 req/sec policy + custom User-Agent)
NOMINATIM_REVERSE_URL = "https://nominatim.openstreetmap.org/reverse"
NOMINATIM_USER_AGENT = os.environ.get(
    "NOMINATIM_USER_AGENT",
    "GlobalIntelligenceWeatherPrediction/1.0 (https://open-meteo.com; weather web app)",
)
_REVERSE_LOCK = threading.Lock()
_LAST_REVERSE_AT = 0.0


# WMO weather code descriptions paired with line-icon keys used in common.js
WEATHER_CODES = {
    0: ("Clear sky", "sun"),
    1: ("Mostly clear", "sun"),
    2: ("Partly cloudy", "cloud-sun"),
    3: ("Overcast", "cloud"),
    45: ("Fog", "fog"),
    48: ("Freezing fog", "fog"),
    51: ("Light drizzle", "drizzle"),
    53: ("Drizzle", "drizzle"),
    55: ("Heavy drizzle", "drizzle"),
    56: ("Freezing drizzle", "drizzle"),
    57: ("Heavy freezing drizzle", "drizzle"),
    61: ("Light rain", "rain"),
    63: ("Rain", "rain"),
    65: ("Heavy rain", "rain"),
    66: ("Freezing rain", "rain"),
    67: ("Heavy freezing rain", "rain"),
    71: ("Light snow", "snow"),
    73: ("Snow", "snow"),
    75: ("Heavy snow", "snow"),
    77: ("Snow grains", "snow"),
    80: ("Light showers", "rain"),
    81: ("Rain showers", "rain"),
    82: ("Heavy showers", "rain"),
    85: ("Light snow showers", "snow"),
    86: ("Heavy snow showers", "snow"),
    95: ("Thunderstorm", "storm"),
    96: ("Thunderstorm with hail", "storm"),
    99: ("Severe thunderstorm", "storm"),
}


def describe_code(code, is_day=1):
    """Return a plain label and matching icon name for a WMO code."""
    label, icon = WEATHER_CODES.get(code, ("Unknown", "cloud"))
    if is_day == 0:
        if icon == "sun":
            icon = "moon"
        elif icon == "cloud-sun":
            icon = "cloud-moon"
    return label, icon


def aqi_category(us_aqi):
    """Convert numeric US AQI into a plain category."""
    if us_aqi is None:
        return "Unavailable"
    if us_aqi <= 50:
        return "Good"
    if us_aqi <= 100:
        return "Moderate"
    if us_aqi <= 150:
        return "Sensitive groups"
    if us_aqi <= 200:
        return "Unhealthy"
    if us_aqi <= 300:
        return "Very unhealthy"
    return "Hazardous"


def search_places(query, count=8):
    """Search cities and towns using Open-Meteo Geocoding API."""
    query = (query or "").strip()
    if len(query) < 2:
        return []

    cache_key = ("geocode", query.lower(), count)
    cached = get_cached(cache_key)
    if cached is not None:
        return cached

    resp = requests.get(
        config.GEOCODING_URL,
        params={
            "name": query,
            "count": count,
            "language": "en",
            "format": "json",
        },
        timeout=config.REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    payload = resp.json()

    results = []
    for item in payload.get("results", []):
        results.append(
            {
                "name": item.get("name", ""),
                "region": item.get("admin1", ""),
                "country": item.get("country", ""),
                "latitude": round(float(item["latitude"]), 4),
                "longitude": round(float(item["longitude"]), 4),
                "timezone": item.get("timezone", ""),
                "population": item.get("population"),
            }
        )
    set_cached(cache_key, results, CACHE_TTL_GEOCODE)
    return results


def reverse_geocode(lat, lon):
    """Look up a town/village name via OpenStreetMap Nominatim following its usage policy.

    Uses a custom User-Agent, enforces max 1 req/sec globally, caches 24h per ~1 km cell,
    and returns None on failure so callers fall back cleanly to formatted coordinates.
    """
    global _LAST_REVERSE_AT
    r_lat = round(float(lat), 2)
    r_lon = round(float(lon), 2)
    cache_key = ("reverse_geocode", r_lat, r_lon)
    cached = get_cached(cache_key)
    if cached is not None:
        return cached

    with _REVERSE_LOCK:
        # Re-check cache after acquiring lock
        cached = get_cached(cache_key)
        if cached is not None:
            return cached

        elapsed = time.monotonic() - _LAST_REVERSE_AT
        if elapsed < 1.1:
            time.sleep(1.1 - elapsed)
        _LAST_REVERSE_AT = time.monotonic()

        try:
            resp = requests.get(
                NOMINATIM_REVERSE_URL,
                params={
                    "lat": r_lat,
                    "lon": r_lon,
                    "format": "jsonv2",
                    "zoom": 14,
                    "accept-language": "en",
                },
                headers={"User-Agent": NOMINATIM_USER_AGENT},
                timeout=10,
            )
            if not resp.ok:
                return None
            payload = resp.json()
            addr = payload.get("address") or {}
            name = (
                addr.get("village")
                or addr.get("town")
                or addr.get("city")
                or addr.get("municipality")
                or addr.get("suburb")
                or addr.get("hamlet")
                or addr.get("county")
                or payload.get("name")
                or ""
            ).strip()
            if not name:
                return None
            result = {
                "name": name,
                "region": (addr.get("state") or addr.get("region") or "").strip(),
                "country": (addr.get("country") or "").strip(),
            }
            set_cached(cache_key, result, CACHE_TTL_REVERSE)
            return result
        except (requests.RequestException, ValueError, KeyError):
            return None


def fetch_air_quality(lat, lon):
    """Fetch current air quality with 1 retry and separate cache (never caches None)."""
    cache_key = ("aqi", round(lat, 2), round(lon, 2))
    cached = get_cached(cache_key)
    if cached is not None:
        return cached

    for attempt in range(2):
        try:
            resp = requests.get(
                config.AIR_QUALITY_URL,
                params={
                    "latitude": lat,
                    "longitude": lon,
                    "current": "us_aqi,pm2_5,pm10",
                    "timezone": "auto",
                },
                timeout=config.REQUEST_TIMEOUT,
            )
            resp.raise_for_status()
            current = resp.json().get("current", {})
            us_aqi = current.get("us_aqi")
            if us_aqi is None:
                return None
            result = {
                "us_aqi": round(us_aqi),
                "pm2_5": round(current["pm2_5"], 1) if current.get("pm2_5") is not None else None,
                "pm10": round(current["pm10"], 1) if current.get("pm10") is not None else None,
                "category": aqi_category(us_aqi),
            }
            set_cached(cache_key, result, CACHE_TTL_WEATHER)
            return result
        except (requests.RequestException, ValueError, KeyError):
            if attempt == 0:
                time.sleep(0.4)
                continue
            return None


def _humidity_label(value):
    if value is None:
        return ""
    if value < 35:
        return "dry"
    if value <= 65:
        return "comfortable"
    return "humid"


def _slice_next_hours(hourly, current_time_str, count=48):
    """Return the next N hourly rows starting at or after the current local hour."""
    times = hourly.get("time", [])
    start_idx = 0
    if current_time_str:
        # Open-Meteo current time may have minutes (e.g. 14:15); match hour prefix
        current_hour = current_time_str[:13]
        for idx, t in enumerate(times):
            if t[:13] >= current_hour:
                start_idx = idx
                break

    rows = []
    for idx in range(start_idx, min(start_idx + count, len(times))):
        t = times[idx]
        dt = datetime.strptime(t[:10], "%Y-%m-%d")
        code = hourly.get("weather_code", [None])[idx]
        is_day = hourly.get("is_day", [1])[idx]
        label, icon = describe_code(code, is_day)
        humidity = _round_or_none(hourly.get("relative_humidity_2m", [None])[idx])
        rows.append(
            {
                "time": t,
                "label": t[11:16],
                "day_label": dt.strftime("%a %d %b"),
                "temp": _round_or_none(hourly.get("temperature_2m", [None])[idx]),
                "rain_chance": _round_or_none(hourly.get("precipitation_probability", [None])[idx]),
                "rain_mm": _round_or_none(hourly.get("precipitation", [None])[idx], 1),
                "wind": _round_or_none(hourly.get("wind_speed_10m", [None])[idx]),
                "humidity": humidity,
                "humidity_label": _humidity_label(humidity),
                "uv_index": _round_or_none(hourly.get("uv_index", [None])[idx], 1),
                "pressure": _round_or_none(hourly.get("pressure_msl", [None])[idx], 0),
                "weather_code": code,
                "is_day": is_day,
                "condition": label,
                "icon": icon,
            }
        )
    return rows


def _format_daily(daily):
    """Normalize 7-day daily forecast arrays into a list of dicts."""
    times = daily.get("time", [])
    rows = []
    for idx, date_str in enumerate(times):
        dt = datetime.strptime(date_str, "%Y-%m-%d")
        day_name = "Today" if idx == 0 else dt.strftime("%a")
        short_date = dt.strftime("%d %b")
        code = daily.get("weather_code", [None])[idx]
        label, icon = describe_code(code, 1)
        sunrise = daily.get("sunrise", [""])[idx]
        sunset = daily.get("sunset", [""])[idx]
        rows.append(
            {
                "date": date_str,
                "day": day_name,
                "short_date": short_date,
                "temp_max": _round_or_none(daily.get("temperature_2m_max", [None])[idx]),
                "temp_min": _round_or_none(daily.get("temperature_2m_min", [None])[idx]),
                "rain_chance": _round_or_none(daily.get("precipitation_probability_max", [None])[idx]),
                "rain_mm": _round_or_none(daily.get("precipitation_sum", [None])[idx], 1),
                "wind_max": _round_or_none(daily.get("wind_speed_10m_max", [None])[idx]),
                "sunrise": sunrise[11:16] if len(sunrise) >= 16 else "",
                "sunset": sunset[11:16] if len(sunset) >= 16 else "",
                "condition": label,
                "icon": icon,
            }
        )
    return rows


def _round_or_none(value, digits=0):
    if value is None:
        return None
    if digits == 0:
        return round(value)
    return round(value, digits)


def fetch_weather(lat, lon):
    """Fetch current, next-24-hour, 7-day forecast, and air quality for coordinates."""
    cache_key = ("weather", round(lat, 2), round(lon, 2))
    cached = get_cached(cache_key)
    if cached is not None:
        return cached

    for attempt in range(2):
        try:
            resp = requests.get(
                config.FORECAST_URL,
                params={
                    "latitude": lat,
                    "longitude": lon,
                    "current": (
                        "temperature_2m,relative_humidity_2m,apparent_temperature,"
                        "uv_index,dew_point_2m,pressure_msl,"
                        "precipitation,weather_code,wind_speed_10m,wind_gusts_10m,is_day"
                    ),
                    "hourly": (
                        "temperature_2m,relative_humidity_2m,precipitation_probability,"
                        "precipitation,weather_code,wind_speed_10m,uv_index,pressure_msl,is_day"
                    ),
                    "daily": (
                        "weather_code,temperature_2m_max,temperature_2m_min,"
                        "precipitation_probability_max,precipitation_sum,"
                        "wind_speed_10m_max,sunrise,sunset"
                    ),
                    "forecast_days": 7,
                    "timezone": "auto",
                },
                timeout=config.REQUEST_TIMEOUT,
            )
            if resp.status_code >= 500 and attempt == 0:
                time.sleep(0.5)
                continue
            resp.raise_for_status()
            data = resp.json()
            break
        except (requests.ConnectionError, requests.Timeout):
            if attempt == 0:
                time.sleep(0.5)
                continue
            raise

    current_raw = data.get("current", {})
    current_label, current_icon = describe_code(
        current_raw.get("weather_code"), current_raw.get("is_day", 1)
    )

    hourly_48 = _slice_next_hours(data.get("hourly", {}), current_raw.get("time", ""), count=48)
    hourly_rows = hourly_48[:24]
    daily_rows = _format_daily(data.get("daily", {}))
    air_quality = fetch_air_quality(lat, lon)

    # Match "Rain chance in the next 3 hours" to the maximum probability in hourly_rows[:3]
    next_3_probs = [
        row["rain_chance"]
        for row in hourly_rows[:3]
        if row.get("rain_chance") is not None
    ]
    current_rain_chance = (
        max(next_3_probs)
        if next_3_probs
        else (daily_rows[0]["rain_chance"] if daily_rows else None)
    )

    humidity_val = _round_or_none(current_raw.get("relative_humidity_2m"))
    current = {
        "time": current_raw.get("time", ""),
        "temp": _round_or_none(current_raw.get("temperature_2m")),
        "feels_like": _round_or_none(current_raw.get("apparent_temperature")),
        "humidity": humidity_val,
        "humidity_label": _humidity_label(humidity_val),
        "uv_index": _round_or_none(current_raw.get("uv_index"), 1),
        "dew_point": _round_or_none(current_raw.get("dew_point_2m"), 1),
        "pressure": _round_or_none(current_raw.get("pressure_msl"), 1),
        "wind": _round_or_none(current_raw.get("wind_speed_10m")),
        "gusts": _round_or_none(current_raw.get("wind_gusts_10m")),
        "precipitation": _round_or_none(current_raw.get("precipitation"), 1),
        "rain_chance": current_rain_chance,
        "weather_code": current_raw.get("weather_code"),
        "condition": current_label,
        "icon": current_icon,
        "is_day": current_raw.get("is_day", 1),
    }

    result = {
        "latitude": round(float(data.get("latitude", lat)), 4),
        "longitude": round(float(data.get("longitude", lon)), 4),
        "timezone": data.get("timezone", ""),
        "timezone_abbreviation": data.get("timezone_abbreviation", ""),
        "current": current,
        "hourly": hourly_rows,
        "hourly_48": hourly_48,
        "daily": daily_rows,
        "air_quality": air_quality,
    }
    set_cached(cache_key, result, CACHE_TTL_WEATHER)
    return result


def _safe_replace_year(target_date, year):
    """Replace the year safely, shifting Feb 29 to Feb 28 on non-leap years."""
    try:
        return target_date.replace(year=year)
    except ValueError:
        return date(year, target_date.month, 28)


def _fetch_archive_daily(lat, lon, start_date, end_date):
    """Fetch daily temperature and rain totals from Open-Meteo Archive API."""
    resp = requests.get(
        config.ARCHIVE_URL,
        params={
            "latitude": lat,
            "longitude": lon,
            "start_date": start_date.isoformat(),
            "end_date": end_date.isoformat(),
            "daily": "temperature_2m_max,temperature_2m_min,precipitation_sum",
            "timezone": "auto",
        },
        timeout=config.REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    return resp.json().get("daily", {})


def fetch_daily_forecast(lat, lon):
    """Fetch only the 7-day daily forecast (used by Insights side-by-side compare)."""
    cache_key = ("daily", round(lat, 2), round(lon, 2))
    cached = get_cached(cache_key)
    if cached is not None:
        return cached

    resp = requests.get(
        config.FORECAST_URL,
        params={
            "latitude": lat,
            "longitude": lon,
            "daily": (
                "weather_code,temperature_2m_max,temperature_2m_min,"
                "precipitation_probability_max,precipitation_sum,"
                "wind_speed_10m_max,sunrise,sunset"
            ),
            "forecast_days": 7,
            "timezone": "auto",
        },
        timeout=config.REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    data = resp.json()
    result = {
        "latitude": round(float(data.get("latitude", lat)), 4),
        "longitude": round(float(data.get("longitude", lon)), 4),
        "daily": _format_daily(data.get("daily", {})),
    }
    set_cached(cache_key, result, CACHE_TTL_WEATHER)
    return result


def fetch_past_weather(lat, lon, days=30):
    """Fetch the most recent complete daily archive window (accounting for 5-day lag)."""
    end_date = date.today() - timedelta(days=5)
    start_date = end_date - timedelta(days=days - 1)
    cache_key = ("past_weather", round(lat, 2), round(lon, 2), start_date.isoformat(), end_date.isoformat())
    cached = get_cached(cache_key)
    if cached is not None:
        return cached

    daily = _fetch_archive_daily(lat, lon, start_date, end_date)

    rows = []
    times = daily.get("time", [])
    for idx, date_str in enumerate(times):
        dt = datetime.strptime(date_str, "%Y-%m-%d")
        rows.append(
            {
                "date": date_str,
                "label": dt.strftime("%d %b"),
                "temp_max": _round_or_none(daily.get("temperature_2m_max", [None])[idx], 1),
                "temp_min": _round_or_none(daily.get("temperature_2m_min", [None])[idx], 1),
                "rain_mm": _round_or_none(daily.get("precipitation_sum", [None])[idx], 1),
            }
        )
    result = {
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "days": rows,
    }
    set_cached(cache_key, result, CACHE_TTL_HISTORY)
    return result


def _avg_clean(values):
    nums = [v for v in values if v is not None]
    return round(sum(nums) / len(nums), 1) if nums else None


def _sum_clean(values):
    nums = [v for v in values if v is not None]
    return round(sum(nums), 1) if nums else None


def fetch_same_week_history(lat, lon, start_date_str=None, years_back=5):
    """Compare this week's 7 calendar dates against the same dates in the last N years."""
    if start_date_str:
        base_start = datetime.strptime(start_date_str, "%Y-%m-%d").date()
    else:
        base_start = date.today()

    cache_key = ("same_week", round(lat, 2), round(lon, 2), base_start.isoformat(), years_back)
    cached = get_cached(cache_key)
    if cached is not None:
        return cached

    def load_year(year):
        yr_start = _safe_replace_year(base_start, year)
        yr_end = yr_start + timedelta(days=6)
        # Skip dates that have not happened yet in the archive
        archive_cap = date.today() - timedelta(days=5)
        if yr_end > archive_cap:
            return None
        daily = _fetch_archive_daily(lat, lon, yr_start, yr_end)
        return {
            "label": str(year),
            "year": year,
            "start_date": yr_start.isoformat(),
            "end_date": yr_end.isoformat(),
            "avg_high": _avg_clean(daily.get("temperature_2m_max", [])),
            "avg_low": _avg_clean(daily.get("temperature_2m_min", [])),
            "total_rain_mm": _sum_clean(daily.get("precipitation_sum", [])),
            "is_forecast": False,
        }

    years = list(range(base_start.year - years_back, base_start.year))
    with ThreadPoolExecutor(max_workers=5) as pool:
        results = list(pool.map(load_year, years))

    output = [item for item in results if item is not None]
    set_cached(cache_key, output, CACHE_TTL_HISTORY)
    return output


def fetch_model_comparison(lat, lon):
    """Compare 7-day forecasts from ECMWF IFS, NOAA GFS, and DWD ICON via Open-Meteo."""
    model_ids = [m["id"] for m in config.COMPARISON_MODELS]
    cache_key = ("models", round(lat, 2), round(lon, 2), ",".join(model_ids))
    cached = get_cached(cache_key)
    if cached is not None:
        return cached

    resp = requests.get(
        config.FORECAST_URL,
        params={
            "latitude": lat,
            "longitude": lon,
            "daily": "temperature_2m_max,temperature_2m_min,precipitation_sum",
            "models": ",".join(model_ids),
            "forecast_days": 7,
            "timezone": "auto",
        },
        timeout=config.REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    daily = resp.json().get("daily", {})
    times = daily.get("time", [])

    labels = []
    for idx, date_str in enumerate(times):
        dt = datetime.strptime(date_str, "%Y-%m-%d")
        labels.append("Today" if idx == 0 else dt.strftime("%a"))

    models = []
    for meta in config.COMPARISON_MODELS:
        mid = meta["id"]
        highs = daily.get(f"temperature_2m_max_{mid}", [])
        lows = daily.get(f"temperature_2m_min_{mid}", [])
        rains = daily.get(f"precipitation_sum_{mid}", [])
        models.append(
            {
                "id": mid,
                "label": meta["label"],
                "temp_max": [_round_or_none(v, 1) for v in highs],
                "temp_min": [_round_or_none(v, 1) for v in lows],
                "rain_mm": [_round_or_none(v, 1) for v in rains],
                "avg_high": _avg_clean(highs),
                "total_rain_mm": _sum_clean(rains),
            }
        )

    result = {
        "dates": times,
        "labels": labels,
        "models": models,
    }
    set_cached(cache_key, result, 900)
    return result


# Fixed offset ring (~45 km & ~80 km) for showing nearby towns in ONE single Open-Meteo HTTP call
_NEARBY_OFFSETS = [
    ("N", 0.52, 0.0),
    ("NE", 0.42, 0.45),
    ("E", 0.0, 0.58),
    ("SE", -0.42, 0.45),
    ("S", -0.52, 0.0),
    ("W", 0.0, -0.58),
]


def fetch_nearby_weather(lat, lon):
    """Fetch current temp & weather icon for 6 nearby points in one batched Open-Meteo call."""
    r_lat = round(float(lat), 1)
    r_lon = round(float(lon), 1)
    cache_key = ("nearby", r_lat, r_lon)
    cached = get_cached(cache_key)
    if cached is not None:
        return cached

    points = []
    for direction, dlat, dlon in _NEARBY_OFFSETS:
        plat = max(-85.0, min(85.0, round(float(lat) + dlat, 3)))
        plon = round(float(lon) + dlon, 3)
        if plon > 180:
            plon -= 360
        if plon < -180:
            plon += 360
        points.append((direction, plat, plon))

    lats = ",".join(str(p[1]) for p in points)
    lons = ",".join(str(p[2]) for p in points)
    resp = requests.get(
        config.FORECAST_URL,
        params={
            "latitude": lats,
            "longitude": lons,
            "current": "temperature_2m,weather_code,is_day",
            "timezone": "auto",
        },
        timeout=config.REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    raw = resp.json()
    items = raw if isinstance(raw, list) else [raw]

    results = []
    for (direction, plat, plon), entry in zip(points, items):
        cur = entry.get("current", {})
        label, icon = describe_code(cur.get("weather_code"), cur.get("is_day", 1))
        results.append({
            "direction": direction,
            "latitude": plat,
            "longitude": plon,
            "temp": _round_or_none(cur.get("temperature_2m")),
            "icon": icon,
            "condition": label,
        })

    set_cached(cache_key, results, CACHE_TTL_WEATHER)
    return results


# ---------- Map forecast rain grid (batched, snapped, cached, rate-limited) ----------

_RAIN_GRID_LOCK = threading.Lock()
_RAIN_GRID_FETCH_TIMES = deque()


class RainGridRateLimitError(Exception):
    """Raised when local safety rate limit pauses uncached rain grid requests."""


def _pick_snap_step(span_deg):
    """Choose a coarse rounding step so small pans reuse the same cached grid."""
    if span_deg <= 2.5:
        return 0.25
    if span_deg <= 6.0:
        return 0.5
    if span_deg <= 14.0:
        return 1.0
    if span_deg <= 32.0:
        return 2.0
    return 5.0


def _snap_bounds(south, west, north, east):
    """Clamp and quantize viewport bounds outward to maximize cache hits."""
    south = max(-80.0, min(79.0, float(south)))
    north = max(-79.0, min(80.0, float(north)))
    if north <= south:
        north = min(80.0, south + 0.5)

    west = float(west)
    east = float(east)
    lon_span = east - west
    lat_span = north - south
    # Collapse wide/world-zoom views into one shared cache entry to stay well under free-tier limits
    if lon_span <= 0 or lon_span >= 120.0 or lat_span >= 70.0:
        return -55.0, -170.0, 70.0, 170.0

    while west < -180.0:
        west += 360.0
        east += 360.0
    while east > 180.0 and west > -180.0:
        west -= 360.0
        east -= 360.0
    west = max(-180.0, west)
    east = min(180.0, east)
    if east <= west:
        east = min(180.0, west + 0.5)

    step = _pick_snap_step(max(lat_span, east - west))
    s_snap = max(-80.0, round(math.floor(south / step) * step, 2))
    n_snap = min(80.0, round(math.ceil(north / step) * step, 2))
    w_snap = max(-180.0, round(math.floor(west / step) * step, 2))
    e_snap = min(180.0, round(math.ceil(east / step) * step, 2))
    if n_snap <= s_snap:
        n_snap = min(80.0, round(s_snap + step, 2))
    if e_snap <= w_snap:
        e_snap = min(180.0, round(w_snap + step, 2))
    return s_snap, w_snap, n_snap, e_snap


def _reserve_rain_grid_slot():
    """Enforce a soft cap on uncached Open-Meteo grid fetches per minute."""
    max_per_min = int(getattr(config, "RAIN_GRID_MAX_FETCHES_PER_MIN", 8))
    now = time.monotonic()
    with _RAIN_GRID_LOCK:
        while _RAIN_GRID_FETCH_TIMES and now - _RAIN_GRID_FETCH_TIMES[0] > 60.0:
            _RAIN_GRID_FETCH_TIMES.popleft()
        if len(_RAIN_GRID_FETCH_TIMES) >= max_per_min:
            raise RainGridRateLimitError(
                "Rain layer paused briefly to stay within free API limits. Please wait a moment and try again."
            )
        _RAIN_GRID_FETCH_TIMES.append(now)


def fetch_rain_grid(south, west, north, east, rows=None, cols=None):
    """Fetch 48h hourly precipitation (mm/h) on a small grid in one batched Open-Meteo call.

    Bounds are quantized so nearby pans share a 20-minute cache entry. Timestamps are UTC
    aligned to the current hour so index 0..47 maps directly to the Map 48h time slider.
    """
    rows = max(2, min(4, int(rows or getattr(config, "RAIN_GRID_ROWS", 4))))
    cols = max(2, min(4, int(cols or getattr(config, "RAIN_GRID_COLS", 4))))
    ttl = int(getattr(config, "RAIN_GRID_CACHE_SECONDS", 1200))

    s_snap, w_snap, n_snap, e_snap = _snap_bounds(south, west, north, east)
    cache_key = ("rain_grid", s_snap, w_snap, n_snap, e_snap, rows, cols)
    cached = get_cached(cache_key)
    if cached is not None:
        return {**cached, "cached": True}

    _reserve_rain_grid_slot()

    cell_lat = (n_snap - s_snap) / rows
    cell_lon = (e_snap - w_snap) / cols
    coords = []
    for r in range(rows):
        plat = round(s_snap + (r + 0.5) * cell_lat, 3)
        for c in range(cols):
            plon = round(w_snap + (c + 0.5) * cell_lon, 3)
            coords.append((plat, plon))

    lats = ",".join(str(p[0]) for p in coords)
    lons = ",".join(str(p[1]) for p in coords)

    resp = requests.get(
        config.FORECAST_URL,
        params={
            "latitude": lats,
            "longitude": lons,
            "hourly": "precipitation",
            "forecast_days": 3,
            "timezone": "GMT",
        },
        timeout=config.REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    raw = resp.json()
    items = raw if isinstance(raw, list) else [raw]

    now_utc_hour = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H")
    ref_times = (items[0].get("hourly") or {}).get("time", []) if items else []
    start_idx = 0
    for idx, t_str in enumerate(ref_times):
        if t_str[:13] >= now_utc_hour:
            start_idx = idx
            break
    sliced_times = ref_times[start_idx : start_idx + 48]

    points = []
    for (plat, plon), entry in zip(coords, items):
        precip_all = (entry.get("hourly") or {}).get("precipitation", [])
        precip_slice = [
            round(float(v), 2) if v is not None else 0.0
            for v in precip_all[start_idx : start_idx + len(sliced_times)]
        ]
        points.append({
            "lat": plat,
            "lon": plon,
            "precip": precip_slice,
        })

    result = {
        "rows": rows,
        "cols": cols,
        "cell_lat": round(cell_lat, 4),
        "cell_lon": round(cell_lon, 4),
        "bounds": {
            "south": s_snap,
            "west": w_snap,
            "north": n_snap,
            "east": e_snap,
        },
        "times": sliced_times,
        "points": points,
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "cache_seconds": ttl,
    }
    set_cached(cache_key, result, ttl)
    return {**result, "cached": False}


# ---------- Current precipitation check (fixed cities + nearby towns for Nila) ----------

def _haversine_km(lat1, lon1, lat2, lon2):
    """Great-circle distance in km between two latitude/longitude points."""
    r = 6371.0
    p1 = math.radians(float(lat1))
    p2 = math.radians(float(lat2))
    dp = math.radians(float(lat2) - float(lat1))
    dl = math.radians(float(lon2) - float(lon1))
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.asin(min(1.0, math.sqrt(a))))


_FRIENDLY_TZ_ABBR = {
    "Asia/Kolkata": "IST",
    "Asia/Calcutta": "IST",
    "Asia/Singapore": "SGT",
    "Asia/Tokyo": "JST",
    "Asia/Bangkok": "ICT",
    "Asia/Jakarta": "WIB",
    "Asia/Dubai": "GST",
    "Asia/Kuala_Lumpur": "MYT",
    "Africa/Johannesburg": "SAST",
    "America/Sao_Paulo": "BRT",
}


def _friendly_tz_label(dt_aware, tz_abbr="", tz_name=""):
    """Return friendly abbreviation like 'IST', 'SGT', 'GMT', 'EST', 'EDT'."""
    tz_key = str(tz_name or "").strip()
    if tz_key in _FRIENDLY_TZ_ABBR:
        return _FRIENDLY_TZ_ABBR[tz_key]
    if dt_aware is not None:
        native = (dt_aware.tzname() or "").strip()
        if native and not native.startswith(("+", "-")):
            return native
    abbr = str(tz_abbr or "").strip()
    if abbr == "GMT+5:30":
        return "IST"
    if abbr == "GMT+8" and "Singapore" in tz_key:
        return "SGT"
    return abbr


def _format_local_check_time(time_str, tz_abbr="", tz_name=""):
    """Format Open-Meteo ISO local timestamp like '2027-01-02T11:15' -> '11:15 AM IST'."""
    t_str = str(time_str or "").strip()
    if len(t_str) >= 16:
        try:
            naive = datetime.strptime(t_str[:16], "%Y-%m-%dT%H:%M")
            dt_aware = None
            if tz_name:
                try:
                    from zoneinfo import ZoneInfo
                    dt_aware = naive.replace(tzinfo=ZoneInfo(tz_name))
                except Exception:
                    dt_aware = None
            hour12 = naive.hour % 12 or 12
            ampm = "AM" if naive.hour < 12 else "PM"
            tz_label = _friendly_tz_label(dt_aware, tz_abbr=tz_abbr, tz_name=tz_name)
            time_12 = f"{hour12}:{naive.minute:02d} {ampm}"
            return f"{time_12} {tz_label}".strip()
        except ValueError:
            pass
    hhmm = t_str[11:16] if len(t_str) >= 16 else ""
    tz = str(tz_abbr or "").strip()
    if hhmm and tz:
        return f"{hhmm} {tz}"
    return hhmm or tz


def format_now_in_tz(tz_name="Asia/Kolkata"):
    """Format current wall time in the given IANA timezone, e.g. '11:22 AM IST'."""
    try:
        from zoneinfo import ZoneInfo
        dt_now = datetime.now(ZoneInfo(tz_name))
        hour12 = dt_now.hour % 12 or 12
        ampm = "AM" if dt_now.hour < 12 else "PM"
        tz_label = _friendly_tz_label(dt_now, tz_name=tz_name)
        return f"{hour12}:{dt_now.minute:02d} {ampm} {tz_label}".strip()
    except Exception:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def fetch_global_rain_check():
    """Fetch current precipitation for config.RAIN_CHECK_CITIES in ONE cached Open-Meteo request."""
    ttl = int(getattr(config, "RAIN_CHECK_CACHE_SECONDS", 600))
    cache_key = ("rain_check_cities",)
    cached = get_cached(cache_key)
    if cached is not None:
        return {**cached, "cached": True}

    city_list = list(getattr(config, "RAIN_CHECK_CITIES", []))
    if not city_list:
        return {
            "scope": "cities",
            "source": "Open-Meteo",
            "checked_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "checked_at_ist": format_now_in_tz("Asia/Kolkata"),
            "total_checked": 0,
            "india_checked": 0,
            "world_checked": 0,
            "cities": [],
            "raining": [],
            "cached": False,
        }

    lats = ",".join(str(c["latitude"]) for c in city_list)
    lons = ",".join(str(c["longitude"]) for c in city_list)
    resp = requests.get(
        config.FORECAST_URL,
        params={
            "latitude": lats,
            "longitude": lons,
            "current": "precipitation,weather_code,temperature_2m,is_day",
            "timezone": "auto",
        },
        timeout=config.REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    raw = resp.json()
    items = raw if isinstance(raw, list) else [raw]

    cities = []
    for meta, entry in zip(city_list, items):
        cur = entry.get("current") or {}
        precip_raw = cur.get("precipitation")
        precip_mm = round(float(precip_raw), 2) if precip_raw is not None else None
        wcode = cur.get("weather_code")
        label, icon = describe_code(wcode, cur.get("is_day", 1))
        local_time = cur.get("time") or ""
        tz_name = entry.get("timezone") or ""
        tz_abbr = entry.get("timezone_abbreviation") or ""
        cities.append({
            "name": meta["name"],
            "ta_name": meta.get("ta_name") or meta["name"],
            "region": meta.get("region", ""),
            "country": meta.get("country", ""),
            "is_india": meta.get("country") == "India",
            "latitude": meta["latitude"],
            "longitude": meta["longitude"],
            "precipitation_mm": precip_mm,
            "is_raining": bool(precip_mm is not None and precip_mm > 0),
            "weather_code": wcode,
            "condition": label,
            "icon": icon,
            "temp_c": _round_or_none(cur.get("temperature_2m"), 1),
            "local_time": local_time,
            "timezone": tz_name,
            "timezone_abbreviation": tz_abbr,
            "local_check_time": _format_local_check_time(local_time, tz_abbr, tz_name),
        })

    raining = sorted(
        [c for c in cities if c["is_raining"]],
        key=lambda x: (-(x["precipitation_mm"] or 0.0), x["name"]),
    )
    india_checked = sum(1 for c in cities if c["is_india"])
    result = {
        "scope": "cities",
        "source": "Open-Meteo",
        "checked_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "checked_at_ist": format_now_in_tz("Asia/Kolkata"),
        "total_checked": len(cities),
        "india_checked": india_checked,
        "world_checked": len(cities) - india_checked,
        "cities": cities,
        "raining": raining,
    }
    set_cached(cache_key, result, ttl)
    return {**result, "cached": False}


def fetch_tamil_nadu_rain_check():
    """Fetch current precipitation for all 38 Tamil Nadu district HQs in ONE cached Open-Meteo request."""
    ttl = int(getattr(config, "RAIN_CHECK_CACHE_SECONDS", 600))
    cache_key = ("rain_check_tn",)
    cached = get_cached(cache_key)
    if cached is not None:
        return {**cached, "cached": True}

    hq_list = list(getattr(config, "TAMIL_NADU_DISTRICT_HQS", []))
    lats = ",".join(str(c["latitude"]) for c in hq_list)
    lons = ",".join(str(c["longitude"]) for c in hq_list)
    resp = requests.get(
        config.FORECAST_URL,
        params={
            "latitude": lats,
            "longitude": lons,
            "current": "precipitation,weather_code,temperature_2m,is_day",
            "timezone": "Asia/Kolkata",
        },
        timeout=config.REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    raw = resp.json()
    items = raw if isinstance(raw, list) else [raw]

    places = []
    for meta, entry in zip(hq_list, items):
        cur = entry.get("current") or {}
        precip_raw = cur.get("precipitation")
        precip_mm = round(float(precip_raw), 2) if precip_raw is not None else None
        wcode = cur.get("weather_code")
        label, icon = describe_code(wcode, cur.get("is_day", 1))
        local_time = cur.get("time") or ""
        tz_name = entry.get("timezone") or "Asia/Kolkata"
        tz_abbr = entry.get("timezone_abbreviation") or "GMT+5:30"
        places.append({
            "name": meta["name"],
            "district": meta.get("district", meta["name"]),
            "ta_name": meta.get("ta_name") or meta["name"],
            "region": "Tamil Nadu",
            "country": "India",
            "is_india": True,
            "latitude": meta["latitude"],
            "longitude": meta["longitude"],
            "precipitation_mm": precip_mm,
            "is_raining": bool(precip_mm is not None and precip_mm > 0),
            "weather_code": wcode,
            "condition": label,
            "icon": icon,
            "temp_c": _round_or_none(cur.get("temperature_2m"), 1),
            "local_time": local_time,
            "timezone": tz_name,
            "timezone_abbreviation": tz_abbr,
            "local_check_time": _format_local_check_time(local_time, tz_abbr, tz_name),
        })

    raining = sorted(
        [c for c in places if c["is_raining"]],
        key=lambda x: (-(x["precipitation_mm"] or 0.0), x["name"]),
    )
    result = {
        "scope": "tamil_nadu",
        "source": "Open-Meteo",
        "checked_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "checked_at_ist": format_now_in_tz("Asia/Kolkata"),
        "total_checked": len(places),
        "cities": places,
        "raining": raining,
    }
    set_cached(cache_key, result, ttl)
    return {**result, "cached": False}


def fetch_nearby_rain_check(lat, lon):
    """Check current precipitation for 6 nearby points around (lat, lon) in ONE batched Open-Meteo call.

    Uses cached/rate-limited Nominatim reverse geocoding only for up to the top 3 raining points
    (zero geocoding calls when none are raining) so nearby town names stay fast and policy-compliant.
    """
    ttl = int(getattr(config, "RAIN_CHECK_CACHE_SECONDS", 600))
    r_lat = round(float(lat), 1)
    r_lon = round(float(lon), 1)
    cache_key = ("rain_check_nearby", r_lat, r_lon)
    cached = get_cached(cache_key)
    if cached is not None:
        return {**cached, "cached": True}

    points = []
    for direction, dlat, dlon in _NEARBY_OFFSETS:
        plat = max(-85.0, min(85.0, round(float(lat) + dlat, 3)))
        plon = round(float(lon) + dlon, 3)
        if plon > 180:
            plon -= 360
        if plon < -180:
            plon += 360
        dist_km = _haversine_km(lat, lon, plat, plon)
        points.append((direction, plat, plon, dist_km))

    lats = ",".join(str(p[1]) for p in points)
    lons = ",".join(str(p[2]) for p in points)
    resp = requests.get(
        config.FORECAST_URL,
        params={
            "latitude": lats,
            "longitude": lons,
            "current": "precipitation,weather_code,temperature_2m,is_day",
            "timezone": "auto",
        },
        timeout=config.REQUEST_TIMEOUT,
    )
    resp.raise_for_status()
    raw = resp.json()
    items = raw if isinstance(raw, list) else [raw]

    places = []
    for (direction, plat, plon, dist_km), entry in zip(points, items):
        cur = entry.get("current") or {}
        precip_raw = cur.get("precipitation")
        precip_mm = round(float(precip_raw), 2) if precip_raw is not None else None
        wcode = cur.get("weather_code")
        label, icon = describe_code(wcode, cur.get("is_day", 1))
        local_time = cur.get("time") or ""
        tz_name = entry.get("timezone") or ""
        tz_abbr = entry.get("timezone_abbreviation") or ""
        places.append({
            "name": "",
            "direction": direction,
            "distance_km": dist_km,
            "latitude": plat,
            "longitude": plon,
            "precipitation_mm": precip_mm,
            "is_raining": bool(precip_mm is not None and precip_mm > 0),
            "weather_code": wcode,
            "condition": label,
            "icon": icon,
            "temp_c": _round_or_none(cur.get("temperature_2m"), 1),
            "local_time": local_time,
            "timezone": tz_name,
            "timezone_abbreviation": tz_abbr,
            "local_check_time": _format_local_check_time(local_time, tz_abbr, tz_name),
        })

    raining = sorted(
        [p for p in places if p["is_raining"]],
        key=lambda x: (-(x["precipitation_mm"] or 0.0), x["distance_km"]),
    )

    # Reverse-geocode only raining points (top 3 uncached + any already cached) to respect Nominatim 1 req/sec
    uncached_lookups = 0
    for p in raining:
        rev_key = ("reverse_geocode", round(p["latitude"], 2), round(p["longitude"], 2))
        cached_rev = get_cached(rev_key)
        if cached_rev is not None:
            p["name"] = cached_rev.get("name") or ""
            continue
        if uncached_lookups < 3:
            uncached_lookups += 1
            rev = reverse_geocode(p["latitude"], p["longitude"])
            if rev and rev.get("name"):
                p["name"] = rev["name"]

    ref_check_time = places[0]["local_check_time"] if places else ""
    ref_tz = places[0]["timezone"] if places else ""
    result = {
        "scope": "nearby",
        "source": "Open-Meteo",
        "checked_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "checked_at_local": format_now_in_tz(ref_tz) if ref_tz else ref_check_time,
        "local_check_time": ref_check_time,
        "total_checked": len(places),
        "cities": places,
        "raining": raining,
    }
    set_cached(cache_key, result, ttl)
    return {**result, "cached": False}
