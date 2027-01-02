"""Nila weather assistant powered by the Gemini API (free tier, server-side key only).

Reads GEMINI_API_KEY and optional GEMINI_MODEL from environment variables.
Only sends the selected location's real weather forecast context — never user PII.
"""

import base64
import hashlib
import io
import json
import os
import re
import threading
import time
import wave

import requests

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
DEFAULT_GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts"
DEFAULT_GEMINI_TTS_VOICE = "Kore"
GEMINI_ENDPOINT_TMPL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

_TTS_LOCK = threading.Lock()
_TTS_CACHE = {}  # sha256 -> (expires_at, audio_bytes, mime_type)
_TTS_CACHE_TTL = 1800
_TTS_CACHE_MAX = 16
_TTS_MAX_CHARS = 1200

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
    "10. Keep answers clear, warm, concise, and practical (2 to 5 sentences max). "
    "11. If `rain_check` is included in the JSON, list the places where `precipitation_mm` is above 0 along with each place's `local_check_time`. Use the exact scope phrase ('Among the Tamil Nadu places I checked', 'Among the Indian cities I checked', 'Among the cities I checked', or 'Among the nearby areas I checked') — NEVER say 'everywhere' or show other countries for an unsupported region. If none have precipitation above 0, say so clearly. Credit Open-Meteo (not government data)."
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


def get_active_tts_model():
    return _clean_env("GEMINI_TTS_MODEL", DEFAULT_GEMINI_TTS_MODEL) or DEFAULT_GEMINI_TTS_MODEL


def get_active_tts_voice():
    return _clean_env("GEMINI_TTS_VOICE", DEFAULT_GEMINI_TTS_VOICE) or DEFAULT_GEMINI_TTS_VOICE


def _parse_gemini_http_error(resp, api_key, model, default_model):
    """Extract a safe, key-redacted user error message from non-200 Gemini responses."""
    if resp.status_code == 429:
        return (
            "Nila's free Gemini limit has been reached for now. Please wait a minute and try again.",
            429,
        )
    if resp.status_code in (401, 403):
        return (
            "Nila could not authenticate with Gemini. Please check GEMINI_API_KEY on the server.",
            502,
        )
    if resp.status_code == 404:
        return (
            f"Gemini model '{model}' was not found. Update the server model setting (for example {default_model}).",
            502,
        )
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
            "Gemini rejected GEMINI_API_KEY (API_KEY_INVALID). Check that the key on the server has no extra quotes or spaces and is not referrer-restricted.",
            502,
        )
    if resp.status_code == 503:
        return (
            "Gemini is temporarily busy (HTTP 503). Please try again in a few seconds.",
            503,
        )
    detail = err_reason or err_status or f"HTTP {resp.status_code}"
    short_msg = err_msg[:180].replace(api_key, "[redacted]") if err_msg else ""
    return (
        f"Gemini API error ({resp.status_code} {detail}): {short_msg or 'Request failed.'}",
        502,
    )


