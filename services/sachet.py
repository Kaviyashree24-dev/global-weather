"""NDMA SACHET official government alerts client (RSS + CAP 1.2 XML) with ETag caching.

Source: https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml
Follows NDMA's CAP XML Feed Integration Guide for Agencies by sending
If-None-Match (ETag) headers on both the RSS feed and individual CAP XML files.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import re
import threading
import time
import xml.etree.ElementTree as ET

import requests

SACHET_RSS_URL = "https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml"
SACHET_PORTAL_URL = "https://sachet.ndma.gov.in/"
REQUEST_HEADERS = {
    "User-Agent": "GlobalIntelligenceWeatherPrediction/1.0 (+https://sachet.ndma.gov.in/)",
    "Accept": "application/rss+xml, application/xml, text/xml, text/html;q=0.8",
}
CAP_LINK_RE = re.compile(
    r"https?://sachet\.ndma\.gov\.in/cap_public_website/FetchXMLFile\?identifier=[A-Za-z0-9_-]+"
)

_LOCK = threading.Lock()
_RSS_CACHE = {"etag": None, "body": None, "checked_at": 0.0, "last_updated": None}
_CAP_CACHE = {}  # url -> {"etag": str|None, "alert": dict|None, "checked_at": float}
RSS_TTL_SECONDS = 300   # re-validate RSS with ETag every 5 minutes
CAP_TTL_SECONDS = 600   # re-validate individual CAP XML with ETag every 10 minutes
MAX_CAP_ITEMS = 30


def is_in_india(lat, lon, country=""):
    """Check whether coordinates or geocoded country belong to India."""
    c = (country or "").strip().lower()
    if c:
        return "india" in c or c in ("in", "ind")
    if lat is None or lon is None:
        return False
    return 6.5 <= float(lat) <= 37.5 and 68.0 <= float(lon) <= 97.5


def _local_tag(tag):
    """Strip XML namespace prefix like {urn:oasis:names:tc:emergency:cap:1.2}."""
    if "}" in tag:
        return tag.split("}", 1)[1]
    return tag


def _child_text(elem, name):
    for child in elem:
        if _local_tag(child.tag) == name and child.text:
            return child.text.strip()
    return ""


def _parse_iso_dt(value):
    if not value:
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _extract_cap_urls(raw_text):
    """Extract FetchXMLFile URLs from either raw RSS XML or SACHET's HTML-rendered feed."""
    urls = []
    seen = set()

    # Try standard RSS XML parsing first
    try:
        root = ET.fromstring(raw_text)
        for elem in root.iter():
            if _local_tag(elem.tag) == "link" and elem.text:
                link = elem.text.strip()
                if "FetchXMLFile?identifier=" in link and link not in seen:
                    seen.add(link)
                    urls.append(link)
    except ET.ParseError:
        pass

    # Fallback / supplement for SACHET's HTML XSLT response
    if not urls:
        for match in CAP_LINK_RE.findall(raw_text):
            if match not in seen:
                seen.add(match)
                urls.append(match)

    return urls[:MAX_CAP_ITEMS]


def _parse_cap_xml(xml_text, source_url):
    """Parse one CAP 1.2 alert XML document into a clean dict."""
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return None

    if _local_tag(root.tag) != "alert":
        return None

    identifier = _child_text(root, "identifier")
    sender = _child_text(root, "sender")
    sent = _child_text(root, "sent")
    status = _child_text(root, "status")
    msg_type = _child_text(root, "msgType")
    references_raw = _child_text(root, "references")

    ref_ids = []
    if references_raw:
        # Format: "sender,identifier,sent sender2,identifier2,sent2"
        for token in references_raw.split():
            parts = token.split(",")
            if len(parts) >= 2 and parts[1].strip():
                ref_ids.append(parts[1].strip())

    # Prefer English (en-IN / en) info block, otherwise first info block
    infos = [c for c in root if _local_tag(c.tag) == "info"]
    chosen_info = None
    for info in infos:
        lang = _child_text(info, "language").lower()
        if lang.startswith("en"):
            chosen_info = info
            break
    if chosen_info is None and infos:
        chosen_info = infos[0]

    event = ""
    severity = ""
    urgency = ""
    certainty = ""
    effective = ""
    onset = ""
    expires = ""
    headline = ""
    description = ""
    instruction = ""
    sender_name = sender
    areas = []

    if chosen_info is not None:
        event = _child_text(chosen_info, "event")
        severity = _child_text(chosen_info, "severity")
        urgency = _child_text(chosen_info, "urgency")
        certainty = _child_text(chosen_info, "certainty")
        effective = _child_text(chosen_info, "effective")
        onset = _child_text(chosen_info, "onset")
        expires = _child_text(chosen_info, "expires")
        headline = _child_text(chosen_info, "headline")
        description = _child_text(chosen_info, "description")
        instruction = _child_text(chosen_info, "instruction")
        sn = _child_text(chosen_info, "senderName")
        if sn:
            sender_name = sn
        for area in chosen_info:
            if _local_tag(area.tag) == "area":
                desc = _child_text(area, "areaDesc")
                if desc:
                    areas.append(desc)

    return {
        "identifier": identifier,
        "sender": sender,
        "agency": sender_name or sender or "NDMA SACHET",
        "sent": sent,
        "status": status,
        "msg_type": msg_type or "Alert",
        "references": ref_ids,
        "event": event or headline or "Official alert",
        "severity": severity or "Unknown",
        "urgency": urgency,
        "certainty": certainty,
        "start": onset or effective or sent,
        "expires": expires,
        "headline": headline,
        "description": description,
        "instruction": instruction,
        "area": ", ".join(areas),
        "source_url": source_url,
    }


