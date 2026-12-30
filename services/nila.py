"""Nila weather assistant powered by the Gemini API (free tier, server-side key only).

Reads GEMINI_API_KEY and optional GEMINI_MODEL from environment variables.
Only sends the selected location's real weather forecast context — never user PII.
"""

import json
import os

import requests

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
GEMINI_ENDPOINT_TMPL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

SYSTEM_PROMPT = (
    "You are Nila, a helpful, friendly weather assistant inside the app "
    "'Global Intelligence and Weather Prediction'. "
    "Rules: "
    "1. Answer ONLY using the real forecast JSON data provided below. Do not invent temperatures, rain chances, alerts, or dates not in the data. "
    "2. If the user asks something that is not in the forecast data, say honestly that you don't know from the available forecast data. "
    "3. Reply in the exact language style the user wrote in: simple Tamil if they ask in Tamil, simple English if they ask in English, or a natural Tamil+English mix if they mix both. "
    "4. Keep answers short, practical, and easy to read (2 to 4 sentences max). "
    "5. Remind users gently that app warnings are not official government alerts if mentioning warnings."
)


def is_configured():
    return bool((os.environ.get("GEMINI_API_KEY") or "").strip())


def ask_nila(question, forecast_context):
    """Call Gemini REST API with grounded forecast data.

    Returns (reply_text: str | None, error_message: str | None, http_status: int).
    """
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return (
            None,
            "Nila is not configured on this server yet (set the GEMINI_API_KEY environment variable). The rest of the app continues to work normally.",
            503,
        )

    model = (os.environ.get("GEMINI_MODEL") or DEFAULT_GEMINI_MODEL).strip()
    url = GEMINI_ENDPOINT_TMPL.format(model=model)

    context_text = json.dumps(forecast_context, ensure_ascii=False)[:10000]
    prompt = (
        f"Real forecast data for the selected place:\n{context_text}\n\n"
        f"User question:\n{question.strip()}"
    )

    body = {
        "system_instruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.25,
            "maxOutputTokens": 320,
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
        resp.raise_for_status()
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
    except requests.RequestException:
        return None, "Could not reach Gemini right now. Please try again later.", 502
    except ValueError:
        return None, "Received an unexpected response from Gemini.", 502
