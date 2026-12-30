"""Plain, rule-based daily suggestions from current and forecast conditions."""


def build_suggestions(weather):
    """Return a short list of practical weather notes for today."""
    current = weather.get("current", {})
    today = (weather.get("daily") or [{}])[0]
    aq = weather.get("air_quality") or {}

    notes = []

    rain_chance = max(
        current.get("rain_chance") or 0,
        today.get("rain_chance") or 0,
    )
    rain_mm = today.get("rain_mm") or 0
    if rain_chance >= 60 or rain_mm >= 5:
        notes.append(
            {
                "icon": "umbrella",
                "tone": "warn",
                "text": "Carry an umbrella. Rain is likely today.",
            }
        )
    elif rain_chance >= 30:
        notes.append(
            {
                "icon": "umbrella",
                "tone": "neutral",
                "text": "Keep a light umbrella handy for possible passing showers.",
            }
        )

    temp_max = today.get("temp_max")
    temp_now = current.get("temp")
    if temp_max is not None and temp_max >= 34:
        notes.append(
            {
                "icon": "thermometer",
                "tone": "warn",
                "text": "Very warm afternoon ahead. Drink water regularly and limit direct sun around midday.",
            }
        )
    elif temp_now is not None and temp_now <= 12:
        notes.append(
            {
                "icon": "thermometer",
                "tone": "neutral",
                "text": "Cool air outside. A warm layer or jacket will help.",
            }
        )

    wind_max = max(current.get("gusts") or 0, today.get("wind_max") or 0)
    if wind_max >= 40:
        notes.append(
            {
                "icon": "wind",
                "tone": "warn",
                "text": "Strong gusts expected. Secure loose items outdoors.",
            }
        )
    elif (current.get("wind") or 0) >= 22:
        notes.append(
            {
                "icon": "wind",
                "tone": "neutral",
                "text": "Breezy conditions today. Cycling or open travel may feel stiffer.",
            }
        )

    us_aqi = aq.get("us_aqi")
    if us_aqi is not None and us_aqi > 150:
        notes.append(
            {
                "icon": "activity",
                "tone": "warn",
                "text": f"Air quality is {aq.get('category', 'poor').lower()} (AQI {us_aqi}). Keep outdoor exertion light.",
            }
        )
    elif us_aqi is not None and us_aqi > 100:
        notes.append(
            {
                "icon": "activity",
                "tone": "neutral",
                "text": f"Moderate to sensitive air quality (AQI {us_aqi}). Sensitive people should pace outdoor time.",
            }
        )

    if not notes:
        notes.append(
            {
                "icon": "sun",
                "tone": "good",
                "text": "Calm conditions overall. Comfortable weather for regular outdoor plans.",
            }
        )

    return notes


def build_alerts(place_name, daily_rows, thresholds=None):
    """Check 7-day daily forecast rows against configured app warning limits."""
    import config

    limits = thresholds or config.ALERT_THRESHOLDS
    rain_limit = limits["heavy_rain_mm"]
    heat_limit = limits["heat_temp_c"]
    wind_limit = limits["strong_wind_kmh"]

    alerts = []
    for day in daily_rows or []:
        date_str = day.get("date", "")
        day_label = f"{day.get('day', '')}, {day.get('short_date', '')}".strip(", ")

        rain_mm = day.get("rain_mm")
        if rain_mm is not None and rain_mm >= rain_limit:
            alerts.append(
                {
                    "type": "heavy_rain",
                    "title": "Heavy rain warning",
                    "severity": "High",
                    "icon": "rain",
                    "place": place_name,
                    "date": date_str,
                    "date_label": day_label,
                    "value": f"{rain_mm:.1f} mm",
                    "threshold": f"{rain_limit} mm/day or more",
                    "tip": "Avoid waterlogged roads and low-lying areas. Keep extra travel time.",
                }
            )

        temp_max = day.get("temp_max")
        if temp_max is not None and temp_max >= heat_limit:
            alerts.append(
                {
                    "type": "heat",
                    "title": "Heat warning",
                    "severity": "High",
                    "icon": "thermometer",
                    "place": place_name,
                    "date": date_str,
                    "date_label": day_label,
                    "value": f"{temp_max}°C",
                    "raw_value": temp_max,
                    "metric": "temp_c",
                    "threshold": f"{heat_limit}°C or more",
                    "tip": "Drink water often, wear light clothing, and avoid heavy outdoor work at midday.",
                }
            )

        wind_max = day.get("wind_max")
        if wind_max is not None and wind_max >= wind_limit:
            alerts.append(
                {
                    "type": "strong_wind",
                    "title": "Strong wind warning",
                    "severity": "Moderate",
                    "icon": "wind",
                    "place": place_name,
                    "date": date_str,
                    "date_label": day_label,
                    "value": f"{wind_max} km/h",
                    "raw_value": wind_max,
                    "metric": "wind_kmh",
                    "threshold": f"{wind_limit} km/h or more",
                    "tip": "Secure loose items on balconies or roofs and watch for falling branches.",
                }
            )

    return alerts


def humidity_label(value):
    """Map relative humidity (%) to a simple comfort label."""
    if value is None:
        return ""
    if value < 35:
        return "dry"
    if value <= 65:
        return "comfortable"
    return "humid"


