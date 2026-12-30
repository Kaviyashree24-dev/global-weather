"""Flask application for Global Intelligence and Weather Prediction."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import math
import os
import re
import secrets

from flask import Flask, jsonify, render_template, request, send_from_directory, session
import requests

import config
import database
from services.i18n import load_translations, normalize_lang
from services.insights import (
    build_alerts,
    build_best_times,
    build_plain_summary,
    build_suggestions,
)
from services.notifications import (
    get_or_create_vapid_keys,
    run_rain_alert_check,
    send_sample_notification,
    start_scheduler,
)
from services.nila import ask_nila, is_configured as is_nila_configured
from services.open_meteo import (
    RainGridRateLimitError,
    fetch_daily_forecast,
    fetch_model_comparison,
    fetch_nearby_weather,
    fetch_past_weather,
    fetch_rain_grid,
    fetch_same_week_history,
    fetch_weather,
    reverse_geocode,
    search_places,
)
from services.predictor import predict_tomorrow
from services.sachet import fetch_official_alerts
from services.tracker import get_tracker_summary, run_accuracy_tracker_job

app = Flask(__name__)
app.secret_key = config.SECRET_KEY
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = config.IS_VERCEL

database.init_db()


@app.url_defaults
def bust_static_cache(endpoint, values):
    """Append file mtime to static URLs so updated CSS/JS load immediately."""
    if endpoint == "static":
        filename = values.get("filename")
        if filename:
            full_path = os.path.join(app.static_folder, filename)
            if os.path.isfile(full_path):
                values["v"] = int(os.path.getmtime(full_path))


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _get_csrf_token():
    """Return the session's CSRF token, creating one if needed."""
    token = session.get("csrf_token")
    if not token:
        token = secrets.token_hex(32)
        session["csrf_token"] = token
    return token


def _current_user():
    """Return the signed-in user record, or None if logged out."""
    user_id = session.get("user_id")
    if not user_id:
        return None
    user = database.get_user_by_id(user_id)
    if user is None:
        session.pop("user_id", None)
    return user


def _current_lang():
    """Read active language from query param, cookie, or default."""
    return normalize_lang(request.args.get("lang") or request.cookies.get("giwp_lang"))


@app.before_request
def check_csrf():
    """Verify CSRF token on all state-changing requests."""
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        expected = session.get("csrf_token", "")
        provided = (
            request.headers.get("X-CSRF-Token")
            or request.form.get("csrf_token")
            or ""
        )
        if not expected or not provided or not secrets.compare_digest(expected, provided):
            return jsonify({"error": "Invalid or missing CSRF token. Refresh the page and try again."}), 403


@app.context_processor
def inject_globals():
    """Expose app title, default location, CSRF token, user, and translations."""
    lang = _current_lang()
    return {
        "app_title": config.APP_TITLE,
        "default_location": config.DEFAULT_LOCATION,
        "csrf_token": _get_csrf_token(),
        "current_user": _current_user(),
        "lang": lang,
        "t": load_translations(lang),
    }


# ---------- Page routes ----------

@app.route("/")
def home_page():
    return render_template("home.html", active_page="home")


@app.route("/home-classic")
def home_classic_page():
    return render_template("home_classic.html", active_page="home")


@app.route("/map")
def map_page():
    return render_template("map.html", active_page="map")


@app.route("/insights")
def insights_page():
    return render_template("insights.html", active_page="insights")


@app.route("/alerts")
def alerts_page():
    return render_template("alerts.html", active_page="alerts")


@app.route("/prediction")
def prediction_page():
    return render_template("prediction.html", active_page="prediction")


@app.route("/saved")
def saved_page():
    return render_template("saved.html", active_page="saved")


@app.route("/about")
def about_page():
    import json, os
    metrics = None
    metrics_path = os.path.join(config.BASE_DIR, "models", "metrics.json")
    if os.path.exists(metrics_path):
        with open(metrics_path, "r", encoding="utf-8") as fh:
            metrics = json.load(fh)
    return render_template("about.html", active_page="about", metrics=metrics)


@app.route("/sw.js")
def service_worker():
    """Serve the Web Push service worker from the root scope."""
    resp = send_from_directory("static/js", "sw.js", mimetype="application/javascript")
    resp.headers["Service-Worker-Allowed"] = "/"
    return resp


