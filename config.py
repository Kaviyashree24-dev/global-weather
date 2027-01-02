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

# Nila weather assistant (Gemini free tier; no sign-in required)
# Enforces both a per-visitor UTC day cap and an overall app UTC day cap.
NILA_VISITOR_DAILY_LIMIT = int(os.environ.get("NILA_VISITOR_DAILY_LIMIT", "10"))
NILA_GLOBAL_DAILY_LIMIT = int(os.environ.get("NILA_GLOBAL_DAILY_LIMIT", "150"))
NILA_TTS_DAILY_LIMIT = int(os.environ.get("NILA_TTS_DAILY_LIMIT", "20"))
NILA_TTS_MAX_CHARS = 1200

# Map forecast rain grid (batched single Open-Meteo call, heavily cached for free-tier limits)
RAIN_GRID_ROWS = 4
RAIN_GRID_COLS = 4
RAIN_GRID_CACHE_SECONDS = 1200   # 20 minutes per quantized viewport
RAIN_GRID_MAX_FETCHES_PER_MIN = 8

# Fixed major cities list for Nila's "where is it raining now" check (1 cached Open-Meteo request)
RAIN_CHECK_CACHE_SECONDS = 600   # 10 minutes
RAIN_CHECK_CITIES = [
    # India (12)
    {"name": "Chennai", "ta_name": "சென்னை", "region": "Tamil Nadu", "country": "India", "latitude": 13.0827, "longitude": 80.2707},
    {"name": "Coimbatore", "ta_name": "கோயம்புத்தூர்", "region": "Tamil Nadu", "country": "India", "latitude": 11.0168, "longitude": 76.9558},
    {"name": "Madurai", "ta_name": "மதுரை", "region": "Tamil Nadu", "country": "India", "latitude": 9.9252, "longitude": 78.1198},
    {"name": "Bengaluru", "ta_name": "பெங்களூரு", "region": "Karnataka", "country": "India", "latitude": 12.9716, "longitude": 77.5946},
    {"name": "Hyderabad", "ta_name": "ஹைதராபாத்", "region": "Telangana", "country": "India", "latitude": 17.3850, "longitude": 78.4867},
    {"name": "Kochi", "ta_name": "கொச்சி", "region": "Kerala", "country": "India", "latitude": 9.9312, "longitude": 76.2673},
    {"name": "Mumbai", "ta_name": "மும்பை", "region": "Maharashtra", "country": "India", "latitude": 19.0760, "longitude": 72.8777},
    {"name": "Pune", "ta_name": "புனே", "region": "Maharashtra", "country": "India", "latitude": 18.5204, "longitude": 73.8567},
    {"name": "Ahmedabad", "ta_name": "அகமதாபாத்", "region": "Gujarat", "country": "India", "latitude": 23.0225, "longitude": 72.5714},
    {"name": "New Delhi", "ta_name": "புது டெல்லி", "region": "Delhi", "country": "India", "latitude": 28.6139, "longitude": 77.2090},
    {"name": "Kolkata", "ta_name": "கொல்கத்தா", "region": "West Bengal", "country": "India", "latitude": 22.5726, "longitude": 88.3639},
    {"name": "Guwahati", "ta_name": "கவுகாத்தி", "region": "Assam", "country": "India", "latitude": 26.1445, "longitude": 91.7362},
    # World (12)
    {"name": "London", "ta_name": "லண்டன்", "region": "England", "country": "United Kingdom", "latitude": 51.5074, "longitude": -0.1278},
    {"name": "Paris", "ta_name": "பாரிஸ்", "region": "Île-de-France", "country": "France", "latitude": 48.8566, "longitude": 2.3522},
    {"name": "New York", "ta_name": "நியூயார்க்", "region": "New York", "country": "United States", "latitude": 40.7128, "longitude": -74.0060},
    {"name": "San Francisco", "ta_name": "சான் பிரான்சிஸ்கோ", "region": "California", "country": "United States", "latitude": 37.7749, "longitude": -122.4194},
    {"name": "Toronto", "ta_name": "டொராண்டோ", "region": "Ontario", "country": "Canada", "latitude": 43.6532, "longitude": -79.3832},
    {"name": "São Paulo", "ta_name": "சாவோ பாலோ", "region": "São Paulo", "country": "Brazil", "latitude": -23.5505, "longitude": -46.6333},
    {"name": "Tokyo", "ta_name": "டோக்கியோ", "region": "Tokyo", "country": "Japan", "latitude": 35.6762, "longitude": 139.6503},
    {"name": "Singapore", "ta_name": "சிங்கப்பூர்", "region": "Singapore", "country": "Singapore", "latitude": 1.3521, "longitude": 103.8198},
    {"name": "Bangkok", "ta_name": "பாங்காக்", "region": "Bangkok", "country": "Thailand", "latitude": 13.7563, "longitude": 100.5018},
    {"name": "Dubai", "ta_name": "துபாய்", "region": "Dubai", "country": "United Arab Emirates", "latitude": 25.2048, "longitude": 55.2708},
    {"name": "Sydney", "ta_name": "சிட்னி", "region": "New South Wales", "country": "Australia", "latitude": -33.8688, "longitude": 151.2093},
    {"name": "Cape Town", "ta_name": "கேப் டவுன்", "region": "Western Cape", "country": "South Africa", "latitude": -33.9249, "longitude": 18.4241},
]

