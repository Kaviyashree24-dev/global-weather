"""Flask application for Global Intelligence and Weather Prediction (no accounts)."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import os
import secrets
import threading

from flask import Flask, Response, jsonify, render_template, request, send_from_directory, session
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
from services.nila import (
    ask_nila,
    detect_rain_check_intent,
    format_rain_check_reply,
    get_active_tts_model,
    is_configured as is_nila_configured,
    synthesize_tamil_speech,
)
from services.notifications import (
    get_or_create_vapid_keys,
    run_rain_alert_check,
    send_sample_notification,
    start_scheduler,
)
from services.open_meteo import (
    RainGridRateLimitError,
    fetch_daily_forecast,
    fetch_global_rain_check,
    fetch_model_comparison,
    fetch_nearby_rain_check,
    fetch_nearby_weather,
    fetch_past_weather,
    fetch_rain_grid,
    fetch_same_week_history,
    fetch_tamil_nadu_rain_check,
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


def _get_csrf_token():
    """Return the anonymous browser session's CSRF token, creating one if needed."""
    token = session.get("csrf_token")
    if not token:
        token = secrets.token_hex(32)
        session["csrf_token"] = token
    return token


def _get_visitor_key():
    """Build a hashed anonymous visitor key for Ask Nila's daily limit (no PII stored)."""
    visitor_id = session.get("visitor_id")
    if not visitor_id:
        visitor_id = secrets.token_hex(16)
        session["visitor_id"] = visitor_id
    forwarded = (request.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
    client_ip = forwarded or (request.remote_addr or "local").strip()
    raw = f"{visitor_id}|{client_ip}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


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
            return jsonify({"error": "Could not verify this request. Refresh the page and try again."}), 403


@app.context_processor
def inject_globals():
    """Expose app title, default location, CSRF token, and translations."""
    lang = _current_lang()
    return {
        "app_title": config.APP_TITLE,
        "default_location": config.DEFAULT_LOCATION,
        "csrf_token": _get_csrf_token(),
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


# ---------- API helpers ----------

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


def _parse_custom_thresholds(args):
    """Resolve active alert limits from query params or defaults."""
    def pick_float(param_name, key, minimum, maximum):
        raw = args.get(param_name)
        if raw is not None and raw != "":
            try:
                val = float(raw)
                if minimum <= val <= maximum:
                    return val
            except ValueError:
                pass
        return float(config.ALERT_THRESHOLDS[key])

    return {
        "heavy_rain_mm": pick_float("rain_limit", "heavy_rain_mm", 1.0, 500.0),
        "heat_temp_c": pick_float("heat_limit", "heat_temp_c", 0.0, 60.0),
        "strong_wind_kmh": pick_float("wind_limit", "strong_wind_kmh", 5.0, 250.0),
    }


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


def _enrich_saved_place(place, thresholds=None):
    """Attach live current weather and 7-day app alerts to one browser-saved place."""
    item = {
        "name": place["name"],
        "region": place.get("region", ""),
        "country": place.get("country", ""),
        "latitude": place["latitude"],
        "longitude": place["longitude"],
    }
    try:
        weather = fetch_weather(place["latitude"], place["longitude"])
        current = weather.get("current", {})
        alerts = build_alerts(place["name"], weather.get("daily", []), thresholds=thresholds)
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


# ---------- Weather & forecast routes ----------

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
        thresholds = _parse_custom_thresholds(request.args)
        weather["alerts"] = build_alerts(place_name, weather.get("daily", []), thresholds=thresholds)
        weather["thresholds"] = thresholds
        return jsonify(weather)
    except requests.RequestException as exc:
        return _upstream_error(exc, "Weather data")


@app.route("/api/saved-weather", methods=["POST"])
def api_saved_weather():
    """Stateless live weather + app warning lookup for browser-saved places."""
    payload = request.get_json(silent=True) or {}
    raw_places = payload.get("places") or []
    if not isinstance(raw_places, list):
        return jsonify({"error": "Places list is invalid."}), 400

    clean_places = []
    for entry in raw_places[:20]:
        if not isinstance(entry, dict):
            continue
        name = str(entry.get("name") or "").strip()[:80]
        lat, lon, err = _parse_coords(entry.get("latitude"), entry.get("longitude"))
        if err or not name:
            continue
        clean_places.append({
            "name": name,
            "region": str(entry.get("region") or "").strip()[:80],
            "country": str(entry.get("country") or "").strip()[:80],
            "latitude": round(lat, 4),
            "longitude": round(lon, 4),
        })

    thresholds = _parse_custom_thresholds(payload.get("thresholds") or request.args)
    if not clean_places:
        return jsonify({"places": []})

    with ThreadPoolExecutor(max_workers=min(4, len(clean_places))) as pool:
        enriched = list(pool.map(lambda p: _enrich_saved_place(p, thresholds=thresholds), clean_places))
    return jsonify({"places": enriched})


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

    # Optional browser-saved places passed as repeated ?extra=name|lat|lon params
    for raw in request.args.getlist("extra")[:10]:
        parts = raw.split("|")
        if len(parts) != 3:
            continue
        e_name = parts[0].strip()[:80]
        e_lat, e_lon, e_err = _parse_coords(parts[1], parts[2])
        if e_err or not e_name:
            continue
        key = (round(e_lat, 2), round(e_lon, 2))
        if key not in seen_coords:
            seen_coords.add(key)
            places_to_check.append(
                {
                    "name": e_name,
                    "latitude": e_lat,
                    "longitude": e_lon,
                    "source": "Saved place",
                }
            )

    try:
        thresholds = _parse_custom_thresholds(request.args)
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


# ---------- Ask Nila (works without sign-in; per-visitor + global daily cap) ----------

@app.route("/api/nila/status")
def api_nila_status():
    visitor_key = _get_visitor_key()
    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    v_limit = int(config.NILA_VISITOR_DAILY_LIMIT)
    g_limit = int(config.NILA_GLOBAL_DAILY_LIMIT)
    v_used, g_used = database.get_nila_quota(visitor_key, today_utc)
    v_rem = max(0, v_limit - v_used)
    g_rem = max(0, g_limit - g_used)
    return jsonify({
        "configured": is_nila_configured(),
        "tts_configured": is_nila_configured(),
        "tts_model": get_active_tts_model(),
        "limit": v_limit,
        "used": v_used,
        "remaining": min(v_rem, g_rem),
        "visitor_limit": v_limit,
        "visitor_remaining": v_rem,
        "global_limit": g_limit,
        "global_remaining": g_rem,
    })


@app.route("/api/nila/chat", methods=["POST"])
def api_nila_chat():
    payload = request.get_json(silent=True) or {}
    question = (payload.get("question") or "").strip()
    if not question:
        return jsonify({"error": "Type or speak a weather question first."}), 400
    if len(question) > 500:
        return jsonify({"error": "Keep your question under 500 characters."}), 400

    visitor_key = _get_visitor_key()
    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    v_limit = int(config.NILA_VISITOR_DAILY_LIMIT)
    g_limit = int(config.NILA_GLOBAL_DAILY_LIMIT)
    v_used, g_used = database.get_nila_quota(visitor_key, today_utc)
    v_rem_cur = max(0, v_limit - v_used)
    g_rem_cur = max(0, g_limit - g_used)

    rain_intent = detect_rain_check_intent(question)

    # Pure multi-place rain checks ("where is it raining now", "in Tamil Nadu", "in India",
    # or unsupported region) never call Gemini and never burn Gemini quota.
    if rain_intent and not rain_intent["is_compound"] and rain_intent["mode"] == "cities":
        region_key = rain_intent["region_key"]
        if region_key == "unsupported":
            reply = format_rain_check_reply(None, rain_intent)
            return jsonify({
                "reply": reply,
                "sources": {
                    "mode": "rain_check",
                    "rain_check_scope": "unsupported",
                    "unsupported_region": rain_intent.get("region_label", ""),
                    "rain_check_cached": False,
                    "lang": rain_intent["lang"],
                },
                "limit": v_limit,
                "used": v_used,
                "remaining": min(v_rem_cur, g_rem_cur),
                "visitor_remaining": v_rem_cur,
                "global_limit": g_limit,
                "global_remaining": g_rem_cur,
            })

        try:
            rain_data = (
                fetch_tamil_nadu_rain_check()
                if region_key == "tamil_nadu"
                else fetch_global_rain_check()
            )
        except requests.RequestException:
            msg = (
                "தற்போது Open-Meteo-விலிருந்து மழைத் தகவலைப் பெற முடியவில்லை. இணைய இணைப்பைச் சரிபார்த்து மீண்டும் முயற்சிக்கவும்."
                if rain_intent["lang"] == "ta"
                else "Could not check current precipitation from Open-Meteo right now. Please check your connection and try again."
            )
            return jsonify({"error": msg}), 502
        reply = format_rain_check_reply(rain_data, rain_intent)
        return jsonify({
            "reply": reply,
            "sources": {
                "mode": "rain_check",
                "rain_check_scope": region_key,
                "rain_check_cached": bool(rain_data.get("cached")),
                "forecast": "Open-Meteo (not government data)",
                "checked_at": rain_data.get("checked_at_utc"),
                "checked_at_local": rain_data.get("checked_at_ist") or "",
                "lang": rain_intent["lang"],
            },
            "limit": v_limit,
            "used": v_used,
            "remaining": min(v_rem_cur, g_rem_cur),
            "visitor_remaining": v_rem_cur,
            "global_limit": g_limit,
            "global_remaining": g_rem_cur,
        })

    # Enforce Gemini quota only when a query will call Gemini
    is_pure_nearby_rain = bool(rain_intent and not rain_intent["is_compound"] and rain_intent["mode"] == "nearby")
    if not is_pure_nearby_rain:
        if g_used >= g_limit:
            return jsonify({
                "error": "Nila has reached today's overall question limit to stay within the free API quota. Please try again tomorrow.",
                "limit": v_limit,
                "remaining": 0,
                "global_remaining": 0,
            }), 429

        if v_used >= v_limit:
            return jsonify({
                "error": f"You have used all {v_limit} Nila questions for today. Try again tomorrow.",
                "limit": v_limit,
                "remaining": 0,
                "global_remaining": g_rem_cur,
            }), 429

    # Validate supplied coordinates or resolve place_name honestly (never silently swap to Bengaluru)
    raw_lat = payload.get("latitude")
    raw_lon = payload.get("longitude")
    place_name = (payload.get("place_name") or "").strip()[:80]
    region = (payload.get("region") or "").strip()[:80]
    country = (payload.get("country") or "").strip()[:80]

    if raw_lat is not None or raw_lon is not None:
        lat, lon, err = _parse_coords(raw_lat, raw_lon)
        if err:
            return jsonify({"error": "Invalid location coordinates. Please search for a valid city or town."}), 400
        if not place_name:
            place_name = "Selected location"
    elif place_name:
        try:
            matches = search_places(place_name, count=1)
        except requests.RequestException:
            return jsonify({"error": "Could not verify that place name right now. Please check your internet connection."}), 502
        if not matches:
            return jsonify({"error": f"Could not find a place named '{place_name}'. Please check the spelling and try again."}), 404
        best = matches[0]
        lat = best["latitude"]
        lon = best["longitude"]
        place_name = best.get("name") or place_name
        region = region or best.get("region") or ""
        country = country or best.get("country") or ""
    else:
        lat = config.DEFAULT_LOCATION["latitude"]
        lon = config.DEFAULT_LOCATION["longitude"]
        place_name = config.DEFAULT_LOCATION["name"]
        region = config.DEFAULT_LOCATION.get("region", "")
        country = config.DEFAULT_LOCATION.get("country", "")

    # Pure "near me" rain check uses 1 batched cached Open-Meteo call for 6 nearby points
    if is_pure_nearby_rain:
        try:
            nearby_data = fetch_nearby_rain_check(lat, lon)
        except requests.RequestException:
            msg = (
                f"{place_name} அருகிலுள்ள மழைத் தகவலை இப்போது Open-Meteo-விலிருந்து பெற முடியவில்லை. மீண்டும் முயற்சிக்கவும்."
                if rain_intent["lang"] == "ta"
                else f"Could not check current precipitation near {place_name} from Open-Meteo right now. Please try again."
            )
            return jsonify({"error": msg}), 502
        reply = format_rain_check_reply(nearby_data, rain_intent, place_name=place_name)
        return jsonify({
            "reply": reply,
            "sources": {
                "mode": "rain_check",
                "rain_check_scope": "nearby",
                "rain_check_cached": bool(nearby_data.get("cached")),
                "forecast": "Open-Meteo (not government data)",
                "checked_at": nearby_data.get("checked_at_utc"),
                "checked_at_local": nearby_data.get("checked_at_local") or nearby_data.get("local_check_time") or "",
                "lang": rain_intent["lang"],
            },
            "limit": v_limit,
            "used": v_used,
            "remaining": min(v_rem_cur, g_rem_cur),
            "visitor_remaining": v_rem_cur,
            "global_limit": g_limit,
            "global_remaining": g_rem_cur,
        })

    # Fetch live Open-Meteo forecast (third-party forecast API, NOT government data)
    try:
        weather = fetch_weather(lat, lon)
    except requests.ConnectionError:
        return jsonify({"error": "No internet connection — could not load Open-Meteo forecast data right now. Nila cannot answer without real data."}), 502
    except requests.RequestException:
        return jsonify({"error": "Could not load the latest Open-Meteo forecast right now. Please try again."}), 502

    # Fetch official Government of India alerts from NDMA SACHET (RSS/CAP 1.2)
    try:
        official_res = fetch_official_alerts(lat, lon, name=place_name, region=region, country=country)
    except Exception:
        official_res = {
            "status": "unavailable",
            "source": "NDMA SACHET",
            "source_url": "https://sachet.ndma.gov.in/",
            "updated_at": None,
            "alerts": [],
            "message": "Official NDMA SACHET alerts feed is currently unavailable. Please check sachet.ndma.gov.in directly.",
        }

    compact_official_alerts = [
        {
            "event": a.get("event"),
            "severity": a.get("severity"),
            "area": a.get("area"),
            "agency": a.get("agency"),
            "start": a.get("start"),
            "expires": a.get("expires"),
            "headline": a.get("headline"),
            "instruction": (a.get("instruction") or "")[:300],
            "source_url": a.get("source_url"),
        }
        for a in (official_res.get("alerts") or [])[:5]
    ]

    compact_hourly_24 = [
        {
            "time": h.get("label") or h.get("time"),
            "day": h.get("day_label"),
            "temp_c": h.get("temp"),
            "rain_pct": h.get("rain_chance"),
            "rain_mm": h.get("rain_mm"),
            "wind_kmh": h.get("wind"),
            "humidity_pct": h.get("humidity"),
            "humidity_label": h.get("humidity_label"),
            "uv": h.get("uv_index"),
            "condition": h.get("condition"),
        }
        for h in (weather.get("hourly") or [])[:24]
    ]

    checked_utc = datetime.now(timezone.utc).isoformat(timespec="seconds")
    forecast_context = {
        "place": place_name,
        "region": region,
        "country": country,
        "latitude": round(lat, 4),
        "longitude": round(lon, 4),
        "timezone": weather.get("timezone"),
        "timezone_abbreviation": weather.get("timezone_abbreviation"),
        "forecast_source": "Open-Meteo (third-party forecast API, NOT government data)",
        "forecast_checked_at": checked_utc,
        "official_alerts": {
            "status": official_res.get("status", "unavailable"),
            "source": "NDMA SACHET (Government of India)",
            "source_url": official_res.get("source_url", "https://sachet.ndma.gov.in/"),
            "checked_at": official_res.get("updated_at"),
            "message": official_res.get("message"),
            "active_alerts": compact_official_alerts,
        },
        "imd_note": "IMD APIs are not connected.",
        "current": weather.get("current"),
        "air_quality": weather.get("air_quality"),
        "plain_summary": build_plain_summary(weather),
        "suggestions": build_suggestions(weather),
        "best_times": build_best_times(weather.get("hourly") or []),
        "app_warnings_note": "Calculated by this app from Open-Meteo forecast thresholds — NOT official government alerts.",
        "app_warnings": build_alerts(place_name, weather.get("daily") or []),
        "next_24_hours": compact_hourly_24,
        "next_7_days": weather.get("daily") or [],
    }

    if rain_intent and rain_intent["is_compound"]:
        rk = rain_intent["region_key"]
        if rk == "unsupported":
            forecast_context["rain_check"] = {
                "status": "unsupported",
                "region": rain_intent.get("region_label", ""),
                "message": "Multi-place rain check for this region is not supported yet. Do NOT list other countries.",
            }
        else:
            try:
                if rain_intent["mode"] == "nearby":
                    rc = fetch_nearby_rain_check(lat, lon)
                elif rk == "tamil_nadu":
                    rc = fetch_tamil_nadu_rain_check()
                else:
                    rc = fetch_global_rain_check()
                rc_raining = list(rc.get("raining") or [])
                rc_total = rc.get("total_checked")
                if rk == "india":
                    rc_india = [c for c in (rc.get("cities") or []) if c.get("is_india")]
                    rc_raining = [c for c in rc_raining if c.get("is_india")]
                    rc_total = len(rc_india)
                forecast_context["rain_check"] = {
                    "scope": rk,
                    "source": "Open-Meteo (third-party forecast API, NOT government data)",
                    "checked_at_local": rc.get("checked_at_ist") or rc.get("checked_at_local") or rc.get("checked_at_utc"),
                    "total_checked": rc_total,
                    "raining_count": len(rc_raining),
                    "raining": [
                        {
                            "name": p.get("name") or f"{p.get('direction')} of {place_name} (~{p.get('distance_km')} km)",
                            "district": p.get("district"),
                            "country": p.get("country"),
                            "precipitation_mm": p.get("precipitation_mm"),
                            "condition": p.get("condition"),
                            "local_check_time": p.get("local_check_time"),
                        }
                        for p in rc_raining[:12]
                    ],
                    "note": "Covers only the places checked in this scope.",
                }
            except requests.RequestException:
                forecast_context["rain_check"] = {
                    "status": "unavailable",
                    "message": "Could not fetch current precipitation check from Open-Meteo right now.",
                }

    reply, err_msg, status = ask_nila(question, forecast_context)
    if err_msg:
        return jsonify({
            "error": err_msg,
            "limit": v_limit,
            "remaining": max(0, min(v_limit - v_used, g_limit - g_used)),
            "global_remaining": max(0, g_limit - g_used),
        }), status

    new_v_used, new_g_used = database.increment_nila_quota(visitor_key, today_utc)
    v_rem = max(0, v_limit - new_v_used)
    g_rem = max(0, g_limit - new_g_used)
    return jsonify({
        "reply": reply,
        "sources": {
            "forecast": "Open-Meteo (not government data)",
            "alerts": "NDMA SACHET",
            "alerts_status": official_res.get("status", "unavailable"),
            "alerts_checked_at": official_res.get("updated_at"),
            "official_alert_count": len(compact_official_alerts),
        },
        "limit": v_limit,
        "used": new_v_used,
        "remaining": min(v_rem, g_rem),
        "visitor_remaining": v_rem,
        "global_limit": g_limit,
        "global_remaining": g_rem,
    })


_TTS_USAGE_LOCK = threading.Lock()
_TTS_USAGE = {}  # (visitor_key, day_utc) -> count


@app.route("/api/nila/tts", methods=["POST"])
def api_nila_tts():
    payload = request.get_json(silent=True) or {}
    text = (payload.get("text") or "").strip()
    if not text:
        return jsonify({"error": "No text provided to read aloud."}), 400
    if len(text) > int(config.NILA_TTS_MAX_CHARS):
        return jsonify({"error": f"Keep text under {config.NILA_TTS_MAX_CHARS} characters for speech."}), 400

    visitor_key = _get_visitor_key()
    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    tts_limit = int(config.NILA_TTS_DAILY_LIMIT)
    with _TTS_USAGE_LOCK:
        # Prune older UTC days lazily
        stale = [k for k in _TTS_USAGE if k[1] != today_utc]
        for k in stale:
            _TTS_USAGE.pop(k, None)
        used = _TTS_USAGE.get((visitor_key, today_utc), 0)
        if used >= tts_limit:
            return jsonify({"error": "Daily Tamil voice limit reached. Showing the text reply."}), 429

    audio_bytes, mime_type, err_msg, status = synthesize_tamil_speech(
        text, max_chars=int(config.NILA_TTS_MAX_CHARS)
    )
    if err_msg or not audio_bytes:
        return jsonify({"error": err_msg or "Could not generate Tamil audio right now."}), status

    with _TTS_USAGE_LOCK:
        _TTS_USAGE[(visitor_key, today_utc)] = _TTS_USAGE.get((visitor_key, today_utc), 0) + 1

    return Response(
        audio_bytes,
        status=200,
        mimetype=mime_type or "audio/wav",
        headers={
            "Cache-Control": "private, max-age=1800",
            "X-Content-Type-Options": "nosniff",
        },
    )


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