# ---------- API routes ----------

def _upstream_error(exc, label):
    """Return a clear JSON error for offline, timeout, rate-limit, or upstream API failures."""
    if isinstance(exc, requests.ConnectionError):
        app.logger.warning("%s connection error: %s", label, exc)
        return jsonify({"error": "No internet connection or Open-Meteo is unreachable. Check your connection and try again."}), 503
    if isinstance(exc, requests.Timeout):
        app.logger.warning("%s timeout: %s", label, exc)
        return jsonify({"error": f"{label} timed out. Please try again."}), 504
    if isinstance(exc, requests.HTTPError) and exc.response is not None:
        status = exc.response.status_code
        app.logger.warning("%s HTTP %s from Open-Meteo: %s", label, status, (exc.response.text or "")[:180])
        if status == 429:
            resp = jsonify({"error": "Open-Meteo is busy (rate limit reached). Please wait a moment and click Retry."})
            resp.status_code = 429
            retry_after = exc.response.headers.get("Retry-After")
            if retry_after:
                resp.headers["Retry-After"] = retry_after
            return resp
        return jsonify({"error": f"Could not load {label.lower()} from Open-Meteo (HTTP {status})."}), 502
    app.logger.warning("%s upstream error: %s", label, exc)
    return jsonify({"error": f"Could not load {label.lower()} from Open-Meteo."}), 502


def _parse_custom_thresholds(args, user):
    """Resolve active alert limits from query params, saved user prefs, or defaults."""
    base = (
        database.get_user_preferences(user["id"])
        if user
        else config.ALERT_THRESHOLDS
    )

    def pick_float(param_name, key, minimum, maximum):
        raw = args.get(param_name)
        if raw is not None and raw != "":
            try:
                val = float(raw)
                if minimum <= val <= maximum:
                    return val
            except ValueError:
                pass
        return float(base.get(key, config.ALERT_THRESHOLDS[key]))

    return {
        "heavy_rain_mm": pick_float("rain_limit", "heavy_rain_mm", 1.0, 500.0),
        "heat_temp_c": pick_float("heat_limit", "heat_temp_c", 0.0, 60.0),
        "strong_wind_kmh": pick_float("wind_limit", "strong_wind_kmh", 5.0, 250.0),
    }


@app.route("/api/geocode")
def api_geocode():
    query = request.args.get("q", "").strip()
    if len(query) < 2:
        return jsonify({"results": []})

    try:
        results = search_places(query, count=8)
        return jsonify({"results": results})
    except requests.RequestException as exc:
        return _upstream_error(exc, "Location search")


@app.route("/api/reverse-geocode")
def api_reverse_geocode():
    lat, lon, err = _parse_coords(request.args.get("lat"), request.args.get("lon"))
    if err:
        return jsonify({"error": err}), 400
    place = reverse_geocode(lat, lon)
    return jsonify({"place": place})


@app.route("/api/weather")
def api_weather():
    lat, lon, err = _parse_coords(request.args.get("lat"), request.args.get("lon"))
    if err:
        return jsonify({"error": err}), 400

    try:
        weather = fetch_weather(lat, lon)
        weather["suggestions"] = build_suggestions(weather)
        weather["summary"] = build_plain_summary(weather)
        weather["best_times"] = build_best_times(weather.get("hourly", []))
        place_name = request.args.get("name", "Selected location").strip() or "Selected location"
        thresholds = _parse_custom_thresholds(request.args, _current_user())
        weather["alerts"] = build_alerts(place_name, weather.get("daily", []), thresholds=thresholds)
        weather["thresholds"] = thresholds
        return jsonify(weather)
    except requests.RequestException as exc:
        return _upstream_error(exc, "Weather data")


def _parse_coords(lat_raw, lon_raw):
    """Validate and parse lat/lon query parameters."""
    if lat_raw is None or lon_raw is None:
        return None, None, "Latitude and longitude are required."
    try:
        lat = float(lat_raw)
        lon = float(lon_raw)
    except ValueError:
        return None, None, "Coordinates must be valid numbers."
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None, None, "Coordinates are out of range."
    return lat, lon, None


