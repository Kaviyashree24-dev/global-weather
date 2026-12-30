"""Simple JSON-backed English and Tamil translation loader."""

import json
import os

import config

I18N_DIR = os.path.join(config.BASE_DIR, "i18n")
_CACHE = {}


def normalize_lang(code):
    """Return a supported language code ('en' or 'ta')."""
    if code and code.lower() in config.SUPPORTED_LANGUAGES:
        return code.lower()
    return config.DEFAULT_LANGUAGE


def load_translations(lang):
    """Load and cache i18n/<lang>.json."""
    code = normalize_lang(lang)
    if code not in _CACHE:
        path = os.path.join(I18N_DIR, f"{code}.json")
        with open(path, "r", encoding="utf-8") as fh:
            _CACHE[code] = json.load(fh)
    return _CACHE[code]
