/* World Map page: Leaflet light map, click-to-inspect weather, city search, and geolocation. */

(function () {
  const {
    iconSvg,
    escapeHtml,
    formatCoords,
    getActiveLocation,
    saveActiveLocation,
    setStatus,
    formatTempNum,
    tempUnitLabel,
    formatWind,
    humidityLabel,
  } = window.AppCommon;

  const searchForm = document.getElementById("map-search-form");
  const searchInput = document.getElementById("map-search-input");
  const clearBtn = document.getElementById("map-search-clear");
  const resultsBox = document.getElementById("map-search-results");
  const locateBtn = document.getElementById("map-locate-btn");
  const statusBar = document.getElementById("map-status-bar");
  const openHomeLink = document.getElementById("open-home-link");
  const timeSlider = document.getElementById("map-time-slider");
  const sliderTimeLabel = document.getElementById("map-slider-time");

  let debounceTimer = null;
  let lastSearchResults = [];
  let marker = null;
  let lastPlace = null;
  let lastData = null;

  // Fail cleanly if the Leaflet CDN could not be loaded
  if (typeof window.L === "undefined") {
    setStatus(statusBar, "error", "Map library could not load. Check your internet connection and refresh.");
    return;
  }

  const initialPlace = getActiveLocation();

  const map = L.map("world-map", {
    center: [initialPlace.latitude, initialPlace.longitude],
    zoom: 7,
    minZoom: 2,
    maxBounds: [[-82, -180], [82, 180]],
    maxBoundsViscosity: 0.7,
    worldCopyJump: true,
    zoomControl: true,
  });

  // Base layers: Dark & Light (OpenStreetMap), Satellite (NASA GIBS Blue Marble Next Generation, gap-free/public domain)
  const osmUrl = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const gibsUrl =
    "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_NextGeneration/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpg";

  const BASE_LAYERS = {
    dark: {
      layer: L.tileLayer(osmUrl, {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }),
      credit: "© OpenStreetMap contributors",
    },
    light: {
      layer: L.tileLayer(osmUrl, {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }),
      credit: "© OpenStreetMap contributors",
    },
    satellite: {
      layer: L.tileLayer(gibsUrl, {
        maxNativeZoom: 8,
        maxZoom: 14,
        bounds: [[-85, -180], [85, 180]],
        attribution: "Imagery from NASA GIBS / ESDIS (Blue Marble Next Generation)",
      }),
      credit: "We acknowledge imagery from NASA's GIBS (ESDIS)",
    },
  };

  let activeMapLayerKey = "dark";
  BASE_LAYERS.dark.layer.addTo(map);
  const nearbyLayer = L.layerGroup().addTo(map);
  let lastNearbyKey = "";

  // Non-interactive pane above map tiles (200) and below pins/chips (600) so clicks pass through
  const rainPane = map.createPane("rainGridPane");
  rainPane.style.zIndex = "350";
  rainPane.style.pointerEvents = "none";
  const rainGridLayer = L.layerGroup().addTo(map);

  const rainToggleBtn = document.getElementById("rain-layer-toggle");
  const rainLegendEl = document.getElementById("map-rain-legend");
  const rainLegendMetaEl = document.getElementById("rain-legend-meta");

  let rainLayerEnabled = true;
  let rainGridData = null;
  let rainGridRects = [];
  let rainLastBboxKey = "";
  let rainDebounceTimer = null;
  let rainAbortCtrl = null;
  let rainCooldownUntil = 0;

  function mapCssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  // Flat discrete ramp using only Forest & gold / warning variables (no blue, no old orange)
  function rainCellStyle(mm) {
    const val = Number(mm || 0);
    const secondary = mapCssVar("--text-secondary");
    const accent = mapCssVar("--accent");
    const warning = mapCssVar("--warning");
    if (val < 0.1) {
      return { fillColor: secondary, fillOpacity: 0, opacity: 0, weight: 0 };
    }
    if (val < 1.0) {
      return { fillColor: secondary, fillOpacity: 0.28, color: secondary, opacity: 0.24, weight: 1 };
    }
    if (val < 4.0) {
      return { fillColor: accent, fillOpacity: 0.34, color: accent, opacity: 0.28, weight: 1 };
    }
    if (val < 10.0) {
      return { fillColor: accent, fillOpacity: 0.56, color: accent, opacity: 0.42, weight: 1 };
    }
    return { fillColor: warning, fillOpacity: 0.68, color: warning, opacity: 0.52, weight: 1 };
  }

  function pickClientSnapStep(spanDeg) {
    if (spanDeg <= 2.5) return 0.25;
    if (spanDeg <= 6.0) return 0.5;
    if (spanDeg <= 14.0) return 1.0;
    if (spanDeg <= 32.0) return 2.0;
    return 5.0;
  }

  function getClampedMapBounds() {
    const b = map.getBounds();
    const south = Math.max(-80, Math.min(79, b.getSouth()));
    const north = Math.max(-79, Math.min(80, b.getNorth()));
    const west = b.getWest();
    const east = b.getEast();
    const step = pickClientSnapStep(Math.max(north - south, Math.min(340, Math.max(0.5, east - west))));
    const sSnap = Math.max(-80, Math.floor(south / step) * step);
    const nSnap = Math.min(80, Math.ceil(north / step) * step);
    const lonSpan = east - west;
    const wSnap = lonSpan >= 340 ? -170 : Math.max(-180, Math.floor(west / step) * step);
    const eSnap = lonSpan >= 340 ? 170 : Math.min(180, Math.ceil(east / step) * step);
    return {
      south: Number(south.toFixed(3)),
      west: Number(west.toFixed(3)),
      north: Number(north.toFixed(3)),
      east: Number(east.toFixed(3)),
      key: `${sSnap.toFixed(2)},${wSnap.toFixed(2)},${nSnap.toFixed(2)},${eSnap.toFixed(2)}`,
    };
  }

  function renderRainGridHour(hourIdx) {
    const { tr } = window.AppCommon;
    if (!rainLayerEnabled) {
      rainGridLayer.clearLayers();
      rainGridRects = [];
      return;
    }
    if (!rainGridData || !rainGridData.points || !rainGridData.points.length) {
      return;
    }

    const idx = Math.max(0, Number(hourIdx) || 0);
    const halfLat = (rainGridData.cell_lat || 0.5) / 2;
    const halfLon = (rainGridData.cell_lon || 0.5) / 2;

    // Build rectangle layers once per fetched grid; subsequent slider moves restyle in place
    if (rainGridRects.length !== rainGridData.points.length) {
      rainGridLayer.clearLayers();
      rainGridRects = rainGridData.points.map((pt) => {
        const rectBounds = [
          [pt.lat - halfLat, pt.lon - halfLon],
          [pt.lat + halfLat, pt.lon + halfLon],
        ];
        const rect = L.rectangle(rectBounds, {
          pane: "rainGridPane",
          interactive: false,
          stroke: true,
          weight: 0,
          opacity: 0,
          fillOpacity: 0,
        }).addTo(rainGridLayer);
        return rect;
      });
    }

    let maxMm = 0;
    rainGridData.points.forEach((pt, i) => {
      const mm = pt.precip && pt.precip[idx] != null ? Number(pt.precip[idx]) : 0;
      if (mm > maxMm) maxMm = mm;
      rainGridRects[i].setStyle(rainCellStyle(mm));
    });

    if (rainLegendMetaEl) {
      const sourceText = rainGridData.cached ? tr("map.rain_grid_cached") : tr("map.rain_grid_live");
      if (maxMm < 0.1) {
        rainLegendMetaEl.textContent = `${tr("map.rain_grid_dry_note")} · ${sourceText}`;
      } else {
        rainLegendMetaEl.textContent = `Max ${maxMm.toFixed(1)} ${tr("map.rain_layer_unit")} · ${sourceText}`;
      }
      rainLegendMetaEl.classList.remove("is-warn");
    }
  }

  async function fetchRainGridForView(force) {
    const { tr } = window.AppCommon;
    if (!rainLayerEnabled) return;
    if (Date.now() < rainCooldownUntil) return;

    const bounds = getClampedMapBounds();
    if (!force && bounds.key === rainLastBboxKey && rainGridData) {
      renderRainGridHour(timeSlider ? Number(timeSlider.value) : 0);
      return;
    }

    if (rainAbortCtrl) rainAbortCtrl.abort();
    rainAbortCtrl = new AbortController();

    if (rainLegendMetaEl) {
      rainLegendMetaEl.textContent = tr("map.rain_grid_loading");
      rainLegendMetaEl.classList.remove("is-warn");
    }

    try {
      const params = new URLSearchParams({
        south: String(bounds.south),
        west: String(bounds.west),
        north: String(bounds.north),
        east: String(bounds.east),
      });
      const resp = await fetch(`/api/rain-grid?${params.toString()}`, { signal: rainAbortCtrl.signal });
      const data = await resp.json().catch(() => ({}));
      if (resp.status === 429) {
        rainCooldownUntil = Date.now() + 20000;
        if (rainLegendMetaEl) {
          rainLegendMetaEl.textContent = tr("map.rain_grid_rate_limited");
          rainLegendMetaEl.classList.add("is-warn");
        }
        return;
      }
      if (!resp.ok) {
        if (rainLegendMetaEl) {
          rainLegendMetaEl.textContent = data.error || tr("map.rain_grid_error");
          rainLegendMetaEl.classList.add("is-warn");
        }
        return;
      }

      rainLastBboxKey = bounds.key;
      rainGridData = data;
      rainGridRects = [];
      renderRainGridHour(timeSlider ? Number(timeSlider.value) : 0);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      if (rainLegendMetaEl) {
        rainLegendMetaEl.textContent = tr("map.rain_grid_error");
        rainLegendMetaEl.classList.add("is-warn");
      }
    }
  }

  function scheduleRainGridFetch() {
    if (!rainLayerEnabled) return;
    clearTimeout(rainDebounceTimer);
    rainDebounceTimer = setTimeout(() => fetchRainGridForView(false), 1600);
  }

  function setRainLayerEnabled(enabled) {
    rainLayerEnabled = Boolean(enabled);
    if (rainToggleBtn) {
      rainToggleBtn.classList.toggle("is-active", rainLayerEnabled);
      rainToggleBtn.setAttribute("aria-pressed", rainLayerEnabled ? "true" : "false");
    }
    if (rainLegendEl) {
      rainLegendEl.hidden = !rainLayerEnabled;
    }
    if (!rainLayerEnabled) {
      clearTimeout(rainDebounceTimer);
      if (rainAbortCtrl) rainAbortCtrl.abort();
      rainGridLayer.clearLayers();
      rainGridRects = [];
      return;
    }
    fetchRainGridForView(false);
  }

  if (rainToggleBtn) {
    rainToggleBtn.addEventListener("click", () => {
      setRainLayerEnabled(!rainLayerEnabled);
    });
  }

  map.on("moveend", () => {
    scheduleRainGridFetch();
  });

  function setMapLayer(key) {
    const chosen = BASE_LAYERS[key] ? key : "dark";
    if (chosen === activeMapLayerKey) return;
    map.removeLayer(BASE_LAYERS[activeMapLayerKey].layer);
    BASE_LAYERS[chosen].layer.addTo(map);
    activeMapLayerKey = chosen;

    const mapEl = document.getElementById("world-map");
    if (mapEl) {
      mapEl.classList.remove("is-layer-dark", "is-layer-light", "is-layer-satellite");
      mapEl.classList.add(`is-layer-${chosen}`);
    }
    const creditEl = document.getElementById("map-credit-note");
    if (creditEl) creditEl.textContent = BASE_LAYERS[chosen].credit;

    document.querySelectorAll("[data-map-layer]").forEach((btn) => {
      const match = btn.getAttribute("data-map-layer") === chosen;
      btn.classList.toggle("is-active", match);
      btn.setAttribute("aria-pressed", match ? "true" : "false");
    });
  }

  document.querySelectorAll("[data-map-layer]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setMapLayer(btn.getAttribute("data-map-layer"));
    });
  });

  // Flat orange circular marker with crisp white rim
  const pinIcon = L.divIcon({
    className: "giwp-pin-wrap",
    html: '<span class="giwp-pin"></span>',
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });

  async function loadNearbyTowns(lat, lon) {
    const key = `${Math.round(Number(lat) * 2) / 2},${Math.round(Number(lon) * 2) / 2}`;
    if (key === lastNearbyKey) return;
    lastNearbyKey = key;
    try {
      const resp = await fetch(`/api/nearby-weather?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`);
      if (!resp.ok) return;
      const data = await resp.json();
      nearbyLayer.clearLayers();
      (data.points || []).forEach((pt) => {
        if (pt.temp == null) return;
        const icon = L.divIcon({
          className: "nearby-chip-wrap",
          html: `<span class="nearby-chip">${iconSvg(pt.icon || "cloud", "icon-xs")}<span>${formatTempNum(pt.temp, 0)}°</span></span>`,
          iconSize: [52, 24],
          iconAnchor: [26, 12],
        });
        const m = L.marker([pt.latitude, pt.longitude], { icon, interactive: true }).addTo(nearbyLayer);
        m.on("click", () => {
          selectPoint({
            name: formatCoords(pt.latitude, pt.longitude),
            region: "",
            country: "",
            latitude: pt.latitude,
            longitude: pt.longitude,
          }, false);
        });
      });
    } catch (_err) {
      // Optional map overlay; fail quietly
    }
  }

  function setMarker(lat, lon, panToPoint, targetZoom) {
    if (!marker) {
      marker = L.marker([lat, lon], { icon: pinIcon }).addTo(map);
    } else {
      marker.setLatLng([lat, lon]);
    }
    if (panToPoint) {
      map.setView([lat, lon], targetZoom || Math.max(map.getZoom(), 8), {
        animate: true,
      });
    }
  }

  function formatPlaceLine(place) {
    const parts = [];
    if (place.region) parts.push(place.region);
    if (place.country) parts.push(place.country);
    return parts.join(", ");
  }

  function updateOpenHomeLink(place) {
    const params = new URLSearchParams({
      lat: place.latitude,
      lon: place.longitude,
      name: place.name,
    });
    if (place.region) params.set("region", place.region);
    if (place.country) params.set("country", place.country);
    openHomeLink.href = `/?${params.toString()}`;
  }

  function renderSelectedHour(hourIdx) {
    renderRainGridHour(hourIdx);
    if (!lastData) return;
    const hours = lastData.hourly_48 || lastData.hourly || [];
    const current = lastData.current || {};
    const { tr, trWeather, trHumidity } = window.AppCommon;
    const unitEl = document.querySelector(".map-temp-unit");
    if (unitEl) unitEl.textContent = tempUnitLabel();

    if (hourIdx === 0 || !hours[hourIdx]) {
      sliderTimeLabel.textContent = tr("common.now");
      document.getElementById("map-temp").textContent = formatTempNum(current.temp, 0);
      document.getElementById("map-icon").innerHTML = iconSvg(current.icon || "cloud", "icon-md");
      document.getElementById("map-condition").textContent = trWeather(current.condition);
      document.getElementById("map-rain").textContent =
        current.rain_chance != null ? `${current.rain_chance}%` : "—";
      const hLbl = trHumidity(current.humidity_label || humidityLabel(current.humidity), true);
      document.getElementById("map-humidity").textContent =
        current.humidity != null ? `${current.humidity}% ${hLbl ? `· ${hLbl}` : ""}` : "—";
      document.getElementById("map-wind").textContent =
        current.wind != null ? formatWind(current.wind, 0) : "—";
      return;
    }

    const row = hours[hourIdx];
    sliderTimeLabel.textContent = `${row.day_label || ""} ${row.label} (+${hourIdx}h)`.trim();
    document.getElementById("map-temp").textContent = formatTempNum(row.temp, 0);
    document.getElementById("map-icon").innerHTML = iconSvg(row.icon || "cloud", "icon-md");
    document.getElementById("map-condition").textContent = trWeather(row.condition);
    document.getElementById("map-rain").textContent =
      row.rain_chance != null ? `${row.rain_chance}%` : "—";
    const hLbl = trHumidity(row.humidity_label || humidityLabel(row.humidity), true);
    document.getElementById("map-humidity").textContent =
      row.humidity != null ? `${row.humidity}% ${hLbl ? `· ${hLbl}` : ""}` : "—";
    document.getElementById("map-wind").textContent =
      row.wind != null ? formatWind(row.wind, 0) : "—";
  }

  let mapLocalTimer = null;
  let mapLocalTz = "";
  let mapLocalTzAbbr = "";
  let mapLocalFallback = "";

  function renderMapLocalTime() {
    const el = document.getElementById("map-local-time");
    if (!el) return;
    const abbr = mapLocalTzAbbr ? ` ${mapLocalTzAbbr}` : "";
    if (mapLocalTz) {
      try {
        const lang = (window.APP_CONFIG && window.APP_CONFIG.lang) || "en";
        const formatted = new Intl.DateTimeFormat(lang === "ta" ? "ta-IN" : "en-GB", {
          timeZone: mapLocalTz,
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(new Date());
        el.textContent = `${formatted}${abbr}`;
        return;
      } catch (_err) {
        // Fallback below
      }
    }
    el.textContent = mapLocalFallback ? `${mapLocalFallback}${abbr}` : "—";
  }

  function updateMapLocalTime(data) {
    mapLocalTz = (data && data.timezone) || "";
    mapLocalTzAbbr = (data && data.timezone_abbreviation) || "";
    mapLocalFallback = data && data.current && data.current.time ? data.current.time.slice(11, 16) : "";
    renderMapLocalTime();
    if (mapLocalTimer) clearInterval(mapLocalTimer);
    mapLocalTimer = setInterval(renderMapLocalTime, 30000);
  }

  function renderPanel(place, data) {
    lastPlace = place;
    lastData = data;
    const daily = data.daily || [];
    const hours = data.hourly_48 || data.hourly || [];
    const { tr, trWeather } = window.AppCommon;

    document.getElementById("map-place-name").textContent = place.name;
    const metaParts = [];
    const regionLine = formatPlaceLine(place);
    if (regionLine) metaParts.push(regionLine);
    metaParts.push(formatCoords(data.latitude, data.longitude));
    document.getElementById("map-place-meta").textContent = metaParts.join("  ·  ");
    updateMapLocalTime(data);

    if (timeSlider) {
      timeSlider.disabled = hours.length === 0;
      timeSlider.max = String(Math.max(hours.length - 1, 0));
      timeSlider.value = "0";
    }
    renderSelectedHour(0);

    const dailyList = document.getElementById("map-daily-list");
    dailyList.innerHTML = daily
      .map((day) => {
        const rainClass = (day.rain_chance || 0) >= 30 ? "map-day-rain" : "map-day-rain is-low";
        const dayText = day.day === "Today" ? tr("common.today") : day.day;
        return `
          <li class="map-daily-row">
            <span class="map-day-label">${escapeHtml(dayText)}</span>
            <span class="map-day-cond">
              ${iconSvg(day.icon, "icon-sm")}
              <span>${escapeHtml(trWeather(day.condition))}</span>
            </span>
            <span class="${rainClass}">${day.rain_chance != null ? `${day.rain_chance}%` : "—"}</span>
            <span class="map-day-temps">
              <span class="low">${formatTempNum(day.temp_min, 0)}°</span> / <span class="high">${formatTempNum(day.temp_max, 0)}°</span>
            </span>
          </li>
        `;
      })
      .join("");

    updateOpenHomeLink(place);
    loadNearbyTowns(data.latitude, data.longitude);
  }

  if (timeSlider) {
    timeSlider.addEventListener("input", () => {
      renderSelectedHour(Number(timeSlider.value));
    });
  }

  window.addEventListener("giwp:prefs-changed", () => {
    if (lastPlace && lastData) {
      const idx = timeSlider ? Number(timeSlider.value) : 0;
      renderPanel(lastPlace, lastData);
      if (timeSlider) timeSlider.value = String(idx);
      renderSelectedHour(idx);
    }
  });

  function showMapStatus(kind, message, showRetry) {
    const wrap = document.getElementById("map-status-wrap");
    const retryBtn = document.getElementById("map-retry-btn");
    setStatus(statusBar, kind, message);
    if (wrap) wrap.hidden = !message;
    if (retryBtn) retryBtn.hidden = !showRetry;
  }

  let lastAttemptedPlace = null;

  async function selectPoint(place, panToPoint, zoomLevel) {
    const { tr } = window.AppCommon;
    lastAttemptedPlace = place;
    setMarker(place.latitude, place.longitude, panToPoint, zoomLevel);
    showMapStatus("loading", tr("common.loading_weather", { name: place.name }), false);

    try {
      const url = `/api/weather?lat=${encodeURIComponent(place.latitude)}&lon=${encodeURIComponent(place.longitude)}`;
      const resp = await fetch(url);
      let data = {};
      try {
        data = await resp.json();
      } catch (_parseErr) {
        data = {};
      }

      if (!resp.ok) {
        showMapStatus("error", data.error || tr("common.network_error_weather"), true);
        return;
      }

      renderPanel(place, data);
      saveActiveLocation(place);
      showMapStatus(null, "", false);
    } catch (_err) {
      showMapStatus("error", tr("common.network_error_weather"), true);
    }
  }

  const mapRetryBtn = document.getElementById("map-retry-btn");
  if (mapRetryBtn) {
    mapRetryBtn.addEventListener("click", () => {
      if (lastAttemptedPlace) {
        selectPoint(lastAttemptedPlace, false);
      } else {
        selectPoint(getActiveLocation(), true, 7);
      }
    });
  }

  // Click anywhere on the map to inspect that exact coordinate and resolve town name
  map.on("click", (event) => {
    const lat = Number(event.latlng.lat.toFixed(4));
    // Normalize longitude into [-180, 180] when panning across the date line
    const wrapped = event.latlng.wrap();
    const lon = Number(wrapped.lng.toFixed(4));

    const place = {
      name: formatCoords(lat, lon),
      region: "",
      country: "",
      latitude: lat,
      longitude: lon,
    };
    hideResults();
    selectPoint(place, false);
    fetch(`/api/reverse-geocode?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!body || !body.place || !body.place.name) return;
        if (lastPlace && lastPlace.latitude === lat && lastPlace.longitude === lon) {
          const resolved = {
            ...lastPlace,
            name: body.place.name,
            region: body.place.region || "",
            country: body.place.country || "",
          };
          lastPlace = resolved;
          document.getElementById("map-place-name").textContent = resolved.name;
          const regionLine = formatPlaceLine(resolved);
          const metaParts = [];
          if (regionLine) metaParts.push(regionLine);
          if (lastData) metaParts.push(formatCoords(lastData.latitude, lastData.longitude));
          document.getElementById("map-place-meta").textContent = metaParts.join("  ·  ");
          updateOpenHomeLink(resolved);
          saveActiveLocation(resolved);
        }
      })
      .catch(() => {});
  });

  function hideResults() {
    resultsBox.hidden = true;
    resultsBox.innerHTML = "";
  }

  function renderSearchResults(results) {
    const { tr } = window.AppCommon;
    lastSearchResults = results;
    if (!results.length) {
      resultsBox.innerHTML = `<div class="search-empty">${escapeHtml(tr("common.no_matching_city"))}</div>`;
      resultsBox.hidden = false;
      return;
    }

    resultsBox.innerHTML = results
      .map((place, index) => {
        const sub = formatPlaceLine(place);
        return `
          <button type="button" class="search-result-item" data-index="${index}" role="option">
            <div>
              <div class="result-primary">${escapeHtml(place.name)}</div>
              ${sub ? `<div class="result-secondary">${escapeHtml(sub)}</div>` : ""}
            </div>
            <span class="result-coords">${escapeHtml(formatCoords(place.latitude, place.longitude))}</span>
          </button>
        `;
      })
      .join("");
    resultsBox.hidden = false;
  }

  async function runGeocodeSearch(query, autoSelectFirst) {
    const { tr } = window.AppCommon;
    const clean = query.trim();
    if (clean.length < 2) {
      hideResults();
      return;
    }

    try {
      const resp = await fetch(`/api/geocode?q=${encodeURIComponent(clean)}`);
      const data = await resp.json();
      if (!resp.ok) {
        hideResults();
        setStatus(statusBar, "error", data.error || tr("common.network_error_search"));
        return;
      }

      const results = data.results || [];
      if (autoSelectFirst && results.length > 0) {
        chooseSearchResult(results[0]);
        return;
      }
      renderSearchResults(results);
    } catch (_err) {
      hideResults();
      setStatus(statusBar, "error", tr("common.network_error_search"));
    }
  }

  function chooseSearchResult(place) {
    clearTimeout(debounceTimer);
    searchInput.value = place.name;
    clearBtn.hidden = false;
    hideResults();
    selectPoint(place, true, 10);
  }

  searchInput.addEventListener("input", () => {
    const val = searchInput.value;
    clearBtn.hidden = !val;
    clearTimeout(debounceTimer);
    if (val.trim().length < 2) {
      hideResults();
      return;
    }
    debounceTimer = setTimeout(() => runGeocodeSearch(val, false), 280);
  });

  clearBtn.addEventListener("click", () => {
    searchInput.value = "";
    clearBtn.hidden = true;
    hideResults();
    searchInput.focus();
  });

  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    clearTimeout(debounceTimer);
    hideResults();
    const query = searchInput.value.trim();
    if (query.length < 2) {
      setStatus(statusBar, "error", window.AppCommon.tr("common.min_two_letters"));
      return;
    }
    runGeocodeSearch(query, true);
  });

  resultsBox.addEventListener("click", (event) => {
    const item = event.target.closest(".search-result-item");
    if (!item) return;
    const place = lastSearchResults[Number(item.dataset.index)];
    if (place) chooseSearchResult(place);
  });

  document.addEventListener("click", (event) => {
    if (!searchForm.contains(event.target)) {
      hideResults();
    }
  });

  locateBtn.addEventListener("click", () => {
    const { tr } = window.AppCommon;
    if (!navigator.geolocation) {
      setStatus(statusBar, "error", tr("common.location_unsupported"));
      return;
    }

    locateBtn.disabled = true;
    setStatus(statusBar, "loading", tr("common.finding_location"));

    navigator.geolocation.getCurrentPosition(
      (position) => {
        locateBtn.disabled = false;
        const place = {
          name: tr("common.your_location"),
          region: "",
          country: "",
          latitude: Number(position.coords.latitude.toFixed(4)),
          longitude: Number(position.coords.longitude.toFixed(4)),
        };
        hideResults();
        selectPoint(place, true, 12);
      },
      (err) => {
        locateBtn.disabled = false;
        let msg = tr("common.location_error");
        if (err.code === 1) msg = tr("common.location_denied");
        if (err.code === 3) msg = tr("common.location_timeout");
        setStatus(statusBar, "error", msg);
      },
      { timeout: 10000, maximumAge: 300000 }
    );
  });

  // ---------- Anonymous user rain reports (1 km rounded, 1-hour expiry) ----------

  const reportsLayer = L.layerGroup().addTo(map);
  const reportRainBtn = document.getElementById("report-rain-btn");
  const reportDryBtn = document.getElementById("report-dry-btn");
  const reportStatusEl = document.getElementById("report-status");
  const reportCountPill = document.getElementById("report-count-pill");
  const reportsListEl = document.getElementById("map-reports-list");

  function setReportStatus(message, isError) {
    if (!reportStatusEl) return;
    if (!message) {
      reportStatusEl.hidden = true;
      reportStatusEl.textContent = "";
      return;
    }
    reportStatusEl.textContent = message;
    reportStatusEl.classList.toggle("is-error", Boolean(isError));
    reportStatusEl.hidden = false;
  }

  function formatReportTime(isoStr) {
    const { tr } = window.AppCommon;
    const raw = !isoStr ? "" : /[zZ]|[+-]\d{2}:\d{2}$/.test(isoStr) ? isoStr : `${isoStr}Z`;
    const dt = new Date(raw);
    if (Number.isNaN(dt.getTime())) return isoStr || "";
    const diffMins = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 60000));
    const ago = diffMins === 0 ? tr("map.report_just_now") : tr("map.report_mins_ago", { mins: diffMins });
    const clock = dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return `${ago} (${clock})`;
  }

  function makeReportIcon(isRaining) {
    const cls = isRaining ? "giwp-report-pin is-raining" : "giwp-report-pin is-dry";
    const iconName = isRaining ? "rain" : "sun";
    return L.divIcon({
      className: "giwp-report-pin-wrap",
      html: `<span class="${cls}">${iconSvg(iconName, "icon-sm")}</span>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14],
    });
  }

  function renderReports(reports) {
    const { tr } = window.AppCommon;
    reportsLayer.clearLayers();

    const list = reports || [];
    if (reportCountPill) {
      if (list.length === 0) reportCountPill.textContent = tr("map.report_count_zero");
      else if (list.length === 1) reportCountPill.textContent = tr("map.report_count_one");
      else reportCountPill.textContent = tr("map.report_count_many", { count: list.length });
    }

    list.forEach((rep) => {
      const stateText = rep.is_raining ? tr("map.report_raining") : tr("map.report_not_raining");
      const toneCls = rep.is_raining ? "is-raining" : "is-dry";
      const timeText = formatReportTime(rep.created_at);
      const chanceText =
        rep.forecast_rain_chance != null ? `${rep.forecast_rain_chance}%` : tr("common.unavailable");
      const forecastLine = tr("map.report_forecast_chance", { val: chanceText });
      const badge = tr("map.reports_badge");

      const popupHtml = `
        <div class="report-popup">
          <div class="report-popup-title ${toneCls}">
            ${iconSvg(rep.is_raining ? "rain" : "sun", "icon-sm")}
            <span>${escapeHtml(stateText)}</span>
          </div>
          <div>${escapeHtml(timeText)}</div>
          <div>${escapeHtml(forecastLine)}</div>
          <div class="report-popup-badge">${escapeHtml(badge)}</div>
        </div>
      `;

      L.marker([rep.latitude, rep.longitude], { icon: makeReportIcon(rep.is_raining) })
        .bindPopup(popupHtml)
        .addTo(reportsLayer);
    });

    if (reportsListEl) {
      if (!list.length) {
        reportsListEl.hidden = true;
        reportsListEl.innerHTML = "";
      } else {
        reportsListEl.hidden = false;
        reportsListEl.innerHTML = list
          .slice(0, 8)
          .map((rep) => {
            const stateText = rep.is_raining ? tr("map.report_raining") : tr("map.report_not_raining");
            const toneCls = rep.is_raining ? "is-raining" : "is-dry";
            const chanceText =
              rep.forecast_rain_chance != null ? `${rep.forecast_rain_chance}%` : tr("common.unavailable");
            return `
              <li class="map-report-row">
                <span class="map-report-main ${toneCls}">
                  ${iconSvg(rep.is_raining ? "rain" : "sun", "icon-sm")}
                  <span>${escapeHtml(stateText)}</span>
                </span>
                <span class="map-report-meta">
                  <span>${escapeHtml(formatReportTime(rep.created_at))}</span>
                  <span>${escapeHtml(tr("map.report_forecast_chance", { val: chanceText }))}</span>
                </span>
              </li>
            `;
          })
          .join("");
      }
    }
  }

  async function loadReports() {
    try {
      const resp = await fetch("/api/rain-reports");
      if (!resp.ok) return;
      const data = await resp.json();
      renderReports(data.reports || []);
    } catch (_err) {
      // Silently keep current pins on transient error
    }
  }

  function submitReport(isRaining) {
    const { tr, apiFetch } = window.AppCommon;
    if (!navigator.geolocation) {
      setReportStatus(tr("common.location_unsupported"), true);
      return;
    }

    if (reportRainBtn) reportRainBtn.disabled = true;
    if (reportDryBtn) reportDryBtn.disabled = true;
    setReportStatus(tr("map.report_finding_loc"), false);

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        setReportStatus(tr("map.report_submitting"), false);
        try {
          const resp = await apiFetch("/api/rain-reports", {
            method: "POST",
            body: {
              is_raining: Boolean(isRaining),
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
            },
          });
          const data = await resp.json().catch(() => ({}));
          if (resp.status === 429) {
            setReportStatus(
              tr("map.report_cooldown", { mins: data.retry_after_minutes || 15 }),
              true
            );
          } else if (!resp.ok) {
            setReportStatus(data.error || tr("map.report_loc_error"), true);
          } else {
            setReportStatus(tr("map.report_saved"), false);
            if (data.report) {
              map.setView([data.report.latitude, data.report.longitude], Math.max(map.getZoom(), 11), {
                animate: true,
              });
            }
            await loadReports();
          }
        } catch (_err) {
          setReportStatus(tr("map.report_loc_error"), true);
        } finally {
          if (reportRainBtn) reportRainBtn.disabled = false;
          if (reportDryBtn) reportDryBtn.disabled = false;
        }
      },
      (err) => {
        if (reportRainBtn) reportRainBtn.disabled = false;
        if (reportDryBtn) reportDryBtn.disabled = false;
        const msg = err && err.code === 1 ? tr("map.report_loc_denied") : tr("map.report_loc_error");
        setReportStatus(msg, true);
      },
      { timeout: 10000, maximumAge: 60000 }
    );
  }

  if (reportRainBtn) {
    reportRainBtn.addEventListener("click", () => submitReport(true));
  }
  if (reportDryBtn) {
    reportDryBtn.addEventListener("click", () => submitReport(false));
  }

  // Refresh active reports every 2 minutes so expired (>1 hour) pins disappear automatically
  setInterval(() => {
    if (!document.hidden) loadReports();
  }, 120000);

  // Load initial active place and recent rain reports on first open
  selectPoint(initialPlace, true, 7);
  loadReports();
  // Delay initial rain grid briefly so the primary place weather request finishes first
  setTimeout(() => {
    if (rainLayerEnabled && !rainGridData) fetchRainGridForView(false);
  }, 700);
})();