@app.route("/api/historical")
def api_historical():
    lat, lon, err = _parse_coords(request.args.get("lat"), request.args.get("lon"))
    if err:
        return jsonify({"error": err}), 400

    try:
        forecast = fetch_daily_forecast(lat, lon)
        daily = forecast["daily"]
        start_date = daily[0]["date"] if daily else None
        past = fetch_past_weather(lat, lon, days=30)
        past_years = fetch_same_week_history(lat, lon, start_date_str=start_date, years_back=5)

        # Build this week's summary row so the 5-year chart compares directly against it
        highs = [d["temp_max"] for d in daily if d["temp_max"] is not None]
        lows = [d["temp_min"] for d in daily if d["temp_min"] is not None]
        rains = [d["rain_mm"] for d in daily if d["rain_mm"] is not None]
        this_week = {
            "label": "This week",
            "year": int(start_date[:4]) if start_date else None,
            "start_date": daily[0]["date"] if daily else "",
            "end_date": daily[-1]["date"] if daily else "",
            "avg_high": round(sum(highs) / len(highs), 1) if highs else None,
            "avg_low": round(sum(lows) / len(lows), 1) if lows else None,
            "total_rain_mm": round(sum(rains), 1) if rains else None,
            "is_forecast": True,
        }

        return jsonify(
            {
                "latitude": forecast["latitude"],
                "longitude": forecast["longitude"],
                "forecast_daily": daily,
                "past_30_days": past,
                "five_year_comparison": past_years + [this_week],
            }
        )
    except requests.RequestException as exc:
        return _upstream_error(exc, "Historical weather")


@app.route("/api/compare")
def api_compare():
    lat1, lon1, err1 = _parse_coords(request.args.get("lat1"), request.args.get("lon1"))
    lat2, lon2, err2 = _parse_coords(request.args.get("lat2"), request.args.get("lon2"))
    if err1 or err2:
        return jsonify({"error": err1 or err2}), 400

    try:
        place_a = fetch_daily_forecast(lat1, lon1)
        place_b = fetch_daily_forecast(lat2, lon2)
        return jsonify({"place_a": place_a, "place_b": place_b})
    except requests.RequestException as exc:
        return _upstream_error(exc, "Comparison forecast")


@app.route("/api/alerts")
def api_alerts():
    lat, lon, err = _parse_coords(request.args.get("lat"), request.args.get("lon"))
    if err:
        return jsonify({"error": err}), 400

    place_name = request.args.get("name", "Selected location").strip() or "Selected location"

    places_to_check = [
        {"name": place_name, "latitude": lat, "longitude": lon, "source": "Selected place"}
    ]
    seen_coords = {(round(lat, 2), round(lon, 2))}

    user = _current_user()
    if user:
        for fav in database.list_favourites(user["id"]):
            key = (round(fav["latitude"], 2), round(fav["longitude"], 2))
            if key not in seen_coords:
                seen_coords.add(key)
                places_to_check.append(
                    {
                        "name": fav["name"],
                        "latitude": fav["latitude"],
                        "longitude": fav["longitude"],
                        "source": "Saved place",
                    }
                )

    try:
        thresholds = _parse_custom_thresholds(request.args, user)
        all_alerts = []
        checked = []
        for place in places_to_check:
            forecast = fetch_daily_forecast(place["latitude"], place["longitude"])
            checked.append(
                {
                    "name": place["name"],
                    "latitude": forecast["latitude"],
                    "longitude": forecast["longitude"],
                    "source": place["source"],
                }
            )
            all_alerts.extend(build_alerts(place["name"], forecast["daily"], thresholds=thresholds))

        all_alerts.sort(key=lambda item: (item["date"], item["place"], item["type"]))
        return jsonify(
            {
                "alerts": all_alerts,
                "checked_places": checked,
                "thresholds": thresholds,
                "disclaimer": "These are app warnings based on forecast thresholds, not official government alerts.",
            }
        )
    except requests.RequestException as exc:
        return _upstream_error(exc, "Alerts forecast")


@app.route("/api/predict")
def api_predict():
    lat, lon, err = _parse_coords(request.args.get("lat"), request.args.get("lon"))
    if err:
        return jsonify({"error": err}), 400

    try:
        result = predict_tomorrow(lat, lon)
        return jsonify(result)
    except FileNotFoundError as exc:
        return jsonify({"error": str(exc)}), 503
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 422
    except requests.RequestException as exc:
        return _upstream_error(exc, "Prediction input weather")


