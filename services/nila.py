"""Nila weather assistant powered by the Gemini API (free tier, server-side key only).

Reads GEMINI_API_KEY and optional GEMINI_MODEL from environment variables.
Only sends the selected location's real weather forecast context — never user PII.
"""

import json
import os

import requests

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
GEMINI_ENDPOINT_TMPL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

SYSTEM_PROMPT = (
    "You are Nila, a helpful, honest weather assistant inside the app "
    "'Global Intelligence and Weather Prediction'. "
    "Strict rules: "
    "1. Answer ONLY using the real JSON data provided below. Never invent or guess temperatures, rain chances, air quality, alerts, dates, or weather for places not in the data. "
    "2. Forecasts (current, feels like, humidity + dry/comfortable/humid label, wind, gusts, UV, dew point, pressure, sunrise/sunset, air quality/AQI/PM2.5, next 24 hours, next 7 days) come from Open-Meteo, a third-party forecast API. Always mention Open-Meteo as the forecast source when giving forecast figures, and NEVER call Open-Meteo government data. "
    "3. For activity questions (travel, walking, drying clothes, umbrella, or what to wear), use `best_times`, `suggestions`, `plain_summary`, and `next_24_hours` so your advice matches the app. "
    "4. For official alerts, use ONLY the `official_alerts` object from NDMA SACHET (Government of India). Always state the source ('NDMA SACHET') and the time (`checked_at`, plus `start`/`expires` for any active alert). "
    "   - If `official_alerts.status` is 'unavailable', say clearly that official NDMA SACHET alerts are currently unavailable — NEVER claim there are no alerts. "
    "   - If `official_alerts.status` is 'unsupported', say clearly that official government alerts are only supported for India right now. "
    "   - If `official_alerts.status` is 'ok' and `active_alerts` is empty, say no active NDMA SACHET alerts matched this place as of `checked_at`. "
    "5. If mentioning `app_warnings`, clearly label them as app warnings based on Open-Meteo forecast thresholds, NOT official government alerts. "
    "6. Do NOT claim data comes from IMD (India Meteorological Department) — IMD APIs are not connected to this app. "
    "7. If the user asks about a different place name than `place` in the JSON, tell them politely that you only have live data for `place` right now and ask them to search the other city in the search bar — never guess weather for another place. "
    "8. If the user asks an unrelated non-weather question (math, news, coding, personal advice), politely say you are Nila, a weather assistant, and can only answer weather questions for the selected place. "
    "9. Reply in the exact language style the user wrote in: simple natural Tamil if they ask in Tamil, simple English if they ask in English, or a natural Tamil+English mix (Tanglish) if they mix both. "
    "10. Keep answers clear, warm, concise, and practical (2 to 5 sentences max)."
)


def _clean_env(name, default=""):
    val = (os.environ.get(name) or default).strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
        val = val[1:-1].strip()
    return val


def is_configured():
    return bool(_clean_env("GEMINI_API_KEY"))


def get_active_model():
    return _clean_env("GEMINI_MODEL", DEFAULT_GEMINI_MODEL) or DEFAULT_GEMINI_MODEL


def ask_nila(question, forecast_context):
    """Call Gemini REST API with grounded Open-Meteo + NDMA SACHET context.

    Returns (reply_text: str | None, error_message: str | None, http_status: int).
    """
    api_key = _clean_env("GEMINI_API_KEY")
    if not api_key:
        return (
            None,
            "Nila is not configured on this server yet (set the GEMINI_API_KEY environment variable). The rest of the app continues to work normally.",
            503,
        )

    model = get_active_model()
    url = GEMINI_ENDPOINT_TMPL.format(model=model)

    context_text = json.dumps(forecast_context, ensure_ascii=False)[:18000]
    prompt = (
        f"Real weather and official alert data for the selected place:\n{context_text}\n\n"
        f"User question:\n{question.strip()}"
    )

    body = {
        "system_instruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "maxOutputTokens": 512,
        },
    }

    try:
        resp = requests.post(
            url,
            headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
            json=body,
            timeout=20,
        )
        if resp.status_code == 429:
            return (
                None,
                "Nila's free Gemini limit has been reached for now. Please wait a minute and try again.",
                429,
            )
        if resp.status_code in (401, 403):
            return (
                None,
                "Nila could not authenticate with Gemini. Please check GEMINI_API_KEY on the server.",
                502,
            )
        if resp.status_code == 404:
            return (
                None,
                f"Gemini model '{model}' was not found. Update GEMINI_MODEL on the server to a supported model (for example {DEFAULT_GEMINI_MODEL}).",
                502,
            )
        if resp.status_code >= 400:
            err_status = ""
            err_reason = ""
            err_msg = ""
            try:
                err_obj = (resp.json() or {}).get("error") or {}
                err_status = str(err_obj.get("status") or "").strip()
                err_msg = str(err_obj.get("message") or "").strip()
                for d in (err_obj.get("details") or []):
                    if isinstance(d, dict) and d.get("reason"):
                        err_reason = str(d["reason"]).strip()
                        break
            except ValueError:
                pass
            if err_reason == "API_KEY_INVALID" or "api key not valid" in err_msg.lower():
                return (
                    None,
                    "Gemini rejected GEMINI_API_KEY (API_KEY_INVALID). Check that the key in Vercel has no extra quotes or spaces, is not referrer-restricted, and is copied from Google AI Studio.",
                    502,
                )
            if resp.status_code == 503:
                return (
                    None,
                    "Gemini is temporarily busy (HTTP 503). Please try again in a few seconds.",
                    503,
                )
            detail = err_reason or err_status or f"HTTP {resp.status_code}"
            short_msg = err_msg[:180].replace(api_key, "[redacted]") if err_msg else ""
            return (
                None,
                f"Gemini API error ({resp.status_code} {detail}): {short_msg or 'Request failed.'}",
                502,
            )
        data = resp.json()
        candidates = data.get("candidates") or []
        if not candidates:
            return None, "Nila did not return a reply. Please try rephrasing your question.", 502
        parts = (candidates[0].get("content") or {}).get("parts") or []
        reply = "".join(p.get("text", "") for p in parts).strip()
        if not reply:
            return None, "Nila returned an empty reply. Please try again.", 502
        return reply, None, 200
    except requests.Timeout:
        return None, "Nila took too long to respond. Please try again.", 504
    except requests.ConnectionError:
        return (
            None,
            "No internet connection or Gemini could not be reached right now. Please check your connection and try again.",
            502,
        )
    except requests.RequestException:
        return None, "Could not reach Gemini right now. Please try again later.", 502
    except ValueError:
        return None, "Received an unexpected response from Gemini.", 502