def _fetch_cap_item(url):
    """Fetch and parse one CAP XML alert using ETag caching."""
    now = time.time()
    with _LOCK:
        entry = _CAP_CACHE.get(url)
        if entry and (now - entry["checked_at"]) < CAP_TTL_SECONDS:
            return entry["alert"]
        etag = entry["etag"] if entry else None

    headers = dict(REQUEST_HEADERS)
    if etag:
        headers["If-None-Match"] = etag

    try:
        resp = requests.get(url, headers=headers, timeout=10)
        if resp.status_code == 304 and entry is not None:
            with _LOCK:
                _CAP_CACHE[url]["checked_at"] = now
            return entry["alert"]
        resp.raise_for_status()
        parsed = _parse_cap_xml(resp.text, url)
        with _LOCK:
            _CAP_CACHE[url] = {
                "etag": resp.headers.get("ETag"),
                "alert": parsed,
                "checked_at": now,
            }
        return parsed
    except requests.RequestException:
        # Keep prior valid cached alert on transient failure only if still present
        return entry["alert"] if entry else None


def _matches_location(alert, name, region):
    """Match an alert against the user's selected city/district or state/region."""
    haystack = " ".join([
        alert.get("area", ""),
        alert.get("headline", ""),
        alert.get("description", ""),
        alert.get("sender", ""),
        alert.get("agency", ""),
    ]).lower()

    tokens = []
    for raw in (name, region):
        for part in re.split(r"[,;/]", raw or ""):
            cleaned = part.strip().lower()
            if len(cleaned) >= 3 and cleaned not in ("india", "district", "state"):
                tokens.append(cleaned)

    if not tokens:
        return True
    return any(tok in haystack for tok in tokens)


def fetch_official_alerts(lat, lon, name="", region="", country=""):
    """Return official unexpired NDMA SACHET alerts matching the selected India location.

    Returns dict with status:
      - "ok": feed loaded (alerts may be empty if no unexpired warnings match)
      - "unsupported": location is outside India
      - "unavailable": feed could not be fetched (never treat as "no alerts")
    """
    if not is_in_india(lat, lon, country):
        return {
            "status": "unsupported",
            "source": "NDMA SACHET",
            "source_url": SACHET_PORTAL_URL,
            "updated_at": None,
            "alerts": [],
            "message": "Official government alerts are currently available for India only.",
        }

    now = time.time()
    with _LOCK:
        cached_body = _RSS_CACHE["body"]
        cached_etag = _RSS_CACHE["etag"]
        fresh = cached_body is not None and (now - _RSS_CACHE["checked_at"]) < RSS_TTL_SECONDS
        last_updated = _RSS_CACHE["last_updated"]

    rss_text = cached_body
    if not fresh:
        headers = dict(REQUEST_HEADERS)
        if cached_etag:
            headers["If-None-Match"] = cached_etag
        try:
            resp = requests.get(SACHET_RSS_URL, headers=headers, timeout=10)
            if resp.status_code == 304 and cached_body is not None:
                with _LOCK:
                    _RSS_CACHE["checked_at"] = now
                    rss_text = _RSS_CACHE["body"]
                    last_updated = _RSS_CACHE["last_updated"]
            else:
                resp.raise_for_status()
                rss_text = resp.text
                last_updated = datetime.now(timezone.utc).isoformat(timespec="seconds")
                with _LOCK:
                    _RSS_CACHE["body"] = rss_text
                    _RSS_CACHE["etag"] = resp.headers.get("ETag")
                    _RSS_CACHE["checked_at"] = now
                    _RSS_CACHE["last_updated"] = last_updated
        except requests.RequestException:
            if cached_body is None:
                return {
                    "status": "unavailable",
                    "source": "NDMA SACHET",
                    "source_url": SACHET_PORTAL_URL,
                    "updated_at": None,
                    "alerts": [],
                    "message": "Official NDMA SACHET alerts feed is currently unavailable. Please check sachet.ndma.gov.in directly.",
                }
            # Use previously cached feed briefly if available, still flagging staleness cleanly
            rss_text = cached_body

    urls = _extract_cap_urls(rss_text or "")
    if not urls and not rss_text:
        return {
            "status": "unavailable",
            "source": "NDMA SACHET",
            "source_url": SACHET_PORTAL_URL,
            "updated_at": last_updated,
            "alerts": [],
            "message": "Official NDMA SACHET alerts feed is currently unavailable.",
        }

    with ThreadPoolExecutor(max_workers=6) as pool:
        parsed_items = [a for a in pool.map(_fetch_cap_item, urls) if a]

    # Handle CAP Update and Cancel messages via references
    superseded_ids = set()
    for item in parsed_items:
        if item["msg_type"].lower() in ("update", "cancel"):
            for ref in item.get("references", []):
                superseded_ids.add(ref)

    now_utc = datetime.now(timezone.utc)
    active = []
    for item in parsed_items:
        if item.get("identifier") in superseded_ids:
            continue
        if item["msg_type"].lower() == "cancel":
            continue
        if item.get("status", "").lower() not in ("", "actual"):
            continue
        exp_dt = _parse_iso_dt(item.get("expires"))
        if exp_dt is not None and exp_dt <= now_utc:
            continue
        if _matches_location(item, name, region):
            active.append(item)

    return {
        "status": "ok",
        "source": "NDMA SACHET",
        "source_url": SACHET_PORTAL_URL,
        "updated_at": last_updated,
        "alerts": active,
    }