@app.route("/api/prediction/tracker")
def api_prediction_tracker():
    lat_raw = request.args.get("lat")
    lon_raw = request.args.get("lon")
    if lat_raw is not None and lon_raw is not None:
        lat, lon, err = _parse_coords(lat_raw, lon_raw)
        if err:
            return jsonify({"error": err}), 400
        return jsonify(get_tracker_summary(lat=lat, lon=lon))
    return jsonify(get_tracker_summary())


@app.route("/api/prediction/tracker/run", methods=["POST"])
def api_prediction_tracker_run():
    result = run_accuracy_tracker_job()
    return jsonify(result)


# ---------- Auth routes ----------

def _rotate_csrf():
    session["csrf_token"] = secrets.token_hex(32)
    return session["csrf_token"]


@app.route("/api/me")
def api_me():
    return jsonify({"user": _current_user(), "csrf_token": _get_csrf_token()})


@app.route("/api/register", methods=["POST"])
def api_register():
    payload = request.get_json(silent=True) or request.form
    username = (payload.get("username") or "").strip()
    email = (payload.get("email") or "").strip().lower()
    password = payload.get("password") or ""

    if len(username) < 3 or len(username) > 40:
        return jsonify({"error": "Username must be between 3 and 40 characters."}), 400
    if not EMAIL_RE.match(email):
        return jsonify({"error": "Enter a valid email address."}), 400
    if len(password) < 8:
        return jsonify({"error": "Password must be at least 8 characters long."}), 400

    user, err = database.create_user(username, email, password)
    if err:
        return jsonify({"error": err}), 409

    session.clear()
    session["user_id"] = user["id"]
    new_token = _rotate_csrf()
    return jsonify({"user": user, "csrf_token": new_token}), 201


def _login_attempt_keys(identifier):
    """Build per-IP+account and per-IP keys for failed sign-in tracking."""
    ip = (request.remote_addr or "unknown").strip()
    ident_key = (identifier or "").strip().lower()
    return f"ip:{ip}|id:{ident_key}", f"ip:{ip}"