# All 38 Tamil Nadu district headquarters (checked in ONE cached Open-Meteo request)
TAMIL_NADU_DISTRICT_HQS = [
    {"name": "Ariyalur", "district": "Ariyalur", "ta_name": "அரியலூர்", "latitude": 11.1401, "longitude": 79.0786},
    {"name": "Chengalpattu", "district": "Chengalpattu", "ta_name": "செங்கல்பட்டு", "latitude": 12.6819, "longitude": 79.9888},
    {"name": "Chennai", "district": "Chennai", "ta_name": "சென்னை", "latitude": 13.0827, "longitude": 80.2707},
    {"name": "Coimbatore", "district": "Coimbatore", "ta_name": "கோயம்புத்தூர்", "latitude": 11.0168, "longitude": 76.9558},
    {"name": "Cuddalore", "district": "Cuddalore", "ta_name": "கடலூர்", "latitude": 11.7480, "longitude": 79.7714},
    {"name": "Dharmapuri", "district": "Dharmapuri", "ta_name": "தருமபுரி", "latitude": 12.1211, "longitude": 78.1582},
    {"name": "Dindigul", "district": "Dindigul", "ta_name": "திண்டுக்கல்", "latitude": 10.3673, "longitude": 77.9803},
    {"name": "Erode", "district": "Erode", "ta_name": "ஈரோடு", "latitude": 11.3410, "longitude": 77.7172},
    {"name": "Kallakurichi", "district": "Kallakurichi", "ta_name": "கள்ளக்குறிச்சி", "latitude": 11.7384, "longitude": 78.9639},
    {"name": "Kancheepuram", "district": "Kancheepuram", "ta_name": "காஞ்சிபுரம்", "latitude": 12.8342, "longitude": 79.7036},
    {"name": "Nagercoil", "district": "Kanniyakumari", "ta_name": "நாகர்கோவில் (கன்னியாகுமரி)", "latitude": 8.1833, "longitude": 77.4119},
    {"name": "Karur", "district": "Karur", "ta_name": "கரூர்", "latitude": 10.9601, "longitude": 78.0766},
    {"name": "Krishnagiri", "district": "Krishnagiri", "ta_name": "கிருஷ்ணகிரி", "latitude": 12.5186, "longitude": 78.2137},
    {"name": "Madurai", "district": "Madurai", "ta_name": "மதுரை", "latitude": 9.9252, "longitude": 78.1198},
    {"name": "Mayiladuthurai", "district": "Mayiladuthurai", "ta_name": "மயிலாடுதுறை", "latitude": 11.1018, "longitude": 79.6524},
    {"name": "Nagapattinam", "district": "Nagapattinam", "ta_name": "நாகப்பட்டினம்", "latitude": 10.7672, "longitude": 79.8449},
    {"name": "Namakkal", "district": "Namakkal", "ta_name": "நாமக்கல்", "latitude": 11.2189, "longitude": 78.1674},
    {"name": "Ooty", "district": "Nilgiris", "ta_name": "உதகமண்டலம் (நீலகிரி)", "latitude": 11.4102, "longitude": 76.6950},
    {"name": "Perambalur", "district": "Perambalur", "ta_name": "பெரம்பலூர்", "latitude": 11.2342, "longitude": 78.8807},
    {"name": "Pudukkottai", "district": "Pudukkottai", "ta_name": "புதுக்கோட்டை", "latitude": 10.3833, "longitude": 78.8001},
    {"name": "Ramanathapuram", "district": "Ramanathapuram", "ta_name": "இராமநாதபுரம்", "latitude": 9.3639, "longitude": 78.8395},
    {"name": "Ranipet", "district": "Ranipet", "ta_name": "ராணிப்பேட்டை", "latitude": 12.9275, "longitude": 79.3330},
    {"name": "Salem", "district": "Salem", "ta_name": "சேலம்", "latitude": 11.6643, "longitude": 78.1460},
    {"name": "Sivaganga", "district": "Sivaganga", "ta_name": "சிவகங்கை", "latitude": 9.8433, "longitude": 78.4809},
    {"name": "Tenkasi", "district": "Tenkasi", "ta_name": "தென்காசி", "latitude": 8.9594, "longitude": 77.3152},
    {"name": "Thanjavur", "district": "Thanjavur", "ta_name": "தஞ்சாவூர்", "latitude": 10.7870, "longitude": 79.1378},
    {"name": "Theni", "district": "Theni", "ta_name": "தேனி", "latitude": 10.0104, "longitude": 77.4768},
    {"name": "Thoothukudi", "district": "Thoothukudi", "ta_name": "தூத்துக்குடி", "latitude": 8.7642, "longitude": 78.1348},
    {"name": "Tiruchirappalli", "district": "Tiruchirappalli", "ta_name": "திருச்சிராப்பள்ளி", "latitude": 10.7905, "longitude": 78.7047},
    {"name": "Tirunelveli", "district": "Tirunelveli", "ta_name": "திருநெல்வேலி", "latitude": 8.7139, "longitude": 77.7567},
    {"name": "Tirupathur", "district": "Tirupathur", "ta_name": "திருப்பத்தூர்", "latitude": 12.4950, "longitude": 78.5678},
    {"name": "Tiruppur", "district": "Tiruppur", "ta_name": "திருப்பூர்", "latitude": 11.1085, "longitude": 77.3411},
    {"name": "Tiruvallur", "district": "Tiruvallur", "ta_name": "திருவள்ளூர்", "latitude": 13.1431, "longitude": 79.9089},
    {"name": "Tiruvannamalai", "district": "Tiruvannamalai", "ta_name": "திருவண்ணாமலை", "latitude": 12.2253, "longitude": 79.0747},
    {"name": "Tiruvarur", "district": "Tiruvarur", "ta_name": "திருவாரூர்", "latitude": 10.7725, "longitude": 79.6368},
    {"name": "Vellore", "district": "Vellore", "ta_name": "வேலூர்", "latitude": 12.9165, "longitude": 79.1325},
    {"name": "Viluppuram", "district": "Viluppuram", "ta_name": "விழுப்புரம்", "latitude": 11.9401, "longitude": 79.4861},
    {"name": "Virudhunagar", "district": "Virudhunagar", "ta_name": "விருதுநகர்", "latitude": 9.5680, "longitude": 77.9624},
]


