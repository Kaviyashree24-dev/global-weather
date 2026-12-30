# Global Intelligence and Weather Prediction

A weather web application built with **Python Flask**, **SQLite**, **HTML/CSS/JavaScript**, **Leaflet**, **Chart.js**, **scikit-learn**, **APScheduler**, **pywebpush**, and the free **Open-Meteo APIs** (Geocoding, Forecast, Historical Weather Archive, and Air Quality).

No API keys are required for Open-Meteo or OpenStreetMap map tiles.

---

## Features

1. **Home (`/`)**
   - Town and city search with autocomplete, plus **Use my location**.
   - **Calm illustrated lakeside weather scenes** (sage green, warm cream, stone grey, and warm charcoal for night/storm — no dark blue/navy) driven by real Open-Meteo `weather_code`, `is_day`, `wind`, and `temp`: sunny (closed umbrella & birds), rain/drizzle/heavy rain (open umbrella, drops & lake ripples), cloudy, windy (swaying grass/scarf & wind lines), clear night (moon, stars & lake reflection), storm (wooden shelter), extreme heat (tree shade), fog, and snow.
   - Optional **Rain sound** and **Bird sound** buttons (Web Audio API, **off by default**).
   - **Scene preview menu** and a clearly labelled **Demo mode** (`Demo: Rain`, `Demo: Storm`, `Demo: Heat`) that never saves or mixes with real weather data.
   - Respects `prefers-reduced-motion: reduce` and refreshes quietly every **15 minutes** while visible.
   - Large temperature, condition, feels like, UV index, dew point, pressure, humidity with label (`dry` / `comfortable` / `humid`), air quality (US AQI, PM2.5, PM10), plain-English summary, next 24-hour strip, 7-day forecast list, compact alert notice, **Best time to go out** (Travel / Walking / Drying clothes), and opt-in **Web Push rain notifications** (asks permission only on tap; triggers at 60%+ rain chance in the next 3 hours).
2. **World Map (`/map`)**
   - Warm-tinted OpenStreetMap tiles via Leaflet: click anywhere (including small villages) to inspect current weather and 7-day forecast, search by town name, **Use my location**, and scrub a **48-hour forecast time slider**.
   - **Anonymous user rain reports** (`It's raining here` / `Not raining`): logged-in users only after allowing location, coordinates rounded to **~1 km**, never showing usernames/emails/exact locations, labelled **"Reported by users, not verified"**, shown beside forecast rain chance, 15-minute per-user cooldown, **deleted after 1 hour**, and never used to train the model or send alerts.
3. **Insights (`/insights`)**
   - Chart.js 7-day temperature line chart and rainfall bar chart, past 30 days from Open-Meteo Historical Weather API, 5-year same-dates comparison, two-place side-by-side comparison, and **3-model Open-Meteo comparison** (`ECMWF IFS`, `NOAA GFS`, `DWD ICON`).
4. **Alerts (`/alerts`)**
   - Checks the 7-day forecast for the active place (and saved places when signed in) against configurable thresholds in `config.py` or custom user limits (**Units & limits** dialog). Clearly labelled as **app warnings, not official government alerts**.
5. **Prediction (`/prediction`)**
   - Loads saved `scikit-learn` Random Forest models trained separately by `train_model.py` beside the Open-Meteo forecast and **same-as-today baseline**.
   - **Why this prediction**: Top 5 inputs ranked by **permutation importance** on the held-out 2026 test set with simple names and a note explaining overall model behavior vs. single-day causes.
   - **Accuracy tracker**: Daily scheduled job saves tomorrow's prediction for saved places once (`INSERT OR IGNORE`, never overwriting old predictions) and verifies later against Open-Meteo estimates. Shows **"Not enough data yet"** until at least **7 verified results** exist, then shows 7-day and 30-day averages and a Chart.js comparison chart.
6. **Saved places (`/saved`)**
   - Register, sign in, and log out with SQLite and salted Werkzeug password hashes. Save, view (with live temperature & 7-day alerts), and remove favourite places, plus clearable search history scoped per user. **Search and forecasts work without signing in.**
7. **About (`/about`)**
   - Explains how the app works, data sources, measured model results, honest limitations, and direct links to Demo mode scenarios.
8. **Tamil & English**
   - Header switch (`EN | தமிழ்`) with separate language files (`i18n/en.json`, `i18n/ta.json`) remembered via cookie and `localStorage`.

---

## Setup & Running Locally

### 1. Create a virtual environment and install dependencies