def _pcm_to_wav(pcm_bytes, sample_rate=24000, channels=1, sample_width=2):
    """Wrap raw signed 16-bit little-endian PCM bytes in a standard RIFF/WAV container."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(sample_width)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def _normalize_audio_bytes(raw_bytes, mime_type):
    """Ensure audio returned by Gemini TTS is playable WAV in all browsers."""
    mime = (mime_type or "").lower()
    if raw_bytes[:4] == b"RIFF" or mime.startswith("audio/wav") or mime.startswith("audio/x-wav"):
        return raw_bytes, "audio/wav"
    if "l16" in mime or "pcm" in mime:
        m_rate = re.search(r"rate=(\d+)", mime)
        rate = int(m_rate.group(1)) if m_rate else 24000
        return _pcm_to_wav(raw_bytes, sample_rate=rate), "audio/wav"
    if mime.startswith("audio/"):
        return raw_bytes, mime.split(";", 1)[0].strip()
    return _pcm_to_wav(raw_bytes, sample_rate=24000), "audio/wav"


def synthesize_tamil_speech(text, max_chars=_TTS_MAX_CHARS):
    """Generate Tamil speech via Gemini TTS REST API (gemini-3.8-flash-lite-tts).

    Returns (audio_bytes | None, mime_type | None, error_message | None, http_status: int).
    """
    api_key = _clean_env("GEMINI_API_KEY")
    if not api_key:
        return (
            None,
            None,
            "Tamil audio is unavailable because GEMINI_API_KEY is not set on the server. Showing the text reply.",
            503,
        )

    clean_text = (text or "").strip()
    if not clean_text:
        return None, None, "No text provided to read aloud.", 400
    if len(clean_text) > max_chars:
        clean_text = clean_text[:max_chars].rsplit(" ", 1)[0].strip() or clean_text[:max_chars]

    model = get_active_tts_model()
    voice = get_active_tts_voice()
    cache_key = hashlib.sha256(f"{model}|{voice}|{clean_text}".encode("utf-8")).hexdigest()
    now = time.time()

    with _TTS_LOCK:
        cached = _TTS_CACHE.get(cache_key)
        if cached and cached[0] > now:
            return cached[1], cached[2], None, 200
        # Drop expired entries cleanly
        expired = [k for k, v in _TTS_CACHE.items() if v[0] <= now]
        for k in expired:
            _TTS_CACHE.pop(k, None)

    url = GEMINI_ENDPOINT_TMPL.format(model=model)
    body = {
        "contents": [
            {
                "parts": [
                    {
                        "text": clean_text,
                        "speechMetadata": {"style": "warm, clear, and natural"},
                    }
                ]
            }
        ],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {
                    "prebuiltVoiceConfig": {
                        "voiceName": voice,
                    }
                }
            },
        },
    }

    try:
        resp = requests.post(
            url,
            headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
            json=body,
            timeout=25,
        )
        if resp.status_code >= 400:
            msg, code = _parse_gemini_http_error(resp, api_key, model, DEFAULT_GEMINI_TTS_MODEL)
            return None, None, msg, code

        data = resp.json()
        candidates = data.get("candidates") or []
        parts = ((candidates[0].get("content") or {}).get("parts") or []) if candidates else []
        audio_part = None
        for part in parts:
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                audio_part = inline
                break
        if not audio_part:
            return None, None, "Gemini TTS did not return audio data. Showing the text reply.", 502

        raw_bytes = base64.b64decode(audio_part["data"])
        mime_type = audio_part.get("mimeType") or audio_part.get("mime_type") or ""
        audio_bytes, out_mime = _normalize_audio_bytes(raw_bytes, mime_type)

        with _TTS_LOCK:
            if len(_TTS_CACHE) >= _TTS_CACHE_MAX:
                oldest_key = min(_TTS_CACHE.items(), key=lambda kv: kv[1][0])[0]
                _TTS_CACHE.pop(oldest_key, None)
            _TTS_CACHE[cache_key] = (now + _TTS_CACHE_TTL, audio_bytes, out_mime)

        return audio_bytes, out_mime, None, 200
    except requests.Timeout:
        return None, None, "Tamil voice generation timed out. Showing the text reply.", 504
    except requests.ConnectionError:
        return None, None, "No internet connection to generate Tamil audio. Showing the text reply.", 502
    except (requests.RequestException, ValueError, KeyError, IndexError):
        return None, None, "Could not generate Tamil audio right now. Showing the text reply.", 502


# ---------- "Where is it raining now" / "near me" intent & formatter ----------

WEATHER_CODE_TA = {
    0: "தெளிவான வானம்",
    1: "பெரும்பாலும் தெளிவு",
    2: "பகுதி மேகமூட்டம்",
    3: "மேகமூட்டம்",
    45: "பனிமூட்டம்",
    48: "உறைபனி மூட்டம்",
    51: "லேசான தூறல்",
    53: "தூறல்",
    55: "அதிக தூறல்",
    56: "உறை தூறல்",
    57: "அதிக உறை தூறல்",
    61: "லேசான மழை",
    63: "மழை",
    65: "கனமழை",
    66: "உறை மழை",
    67: "கன உறை மழை",
    71: "லேசான பனிப்பொழிவு",
    73: "பனிப்பொழிவு",
    75: "கன பனிப்பொழிவு",
    77: "பனித் துகள்கள்",
    80: "லேசான மழைத் தூறல்",
    81: "மழைப் பொழிவு",
    82: "கனமழைப் பொழிவு",
    85: "லேசான பனி மழை",
    86: "கன பனி மழை",
    95: "இடி மின்னலுடன் மழை",
    96: "ஆலங்கட்டி மழையுடன் இடி",
    99: "கடுமையான இடி மின்னல் மழை",
}

DIRECTION_TA = {
    "N": "வடக்கு",
    "NE": "வடகிழக்கு",
    "E": "கிழக்கு",
    "SE": "தென்கிழக்கு",
    "S": "தெற்கு",
    "SW": "தென்மேற்கு",
    "W": "மேற்கு",
    "NW": "வடமேற்கு",
}

_TAMIL_RE = re.compile(r"[\u0B80-\u0BFF]")

_PAST_OR_FUTURE_MARKERS = (
    "tomorrow",
    "yesterday",
    "next week",
    "this week",
    "last week",
    "forecast for",
    "7 day",
    "7-day",
    "நாளை",
    "நேற்று",
    "அடுத்த வாரம்",
    "இந்த வாரம்",
    "நாளைய",
)

_NEARBY_MARKERS = (
    "near me",
    "nearby",
    "in my area",
    "around me",
    "around here",
    "close to me",
    "near this place",
    "near my location",
    "nearby town",
    "nearby city",
    "nearby cities",
    "nearby place",
    "nearby area",
    "என் அருகில்",
    "எனக்கு அருகில்",
    "என் பக்கத்தில்",
    "அருகில்",
    "அருகிலுள்ள",
    "அருகாமையில்",
    "சுற்றி",
    "சுற்றியுள்ள",
    "பக்கத்தில்",
    "en arukil",
    "en arugil",
    "arugil",
    "arukil",
    "pakathula",
    "pakathil",
)

_RAIN_WORD_RE = re.compile(
    r"(rain|raining|rainfall|shower|showers|drizzle|precip|precipitation|mazhai|mazha|மழை|தூறல்|சாரல்)",
    re.IGNORECASE,
)

_GLOBAL_RAIN_PHRASES = (
    "where is it raining",
    "where's it raining",
    "wheres it raining",
    "where is raining",
    "where it is raining",
    "where is rain",
    "where does it rain",
    "where rain is",
    "which cities are raining",
    "which city is raining",
    "which places are raining",
    "which place is raining",
    "which districts are raining",
    "which district is raining",
    "cities where it is raining",
    "places where it is raining",
    "districts where it is raining",
    "cities raining",
    "places raining",
    "raining anywhere",
    "rain anywhere",
    "where in ",
    "raining in ",
    "raining right now",
    "raining across",
    "current rain cities",
    "எங்கு மழை",
    "எங்கே மழை",
    "எங்கெல்லாம் மழை",
    "எங்காவது மழை",
    "எந்த நகரங்களில் மழை",
    "எந்த நகரத்தில் மழை",
    "எந்த மாவட்டங்களில் மழை",
    "எந்த மாவட்டத்தில் மழை",
    "எந்த ஊரில் மழை",
    "எந்த ஊர்களில் மழை",
    "எந்த இடங்களில் மழை",
    "எந்த இடத்தில் மழை",
    "மழை எங்கு",
    "மழை எங்கே",
    "மழை பெய்யும் நகரங்கள்",
    "மழை பெய்யும் இடங்கள்",
    "மழை பெய்யும் மாவட்டங்கள்",
    "enga mazhai",
    "engae mazhai",
    "engellam mazhai",
    "enga mazha",
    "entha city",
    "entha oor",
    "entha idam",
    "entha district",
    "entha mavattam",
)

_TAMIL_NADU_ALIASES = (
    "tamil nadu",
    "tamilnadu",
    "tamizh nadu",
    "tamizhnadu",
    "tamilnaadu",
    "தமிழ்நாடு",
    "தமிழ் நாடு",
    "தமிழ்நாட்டில்",
    "தமிழ் நாட்டில்",
    "தமிழ்நாட்டின்",
    "தமிழகம்",
    "தமிழகத்தில்",
    "தமிழக",
)
_TN_WORD_RE = re.compile(r"\btn\b", re.IGNORECASE)

_INDIA_ALIASES = (
    "india",
    "bharat",
    "bharath",
    "இந்தியா",
    "இந்தியாவில்",
    "இந்தியாவின்",
    "இந்திய",
)

_WORLD_ALIASES = (
    "world",
    "the world",
    "worldwide",
    "global",
    "globally",
    "earth",
    "all cities",
    "உலகம்",
    "உலகில்",
    "உலகளவில்",
    "உலகின்",
)

_NON_REGION_EN = {
    "now", "right now", "today", "currently", "present", "the moment",
    "this moment", "real time", "realtime", "total", "general", "area",
    "my area", "this area", "the world", "world", "all", "anywhere",
    "here", "there", "the morning", "the afternoon", "the evening",
    "the night", "morning", "afternoon", "evening", "night", "rain",
    "the rain", "a storm", "the forecast",
}

_FILLER_TAIL_RE = re.compile(
    r"\s+(?:right\s+now|at\s+the\s+moment|currently|today|now|tonight|please|right|raining|rain|list|places|cities|districts|state)\b.*$",
    re.IGNORECASE,
)

_EN_IN_REGION_RE = re.compile(
    r"\b(?:in|across|around)\s+([a-zA-Z][a-zA-Z\s.\-]{1,40})",
    re.IGNORECASE,
)

_TA_LOCATIVE_RE = re.compile(r"([\u0B80-\u0BFF]+?)(?:வில்|யில்|இல்|லில்|ட்டில்|ில்|ல்)(?=\s|$|[?,.:!])")
_TA_NON_REGIONS = {
    "எங்கு", "எங்கே", "தற்போது", "இப்போது", "இன்று", "உலக", "உலகள",
    "அருக", "அருகி", "பக்கத்த", "பக்கத்தி", "சுற்ற", "சுற்றி",
    "இடங்க", "இடங்கி", "நகரங்க", "நகரங்கி", "மாவட்டங்க", "மாவட்டங்கி",
    "ஊர்க", "ஊர்கி", "மொத்த", "மழை", "வானிலை", "எந்த", "அந்த", "இந்த",
    "இத", "அத", "எத", "இங்கு", "அங்கு", "நாளை", "நேற்று",
}
_TA_NON_REGION_WORDS = {
    "அருகில்", "அருகாமையில்", "பக்கத்தில்", "இடங்களில்", "இடத்தில்",
    "நகரங்களில்", "நகரத்தில்", "மாவட்டங்களில்", "மாவட்டத்தில்",
    "ஊர்களில்", "ஊரில்", "இதில்", "அதில்", "எதில்", "பகுதியில்",
    "பகுதிகளில்", "உள்ளூர்", "நேரத்தில்", "மொத்தத்தில்", "காலத்தில்",
}

_COMPOUND_OTHER_TOPICS = (
    "uv",
    "aqi",
    "air quality",
    "predict",
    "model",
    "wear",
    "umbrella",
    "clothes",
    "drying",
    "walk",
    "travel",
    "alert",
    "warning",
    "sachet",
    "humidity",
    "pressure",
    "wind",
    "குடை",
    "உடை",
    "துணி",
    "நடை",
    "பயணம்",
    "எச்சரிக்கை",
    "காற்றின் தரம்",
    "ஈரப்பதம்",
    "காற்று",
)


def _extract_region_mention(q_raw, q_lower):
    """Classify an explicit state/country mention into ('tamil_nadu'|'india'|'all'|'unsupported'|None, label)."""
    if any(alias in q_lower for alias in _TAMIL_NADU_ALIASES) or _TN_WORD_RE.search(q_raw):
        return "tamil_nadu", "Tamil Nadu"

    # Extract explicit English "in <Region>" / "across <Region>" candidate first so
    # e.g. "in Kerala, India" checks unsupported Kerala instead of broadening to all of India.
    for m in _EN_IN_REGION_RE.finditer(q_raw):
        raw_chunk = re.sub(r"^(?:the|state\s+of|country\s+of)\s+", "", m.group(1).strip(), flags=re.IGNORECASE)
        raw_chunk = _FILLER_TAIL_RE.sub("", raw_chunk).strip(" ?.,!:-")
        if not raw_chunk:
            continue
        low_chunk = raw_chunk.lower()
        if low_chunk in _NON_REGION_EN or low_chunk.startswith(("next ", "last ", "this ", "my ")):
            continue
        if any(alias in low_chunk for alias in _TAMIL_NADU_ALIASES) or low_chunk == "tn":
            return "tamil_nadu", "Tamil Nadu"
        if low_chunk in ("world", "the world", "worldwide", "global", "earth"):
            return "all", "world"
        if low_chunk in ("india", "bharat", "bharath"):
            return "india", "India"
        # Clean common trailing "india" in "Kerala, India" -> show "Kerala"
        clean_label = re.sub(r",?\s*india$", "", raw_chunk, flags=re.IGNORECASE).strip(" ,")
        if clean_label:
            return "unsupported", clean_label

    # Tamil locative form like "கேரளாவில்", "கர்நாடகாவில்", "இலங்கையில்"
    for m in _TA_LOCATIVE_RE.finditer(q_raw):
        full_word = m.group(0).strip()
        stem = m.group(1).strip()
        if not stem or full_word in _TA_NON_REGION_WORDS or stem in _TA_NON_REGIONS or len(stem) < 2:
            continue
        if any(a in full_word for a in ("தமிழ்நா", "தமிழக")):
            return "tamil_nadu", "Tamil Nadu"
        if any(a in full_word for a in ("இந்திய",)):
            return "india", "India"
        if "உலக" in full_word:
            return "all", "world"
        return "unsupported", stem

    if any(alias in q_lower for alias in _INDIA_ALIASES):
        return "india", "India"
    if any(alias in q_lower for alias in _WORLD_ALIASES):
        return "all", "world"
    return None, ""


def detect_rain_check_intent(question):
    """Detect whether the user is asking 'where is it raining now', in a region/state, or 'near me'.

    Returns None if not a multi-place rain-check query, else a dict:
        {
            "mode": "cities" | "nearby",
            "region_key": "tamil_nadu" | "india" | "all" | "nearby" | "unsupported",
            "region_label": str,
            "lang": "en" | "ta",
            "is_compound": bool,
        }
    """
    q_raw = (question or "").strip()
    if not q_raw:
        return None
    q = q_raw.lower()

    # Do not intercept past/future questions (let Gemini handle forecasts normally)
    if any(m in q for m in _PAST_OR_FUTURE_MARKERS):
        return None

    has_rain = bool(_RAIN_WORD_RE.search(q))
    if not has_rain:
        return None

    is_nearby = any(m in q for m in _NEARBY_MARKERS)
    is_global = any(p in q for p in _GLOBAL_RAIN_PHRASES)

    # Extra Tamil pattern: "எங்கு" / "எங்கே" / "எந்த" combined with "மழை"
    if not is_global and any(w in q for w in ("எங்கு", "எங்கே", "எங்கெல்லாம்", "எங்காவது", "எந்த நகர", "எந்த மாவட்ட", "எந்த ஊர்", "எந்த இட")):
        is_global = True

    # Also match direct "Tamilnadu rain now?" / "தமிழ்நாட்டில் மழை பெய்கிறதா?"
    region_key, region_label = _extract_region_mention(q_raw, q)
    is_single_place_yesno = (
        ("where" not in q)
        and ("which" not in q)
        and ("எங்கு" not in q)
        and ("எங்கே" not in q)
        and ("எந்த" not in q)
        and ("anywhere" not in q)
        and ("cities" not in q)
        and ("places" not in q)
        and ("districts" not in q)
        and (region_key not in ("tamil_nadu", "india", "all"))
    )
    if is_single_place_yesno and not is_nearby:
        return None

    if not (is_nearby or is_global or region_key == "tamil_nadu"):
        return None

    lang = "ta" if _TAMIL_RE.search(q_raw) else "en"
    is_compound = any(t in q for t in _COMPOUND_OTHER_TOPICS)

    if is_nearby and region_key not in ("tamil_nadu", "india", "unsupported"):
        return {
            "mode": "nearby",
            "region_key": "nearby",
            "region_label": "",
            "lang": lang,
            "is_compound": is_compound,
        }

    if region_key is None:
        region_key, region_label = "all", "world"

    return {
        "mode": "cities",
        "region_key": region_key,
        "region_label": region_label,
        "lang": lang,
        "is_compound": is_compound,
    }


def _fmt_mm(value):
    if value is None:
        return "0"
    txt = f"{float(value):.2f}".rstrip("0").rstrip(".")
    return txt or "0"


def _fmt_coords_short(lat, lon):
    ns = "N" if float(lat) >= 0 else "S"
    ew = "E" if float(lon) >= 0 else "W"
    return f"{abs(float(lat)):.2f}°{ns}, {abs(float(lon)):.2f}°{ew}"


def format_unsupported_region_reply(region_label, lang="en"):
    """Honest reply when the user asks about a state/country with no multi-place rain list."""
    name = (region_label or ("that region" if lang == "en" else "அந்தப் பகுதி")).strip()
    if lang == "ta":
        return (
            f"மன்னிக்கவும், \"{name}\" பகுதிக்கான பல-இட மழைப் பட்டியல் இப்போது ஆதரிக்கப்படவில்லை. "
            f"தற்போது தமிழ்நாடு (38 மாவட்டத் தலைமையிடங்கள்), இந்தியா (12 முக்கிய நகரங்கள்), "
            f"24 முக்கிய நகரங்கள் (இந்தியா + உலகம்), அல்லது உங்கள் இடத்திற்கு அருகிலுள்ள பகுதிகளை மட்டுமே சரிபார்க்க முடியும். "
            f"\"{name}\" வானிலையைப் பார்க்க, தேடல் பட்டியில் அங்குள்ள ஒரு நகரம் அல்லது ஊரைத் தேடுங்கள்."
        )
    return (
        f"Sorry, multi-place rain checks for \"{name}\" are not supported yet, so I won't show results from other countries. "
        f"Right now I can check Tamil Nadu (38 district headquarters), India (12 major cities), "
        f"the 24-city India + world list, or nearby areas around your selected place. "
        f"To check {name}, please search a specific city or town there in the search bar."
    )


def format_rain_check_reply(data, intent, place_name=""):
    """Build a strictly grounded EN or TA reply for a rain-check query.

    Rules enforced by construction:
    - Lists places where precipitation_mm > 0 with local check time (e.g. '11:15 AM IST').
    - Uses exact scope phrase ('Among the Tamil Nadu places I checked', etc.) — never 'everywhere'.
    - Never shows other countries for an unsupported region.
    - States clearly when none are raining.
    - Credits Open-Meteo as a third-party forecast API (not government data).
    """
    intent = intent or {}
    lang = intent.get("lang", "en")
    mode = intent.get("mode", "cities")
    region_key = intent.get("region_key", "all")

    if region_key == "unsupported":
        return format_unsupported_region_reply(intent.get("region_label", ""), lang=lang)

    all_items = list((data or {}).get("cities") or [])
    if mode == "cities" and region_key == "india":
        checked = [c for c in all_items if c.get("is_india")]
    else:
        checked = all_items

    raining = sorted(
        [c for c in checked if (c.get("precipitation_mm") or 0.0) > 0],
        key=lambda x: (-(x.get("precipitation_mm") or 0.0), x.get("name") or x.get("distance_km") or 0),
    )
    total = len(checked)
    checked_ist = (data or {}).get("checked_at_ist") or ""
    checked_utc = ((data or {}).get("checked_at_utc") or "").replace("T", " ").replace("+00:00", " UTC")
    checked_display = checked_ist or checked_utc

    if mode == "nearby":
        target = place_name or ("தேர்ந்தெடுக்கப்பட்ட இடம்" if lang == "ta" else "the selected place")
        ref_time = (data or {}).get("local_check_time") or (data or {}).get("checked_at_local") or checked_display
        if lang == "ta":
            if not raining:
                return (
                    f"நான் {target} அருகில் சரிபார்த்த {total} பகுதிகளில் (சுமார் 55–70 கி.மீ.) "
                    f"தற்போது 0 மி.மீ.-க்கு மேல் மழை பதிவாகவில்லை.\n"
                    f"சரிபார்த்த நேரம்: {ref_time} · ஆதாரம்: Open-Meteo (அரசு தரவு அல்ல)."
                )
            place_word = "இடத்தில்" if len(raining) == 1 else "இடங்களில்"
            lines = [
                f"நான் {target} அருகில் சரிபார்த்த {total} பகுதிகளில் (சுமார் 55–70 கி.மீ.) "
                f"தற்போது {len(raining)} {place_word} மழை (0 மி.மீ.-க்கு மேல்) பதிவாகியுள்ளது:"
            ]
            for p in raining:
                d_ta = DIRECTION_TA.get(p.get("direction", ""), p.get("direction", ""))
                dist = p.get("distance_km")
                loc_label = (
                    f"{p['name']} ({d_ta}, ~{dist} கி.மீ.)"
                    if p.get("name")
                    else f"{target} {d_ta} திசை (~{dist} கி.மீ., {_fmt_coords_short(p['latitude'], p['longitude'])})"
                )
                cond_ta = WEATHER_CODE_TA.get(p.get("weather_code"), p.get("condition") or "மழை")
                t_str = p.get("local_check_time") or ref_time
                lines.append(f"• {loc_label} — {_fmt_mm(p.get('precipitation_mm'))} மி.மீ. ({cond_ta}, {t_str})")
            lines.append("இது நான் சரிபார்த்த அருகிலுள்ள பகுதிகளின் தகவல் மட்டுமே · ஆதாரம்: Open-Meteo (அரசு தரவு அல்ல).")
            return "\n".join(lines)

        if not raining:
            return (
                f"Among the {total} nearby areas I checked around {target} (about 55–70 km away), "
                f"none show precipitation above 0 mm right now.\n"
                f"Checked at {ref_time} · Source: Open-Meteo (not government data)."
            )
        word = "area" if len(raining) == 1 else "areas"
        verb = "shows" if len(raining) == 1 else "show"
        lines = [
            f"Among the {total} nearby areas I checked around {target} (about 55–70 km away), "
            f"{len(raining)} {word} {verb} precipitation above 0 mm right now:"
        ]
        for p in raining:
            direction = p.get("direction", "")
            dist = p.get("distance_km")
            loc_label = (
                f"{p['name']} ({direction}, ~{dist} km)"
                if p.get("name")
                else f"{direction} of {target} (~{dist} km, {_fmt_coords_short(p['latitude'], p['longitude'])})"
            )
            t_str = p.get("local_check_time") or ref_time
            cond = p.get("condition") or "Rain"
            lines.append(f"• {loc_label} — {_fmt_mm(p.get('precipitation_mm'))} mm ({cond}, {t_str})")
        lines.append("This covers only the nearby areas I checked · Source: Open-Meteo (not government data).")
        return "\n".join(lines)

    # Tamil Nadu 38 district headquarters scope
    if region_key == "tamil_nadu":
        if lang == "ta":
            if not raining:
                return (
                    f"நான் சரிபார்த்த தமிழ்நாடு இடங்களில் ({total} மாவட்டத் தலைமையிடங்கள்), "
                    f"தற்போது 0 மி.மீ.-க்கு மேல் மழை பதிவாகவில்லை.\n"
                    f"சரிபார்த்த நேரம்: {checked_display} · ஆதாரம்: Open-Meteo (அரசு தரவு அல்ல)."
                )
            place_word = "இடத்தில்" if len(raining) == 1 else "இடங்களில்"
            lines = [
                f"நான் சரிபார்த்த தமிழ்நாடு இடங்களில் ({total} மாவட்டத் தலைமையிடங்கள்), "
                f"தற்போது {len(raining)} {place_word} மழை (0 மி.மீ.-க்கு மேல்) பதிவாகியுள்ளது:"
            ]
            for c in raining:
                c_name = c.get("ta_name") or c.get("name") or ""
                cond_ta = WEATHER_CODE_TA.get(c.get("weather_code"), c.get("condition") or "மழை")
                t_str = c.get("local_check_time") or checked_display
                lines.append(f"• {c_name} — {_fmt_mm(c.get('precipitation_mm'))} மி.மீ. ({cond_ta}, {t_str})")
            lines.append(f"சரிபார்த்த நேரம்: {checked_display}. இது நான் சரிபார்த்த தமிழ்நாடு இடங்களின் தகவல் மட்டுமே · ஆதாரம்: Open-Meteo (அரசு தரவு அல்ல).")
            return "\n".join(lines)

        if not raining:
            return (
                f"Among the Tamil Nadu places I checked ({total} district headquarters), "
                f"none show precipitation above 0 mm right now.\n"
                f"Checked at {checked_display} · Source: Open-Meteo (not government data)."
            )
        word = "place" if len(raining) == 1 else "places"
        verb = "shows" if len(raining) == 1 else "show"
        lines = [
            f"Among the Tamil Nadu places I checked ({total} district headquarters), "
            f"{len(raining)} {word} {verb} precipitation above 0 mm right now:"
        ]
        for c in raining:
            dist_name = c.get("district") or ""
            label = f"{c['name']} ({dist_name})" if dist_name and dist_name != c.get("name") else c["name"]
            t_str = c.get("local_check_time") or checked_display
            cond = c.get("condition") or "Rain"
            lines.append(f"• {label} — {_fmt_mm(c.get('precipitation_mm'))} mm ({cond}, {t_str})")
        lines.append(f"Checked at {checked_display}. This covers only the Tamil Nadu places I checked · Source: Open-Meteo (not government data).")
        return "\n".join(lines)

    # Cities scope (India subset or India + World)
    if lang == "ta":
        if region_key == "india":
            scope_text = f"நான் சரிபார்த்த {total} இந்திய நகரங்களில்"
        else:
            india_n = sum(1 for c in checked if c.get("is_india"))
            world_n = total - india_n
            scope_text = f"நான் சரிபார்த்த {total} நகரங்களில் (இந்தியாவில் {india_n}, உலகளவில் {world_n})"
        if not raining:
            return (
                f"{scope_text}, தற்போது 0 மி.மீ.-க்கு மேல் மழை பதிவாகவில்லை.\n"
                f"சரிபார்த்த நேரம்: {checked_display} · ஆதாரம்: Open-Meteo (அரசு தரவு அல்ல)."
            )
        city_word = "நகரத்தில்" if len(raining) == 1 else "நகரங்களில்"
        lines = [f"{scope_text}, தற்போது {len(raining)} {city_word} மழை (0 மி.மீ.-க்கு மேல்) பதிவாகியுள்ளது:"]
        for c in raining:
            c_name = c.get("ta_name") or c.get("name") or ""
            cond_ta = WEATHER_CODE_TA.get(c.get("weather_code"), c.get("condition") or "மழை")
            t_str = c.get("local_check_time") or checked_display
            lines.append(f"• {c_name} — {_fmt_mm(c.get('precipitation_mm'))} மி.மீ. ({cond_ta}, {t_str})")
        lines.append(f"சரிபார்த்த நேரம்: {checked_display}. இது நான் சரிபார்த்த நகரங்களின் தகவல் மட்டுமே · ஆதாரம்: Open-Meteo (அரசு தரவு அல்ல).")
        return "\n".join(lines)

    if region_key == "india":
        scope_text = f"Among the {total} Indian cities I checked"
    else:
        india_n = sum(1 for c in checked if c.get("is_india"))
        world_n = total - india_n
        scope_text = f"Among the {total} cities I checked ({india_n} in India and {world_n} around the world)"

    if not raining:
        return (
            f"{scope_text}, none show precipitation above 0 mm right now.\n"
            f"Checked at {checked_display} · Source: Open-Meteo (not government data)."
        )
    word = "city" if len(raining) == 1 else "cities"
    verb = "shows" if len(raining) == 1 else "show"
    lines = [f"{scope_text}, {len(raining)} {word} {verb} precipitation above 0 mm right now:"]
    for c in raining:
        city_label = f"{c['name']}, {c['country']}" if c.get("country") and c.get("country") != c.get("name") else c["name"]
        t_str = c.get("local_check_time") or checked_display
        cond = c.get("condition") or "Rain"
        lines.append(f"• {city_label} — {_fmt_mm(c.get('precipitation_mm'))} mm ({cond}, {t_str})")
    lines.append(f"Checked at {checked_display}. This covers only the cities I checked · Source: Open-Meteo (not government data).")
    return "\n".join(lines)