def build_plain_summary(weather):
    """Return a short plain-English summary built with simple rules from real data."""
    current = weather.get("current") or {}
    hourly = weather.get("hourly") or []
    daily = weather.get("daily") or []
    today = daily[0] if daily else {}

    parts = []
    condition = (current.get("condition") or "").lower()
    temp_now = current.get("temp")
    high = today.get("temp_max")
    low = today.get("temp_min")

    if condition and high is not None and low is not None:
        parts.append(f"Currently {condition} around {temp_now}°C, with a high near {high}°C and low near {low}°C today.")
    elif condition and temp_now is not None:
        parts.append(f"Currently {condition} around {temp_now}°C.")

    h_val = current.get("humidity")
    if h_val is not None:
        parts.append(f"The air feels {humidity_label(h_val)} ({h_val}% humidity).")

    # Check next 12 hours for the first meaningful rain window
    rain_hour = next(
        (h for h in hourly[:12] if (h.get("rain_chance") or 0) >= 60),
        None,
    )
    if rain_hour:
        parts.append(f"Rain is likely around {rain_hour.get('label')} ({rain_hour.get('rain_chance')}% chance).")
    else:
        max_rain = max(((h.get("rain_chance") or 0) for h in hourly[:12]), default=0)
        if max_rain >= 30:
            parts.append(f"There is a small chance of passing showers in the next 12 hours (up to {max_rain}%).")
        else:
            parts.append("No rain is likely over the next 12 hours.")

    uv = current.get("uv_index")
    if uv is not None and uv >= 6:
        parts.append(f"UV is high right now ({uv}), so shade or sunscreen helps outdoors.")

    return " ".join(parts)


def find_best_time_slot(hourly_rows, activity, rules_map=None):
    """Find the best consecutive 2-hour slot in the next 24 hours for an activity."""
    import config

    rules = (rules_map or config.ACTIVITY_RULES).get(activity)
    if not rules or not hourly_rows or len(hourly_rows) < 2:
        return {"activity": activity, "suitable": False}

    best = None
    best_score = None

    for idx in range(len(hourly_rows) - 1):
        h1 = hourly_rows[idx]
        h2 = hourly_rows[idx + 1]

        t1 = h1.get("time", "")
        t2 = h2.get("time", "")
        if len(t1) < 13 or len(t2) < 13:
            continue

        hour1 = int(t1[11:13])
        hour2 = int(t2[11:13])
        # Keep the 2-hour window within preferred activity hours
        if not (rules["start_hour"] <= hour1 <= rules["end_hour"] - 1):
            continue
        if not (rules["start_hour"] <= hour2 <= rules["end_hour"]):
            continue

        rain_chances = [h1.get("rain_chance"), h2.get("rain_chance")]
        rain_mms = [h1.get("rain_mm"), h2.get("rain_mm")]
        temps = [h1.get("temp"), h2.get("temp")]
        humidities = [h1.get("humidity"), h2.get("humidity")]
        winds = [h1.get("wind"), h2.get("wind")]

        if any(v is None for v in rain_chances + rain_mms + temps + humidities + winds):
            continue

        max_rain_chance = max(rain_chances)
        max_rain_mm = max(rain_mms)
        min_temp = min(temps)
        max_temp = max(temps)
        avg_temp = round(sum(temps) / 2, 1)
        avg_humidity = round(sum(humidities) / 2)
        max_wind = max(winds)

        # Hard suitability rules from config.ACTIVITY_RULES
        if max_rain_chance > rules["max_rain_chance"]:
            continue
        if max_rain_mm > rules["max_rain_mm"]:
            continue
        if max_wind > rules["max_wind_kmh"]:
            continue
        if min_temp < rules["min_temp_c"] or max_temp > rules["max_temp_c"]:
            continue
        if max(humidities) > rules["max_humidity"]:
            continue

        # Lower score = better slot
        temp_penalty = abs(avg_temp - rules["prefer_temp_c"]) * 1.4
        rain_penalty = max_rain_chance * 2.0 + max_rain_mm * 25.0
        if activity == "drying_clothes":
            # Mild breeze helps clothes dry; low humidity helps most
            wind_penalty = abs(max_wind - 12) * 0.5
            hum_penalty = avg_humidity * 1.1
        else:
            wind_penalty = max_wind * 0.9
            hum_penalty = avg_humidity * 0.4

        score = rain_penalty + temp_penalty + wind_penalty + hum_penalty
        if best_score is None or score < best_score:
            best_score = score
            end_hour = (hour2 + 1) % 24
            best = {
                "activity": activity,
                "suitable": True,
                "start_label": f"{hour1:02d}:00",
                "end_label": f"{end_hour:02d}:00",
                "day_label": h1.get("day_label", ""),
                "avg_temp": avg_temp,
                "max_rain_chance": int(max_rain_chance),
                "max_rain_mm": round(float(max_rain_mm), 1),
                "avg_humidity": int(avg_humidity),
                "humidity_label": humidity_label(avg_humidity),
                "max_wind": round(float(max_wind), 1),
            }

    if best is None:
        return {"activity": activity, "suitable": False}
    return best


def build_best_times(hourly_rows):
    """Compute best 2-hour windows for all configured activities."""
    return {
        "travel": find_best_time_slot(hourly_rows, "travel"),
        "walking": find_best_time_slot(hourly_rows, "walking"),
        "drying_clothes": find_best_time_slot(hourly_rows, "drying_clothes"),
    }