```bash
cd weather_app
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

### 2. Set the Flask secret key (recommended)

```bash
export SECRET_KEY="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
```

If unset, `config.py` generates a random secret key per process (sessions reset on restart).

### 3. Train or refresh the Random Forest model (optional)

Pre-trained model files and `models/metrics.json` (including permutation importance) are already included. To retrain from `data/training_history.csv`:

```bash
.venv/bin/python train_model.py
```

Pass `--refresh` to re-download the historical CSV from Open-Meteo Archive.

### 4. Start the server

```bash
.venv/bin/python app.py
```

Open `http://127.0.0.1:5000`. Flask runs with `debug=False` and starts three background jobs via `APScheduler`:
- `giwp_rain_alert_check` — checks active Web Push rain alert subscriptions every **30 minutes**.
- `giwp_daily_accuracy_tracker` — saves tomorrow's predictions and verifies finished past days at `06:15` and `18:15 UTC` (also runnable via `.venv/bin/python -m services.tracker`).
- `giwp_prune_rain_reports` — deletes user rain reports older than **1 hour** every **15 minutes**.

For public hosting, run behind a production WSGI server (such as Gunicorn) over HTTPS.

---

## Data Sources

- **Weather, geocoding, historical archive, and air quality**: [Open-Meteo](https://open-meteo.com/) (Geocoding, Forecast, Historical Weather Archive, and Air Quality APIs — no API key required).
- **Map tiles**: [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, rendered with Leaflet.
- **Libraries**: Flask, Werkzeug, SQLite, Leaflet, Chart.js, scikit-learn, pandas, NumPy, joblib, pywebpush, APScheduler.

---

## Prediction Model Results (`2026` Test Year)

- **Training data**: `2021-01-01` to `2026-12-24` (`43,680` daily rows across `20` cities from Open-Meteo Archive).
- **Split**: Trained on `2021–2025` across `16` cities (`29,168` rows). Tested on `2026` across those `16` seen cities (`5,728` days) **and** `4` held-out cities never used in training (`Mysuru`, `Madrid`, `Chicago`, `Cape Town` — `1,432` days).
- **Rain label**: `≥ 1.0 mm` daily precipitation.

| Split (`2026`) | Max temp MAE | Min temp MAE | Rain accuracy | Rain precision | Rain recall |
| --- | --- | --- | --- | --- | --- |
| **Seen cities** (`5,728` days) | **1.73°C** (base `1.87°C`) | **1.31°C** (base `1.41°C`) | **78.3%** (base `76.1%`) | **75.5%** (base `66.9%`) | **58.7%** (base `66.8%`) |
| **New held-out cities** (`1,432` days) | **2.12°C** (base `2.21°C`) | **1.38°C** (base `1.49°C`) | **77.0%** (base `75.8%`) | **70.0%** (base `60.2%`) | **42.3%** (base `60.2%`) |

Top permutation-importance inputs on all **7,160** `2026` test rows (`n_repeats=5`):
- **High temp**: Today's high temp (`+8.36°C` error when shuffled), Low temp 2 days ago (`+0.14°C`), High temp 2 days ago (`+0.13°C`), Latitude (`+0.11°C`), Today's air pressure (`+0.08°C`).
- **Low temp**: Today's low temp (`+7.63°C`), Today's high temp (`+0.40°C`), Low temp 2 days ago (`+0.21°C`), Yesterday's low temp (`+0.14°C`), Today's rain (`+0.03°C`).
- **Rain**: Today's rain (`-6.48%` accuracy when shuffled), Today's humidity (`-1.75%`), Today's low temp (`-0.93%`), Today's air pressure (`-0.77%`), Latitude (`-0.63%`).

---

## Limitations

- **Internet required**: Live forecasts, geocoding, archive charts, air quality, and map tiles require access to Open-Meteo and OpenStreetMap. Free APIs can occasionally rate-limit (`429`) or time out.
- **Archive lag**: Open-Meteo's Historical Weather API lags roughly 5 days behind today.
- **Random Forest accuracy**: Uses only 3 days of daily features and 16 training cities; it is less accurate than global numerical weather models, and rain recall on unseen cities is `42.3%`.
- **Accuracy tracker baseline**: Compares saved predictions against **Open-Meteo estimates**, not physical weather-station readings. Real accuracy charts appear only after **7+ verified results** accumulate for saved places.
- **Web Push requirements**: Browser push alerts require HTTPS (or `localhost`) and browser notification + location permissions. Delivery depends on the user's browser push service.
- **Anonymous rain reports**: Unverified user submissions rounded to ~1 km, deleted after 1 hour, and never used to train models or send push alerts.
- **No reverse geocoding**: Clicking an arbitrary map point labels it `"Selected point"` rather than resolving a street/village name.
- **Alerts disclaimer**: Warnings are threshold checks on Open-Meteo daily forecasts — **not official government alerts**.
- **In-memory cache & fonts**: API cache (`services/cache.py`) clears on server restart. If Google Fonts is blocked offline, the app falls back to system sans-serif fonts.