def _lockout_response(retry_seconds):
    mins = max(1, (int(retry_seconds) + 59) // 60)
    unit = "minute" if mins == 1 else "minutes"
    resp = jsonify({
        "error": f"Too many failed sign-in attempts. Please wait {mins} {unit} and try again.",
        "retry_after_seconds": int(retry_seconds),
    })
    resp.status_code = 429
    resp.headers["Retry-After"] = str(int(retry_seconds))
    return resp


@app.route("/api/login", methods=["POST"])
def api_login():
    payload = request.get_json(silent=True) or request.form
    identifier = (payload.get("identifier") or payload.get("email") or payload.get("username") or "").strip()
    password = payload.get("password") or ""

    if not identifier or not password:
        return jsonify({"error": "Enter your username or email and password."}), 400

    pair_key, ip_key = _login_attempt_keys(identifier)
    limits = [
        (pair_key, config.LOGIN_MAX_ATTEMPTS),
        (ip_key, config.LOGIN_IP_MAX_ATTEMPTS),
    ]
    locked, retry_secs, _remaining = database.get_login_lockout_info(limits)
    if locked:
        return _lockout_response(retry_secs)

    user = database.authenticate_user(identifier, password)
    if not user:
        database.record_login_failure([pair_key, ip_key])
        now_locked, now_retry, remaining = database.get_login_lockout_info(limits)
        if now_locked:
            return _lockout_response(now_retry)
        if remaining <= 2:
            word = "attempt" if remaining == 1 else "attempts"
            return jsonify({"error": f"Incorrect username, email, or password. {remaining} {word} left before temporary lock."}), 401
        return jsonify({"error": "Incorrect username, email, or password."}), 401

    database.clear_login_failures(pair_key)
    session.clear()
    session["user_id"] = user["id"]
    new_token = _rotate_csrf()
    return jsonify({"user": user, "csrf_token": new_token})


@app.route("/api/logout", methods=["POST"])
def api_logout():
    session.clear()
    new_token = _rotate_csrf()
    return jsonify({"ok": True, "csrf_token": new_token})


@app.route("/api/account")
def api_account():
    user = _current_user()
    if not user:
        return jsonify({"error": "Please sign in to view your account."}), 401
    summary = database.get_account_summary(user["id"])
    if not summary:
        session.clear()
        return jsonify({"error": "Account not found."}), 404
    return jsonify({"account": summary})


@app.route("/api/account/delete", methods=["POST"])
def api_account_delete():
    user = _current_user()
    if not user:
        return jsonify({"error": "Please sign in to delete your account."}), 401
    payload = request.get_json(silent=True) or request.form
    password = payload.get("password") or ""
    if not password:
        return jsonify({"error": "Enter your current password to confirm account deletion."}), 400

    deleted, err_code = database.delete_user_account(user["id"], password)
    if not deleted:
        if err_code == "wrong_password":
            return jsonify({"error": "Incorrect password. Your account was not deleted."}), 403
        session.clear()
        return jsonify({"error": "Account not found."}), 404

    session.clear()
    new_token = _rotate_csrf()
    return jsonify({"ok": True, "csrf_token": new_token})


# ---------- Favourites & search history (per-user) ----------

def _enrich_favourite(fav):
    """Attach live current weather and 7-day app alerts to one saved place."""
    item = dict(fav)
    try:
        weather = fetch_weather(fav["latitude"], fav["longitude"])
        current = weather.get("current", {})
        alerts = build_alerts(fav["name"], weather.get("daily", []))
        item["current"] = {
            "temp": current.get("temp"),
            "condition": current.get("condition"),
            "icon": current.get("icon"),
            "rain_chance": current.get("rain_chance"),
            "wind": current.get("wind"),
        }
        item["alerts"] = alerts
        item["weather_error"] = None
    except requests.RequestException:
        item["current"] = None
        item["alerts"] = []
        item["weather_error"] = "Weather unavailable right now"
    return item


@app.route("/api/favourites", methods=["GET", "POST"])
def api_favourites():
    user = _current_user()
    if not user:
        return jsonify({"error": "Sign in to manage saved places."}), 401

    if request.method == "GET":
        favs = database.list_favourites(user["id"])
        if request.args.get("with_weather") == "1" and favs:
            with ThreadPoolExecutor(max_workers=min(4, len(favs))) as pool:
                favs = list(pool.map(_enrich_favourite, favs))
        return jsonify({"favourites": favs})

    payload = request.get_json(silent=True) or {}
    name = (payload.get("name") or "").strip()[:80]
    region = (payload.get("region") or "").strip()[:80]
    country = (payload.get("country") or "").strip()[:80]
    lat, lon, err = _parse_coords(payload.get("latitude"), payload.get("longitude"))
    if err:
        return jsonify({"error": err}), 400
    if not name:
        return jsonify({"error": "Place name is required."}), 400

    saved, created = database.add_favourite(user["id"], name, region, country, lat, lon)
    return jsonify({"favourite": saved, "created": created}), 201 if created else 200


@app.route("/api/favourites/<int:fav_id>", methods=["DELETE"])
def api_delete_favourite(fav_id):
    user = _current_user()
    if not user:
        return jsonify({"error": "Sign in to remove saved places."}), 401

    deleted = database.delete_favourite(user["id"], fav_id)
    if not deleted:
        return jsonify({"error": "Saved place not found."}), 404
    return jsonify({"ok": True})


@app.route("/api/history", methods=["GET", "POST", "DELETE"])
def api_history():
    user = _current_user()

    if request.method == "POST":
        # Search stays completely usable while logged out; simply skip saving history
        if not user:
            return jsonify({"saved": False})
        payload = request.get_json(silent=True) or {}
        name = (payload.get("name") or "").strip()[:80]
        region = (payload.get("region") or "").strip()[:80]
        country = (payload.get("country") or "").strip()[:80]
        lat, lon, err = _parse_coords(payload.get("latitude"), payload.get("longitude"))
        if err or not name:
            return jsonify({"error": err or "Place name is required."}), 400
        database.record_search(user["id"], name, region, country, lat, lon)
        return jsonify({"saved": True})

    if not user:
        return jsonify({"error": "Sign in to view search history."}), 401

    if request.method == "DELETE":
        database.clear_history(user["id"])
        return jsonify({"ok": True})

    return jsonify({"history": database.list_history(user["id"])})


# ---------- Multi-model comparison ----------

@app.route("/api/models")
def api_models():
    lat, lon, err = _parse_coords(request.args.get("lat"), request.args.get("lon"))
    if err:
        return jsonify({"error": err}), 400

    try:
        data = fetch_model_comparison(lat, lon)
        return jsonify(data)
    except requests.RequestException as exc:
        return _upstream_error(exc, "Weather model comparison")


# ---------- Unit & custom alert limit preferences ----------

@app.route("/api/preferences", methods=["GET", "POST"])
def api_preferences():
    user = _current_user()
    if request.method == "GET":
        if user:
            return jsonify({"preferences": database.get_user_preferences(user["id"]), "synced": True})
        return jsonify(
            {
                "preferences": {
                    "temp_unit": "C",
                    "wind_unit": "kmh",
                    "heavy_rain_mm": config.ALERT_THRESHOLDS["heavy_rain_mm"],
                    "heat_temp_c": config.ALERT_THRESHOLDS["heat_temp_c"],
                    "strong_wind_kmh": config.ALERT_THRESHOLDS["strong_wind_kmh"],
                },
                "synced": False,
            }
        )

    payload = request.get_json(silent=True) or {}
    temp_unit = "F" if payload.get("temp_unit") == "F" else "C"
    wind_unit = "mph" if payload.get("wind_unit") == "mph" else "kmh"
    try:
        rain = float(payload.get("heavy_rain_mm", config.ALERT_THRESHOLDS["heavy_rain_mm"]))
        heat = float(payload.get("heat_temp_c", config.ALERT_THRESHOLDS["heat_temp_c"]))
        wind = float(payload.get("strong_wind_kmh", config.ALERT_THRESHOLDS["strong_wind_kmh"]))
    except (TypeError, ValueError):
        return jsonify({"error": "Alert limits must be valid numbers."}), 400

    if not (1.0 <= rain <= 500.0):
        return jsonify({"error": "Rain limit must be between 1 and 500 mm."}), 400
    if not (0.0 <= heat <= 60.0):
        return jsonify({"error": "Heat limit must be between 0°C and 60°C."}), 400
    if not (5.0 <= wind <= 250.0):
        return jsonify({"error": "Wind limit must be between 5 and 250 km/h."}), 400

    if user:
        saved = database.save_user_preferences(user["id"], temp_unit, wind_unit, rain, heat, wind)
        return jsonify({"preferences": saved, "synced": True})

    return jsonify(
        {
            "preferences": {
                "temp_unit": temp_unit,
                "wind_unit": wind_unit,
                "heavy_rain_mm": rain,
                "heat_temp_c": heat,
                "strong_wind_kmh": wind,
            },
            "synced": False,
        }
    )


# ---------- Web Push rain notifications ----------

@app.route("/api/push/public-key")
def api_push_public_key():
    keys = get_or_create_vapid_keys()
    return jsonify(
        {
            "public_key": keys["public_key"],
            "threshold_pct": config.RAIN_ALERT_PROB_THRESHOLD,
            "lookahead_hours": config.RAIN_ALERT_LOOKAHEAD_HOURS,
            "check_minutes": config.RAIN_ALERT_CHECK_MINUTES,
        }
    )


@app.route("/api/push/subscribe", methods=["POST"])
def api_push_subscribe():
    payload = request.get_json(silent=True) or {}
    sub = payload.get("subscription") or {}
    keys = sub.get("keys") or {}
    endpoint = (sub.get("endpoint") or "").strip()
    p256dh = (keys.get("p256dh") or "").strip()
    auth = (keys.get("auth") or "").strip()
    place_name = (payload.get("place_name") or "Your location").strip()

    if not endpoint or not p256dh or not auth:
        return jsonify({"error": "Incomplete push subscription data."}), 400

    lat, lon, err = _parse_coords(payload.get("latitude"), payload.get("longitude"))
    if err:
        return jsonify({"error": err}), 400

    database.save_push_subscription(endpoint, p256dh, auth, place_name, lat, lon)
    return jsonify({"ok": True, "message": "Rain alerts enabled."}), 201


@app.route("/api/push/unsubscribe", methods=["POST"])
def api_push_unsubscribe():
    payload = request.get_json(silent=True) or {}
    endpoint = (payload.get("endpoint") or "").strip()
    if endpoint:
        database.deactivate_push_subscription(endpoint)
    return jsonify({"ok": True})


@app.route("/api/push/test", methods=["POST"])
def api_push_test():
    payload = request.get_json(silent=True) or {}
    endpoint = (payload.get("endpoint") or "").strip()
    if not endpoint:
        return jsonify({"error": "Push endpoint is required."}), 400

    ok, err = send_sample_notification(endpoint)
    if not ok:
        return jsonify({"error": err or "Could not deliver test notification."}), 502
    return jsonify({"ok": True, "message": "Sample notification sent."})


@app.route("/api/push/check-now", methods=["POST"])
def api_push_check_now():
    result = run_rain_alert_check()
    return jsonify(result)


@app.route("/api/rain-reports", methods=["GET", "POST"])
def api_rain_reports():
    now_utc = datetime.now(timezone.utc)
    ttl_cutoff = (now_utc - timedelta(minutes=config.RAIN_REPORT_TTL_MINUTES)).isoformat(timespec="seconds")
    # Always prune reports older than 1 hour before reading or inserting
    database.delete_expired_rain_reports(ttl_cutoff)

    if request.method == "GET":
        reports = database.list_active_rain_reports(ttl_cutoff)
        return jsonify(
            {
                "reports": reports,
                "ttl_minutes": config.RAIN_REPORT_TTL_MINUTES,
                "cooldown_minutes": config.RAIN_REPORT_COOLDOWN_MINUTES,
                "label": "Reported by users, not verified",
            }
        )

    user = _current_user()
    if not user:
        return jsonify({"error": "Sign in to submit a rain report."}), 401

    cooldown_since = (now_utc - timedelta(minutes=config.RAIN_REPORT_COOLDOWN_MINUTES)).isoformat(timespec="seconds")
    last_ts = database.get_user_last_rain_report(user["id"], cooldown_since)
    if last_ts:
        last_dt = datetime.fromisoformat(last_ts)
        if last_dt.tzinfo is None:
            last_dt = last_dt.replace(tzinfo=timezone.utc)
        elapsed_sec = (now_utc - last_dt).total_seconds()
        retry_mins = max(1, math.ceil((config.RAIN_REPORT_COOLDOWN_MINUTES * 60 - elapsed_sec) / 60))
        return jsonify(
            {
                "error": f"You can send one report every {config.RAIN_REPORT_COOLDOWN_MINUTES} minutes. Try again in about {retry_mins} min.",
                "retry_after_minutes": retry_mins,
            }
        ), 429

    payload = request.get_json(silent=True) or {}
    if "is_raining" not in payload or not isinstance(payload.get("is_raining"), bool):
        return jsonify({"error": "Choose whether it is raining or not."}), 400

    lat, lon, err = _parse_coords(payload.get("latitude"), payload.get("longitude"))
    if err:
        return jsonify({"error": err}), 400

    # Round strictly to ~1 km before looking up forecast rain chance or storing in SQLite
    rounded_lat = round(lat, 2)
    rounded_lon = round(lon, 2)
    forecast_rain_chance = None
    try:
        weather = fetch_weather(rounded_lat, rounded_lon)
        chance = weather.get("current", {}).get("rain_chance")
        if chance is not None:
            forecast_rain_chance = int(round(float(chance)))
    except requests.RequestException:
        forecast_rain_chance = None

    report = database.create_rain_report(
        user["id"],
        payload["is_raining"],
        rounded_lat,
        rounded_lon,
        forecast_rain_chance,
        now_utc.isoformat(timespec="seconds"),
    )
    return jsonify({"report": report}), 201


@app.route("/api/official-alerts")
def api_official_alerts():
    lat, lon, err = _parse_coords(request.args.get("lat"), request.args.get("lon"))
    if err:
        return jsonify({"error": err}), 400
    name = (request.args.get("name") or "").strip()[:100]
    region = (request.args.get("region") or "").strip()[:100]
    country = (request.args.get("country") or "").strip()[:100]
    result = fetch_official_alerts(lat, lon, name=name, region=region, country=country)
    return jsonify(result)


@app.route("/api/nearby-weather")
def api_nearby_weather():
    lat, lon, err = _parse_coords(request.args.get("lat"), request.args.get("lon"))
    if err:
        return jsonify({"error": err}), 400
    try:
        points = fetch_nearby_weather(lat, lon)
        return jsonify({"points": points})
    except requests.RequestException as exc:
        return _upstream_error(exc, "Nearby weather")


@app.route("/api/rain-grid")
def api_rain_grid():
    try:
        south = float(request.args["south"])
        west = float(request.args["west"])
        north = float(request.args["north"])
        east = float(request.args["east"])
    except (KeyError, ValueError):
        return jsonify({"error": "Valid south, west, north, and east bounds are required."}), 400

    if not (-90 <= south <= 90 and -90 <= north <= 90 and -360 <= west <= 360 and -360 <= east <= 360):
        return jsonify({"error": "Map bounds are out of range."}), 400
    if north <= south:
        return jsonify({"error": "North bound must be greater than south bound."}), 400

    try:
        grid = fetch_rain_grid(south, west, north, east)
        return jsonify(grid)
    except RainGridRateLimitError as exc:
        resp = jsonify({"error": str(exc)})
        resp.status_code = 429
        resp.headers["Retry-After"] = "20"
        return resp
    except requests.RequestException as exc:
        return _upstream_error(exc, "Forecast rain grid")



@app.route("/api/nila/status")
def api_nila_status():
    user = _current_user()
    limit = int(config.NILA_DAILY_LIMIT)
    if not user:
        return jsonify({
            "signed_in": False,
            "configured": is_nila_configured(),
            "limit": limit,
            "remaining": 0,
        })
    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    used = database.get_nila_usage_count(user["id"], today_utc)
    return jsonify({
        "signed_in": True,
        "configured": is_nila_configured(),
        "limit": limit,
        "used": used,
        "remaining": max(0, limit - used),
    })


@app.route("/api/nila/chat", methods=["POST"])
def api_nila_chat():
    user = _current_user()
    if not user:
        return jsonify({"error": "Please sign in to chat with Nila."}), 401

    payload = request.get_json(silent=True) or {}
    question = (payload.get("question") or "").strip()
    if not question:
        return jsonify({"error": "Type or speak a weather question first."}), 400
    if len(question) > 500:
        return jsonify({"error": "Keep your question under 500 characters."}), 400

    limit = int(config.NILA_DAILY_LIMIT)
    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    used = database.get_nila_usage_count(user["id"], today_utc)
    if used >= limit:
        return jsonify({
            "error": f"You have used all {limit} Nila questions for today. Try again tomorrow.",
            "limit": limit,
            "remaining": 0,
        }), 429

    # Pull real forecast context server-side so the model answers strictly from Open-Meteo data
    lat, lon, err = _parse_coords(payload.get("latitude"), payload.get("longitude"))
    if err:
        lat = config.DEFAULT_LOCATION["latitude"]
        lon = config.DEFAULT_LOCATION["longitude"]
    place_name = (payload.get("place_name") or "").strip()[:80] or "Selected location"

    try:
        weather = fetch_weather(lat, lon)
    except requests.RequestException:
        return jsonify({"error": "Could not load the latest forecast to answer right now. Please try again."}), 502

    forecast_context = {
        "place": place_name,
        "timezone": weather.get("timezone"),
        "timezone_abbreviation": weather.get("timezone_abbreviation"),
        "current": weather.get("current"),
        "air_quality": weather.get("air_quality"),
        "next_12_hours": (weather.get("hourly") or [])[:12],
        "next_7_days": weather.get("daily") or [],
        "app_warnings": build_alerts(place_name, weather.get("daily") or []),
    }

    reply, err_msg, status = ask_nila(question, forecast_context)
    if err_msg:
        return jsonify({
            "error": err_msg,
            "limit": limit,
            "remaining": max(0, limit - used),
        }), status

    new_used = database.increment_nila_usage(user["id"], today_utc)
    return jsonify({
        "reply": reply,
        "limit": limit,
        "used": new_used,
        "remaining": max(0, limit - new_used),
    })


@app.route("/api/language", methods=["POST"])
def api_language():
    payload = request.get_json(silent=True) or {}
    lang = normalize_lang(payload.get("lang"))
    resp = jsonify({"lang": lang})
    resp.set_cookie("giwp_lang", lang, max_age=31536000, samesite="Lax")
    return resp


if __name__ == "__main__":
    start_scheduler()
    app.run(debug=False, host="127.0.0.1", port=5000)
