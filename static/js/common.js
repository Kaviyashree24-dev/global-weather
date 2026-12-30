/* Shared helpers and one matching set of 24x24 line icons. */

window.AppCommon = (function () {
  const STORAGE_KEY = "giwp_active_location";

  // Single consistent line-icon set (stroke-width 1.65, rounded caps/joins)
  const ICON_PATHS = {
    compass: '<circle cx="12" cy="12" r="9"/><polygon points="16.2 7.8 14.1 14.1 7.8 16.2 9.9 9.9 16.2 7.8"/>',
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/>',
    map: '<polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21 3 6"/><line x1="9" y1="3" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="21"/>',
    "bar-chart": '<line x1="6" y1="20" x2="6" y2="12"/><line x1="12" y1="20" x2="12" y2="5"/><line x1="18" y1="20" x2="18" y2="9"/><line x1="3" y1="20" x2="21" y2="20"/>',
    "alert-triangle": '<path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><line x1="12" y1="9" x2="12" y2="13.5"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    "trending-up": '<polyline points="3 17 9 11 13 15 21 7"/><polyline points="15 7 21 7 21 13"/>',
    bookmark: '<path d="M6 4h12a1 1 0 0 1 1 1v16l-7-4-7 4V5a1 1 0 0 1 1-1Z"/>',
    search: '<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/>',
    crosshair: '<circle cx="12" cy="12" r="7"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><circle cx="12" cy="12" r="1.5"/>',
    x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    sun: '<circle cx="12" cy="12" r="4"/><line x1="12" y1="2.5" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="21.5"/><line x1="2.5" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="21.5" y2="12"/><line x1="5.3" y1="5.3" x2="7" y2="7"/><line x1="17" y1="17" x2="18.7" y2="18.7"/><line x1="18.7" y1="5.3" x2="17" y2="7"/><line x1="7" y1="17" x2="5.3" y2="18.7"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
    "cloud-sun": '<path d="M12 3v1.5"/><path d="M5.6 5.6 6.7 6.7"/><path d="M18.4 5.6 17.3 6.7"/><path d="M15.8 11a4 4 0 0 0-7.5-1.2"/><path d="M7 19h9a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 6 12.5 3.5 3.5 0 0 0 7 19Z"/>',
    cloud: '<path d="M6.5 19h10.8a4.2 4.2 0 0 0 .7-8.35A5.8 5.8 0 0 0 6.8 11.2 4 4 0 0 0 6.5 19Z"/>',
    fog: '<path d="M6.5 14h10.8a3.8 3.8 0 0 0 .5-7.55A5.5 5.5 0 0 0 6.9 7.1 3.7 3.7 0 0 0 6.5 14Z"/><line x1="4" y1="17.5" x2="20" y2="17.5"/><line x1="6" y1="20.5" x2="18" y2="20.5"/>',
    drizzle: '<path d="M6.5 15h10.8a3.8 3.8 0 0 0 .5-7.55A5.5 5.5 0 0 0 6.9 8.1 3.7 3.7 0 0 0 6.5 15Z"/><line x1="8.5" y1="18" x2="8" y2="20"/><line x1="12.5" y1="18" x2="12" y2="20"/><line x1="16.5" y1="18" x2="16" y2="20"/>',
    rain: '<path d="M6.5 14.5h10.8a3.8 3.8 0 0 0 .5-7.55A5.5 5.5 0 0 0 6.9 7.6 3.7 3.7 0 0 0 6.5 14.5Z"/><line x1="8.5" y1="17" x2="7" y2="21"/><line x1="12.5" y1="17" x2="11" y2="21"/><line x1="16.5" y1="17" x2="15" y2="21"/>',
    snow: '<path d="M6.5 14.5h10.8a3.8 3.8 0 0 0 .5-7.55A5.5 5.5 0 0 0 6.9 7.6 3.7 3.7 0 0 0 6.5 14.5Z"/><circle cx="8.5" cy="18.5" r="0.8"/><circle cx="12.5" cy="19.5" r="0.8"/><circle cx="16.5" cy="18.5" r="0.8"/>',
    storm: '<path d="M6.5 14h10.8a3.8 3.8 0 0 0 .5-7.55A5.5 5.5 0 0 0 6.9 7.1 3.7 3.7 0 0 0 6.5 14Z"/><polyline points="13 14.5 10.2 18.5 13 18.5 11.2 21.8"/>',
    umbrella: '<path d="M12 3a9 9 0 0 1 9 9H3a9 9 0 0 1 9-9Z"/><path d="M12 12v6a2.5 2.5 0 0 1-5 0"/>',
    thermometer: '<path d="M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0Z"/>',
    wind: '<path d="M3 8h11a2.5 2.5 0 1 0-2.5-2.5"/><path d="M3 12h15a2.5 2.5 0 1 1-2.5 2.5"/><path d="M3 16h8"/>',
    activity: '<polyline points="3 12 7 12 10 5 14 19 17 12 21 12"/>',
    sliders: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
    bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.6 5.4a9.5 9.5 0 0 1 0 13.2"/>',
    "volume-x": '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>',
    info: '<circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
    "more-horizontal": '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
    user: '<path d="M20 21a8 8 0 0 0-16 0"/><circle cx="12" cy="7" r="4"/>',
    trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/>',
    "message-circle": '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>',
    send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>',
    "chevron-down": '<polyline points="6 9 12 15 18 9"/>',
    "chevron-up": '<polyline points="18 15 12 9 6 15"/>',
  };

  function iconSvg(name, sizeClass) {
    const body = ICON_PATHS[name] || ICON_PATHS.cloud;
    const cls = sizeClass ? `icon ${sizeClass}` : "icon";
    return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  function hydrateIcons(root) {
    const scope = root || document;
    scope.querySelectorAll("[data-icon]").forEach((el) => {
      const name = el.getAttribute("data-icon");
      el.innerHTML = iconSvg(name, el.getAttribute("data-icon-size") || "");
    });
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function formatCoords(lat, lon) {
    const latLabel = `${Math.abs(Number(lat)).toFixed(2)}° ${Number(lat) >= 0 ? "N" : "S"}`;
    const lonLabel = `${Math.abs(Number(lon)).toFixed(2)}° ${Number(lon) >= 0 ? "E" : "W"}`;
    return `${latLabel}, ${lonLabel}`;
  }

  function getActiveLocation() {
    const params = new URLSearchParams(window.location.search);
    const qLat = params.get("lat");
    const qLon = params.get("lon");
    if (qLat !== null && qLon !== null && !Number.isNaN(Number(qLat)) && !Number.isNaN(Number(qLon))) {
      return {
        name: params.get("name") || "Selected location",
        region: params.get("region") || "",
        country: params.get("country") || "",
        latitude: Number(qLat),
        longitude: Number(qLon),
      };
    }

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed.latitude === "number" && typeof parsed.longitude === "number") {
          return parsed;
        }
      }
    } catch (_err) {
      // Ignore storage errors and fall back to default location
    }

    return window.APP_CONFIG.defaultLocation;
  }

  function saveActiveLocation(place) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(place));
    } catch (_err) {
      // Storage may be disabled; keep working in memory
    }
  }

  function setStatus(element, type, message) {
    if (!element) return;
    element.className = "status-bar";
    if (!message) {
      element.hidden = true;
      element.innerHTML = "";
      return;
    }

    element.hidden = false;
    if (type === "loading") {
      element.classList.add("is-loading");
      element.innerHTML = `<span class="status-spinner" aria-hidden="true"></span><span>${escapeHtml(message)}</span>`;
    } else if (type === "error") {
      element.classList.add("is-error");
      element.innerHTML = `${iconSvg("alert-triangle", "icon-sm")}<span>${escapeHtml(message)}</span>`;
    } else {
      element.innerHTML = `<span>${escapeHtml(message)}</span>`;
    }
  }

  function getCsrfToken() {
    const meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute("content") || "" : "";
  }

  function setCsrfToken(token) {
    if (!token) return;
    const meta = document.querySelector('meta[name="csrf-token"]');
    if (meta) meta.setAttribute("content", token);
    document.querySelectorAll('input[name="csrf_token"]').forEach((el) => {
      el.value = token;
    });
  }

  async function apiFetch(url, options) {
    const opts = Object.assign({ method: "GET", headers: {} }, options || {});
    const headers = Object.assign({}, opts.headers);
    if (opts.method.toUpperCase() !== "GET" && opts.method.toUpperCase() !== "HEAD") {
      headers["X-CSRF-Token"] = getCsrfToken();
    }
    if (opts.body && typeof opts.body === "object" && !(opts.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    opts.headers = headers;
    return fetch(url, opts);
  }

  function recordSearchHistory(place) {
    if (!window.APP_CONFIG || !window.APP_CONFIG.currentUser) return;
    if (!place || typeof place.latitude !== "number" || typeof place.longitude !== "number") return;
    apiFetch("/api/history", {
      method: "POST",
      body: {
        name: place.name || "Selected location",
        region: place.region || "",
        country: place.country || "",
        latitude: place.latitude,
        longitude: place.longitude,
      },
    }).catch(() => {});
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      document.querySelectorAll(".search-results:not([hidden])").forEach((box) => {
        box.hidden = true;
        box.innerHTML = "";
      });
    }
  });

  const PREFS_KEY = "giwp_preferences";

  function defaultPrefs() {
    const t = (window.APP_CONFIG && window.APP_CONFIG.defaultThresholds) || {
      heavy_rain_mm: 64.5,
      heat_temp_c: 40.0,
      strong_wind_kmh: 40.0,
    };
    return {
      temp_unit: "C",
      wind_unit: "kmh",
      heavy_rain_mm: t.heavy_rain_mm,
      heat_temp_c: t.heat_temp_c,
      strong_wind_kmh: t.strong_wind_kmh,
    };
  }

  function getPreferences() {
    const base = defaultPrefs();
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return Object.assign(base, parsed);
      }
    } catch (_err) {
      // Ignore storage errors
    }
    return base;
  }

  function savePreferencesLocal(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (_err) {
      // Ignore storage errors
    }
  }

  function convertTemp(valueC, prefs) {
    if (valueC == null || Number.isNaN(Number(valueC))) return null;
    const p = prefs || getPreferences();
    return p.temp_unit === "F" ? Number(valueC) * 9 / 5 + 32 : Number(valueC);
  }

  function tempUnitLabel(prefs) {
    return (prefs || getPreferences()).temp_unit === "F" ? "°F" : "°C";
  }

  function windUnitLabel(prefs) {
    return (prefs || getPreferences()).wind_unit === "mph" ? "mph" : "km/h";
  }

  function formatTemp(valueC, decimals) {
    const v = convertTemp(valueC);
    if (v === null) return "—";
    const d = decimals == null ? 0 : decimals;
    return `${v.toFixed(d)}${tempUnitLabel()}`;
  }

  function formatTempNum(valueC, decimals) {
    const v = convertTemp(valueC);
    if (v === null) return "—";
    return v.toFixed(decimals == null ? 0 : decimals);
  }

  function convertWind(valueKmh, prefs) {
    if (valueKmh == null || Number.isNaN(Number(valueKmh))) return null;
    const p = prefs || getPreferences();
    return p.wind_unit === "mph" ? Number(valueKmh) * 0.621371 : Number(valueKmh);
  }

  function formatWind(valueKmh, decimals) {
    const v = convertWind(valueKmh);
    if (v === null) return "—";
    return `${v.toFixed(decimals == null ? 0 : decimals)} ${windUnitLabel()}`;
  }

  function thresholdQuery() {
    const p = getPreferences();
    return `rain_limit=${encodeURIComponent(p.heavy_rain_mm)}&heat_limit=${encodeURIComponent(p.heat_temp_c)}&wind_limit=${encodeURIComponent(p.strong_wind_kmh)}`;
  }

  function humidityLabel(value) {
    if (value == null) return "";
    if (value < 35) return "dry";
    if (value <= 65) return "comfortable";
    return "humid";
  }

  function formatAlertValue(item) {
    if (item.metric === "temp_c" && item.raw_value != null) {
      return formatTemp(item.raw_value, 1).replace(/\.0(°[CF])$/, "$1");
    }
    if (item.metric === "wind_kmh" && item.raw_value != null) {
      return formatWind(item.raw_value, 0);
    }
    return item.value || "—";
  }

  function setupPreferencesDialog() {
    const dialog = document.getElementById("prefs-dialog");
    const form = document.getElementById("prefs-form");
    if (!dialog || !form) return;

    const tempSel = document.getElementById("pref-temp-unit");
    const windSel = document.getElementById("pref-wind-unit");
    const rainInput = document.getElementById("pref-rain-limit");
    const heatInput = document.getElementById("pref-heat-limit");
    const windInput = document.getElementById("pref-wind-limit");
    const heatLabel = document.getElementById("pref-heat-label");
    const windLabel = document.getElementById("pref-wind-label");
    const errEl = document.getElementById("prefs-error");
    const closeBtn = document.getElementById("prefs-close-btn");
    const resetBtn = document.getElementById("prefs-reset-btn");

    function updateUnitLabels() {
      heatLabel.textContent = tempSel.value === "F" ? "Heat (°F)" : "Heat (°C)";
      windLabel.textContent = windSel.value === "mph" ? "Strong wind (mph)" : "Strong wind (km/h)";
    }

    function fillForm(prefs) {
      tempSel.value = prefs.temp_unit;
      windSel.value = prefs.wind_unit;
      rainInput.value = Number(prefs.heavy_rain_mm).toFixed(1).replace(/\.0$/, "");
      heatInput.value =
        prefs.temp_unit === "F"
          ? Math.round(prefs.heat_temp_c * 9 / 5 + 32)
          : Number(prefs.heat_temp_c).toFixed(1).replace(/\.0$/, "");
      windInput.value =
        prefs.wind_unit === "mph"
          ? Math.round(prefs.strong_wind_kmh * 0.621371)
          : Number(prefs.strong_wind_kmh).toFixed(0);
      updateUnitLabels();
      errEl.hidden = true;
    }

    function openDialog() {
      fillForm(getPreferences());
      if (typeof dialog.showModal === "function") dialog.showModal();
    }

    document.querySelectorAll("#open-prefs-btn, [data-open-prefs]").forEach((btn) => {
      btn.addEventListener("click", openDialog);
    });
    if (closeBtn) closeBtn.addEventListener("click", () => dialog.close());
    tempSel.addEventListener("change", () => {
      const val = Number(heatInput.value);
      if (!Number.isNaN(val)) {
        heatInput.value =
          tempSel.value === "F"
            ? Math.round(val * 9 / 5 + 32)
            : Math.round((val - 32) * 5 / 9);
      }
      updateUnitLabels();
    });
    windSel.addEventListener("change", () => {
      const val = Number(windInput.value);
      if (!Number.isNaN(val)) {
        windInput.value =
          windSel.value === "mph"
            ? Math.round(val * 0.621371)
            : Math.round(val / 0.621371);
      }
      updateUnitLabels();
    });
    if (resetBtn) {
      resetBtn.addEventListener("click", () => fillForm(defaultPrefs()));
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      errEl.hidden = true;

      const tUnit = tempSel.value === "F" ? "F" : "C";
      const wUnit = windSel.value === "mph" ? "mph" : "kmh";
      const rainMm = Number(rainInput.value);
      const heatRaw = Number(heatInput.value);
      const windRaw = Number(windInput.value);
      const heatC = tUnit === "F" ? (heatRaw - 32) * 5 / 9 : heatRaw;
      const windKmh = wUnit === "mph" ? windRaw / 0.621371 : windRaw;

      const prefs = {
        temp_unit: tUnit,
        wind_unit: wUnit,
        heavy_rain_mm: Number(rainMm.toFixed(1)),
        heat_temp_c: Number(heatC.toFixed(1)),
        strong_wind_kmh: Number(windKmh.toFixed(1)),
      };

      if (window.APP_CONFIG && window.APP_CONFIG.currentUser) {
        try {
          const resp = await apiFetch("/api/preferences", { method: "POST", body: prefs });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok) {
            errEl.textContent = data.error || "Could not save preferences.";
            errEl.hidden = false;
            return;
          }
          if (data.preferences) Object.assign(prefs, data.preferences);
        } catch (_err) {
          // Keep saving locally if offline
        }
      }

      savePreferencesLocal(prefs);
      dialog.close();
      window.dispatchEvent(new CustomEvent("giwp:prefs-changed", { detail: prefs }));
    });

    // Pull synced account prefs silently when signed in
    if (window.APP_CONFIG && window.APP_CONFIG.currentUser) {
      apiFetch("/api/preferences")
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data && data.synced && data.preferences) {
            const current = JSON.stringify(getPreferences());
            savePreferencesLocal(data.preferences);
            if (current !== JSON.stringify(data.preferences)) {
              window.dispatchEvent(new CustomEvent("giwp:prefs-changed", { detail: data.preferences }));
            }
          }
        })
        .catch(() => {});
    }
  }

  function tr(path, vars) {
    const parts = path.split(".");
    let cur = window.I18N || {};
    for (const part of parts) {
      if (cur && typeof cur === "object" && part in cur) cur = cur[part];
      else return path;
    }
    if (typeof cur !== "string") return path;
    if (!vars) return cur;
    return cur.replace(/\{(\w+)\}/g, (_m, key) => (key in vars ? String(vars[key]) : `{${key}}`));
  }

  function trWeather(label) {
    const dict = (window.I18N && window.I18N.weather) || {};
    return dict[label] || label || "—";
  }

  function trAqi(label) {
    const dict = (window.I18N && window.I18N.aqi) || {};
    return dict[label] || label || "—";
  }

  function trHumidity(label, isShort) {
    if (!label) return "";
    const dict = (window.I18N && window.I18N.humidity) || {};
    const key = isShort ? `short_${label}` : label;
    return dict[key] || label;
  }

  function setupLanguageSwitch() {
    document.querySelectorAll("[data-lang-choice]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const chosen = btn.getAttribute("data-lang-choice") === "ta" ? "ta" : "en";
        if (chosen === window.APP_LANG) return;
        // Persist in cookie + localStorage so SSR and client match immediately
        document.cookie = `giwp_lang=${chosen}; path=/; max-age=31536000; SameSite=Lax`;
        try {
          localStorage.setItem("giwp_lang", chosen);
        } catch (_err) {
          // Ignore storage errors
        }
        window.location.reload();
      });
    });
  }

  function setupMobileMoreMenu() {
    const moreBtn = document.getElementById("mobile-more-btn");
    const moreMenu = document.getElementById("mobile-more-menu");
    if (!moreBtn || !moreMenu) return;

    function closeMenu() {
      moreMenu.hidden = true;
      moreBtn.setAttribute("aria-expanded", "false");
    }

    moreBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const willOpen = moreMenu.hidden;
      moreMenu.hidden = !willOpen;
      moreBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
    });

    document.addEventListener("click", (event) => {
      if (!moreMenu.hidden && !moreMenu.contains(event.target) && !moreBtn.contains(event.target)) {
        closeMenu();
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !moreMenu.hidden) {
        closeMenu();
        moreBtn.focus();
      }
    });
  }

  function updateUtilityAccountLink(user) {
    const link = document.getElementById("utility-account-link");
    const label = document.getElementById("utility-account-label");
    if (!link || !label) return;
    if (user && user.username) {
      link.href = "/saved#account";
      link.classList.add("is-signed-in");
      link.setAttribute("aria-label", user.username);
      link.setAttribute("title", user.username);
      label.textContent = user.username;
    } else {
      const signInText = tr("saved.sign_in");
      link.href = "/saved#auth";
      link.classList.remove("is-signed-in");
      link.setAttribute("aria-label", signInText);
      link.setAttribute("title", signInText);
      label.textContent = signInText;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    hydrateIcons();
    setupPreferencesDialog();
    setupLanguageSwitch();
    setupMobileMoreMenu();
  });

  return {
    iconSvg,
    hydrateIcons,
    escapeHtml,
    formatCoords,
    getActiveLocation,
    saveActiveLocation,
    setStatus,
    getCsrfToken,
    setCsrfToken,
    apiFetch,
    recordSearchHistory,
    getPreferences,
    convertTemp,
    convertWind,
    tempUnitLabel,
    windUnitLabel,
    formatTemp,
    formatTempNum,
    formatWind,
    thresholdQuery,
    humidityLabel,
    formatAlertValue,
    tr,
    trWeather,
    trAqi,
    trHumidity,
    updateUtilityAccountLink,
  };
})();
