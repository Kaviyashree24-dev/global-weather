/* Home page: search, geolocation, current weather, best time to go out, humidity labels, push alerts, and i18n. */

(function () {
  const {
    iconSvg,
    escapeHtml,
    formatCoords,
    getActiveLocation,
    saveActiveLocation,
    setStatus,
    apiFetch,
    recordSearchHistory,
    tempUnitLabel,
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
  } = window.AppCommon;

  const searchForm = document.getElementById("search-form");
  const searchInput = document.getElementById("city-search-input");
  const clearBtn = document.getElementById("search-clear-btn");
  const resultsBox = document.getElementById("search-results");
  const locateBtn = document.getElementById("locate-btn");
  const statusBar = document.getElementById("status-bar");
  const weatherView = document.getElementById("weather-view");
  const weatherHero = document.getElementById("weather-hero");
  const weatherScene = document.getElementById("weather-scene");
  const lakesideScene = document.getElementById("lakeside-scene");
  const sceneSelect = document.getElementById("scene-preview-select");
  const soundToggleBtn = document.getElementById("sound-toggle-btn");
  const soundToggleIcon = document.getElementById("sound-toggle-icon");
  const demoBanner = document.getElementById("demo-banner");
  const demoExitBtn = document.getElementById("demo-exit-btn");
  const demoButtons = document.querySelectorAll(".demo-bar-btn");

  const REFRESH_MS = 15 * 60 * 1000;

  let debounceTimer = null;
  let lastSearchResults = [];
  let activePlace = null;
  let lastWeatherData = null;
  let selectedActivity = "travel";
  let previewScene = "live";
  let lastFetchAt = 0;
  let activeDemoMode = null;
  let currentSceneKey = "clear-day";

  function preferredSoundForScene(sceneKey) {
    if (window.WeatherScenes && window.WeatherScenes.isSnowScene && window.WeatherScenes.isSnowScene(sceneKey)) {
      return "off";
    }
    if (
      sceneKey === "drizzle" ||
      sceneKey === "drizzle-night" ||
      sceneKey === "rain" ||
      sceneKey === "rain-night" ||
      sceneKey === "heavy-rain" ||
      sceneKey === "thunderstorm"
    ) {
      return "rain";
    }
    return "birds";
  }

  function needsReverseGeocode(place) {
    if (!place || !place.name) return true;
    const lower = String(place.name).trim().toLowerCase();
    return (
      lower === "selected point" ||
      lower === "your location" ||
      lower === "selected location" ||
      /^\d+\.\d+°\s*[ns],\s*\d+\.\d+°\s*[ew]$/i.test(place.name)
    );
  }

  function displayPlaceTitle(place) {
    if (!place) return "—";
    const lower = String(place.name || "").trim().toLowerCase();
    if (!place.name || lower === "selected point" || lower === "selected location") {
      return formatCoords(place.latitude, place.longitude);
    }
    return place.name;
  }

  async function resolveUnnamedPlace(place) {
    if (!needsReverseGeocode(place) || activeDemoMode) return place;
    try {
      const resp = await fetch(
        `/api/reverse-geocode?lat=${encodeURIComponent(place.latitude)}&lon=${encodeURIComponent(place.longitude)}`
      );
      if (!resp.ok) return place;
      const body = await resp.json();
      if (body && body.place && body.place.name) {
        return {
          ...place,
          name: body.place.name,
          region: body.place.region || place.region || "",
          country: body.place.country || place.country || "",
        };
      }
    } catch (_err) {
      // Fall back quietly to formatted coordinates
    }
    return place;
  }

  function setDemoUI(modeKey) {
    activeDemoMode = modeKey || null;
    if (demoBanner) demoBanner.hidden = !activeDemoMode;
    demoButtons.forEach((btn) => {
      const match = btn.getAttribute("data-demo") === activeDemoMode;
      btn.classList.toggle("is-active", match);
      btn.setAttribute("aria-pressed", match ? "true" : "false");
    });
    const saveEl = document.getElementById("home-save-btn");
    if (saveEl) saveEl.disabled = Boolean(activeDemoMode);
    const creditEl = document.getElementById("photo-credit-text");
    if (creditEl) {
      creditEl.textContent = activeDemoMode ? tr("home.photo_credit_demo") : tr("home.photo_credit");
    }
  }

  function enterDemoMode(modeKey) {
    if (!window.DemoScenarios) return;
    const scenario = window.DemoScenarios.getScenario(modeKey);
    if (!scenario) return;
    resetScenePreview();
    setDemoUI(modeKey);
    lastWeatherData = scenario.data;
    renderWeather(scenario.place, scenario.data);
    setStatus(statusBar, null, "");
    weatherView.hidden = false;
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function exitDemoMode() {
    setDemoUI(null);
    resetScenePreview();
    if (window.location.search.includes("demo=")) {
      window.history.replaceState(null, "", window.location.pathname);
    }
    if (activePlace) {
      loadWeather(activePlace);
    } else {
      loadWeather(getActiveLocation());
    }
  }

  function updateHeroScene(current) {
    if (!window.WeatherScenes || !weatherHero || !weatherScene) return;
    if (previewScene && previewScene !== "live") {
      currentSceneKey = previewScene;
      window.WeatherScenes.applyScene(weatherHero, weatherScene, lakesideScene, previewScene);
    } else {
      const c = current || {};
      currentSceneKey = window.WeatherScenes.resolveScene(c.weather_code, c.is_day, c.wind, c.temp);
      window.WeatherScenes.applyScene(weatherHero, weatherScene, lakesideScene, currentSceneKey);
    }
    // Keep ambient sound synced to the active weather scene; turn off rain sound during snow
    if (window.WeatherAudio && window.WeatherAudio.getMode() !== "off") {
      const target = preferredSoundForScene(currentSceneKey);
      if (target === "off") {
        if (window.WeatherAudio.getMode() === "rain") {
          window.WeatherAudio.stop();
          updateSoundButton("off");
        }
      } else if (window.WeatherAudio.getMode() !== target) {
        window.WeatherAudio.start(target);
        updateSoundButton(target);
      }
    }
  }

  function updateSoundButton(activeMode) {
    if (!soundToggleBtn) return;
    const isOn = activeMode === "rain" || activeMode === "birds";
    soundToggleBtn.classList.toggle("is-active", isOn);
    soundToggleBtn.setAttribute("aria-pressed", isOn ? "true" : "false");
    const label = !isOn
      ? tr("scene.sound_off")
      : activeMode === "rain"
        ? tr("scene.sound_rain")
        : tr("scene.sound_birds");
    soundToggleBtn.setAttribute("aria-label", label);
    soundToggleBtn.setAttribute("title", label);
    if (soundToggleIcon) {
      soundToggleIcon.innerHTML = iconSvg(isOn ? "volume" : "volume-x", "icon-sm");
    }
  }

  let localTimeTimer = null;
  let activeLocalTz = "";
  let activeLocalTzAbbr = "";
  let activeLocalFallback = "";

  function renderLocalTimeTick() {
    const el = document.getElementById("metric-local-time");
    if (!el) return;
    if (activeDemoMode) {
      el.textContent = "Demo";
      return;
    }
    const abbr = activeLocalTzAbbr ? ` ${activeLocalTzAbbr}` : "";
    if (activeLocalTz) {
      try {
        const lang = (window.APP_CONFIG && window.APP_CONFIG.lang) || "en";
        const formatted = new Intl.DateTimeFormat(lang === "ta" ? "ta-IN" : "en-GB", {
          timeZone: activeLocalTz,
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(new Date());
        el.textContent = `${formatted}${abbr}`;
        return;
      } catch (_err) {
        // Fall back to Open-Meteo timestamp slice below
      }
    }
    el.textContent = activeLocalFallback ? `${activeLocalFallback}${abbr}` : "—";
  }

  function updatePlaceLocalTime(data) {
    activeLocalTz = (data && data.timezone) || "";
    activeLocalTzAbbr = (data && data.timezone_abbreviation) || "";
    activeLocalFallback = data && data.current && data.current.time ? data.current.time.slice(11, 16) : "";
    renderLocalTimeTick();
    if (localTimeTimer) clearInterval(localTimeTimer);
    localTimeTimer = setInterval(renderLocalTimeTick, 30000);
  }

  function renderWearAndCarry(data) {
    const listEl = document.getElementById("wear-carry-list");
    if (!listEl || !data) return;

    const current = data.current || {};
    const daily0 = (data.daily && data.daily[0]) || {};
    const hourly12 = (data.hourly || []).slice(0, 12);

    const rainProb = Math.max(
      Number(current.rain_chance || 0),
      Number(daily0.rain_chance || 0),
      ...hourly12.map((h) => Number(h.rain_chance || 0))
    );
    const maxUv = Math.max(
      Number(current.uv_index || 0),
      ...hourly12.map((h) => Number(h.uv_index || 0))
    );
    const maxWind = Math.max(
      Number(current.wind || 0),
      Number(daily0.wind_max || 0)
    );
    const tempNow = current.temp != null ? Number(current.temp) : null;
    const tempMin = daily0.temp_min != null ? Number(daily0.temp_min) : tempNow;
    const tempMax = daily0.temp_max != null ? Number(daily0.temp_max) : tempNow;

    const tips = [];
    if (rainProb >= 40) {
      tips.push({ icon: "umbrella", text: tr("home.wear_umbrella") });
    }
    if (tempMin != null && tempMin <= 10) {
      tips.push({ icon: "thermometer", text: tr("home.wear_warm_coat") });
    } else if (tempMax != null && tempMax >= 31) {
      tips.push({ icon: "sun", text: tr("home.wear_light_clothes") });
    } else if (tempMin != null && tempMin <= 18) {
      tips.push({ icon: "cloud", text: tr("home.wear_jacket") });
    }
    if (maxUv >= 6 && rainProb < 60 && tips.length < 3) {
      tips.push({ icon: "sun", text: tr("home.wear_sun") });
    }
    if (maxWind >= 25 && tips.length < 3) {
      tips.push({ icon: "wind", text: tr("home.wear_wind") });
    }
    if (!tips.length) {
      tips.push({ icon: "sun", text: tr("home.wear_comfortable") });
    }

    listEl.innerHTML = tips
      .slice(0, 3)
      .map(
        (tip) => `
          <li class="wear-carry-item">
            <span class="wear-carry-icon">${iconSvg(tip.icon, "icon-sm")}</span>
            <span>${escapeHtml(tip.text)}</span>
          </li>
        `
      )
      .join("");
  }

  function resetScenePreview() {
    previewScene = "live";
    if (sceneSelect) sceneSelect.value = "live";
  }

  function hideResults() {
    resultsBox.hidden = true;
    resultsBox.innerHTML = "";
  }

  function formatPlaceLine(place) {
    const parts = [];
    if (place.region) parts.push(place.region);
    if (place.country) parts.push(place.country);
    return parts.join(", ");
  }

  function translateSuggestion(note) {
    const text = note.text || "";
    if (text.startsWith("Carry an umbrella.")) return tr("suggestions.umbrella_likely");
    if (text.startsWith("Keep a light umbrella")) return tr("suggestions.umbrella_possible");
    if (text.startsWith("Very warm afternoon")) return tr("suggestions.warm_afternoon");
    if (text.startsWith("Cool air outside.")) return tr("suggestions.cool_air");
    if (text.startsWith("Strong gusts expected.")) return tr("suggestions.strong_gusts");
    if (text.startsWith("Breezy conditions today.")) return tr("suggestions.breezy");
    if (text.startsWith("Calm conditions overall.")) return tr("suggestions.calm");
    const aqiPoor = text.match(/^Air quality is (.+) \(AQI (\d+)\)\./);
    if (aqiPoor) return tr("suggestions.aqi_poor", { cat: aqiPoor[1], aqi: aqiPoor[2] });
    const aqiMod = text.match(/^Moderate to sensitive air quality \(AQI (\d+)\)\./);
    if (aqiMod) return tr("suggestions.aqi_moderate", { aqi: aqiMod[1] });
    return text;
  }

  function translateAlertTitle(item) {
    if (item.type === "heavy_rain") return tr("alerts.heavy_rain_warning");
    if (item.type === "heat") return tr("alerts.heat_warning");
    if (item.type === "strong_wind") return tr("alerts.strong_wind_warning");
    return item.title;
  }

  function renderSearchResults(results) {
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
        selectPlace(results[0]);
        return;
      }
      renderSearchResults(results);
    } catch (_err) {
      hideResults();
      setStatus(statusBar, "error", tr("common.network_error_search"));
    }
  }

  async function loadWeather(place, options) {
    const silent = Boolean(options && options.silent);
    if (!silent) {
      setStatus(statusBar, "loading", tr("common.loading_weather", { name: place.name }));
    }

    try {
      const url =
        `/api/weather?lat=${encodeURIComponent(place.latitude)}&lon=${encodeURIComponent(place.longitude)}` +
        `&name=${encodeURIComponent(place.name)}&${thresholdQuery()}`;
      const resp = await fetch(url);
      const data = await resp.json();

      if (!resp.ok) {
        if (!silent) {
          setStatus(statusBar, "error", data.error || tr("common.network_error_weather"));
        }
        return;
      }

      activePlace = place;
      lastWeatherData = data;
      lastFetchAt = Date.now();
      renderWeather(place, data);
      const lbl = document.getElementById("home-save-label");
      if (lbl && !silent) lbl.textContent = tr("home.save_place");
      saveActiveLocation(place);
      if (!silent) setStatus(statusBar, null, "");
      weatherView.hidden = false;

      // Replace "Selected point" / coords with town name in background (never blocks weather)
      if (needsReverseGeocode(place) && !silent) {
        resolveUnnamedPlace(place).then((resolved) => {
          if (resolved && resolved.name !== place.name && activePlace === place) {
            activePlace = resolved;
            saveActiveLocation(resolved);
            renderWeather(resolved, data);
          }
        });
      }
    } catch (_err) {
      if (!silent) {
        setStatus(statusBar, "error", tr("common.network_error_weather"));
      }
    }
  }

  function renderPlainSummary(data) {
    const current = data.current || {};
    const daily = data.daily || [];
    const hourly = data.hourly || [];
    const today = daily[0] || {};
    const parts = [];
    const condText = trWeather(current.condition).toLowerCase();

    if (current.condition && today.temp_max != null && today.temp_min != null) {
      parts.push(
        tr("summary.current_range", {
          condition: condText,
          temp: formatTemp(current.temp),
          high: formatTemp(today.temp_max),
          low: formatTemp(today.temp_min),
        })
      );
    } else if (current.condition && current.temp != null) {
      parts.push(tr("summary.current_only", { condition: condText, temp: formatTemp(current.temp) }));
    }

    if (current.humidity != null) {
      const label = trHumidity(current.humidity_label || humidityLabel(current.humidity), false);
      parts.push(tr("summary.humidity_feel", { label, value: current.humidity }));
    }

    const next12 = hourly.slice(0, 12);
    const rainHour = next12.find((h) => (Number(h.rain_chance) || 0) >= 60 || (Number(h.rain_mm) || 0) >= 0.3);
    if (rainHour) {
      parts.push(tr("summary.rain_likely", { time: rainHour.label, chance: rainHour.rain_chance != null ? rainHour.rain_chance : "—" }));
    } else {
      const maxRain = Math.max(0, ...next12.map((h) => Number(h.rain_chance) || 0));
      const maxMm = Math.max(0, ...next12.map((h) => Number(h.rain_mm) || 0));
      if (maxRain >= 30 || maxMm >= 0.1) {
        parts.push(tr("summary.rain_small", { chance: maxRain }));
      } else {
        parts.push(tr("summary.rain_none"));
      }
    }

    if (current.uv_index != null && current.uv_index >= 6) {
      parts.push(tr("summary.uv_high", { uv: current.uv_index }));
    }

    return parts.join(" ");
  }

  function renderBestTime(data) {
    const bestTimes = (data && data.best_times) || {};
    const slot = bestTimes[selectedActivity];
    const windowEl = document.getElementById("best-time-window");
    const reasonEl = document.getElementById("best-time-reason");
    const wrap = document.getElementById("best-time-result");
    if (!windowEl || !reasonEl || !wrap) return;

    if (!slot || !slot.suitable) {
      wrap.classList.add("is-none");
      windowEl.textContent = "—";
      const noneKey =
        selectedActivity === "drying_clothes"
          ? "best_time.none_drying"
          : selectedActivity === "walking"
            ? "best_time.none_walking"
            : "best_time.none_travel";
      reasonEl.textContent = tr(noneKey);
      return;
    }

    wrap.classList.remove("is-none");
    windowEl.textContent = `${slot.start_label} – ${slot.end_label} · ${slot.day_label}`;

    const vars = {
      rain: slot.max_rain_chance,
      temp: formatTemp(slot.avg_temp, 0),
      wind: formatWind(slot.max_wind, 0),
      humidity: slot.avg_humidity,
      h_label: trHumidity(slot.humidity_label, false),
    };
    const reasonKey =
      selectedActivity === "drying_clothes"
        ? "best_time.reason_drying"
        : selectedActivity === "walking"
          ? "best_time.reason_walking"
          : "best_time.reason_travel";
    reasonEl.textContent = tr(reasonKey, vars);
  }

  function formatFriendlyClock(hhmm) {
    if (!hhmm || hhmm.length < 4) return hhmm || "";
    const lang = (window.APP_CONFIG && window.APP_CONFIG.lang) || "en";
    if (lang === "ta") return hhmm.slice(0, 5);
    const hour = parseInt(hhmm.slice(0, 2), 10);
    if (!Number.isFinite(hour)) return hhmm;
    const suffix = hour >= 12 ? "PM" : "AM";
    const h12 = hour % 12 === 0 ? 12 : hour % 12;
    return `${h12} ${suffix}`;
  }

  function getRestOfTodayHours(data) {
    const current = (data && data.current) || {};
    const hourly = (data && data.hourly) || [];
    if (!hourly.length) return [];
    const todayDate = current.time ? current.time.slice(0, 10) : "";
    let todayRows = todayDate ? hourly.filter((h) => (h.time || "").slice(0, 10) === todayDate) : [];
    // Late at night, keep at least 6 hours visible so the timeline stays useful
    if (todayRows.length < 6) {
      todayRows = hourly.slice(0, Math.min(8, hourly.length));
    }
    return todayRows;
  }

  function renderHeroAnswer(data) {
    const textEl = document.getElementById("hero-answer-text");
    const iconEl = document.getElementById("hero-answer-icon");
    if (!textEl || !iconEl) return;

    const current = (data && data.current) || {};
    const daily0 = (data && data.daily && data.daily[0]) || {};
    const rows = getRestOfTodayHours(data);
    const isWet = (h) => (Number(h.rain_chance) || 0) >= 60 || (Number(h.rain_mm) || 0) >= 0.3;
    const isMaybeWet = (h) => (Number(h.rain_chance) || 0) >= 40 || (Number(h.rain_mm) || 0) >= 0.1;

    let iconName = "sun";
    let isAccent = false;
    let message = tr("home.answer_clear");

    if (rows.length && isWet(rows[0])) {
      iconName = "umbrella";
      isAccent = true;
      const dryIdx = rows.findIndex((h, i) => i > 0 && !isWet(h));
      if (dryIdx > 0 && dryIdx < rows.length) {
        message = tr("home.answer_rain_until", { time: formatFriendlyClock(rows[dryIdx].label) });
      } else {
        message = tr("home.answer_rain_now");
      }
    } else {
      const firstWetIdx = rows.findIndex((h, i) => i > 0 && isWet(h));
      if (firstWetIdx > 0) {
        iconName = "umbrella";
        isAccent = true;
        message = tr("home.answer_rain_after", { time: formatFriendlyClock(rows[firstWetIdx].label) });
      } else {
        const firstMaybe = rows.find((h) => isMaybeWet(h));
        if (firstMaybe) {
          iconName = "umbrella";
          isAccent = true;
          message = tr("home.answer_rain_maybe", { time: formatFriendlyClock(firstMaybe.label) });
        } else {
          const maxTemp = Math.max(
            Number(current.temp ?? -999),
            Number(daily0.temp_max ?? -999),
            ...rows.map((h) => Number(h.temp ?? -999))
          );
          const minTemp = Math.min(
            Number(current.temp ?? 999),
            Number(daily0.temp_min ?? 999),
            ...rows.map((h) => Number(h.temp ?? 999))
          );
          const maxUv = Math.max(Number(current.uv_index || 0), ...rows.map((h) => Number(h.uv_index || 0)));
          const maxWind = Math.max(Number(current.wind || 0), Number(daily0.wind_max || 0));

          if (maxTemp >= 36) {
            iconName = "sun";
            isAccent = true;
            message = tr("home.answer_heat");
          } else if (maxUv >= 7) {
            iconName = "sun";
            isAccent = true;
            message = tr("home.answer_uv");
          } else if (maxWind >= 35) {
            iconName = "wind";
            isAccent = true;
            message = tr("home.answer_wind");
          } else if (minTemp <= 10) {
            iconName = "thermometer";
            message = tr("home.answer_cold");
          } else {
            iconName = current.icon || "sun";
            message = tr("home.answer_clear");
          }
        }
      }
    }

    textEl.textContent = message;
    iconEl.innerHTML = iconSvg(iconName, "icon-md");
    iconEl.classList.toggle("is-accent", isAccent);
  }

  function renderYourDayTimeline(data) {
    const stripEl = document.getElementById("your-day-strip");
    const noteEl = document.getElementById("your-day-note");
    if (!stripEl) return;

    const rows = getRestOfTodayHours(data);
    if (!rows.length) {
      stripEl.innerHTML = "";
      if (noteEl) noteEl.textContent = "—";
      return;
    }

    const wetFlags = rows.map(
      (h) => (Number(h.rain_chance) || 0) >= 40 || (Number(h.rain_mm) || 0) >= 0.2
    );

    if (noteEl) {
      const firstWet = wetFlags.indexOf(true);
      const lastWet = wetFlags.lastIndexOf(true);
      if (firstWet === -1) {
        noteEl.textContent = tr("home.your_day_dry");
      } else {
        const startTxt = firstWet === 0 ? tr("common.now") : rows[firstWet].label;
        const endTxt = rows[lastWet].label;
        const windowTxt = startTxt === endTxt ? startTxt : `${startTxt} – ${endTxt}`;
        noteEl.textContent = tr("home.your_day_rain_span", { window: windowTxt });
      }
    }

    stripEl.innerHTML = rows
      .map((h, idx) => {
        const isWet = wetFlags[idx];
        const prevWet = idx > 0 && wetFlags[idx - 1];
        const nextWet = idx < rows.length - 1 && wetFlags[idx + 1];
        const leftCls = idx === 0 ? "is-edge" : isWet && prevWet ? "is-wet" : "";
        const rightCls = idx === rows.length - 1 ? "is-edge" : isWet && nextWet ? "is-wet" : "";
        const timeTxt = idx === 0 ? tr("common.now") : h.label;
        const tempTxt = h.temp != null ? `${formatTempNum(h.temp, 0)}°` : "—";
        const rainTxt = isWet
          ? h.rain_mm != null && Number(h.rain_mm) >= 0.1
            ? `${Number(h.rain_mm).toFixed(1)}mm`
            : `${Number(h.rain_chance || 0)}%`
          : "";

        return `
          <div class="yd-node ${idx === 0 ? "is-now" : ""} ${isWet ? "is-wet" : ""}">
            <span class="yd-time">${escapeHtml(timeTxt)}</span>
            <span class="yd-icon">${iconSvg(h.icon || "cloud", "icon-sm")}</span>
            <span class="yd-temp">${escapeHtml(tempTxt)}</span>
            <div class="yd-track-row" aria-hidden="true">
              <span class="yd-half yd-left ${leftCls}"></span>
              <span class="yd-dot"></span>
              <span class="yd-half yd-right ${rightCls}"></span>
            </div>
            <span class="yd-rain">${escapeHtml(rainTxt)}</span>
          </div>
        `;
      })
      .join("");
  }

  function renderWeather(place, data) {
    const current = data.current || {};
    const hourly = data.hourly || [];
    const daily = data.daily || [];
    const aq = data.air_quality;
    const suggestions = data.suggestions || [];
    const alerts = data.alerts || [];
    const uTemp = tempUnitLabel();

    // Small app-warning notice (hidden when there are no alerts)
    const alertNotice = document.getElementById("home-alert-notice");
    const alertText = document.getElementById("home-alert-text");
    if (alertNotice && alertText) {
      if (alerts.length > 0) {
        const first = alerts[0];
        const extra = alerts.length > 1 ? ` (+${alerts.length - 1})` : "";
        const dateTxt = first.date_label === "Today" ? tr("common.today") : first.date_label;
        alertText.textContent = `${translateAlertTitle(first)}: ${formatAlertValue(first)} · ${dateTxt}${extra}. ${tr("home.app_warning_short")}`;
        alertNotice.hidden = false;
      } else {
        alertNotice.hidden = true;
      }
    }

    // Heading & coordinates (never show literal "Selected point")
    const titleText = displayPlaceTitle(place);
    document.getElementById("place-name").textContent = titleText;
    const subParts = [];
    const regionLine = formatPlaceLine(place);
    if (regionLine) subParts.push(regionLine);
    const coordStr = formatCoords(data.latitude, data.longitude);
    if (titleText !== coordStr) subParts.push(coordStr);
    document.getElementById("place-meta").textContent = subParts.join("  ·  ");

    if (current.time) {
      const timePart = current.time.slice(11, 16);
      const tzLabel = data.timezone_abbreviation ? ` ${data.timezone_abbreviation}` : "";
      document.getElementById("updated-time").textContent = `${tr("home.updated")} ${timePart}${tzLabel}`;
    } else {
      document.getElementById("updated-time").textContent = "";
    }

    // Large plain-language answer + short supporting summary + Your day continuous timeline
    renderHeroAnswer(data);
    document.getElementById("plain-summary").textContent = renderPlainSummary(data);
    renderYourDayTimeline(data);

    // Current hero & dynamic realistic weather photo
    updateHeroScene(current);
    document.getElementById("current-temp").textContent = formatTempNum(current.temp, 0);
    document.getElementById("current-temp-unit").textContent = uTemp;
    document.getElementById("current-icon").innerHTML = iconSvg(current.icon || "cloud", "icon-lg");
    document.getElementById("current-condition").textContent = trWeather(current.condition);
    document.getElementById("current-feels").textContent =
      current.feels_like != null ? `${tr("home.feels_like")} ${formatTemp(current.feels_like)}` : `${tr("home.feels_like")} —`;

    const hiLoEl = document.getElementById("hero-hi-lo");
    if (hiLoEl) {
      const todayRow = daily[0];
      if (todayRow && (todayRow.temp_max != null || todayRow.temp_min != null)) {
        const hi = todayRow.temp_max != null ? `${formatTempNum(todayRow.temp_max, 0)}°` : "—";
        const lo = todayRow.temp_min != null ? `${formatTempNum(todayRow.temp_min, 0)}°` : "—";
        hiLoEl.textContent = `${tr("home.high_short")} ${hi}  ·  ${tr("home.low_short")} ${lo}`;
      } else {
        hiLoEl.textContent = "—";
      }
    }

    // Compact secondary metrics (hide Air quality when no data is returned; Feels like shown once on photo)
    const hLabel = trHumidity(current.humidity_label || humidityLabel(current.humidity), false);
    document.getElementById("metric-humidity").textContent =
      current.humidity != null ? `${current.humidity}% · ${hLabel}` : "—";
    document.getElementById("metric-wind").textContent =
      current.wind != null ? formatWind(current.wind, 0) : "—";
    document.getElementById("metric-rain").textContent =
      current.rain_chance != null ? `${current.rain_chance}%` : "—";

    const hasAqi = Boolean(aq && aq.us_aqi != null);
    const aqiItemEl = document.getElementById("metric-aqi-item");
    const metricsStripEl = document.getElementById("metrics-strip");
    if (aqiItemEl) aqiItemEl.hidden = !hasAqi;
    if (metricsStripEl) metricsStripEl.classList.toggle("has-no-aqi", !hasAqi);
    if (hasAqi) {
      document.getElementById("metric-aqi").textContent = `${aq.us_aqi} · ${trAqi(aq.category)}`;
    }

    document.getElementById("metric-uv").textContent =
      current.uv_index != null ? `${current.uv_index}` : "—";
    document.getElementById("metric-dew").textContent =
      current.dew_point != null ? formatTemp(current.dew_point, 1) : "—";
    document.getElementById("metric-pressure").textContent =
      current.pressure != null ? `${current.pressure} hPa` : "—";
    updatePlaceLocalTime(data);

    // Wear and carry (up to 3 short tips from real forecast data)
    renderWearAndCarry(data);

    // Best time to go out
    renderBestTime(data);

    // Upcoming hours tabbed strip + Chart.js line graph + Next hours mm rain panel + Rain clock + Trust meter
    renderUpcomingHours(data);
    renderNextHoursRain(data);
    renderRainClock(data);
    loadForecastTrustMeter(place);
    setupDaySlider(data);

    // 7-day simple list with flat temperature range bars
    document.getElementById("daily-unit-label").textContent = tr("home.low_high", { unit: uTemp });
    const mins = daily.map((d) => d.temp_min).filter((v) => v != null);
    const maxs = daily.map((d) => d.temp_max).filter((v) => v != null);
    const globalMin = mins.length ? Math.min(...mins) : 0;
    const globalMax = maxs.length ? Math.max(...maxs) : 1;
    const span = Math.max(globalMax - globalMin, 1);

    const dailyEl = document.getElementById("daily-list");
    dailyEl.innerHTML = daily
      .map((day) => {
        const leftPct = day.temp_min != null ? ((day.temp_min - globalMin) / span) * 100 : 0;
        const widthPct =
          day.temp_min != null && day.temp_max != null
            ? Math.max(((day.temp_max - day.temp_min) / span) * 100, 6)
            : 100;
        const rainClass = (day.rain_chance || 0) >= 30 ? "daily-rain" : "daily-rain is-low";
        const dayText = day.day === "Today" ? tr("common.today") : day.day;
        return `
          <li class="daily-row">
            <div class="daily-day-wrap">
              <span class="daily-day">${escapeHtml(dayText)}</span>
              <span class="daily-date">${escapeHtml(day.short_date)}</span>
            </div>
            <div class="daily-condition">
              ${iconSvg(day.icon, "icon-sm")}
              <span>${escapeHtml(trWeather(day.condition))}</span>
            </div>
            <span class="${rainClass}">${day.rain_chance != null ? `${day.rain_chance}%` : "—"}</span>
            <div class="daily-temps">
              <span class="temp-min">${formatTempNum(day.temp_min, 0)}°</span>
              <span class="temp-bar-track" aria-hidden="true">
                <span class="temp-bar-fill" style="left:${leftPct.toFixed(1)}%;width:${widthPct.toFixed(1)}%"></span>
              </span>
              <span class="temp-max">${formatTempNum(day.temp_max, 0)}°</span>
            </div>
          </li>
        `;
      })
      .join("");

    // Plain suggestions
    const notesEl = document.getElementById("notes-list");
    notesEl.innerHTML = suggestions
      .map((note) => {
        const toneClass =
          note.tone === "warn" ? "note-item is-warn" : note.tone === "good" ? "note-item is-good" : "note-item";
        return `
          <li class="${toneClass}">
            <span class="note-icon">${iconSvg(note.icon, "icon-sm")}</span>
            <span>${escapeHtml(translateSuggestion(note))}</span>
          </li>
        `;
      })
      .join("");

    // Air quality detail (hidden cleanly when unavailable)
    const aqDetailEl = document.getElementById("aqi-detail");
    const aqSummary = document.getElementById("aqi-summary");
    const aqReadings = document.getElementById("aqi-readings");
    if (aq && aq.us_aqi != null) {
      if (aqDetailEl) aqDetailEl.hidden = false;
      aqSummary.textContent = `${trAqi(aq.category)} (US AQI ${aq.us_aqi})`;
      const parts = [];
      if (aq.pm2_5 != null) parts.push(`PM2.5 ${aq.pm2_5} µg/m³`);
      if (aq.pm10 != null) parts.push(`PM10 ${aq.pm10} µg/m³`);
      aqReadings.textContent = parts.join("  ·  ");
    } else {
      if (aqDetailEl) aqDetailEl.hidden = true;
      aqSummary.textContent = "";
      aqReadings.textContent = "";
    }
  }

  // Activity selector tabs (Travel / Walking / Drying clothes)
  document.querySelectorAll(".activity-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedActivity = btn.getAttribute("data-activity") || "travel";
      document.querySelectorAll(".activity-tab").forEach((tab) => {
        const active = tab === btn;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-selected", active ? "true" : "false");
      });
      if (lastWeatherData) {
        renderBestTime(lastWeatherData);
        renderDaySliderMarkers(lastWeatherData);
      }
    });
  });

  // ---------- "Drag through your day" interactive timeline & outfit silhouette ----------

  const daySlider = document.getElementById("day-time-slider");
  const dayNowBtn = document.getElementById("day-now-btn");
  const detailsToggleBtn = document.getElementById("toggle-details-btn");
  const detailsDrawer = document.getElementById("home-details-drawer");

  function getDaylightPhase(hourNum, isDayFlag) {
    if (isDayFlag === 0 || isDayFlag === false) {
      if (hourNum >= 5 && hourNum <= 6) return "dawn";
      if (hourNum >= 18 && hourNum <= 19) return "dusk";
      return "night";
    }
    if (hourNum >= 5 && hourNum <= 7) return "dawn";
    if (hourNum >= 17 && hourNum <= 19) return "dusk";
    return "day";
  }

  function resolveOutfitMode(sceneKey, tempC, uvIndex, rainChance, rainMm) {
    if (sceneKey === "thunderstorm") return "storm";
    if (
      sceneKey === "rain" ||
      sceneKey === "rain-night" ||
      sceneKey === "heavy-rain" ||
      sceneKey === "drizzle" ||
      sceneKey === "drizzle-night" ||
      Number(rainMm || 0) >= 0.3 ||
      Number(rainChance || 0) >= 60
    ) {
      return "rain";
    }
    if (window.WeatherScenes && window.WeatherScenes.isSnowScene && window.WeatherScenes.isSnowScene(sceneKey)) {
      return "winter";
    }
    if (tempC != null && Number(tempC) <= 8) return "winter";
    if (tempC != null && Number(tempC) <= 17) return "jacket";
    if ((tempC != null && Number(tempC) >= 30) || Number(uvIndex || 0) >= 6) return "sun";
    return "casual";
  }

  // Flat original vector silhouette using ONLY Forest and gold CSS variables
  function renderCharacterOutfitSvg(mode) {
    const svg = document.getElementById("day-character-svg");
    const labelEl = document.getElementById("day-outfit-label");
    if (!svg) return;

    const head = `<circle cx="60" cy="60" r="9.5" fill="var(--text-main)" />`;
    const legs = `<path d="M53 108 L51 132 M67 108 L69 132" stroke="var(--text-main)" stroke-width="5" stroke-linecap="round"/>`;
    const ground = `<ellipse cx="60" cy="134" rx="28" ry="3.5" fill="rgba(20, 32, 26, 0.55)" />`;

    let body = "";
    let extra = "";
    let labelKey = "home.outfit_casual";

    if (mode === "rain" || mode === "storm") {
      const umbColor = mode === "storm" ? "var(--warning)" : "var(--accent)";
      labelKey = "home.outfit_umbrella";
      extra = `
        <path d="M18 44 Q60 10 102 44 Z" fill="${umbColor}" stroke="var(--bg-page)" stroke-width="2" />
        <line x1="60" y1="43" x2="60" y2="83" stroke="var(--text-main)" stroke-width="2.6" stroke-linecap="round" />
        <path d="M60 83 Q60 89 55 89" fill="none" stroke="var(--text-main)" stroke-width="2.6" stroke-linecap="round" />
      `;
      body = `
        <path d="M44 74 Q60 66 76 74 L81 112 L39 112 Z" fill="${umbColor}" stroke="var(--bg-page)" stroke-width="1.8" />
        <path d="M46 78 L60 84" stroke="var(--bg-page)" stroke-width="3.2" stroke-linecap="round" />
      `;
    } else if (mode === "winter") {
      labelKey = "home.outfit_winter";
      extra = `
        <path d="M50 57 Q60 44 70 57 Z" fill="var(--accent)" stroke="var(--bg-page)" stroke-width="1.4" />
        <circle cx="60" cy="46" r="3.4" fill="var(--text-main)" />
        <path d="M50 69 Q60 74 70 69 L68 78 Q60 82 52 78 Z" fill="var(--warning)" />
      `;
      body = `
        <path d="M41 74 Q60 66 79 74 L82 114 L38 114 Z" fill="var(--bg-surface)" stroke="var(--text-main)" stroke-width="1.8" />
        <line x1="60" y1="77" x2="60" y2="112" stroke="var(--accent)" stroke-width="2" />
      `;
    } else if (mode === "jacket") {
      labelKey = "home.outfit_jacket";
      body = `
        <path d="M43 74 Q60 67 77 74 L78 109 L42 109 Z" fill="var(--bg-surface)" stroke="var(--accent)" stroke-width="1.8" />
        <line x1="60" y1="74" x2="60" y2="108" stroke="var(--text-secondary)" stroke-width="1.5" />
      `;
    } else if (mode === "sun") {
      labelKey = "home.outfit_sun";
      extra = `
        <ellipse cx="60" cy="53" rx="19" ry="3.8" fill="var(--accent)" stroke="var(--bg-page)" stroke-width="1.2" />
        <path d="M51 53 Q60 43 69 53 Z" fill="var(--accent)" />
      `;
      body = `
        <path d="M47 73 Q60 68 73 73 L74 108 L46 108 Z" fill="var(--text-main)" stroke="var(--bg-page)" stroke-width="1.5" />
      `;
    } else {
      body = `
        <path d="M46 73 Q60 68 74 73 L75 108 L45 108 Z" fill="var(--text-secondary)" stroke="var(--bg-page)" stroke-width="1.5" />
      `;
    }

    svg.innerHTML = `${ground}${legs}${body}${head}${extra}`;
    if (labelEl) labelEl.textContent = tr(labelKey);
  }

  function inferHourScene(row, fallbackCurrent) {
    if (!window.WeatherScenes) return "cloudy-day";
    if (row && row.weather_code != null) {
      return window.WeatherScenes.resolveScene(
        row.weather_code,
        row.is_day != null ? row.is_day : 1,
        row.wind,
        row.temp
      );
    }
    const c = fallbackCurrent || {};
    return window.WeatherScenes.resolveScene(c.weather_code, c.is_day, c.wind, c.temp);
  }

  function renderDaySliderMarkers(data) {
    const rainLayer = document.getElementById("day-rain-band-layer");
    const bestLayer = document.getElementById("day-best-band-layer");
    const ticksEl = document.getElementById("day-slider-ticks");
    const bestLegend = document.getElementById("day-best-legend");
    const hourly = (data && data.hourly) || [];
    const maxIdx = Math.max(hourly.length - 1, 1);

    if (rainLayer) {
      const unitW = 100 / Math.max(hourly.length, 1);
      rainLayer.innerHTML = hourly
        .map((h, i) => {
          const wet = (Number(h.rain_chance) || 0) >= 40 || (Number(h.rain_mm) || 0) >= 0.2;
          if (!wet) return "";
          const left = (i / maxIdx) * (100 - unitW);
          return `<span class="day-rain-mark" style="left:${left.toFixed(2)}%;width:${Math.max(unitW, 4).toFixed(2)}%;"></span>`;
        })
        .join("");
    }

    const slot = data && data.best_times ? data.best_times[selectedActivity] : null;
    if (bestLayer) {
      if (slot && slot.suitable && slot.start_label && hourly.length) {
        let startIdx = hourly.findIndex((h) => h.label === slot.start_label);
        let endIdx = hourly.findIndex((h) => h.label === slot.end_label);
        if (startIdx < 0) startIdx = 0;
        if (endIdx < startIdx) endIdx = Math.min(startIdx + 2, maxIdx);
        const leftPct = (startIdx / maxIdx) * 100;
        const widthPct = Math.max(((endIdx - startIdx) / maxIdx) * 100, 7);
        bestLayer.innerHTML = `<span class="day-best-mark" style="left:${Math.min(leftPct, 93).toFixed(2)}%;width:${Math.min(widthPct, 100 - Math.min(leftPct, 93)).toFixed(2)}%;"></span>`;
      } else {
        bestLayer.innerHTML = "";
      }
    }

    if (bestLegend) {
      if (slot && slot.suitable && slot.start_label && slot.end_label) {
        bestLegend.textContent = `${tr("home.best_window")}: ${slot.start_label} – ${slot.end_label}`;
      } else {
        bestLegend.textContent = tr("home.best_window_none");
      }
    }

    if (ticksEl && hourly.length) {
      const indices = [0, 6, 12, 18, hourly.length - 1].filter((v, idx, arr) => v < hourly.length && arr.indexOf(v) === idx);
      ticksEl.innerHTML = indices
        .map((i) => {
          const text = i === 0 ? tr("common.now") : hourly[i].label;
          return `<span>${escapeHtml(text)}</span>`;
        })
        .join("");
    }
  }

  function applySliderHour(hourIdx) {
    if (!lastWeatherData) return;
    const hourly = lastWeatherData.hourly || [];
    const current = lastWeatherData.current || {};
    const uTemp = tempUnitLabel();
    const maxIdx = Math.max(hourly.length - 1, 0);
    const idx = Math.max(0, Math.min(maxIdx, Number(hourIdx) || 0));
    const isNow = idx === 0;
    const row = hourly[idx] || {};

    if (dayNowBtn) dayNowBtn.disabled = isNow;

    const clockEl = document.getElementById("day-stage-clock");
    const phaseEl = document.getElementById("day-stage-phase");
    const activeLblEl = document.getElementById("day-slider-active-label");
    const scrimEl = document.getElementById("day-light-scrim");
    const statsEl = document.getElementById("day-hour-stats");
    const feelsEl = document.getElementById("current-feels");

    const clockLabel = isNow
      ? tr("common.now")
      : `${row.label}${row.day_label ? ` · ${row.day_label}` : ""}`;
    if (clockEl) clockEl.textContent = clockLabel;
    if (activeLblEl) activeLblEl.textContent = isNow ? tr("common.now") : row.label;

    const parsedHour = parseInt(((isNow ? current.time : row.time) || "12:00").slice(-5, -3), 10);
    const rowHour = Number.isFinite(parsedHour) ? parsedHour : 12;
    const isDayVal = isNow ? current.is_day : row.is_day;
    const phase = getDaylightPhase(rowHour, isDayVal);
    if (phaseEl) phaseEl.textContent = tr(`home.daylight_${phase}`);
    if (scrimEl) scrimEl.className = `day-light-scrim is-${phase}`;

    const sceneKey =
      previewScene && previewScene !== "live"
        ? previewScene
        : inferHourScene(isNow ? current : row, current);
    currentSceneKey = sceneKey;
    if (window.WeatherScenes && weatherHero && weatherScene) {
      window.WeatherScenes.applyScene(weatherHero, weatherScene, lakesideScene, sceneKey);
    }

    const dispTemp = isNow ? current.temp : row.temp;
    const dispIcon = isNow ? current.icon : row.icon;
    const dispCond = isNow ? current.condition : row.condition;
    const dispRainChance = isNow ? current.rain_chance : row.rain_chance;
    const dispRainMm = isNow ? current.precipitation : row.rain_mm;
    const dispWind = isNow ? current.wind : row.wind;
    const dispUv = isNow ? current.uv_index : row.uv_index;

    document.getElementById("current-temp").textContent = formatTempNum(dispTemp, 0);
    document.getElementById("current-temp-unit").textContent = uTemp;
    document.getElementById("current-icon").innerHTML = iconSvg(dispIcon || "cloud", "icon-lg");
    document.getElementById("current-condition").textContent = trWeather(dispCond);

    if (feelsEl) {
      if (isNow && current.feels_like != null) {
        feelsEl.textContent = `${tr("home.feels_like")} ${formatTemp(current.feels_like)}`;
        feelsEl.hidden = false;
      } else {
        feelsEl.hidden = true;
      }
    }

    if (statsEl) {
      const bits = [];
      if (dispRainChance != null) bits.push(`${dispRainChance}% ${tr("home.tab_rain").toLowerCase()}`);
      if (dispRainMm != null && Number(dispRainMm) > 0) bits.push(`${Number(dispRainMm).toFixed(1)} mm`);
      if (dispWind != null) bits.push(formatWind(dispWind, 0));
      statsEl.textContent = bits.join("  ·  ") || "—";
    }

    const outfitMode = resolveOutfitMode(sceneKey, dispTemp, dispUv, dispRainChance, dispRainMm);
    renderCharacterOutfitSvg(outfitMode);

    if (daySlider) {
      daySlider.setAttribute("aria-valuetext", `${clockLabel}, ${formatTempNum(dispTemp, 0)}${uTemp}, ${trWeather(dispCond)}`);
    }
  }

  function setupDaySlider(data) {
    if (!daySlider) return;
    const hourly = (data && data.hourly) || [];
    daySlider.max = String(Math.max(hourly.length - 1, 0));
    daySlider.disabled = hourly.length === 0;
    daySlider.value = "0";
    renderDaySliderMarkers(data);
    applySliderHour(0);
  }

  if (daySlider) {
    daySlider.addEventListener("input", () => {
      applySliderHour(Number(daySlider.value));
    });
  }

  if (dayNowBtn && daySlider) {
    dayNowBtn.addEventListener("click", () => {
      daySlider.value = "0";
      applySliderHour(0);
      daySlider.focus();
    });
  }

  if (detailsToggleBtn && detailsDrawer) {
    detailsToggleBtn.addEventListener("click", () => {
      const willOpen = detailsDrawer.hidden;
      detailsDrawer.hidden = !willOpen;
      detailsToggleBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
      const lbl = document.getElementById("toggle-details-label");
      const ico = document.getElementById("toggle-details-icon");
      if (lbl) lbl.textContent = willOpen ? tr("home.hide_details") : tr("home.see_details");
      if (ico) ico.innerHTML = iconSvg(willOpen ? "chevron-up" : "chevron-down", "icon-sm");
      if (willOpen && homeHourlyChart && typeof homeHourlyChart.resize === "function") {
        setTimeout(() => homeHourlyChart.resize(), 40);
      }
    });
  }

  function selectPlace(place) {
    clearTimeout(debounceTimer);
    searchInput.value = place.name;
    clearBtn.hidden = false;
    hideResults();
    setDemoUI(null);
    resetScenePreview();
    recordSearchHistory(place);
    loadWeather(place);
  }

  const saveBtn = document.getElementById("home-save-btn");
  const saveLabel = document.getElementById("home-save-label");
  if (saveBtn) {
    saveBtn.addEventListener("click", async () => {
      if (activeDemoMode) return;
      const place = activePlace || getActiveLocation();
      if (!window.APP_CONFIG || !window.APP_CONFIG.currentUser) {
        window.location.href = "/saved";
        return;
      }
      saveBtn.disabled = true;
      try {
        const resp = await apiFetch("/api/favourites", {
          method: "POST",
          body: {
            name: place.name,
            region: place.region || "",
            country: place.country || "",
            latitude: place.latitude,
            longitude: place.longitude,
          },
        });
        if (resp.ok && saveLabel) {
          saveLabel.textContent = tr("home.saved");
        } else {
          const data = await resp.json().catch(() => ({}));
          setStatus(statusBar, "error", data.error || tr("common.network_error_weather"));
        }
      } catch (_err) {
        setStatus(statusBar, "error", tr("common.network_error_weather"));
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  // ---------- Opt-in Web Push rain notifications ----------

  const pushEnableBtn = document.getElementById("push-enable-btn");
  const pushTestBtn = document.getElementById("push-test-btn");
  const pushDisableBtn = document.getElementById("push-disable-btn");
  const pushStatusText = document.getElementById("push-status-text");

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function setPushUI(enabled, message) {
    pushEnableBtn.hidden = enabled;
    pushTestBtn.hidden = !enabled;
    pushDisableBtn.hidden = !enabled;
    if (message) pushStatusText.textContent = message;
  }

  async function syncPushState() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      if (!reg) return;
      const sub = await reg.pushManager.getSubscription();
      if (sub) setPushUI(true, tr("home.push_on"));
    } catch (_err) {
      // Passive check only; never prompt on page load
    }
  }

  function getPositionOnce() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error(tr("common.location_unsupported")));
        return;
      }
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        timeout: 12000,
        maximumAge: 300000,
      });
    });
  }

  pushEnableBtn.addEventListener("click", async () => {
    if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      pushStatusText.textContent = tr("home.push_unsupported");
      return;
    }

    pushEnableBtn.disabled = true;
    pushStatusText.textContent = tr("home.push_requesting");

    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        pushStatusText.textContent = tr("home.push_denied");
        return;
      }

      const pos = await getPositionOnce();
      const lat = Number(pos.coords.latitude.toFixed(4));
      const lon = Number(pos.coords.longitude.toFixed(4));

      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;

      const keyResp = await fetch("/api/push/public-key");
      const keyData = await keyResp.json();
      if (!keyResp.ok || !keyData.public_key) {
        pushStatusText.textContent = tr("common.network_error_weather");
        return;
      }

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyData.public_key),
        });
      }

      const placeName = activePlace && activePlace.name ? activePlace.name : tr("common.your_location");
      const saveResp = await apiFetch("/api/push/subscribe", {
        method: "POST",
        body: {
          subscription: sub.toJSON(),
          place_name: placeName,
          latitude: lat,
          longitude: lon,
        },
      });
      const saveData = await saveResp.json().catch(() => ({}));
      if (!saveResp.ok) {
        pushStatusText.textContent = saveData.error || tr("common.network_error_weather");
        return;
      }

      setPushUI(true, tr("home.push_on_for", { coords: formatCoords(lat, lon) }));
    } catch (err) {
      if (err && err.code === 1) pushStatusText.textContent = tr("home.push_loc_denied");
      else if (err && err.code === 3) pushStatusText.textContent = tr("common.location_timeout");
      else pushStatusText.textContent = err.message || tr("home.push_unsupported");
    } finally {
      pushEnableBtn.disabled = false;
    }
  });

  pushTestBtn.addEventListener("click", async () => {
    pushTestBtn.disabled = true;
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (!sub) {
        setPushUI(false, tr("home.push_off"));
        return;
      }
      const resp = await apiFetch("/api/push/test", {
        method: "POST",
        body: { endpoint: sub.endpoint },
      });
      const data = await resp.json().catch(() => ({}));
      pushStatusText.textContent = resp.ok ? tr("home.push_test_sent") : (data.error || tr("common.network_error_weather"));
    } catch (_err) {
      pushStatusText.textContent = tr("common.network_error_weather");
    } finally {
      pushTestBtn.disabled = false;
    }
  });

  pushDisableBtn.addEventListener("click", async () => {
    pushDisableBtn.disabled = true;
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        const endpoint = sub.endpoint;
        await sub.unsubscribe();
        await apiFetch("/api/push/unsubscribe", {
          method: "POST",
          body: { endpoint },
        });
      }
      setPushUI(false, tr("home.push_off"));
    } catch (_err) {
      pushStatusText.textContent = tr("common.network_error_weather");
    } finally {
      pushDisableBtn.disabled = false;
    }
  });

  // ---------- Search & geolocation events ----------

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
      setStatus(statusBar, "error", tr("common.min_two_letters"));
      return;
    }
    runGeocodeSearch(query, true);
  });

  resultsBox.addEventListener("click", (event) => {
    const item = event.target.closest(".search-result-item");
    if (!item) return;
    const place = lastSearchResults[Number(item.dataset.index)];
    if (place) selectPlace(place);
  });

  document.addEventListener("click", (event) => {
    if (!searchForm.contains(event.target)) hideResults();
  });

  locateBtn.addEventListener("click", () => {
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
        setDemoUI(null);
        resetScenePreview();
        loadWeather(place);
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

  if (sceneSelect) {
    sceneSelect.addEventListener("change", () => {
      previewScene = sceneSelect.value || "live";
      updateHeroScene(lastWeatherData ? lastWeatherData.current : null);
    });
  }

  function handleSoundToggle() {
    if (!window.WeatherAudio) return;
    if (!window.WeatherAudio.isSupported()) {
      setStatus(statusBar, "error", tr("scene.sound_unsupported"));
      return;
    }
    if (window.WeatherAudio.getMode() !== "off") {
      window.WeatherAudio.stop();
      updateSoundButton("off");
    } else {
      const target = preferredSoundForScene(currentSceneKey);
      if (target === "off") {
        window.WeatherAudio.stop();
        updateSoundButton("off");
        return;
      }
      window.WeatherAudio.start(target);
      updateSoundButton(target);
    }
  }

  let activeHourlyTab = "temp";
  let homeHourlyChart = null;

  function hourlyMetricMeta(tab) {
    const prefs = window.AppCommon.getPreferences ? window.AppCommon.getPreferences() : { temp_unit: "C", wind_unit: "kmh" };
    if (tab === "wind") {
      const unit = prefs.wind_unit === "mph" ? "mph" : "km/h";
      return {
        label: `${tr("home.tab_wind")} (${unit})`,
        value: (h) => (h.wind != null ? Math.round(window.AppCommon.convertWind(h.wind)) : null),
        format: (h) => (h.wind != null ? `${Math.round(window.AppCommon.convertWind(h.wind))} ${unit}` : "—"),
      };
    }
    if (tab === "rain") {
      return {
        label: `${tr("home.tab_rain")} (%)`,
        value: (h) => (h.rain_chance != null ? Number(h.rain_chance) : null),
        format: (h) => {
          if (h.rain_chance == null) return "—";
          return `${h.rain_chance}%`;
        },
        sub: (h) => (h.rain_mm != null && Number(h.rain_mm) > 0 ? `${Number(h.rain_mm).toFixed(1)} mm` : "0 mm"),
      };
    }
    if (tab === "uv") {
      return {
        label: tr("home.tab_uv"),
        value: (h) => (h.uv_index != null ? Number(h.uv_index) : null),
        format: (h) => (h.uv_index != null ? `${Number(h.uv_index).toFixed(1)}` : "—"),
      };
    }
    if (tab === "pressure") {
      return {
        label: `${tr("home.tab_pressure")} (hPa)`,
        value: (h) => (h.pressure != null ? Number(h.pressure) : null),
        format: (h) => (h.pressure != null ? `${Math.round(Number(h.pressure))}` : "—"),
      };
    }
    const tUnit = prefs.temp_unit === "F" ? "°F" : "°C";
    return {
      label: `${tr("home.tab_temp")} (${tUnit})`,
      value: (h) => (h.temp != null ? Math.round(window.AppCommon.convertTemp(h.temp)) : null),
      format: (h) => (h.temp != null ? `${Math.round(window.AppCommon.convertTemp(h.temp))}°` : "—"),
    };
  }

  function renderUpcomingHours(data) {
    const hourly = (data && data.hourly ? data.hourly : []).slice(0, 12);
    const meta = hourlyMetricMeta(activeHourlyTab);

    document.querySelectorAll("[data-hourly-tab]").forEach((btn) => {
      const isMatch = btn.getAttribute("data-hourly-tab") === activeHourlyTab;
      btn.classList.toggle("is-active", isMatch);
      btn.setAttribute("aria-selected", isMatch ? "true" : "false");
    });

    const hourlyEl = document.getElementById("hourly-strip");
    if (hourlyEl) {
      hourlyEl.innerHTML = hourly
        .map((item, idx) => {
          const timeLabel = idx === 0 ? tr("common.now") : item.label;
          const mainVal = meta.format(item);
          const extra =
            activeHourlyTab === "rain"
              ? meta.sub(item)
              : item.rain_chance != null
                ? `${item.rain_chance}%`
                : "";
          return `
            <div class="dark-hour-cell ${idx === 0 ? "is-now" : ""}">
              <span class="dark-hour-time">${escapeHtml(timeLabel)}</span>
              <span class="dark-hour-icon">${iconSvg(item.icon || "cloud", "icon-md")}</span>
              <span class="dark-hour-val">${escapeHtml(mainVal)}</span>
              <span class="dark-hour-sub">${escapeHtml(extra)}</span>
            </div>
          `;
        })
        .join("");
    }

    const canvas = document.getElementById("home-hourly-chart");
    if (!canvas || typeof window.Chart === "undefined" || !hourly.length) return;

    const labels = hourly.map((item, idx) => (idx === 0 ? tr("common.now") : item.label));
    const series = hourly.map((item) => meta.value(item));
    const valid = series.filter((v) => v != null && Number.isFinite(v));
    if (!valid.length) return;

    if (homeHourlyChart) {
      homeHourlyChart.destroy();
      homeHourlyChart = null;
    }

    const minV = Math.min(...valid);
    const maxV = Math.max(...valid);
    const pad = activeHourlyTab === "rain" ? 5 : activeHourlyTab === "pressure" ? 2 : Math.max(1, (maxV - minV) * 0.2);

    homeHourlyChart = new window.Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: meta.label,
            data: series,
            borderColor: cssVar("--accent"),
            backgroundColor: cssVar("--accent"),
            borderWidth: 2.2,
            pointRadius: 3,
            pointHoverRadius: 5,
            pointBackgroundColor: cssVar("--accent"),
            pointBorderColor: cssVar("--bg-surface"),
            pointBorderWidth: 1.5,
            tension: 0.35,
            fill: false,
            spanGaps: true,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: cssVar("--bg-page"),
            borderColor: cssVar("--border"),
            borderWidth: 1,
            titleColor: cssVar("--text-main"),
            bodyColor: cssVar("--accent"),
            displayColors: false,
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: cssVar("--text-secondary"), font: { size: 11 }, maxTicksLimit: 6 },
            border: { color: cssVar("--border") },
          },
          y: {
            suggestedMin: activeHourlyTab === "rain" || activeHourlyTab === "uv" ? 0 : Math.floor(minV - pad),
            suggestedMax: activeHourlyTab === "rain" ? 100 : Math.ceil(maxV + pad),
            grid: { color: cssVar("--border") },
            ticks: { color: cssVar("--text-secondary"), font: { size: 11 }, maxTicksLimit: 4 },
            border: { display: false },
          },
        },
      },
    });
  }

  function renderNextHoursRain(data) {
    const hourly = (data && data.hourly ? data.hourly : []).slice(0, 12);
    const totalEl = document.getElementById("next-hours-total");
    const summaryEl = document.getElementById("next-hours-summary");
    const barsEl = document.getElementById("next-hours-bars");
    if (!totalEl || !summaryEl || !barsEl) return;

    const totalMm = hourly.reduce((acc, h) => acc + (Number(h.rain_mm) > 0 ? Number(h.rain_mm) : 0), 0);
    const wetRows = hourly.filter((h) => Number(h.rain_mm) > 0 || (h.rain_chance != null && Number(h.rain_chance) >= 40));
    totalEl.textContent = `${totalMm.toFixed(1)} mm`;

    if (!wetRows.length && totalMm <= 0) {
      summaryEl.textContent = tr("home.no_rain_next_hours");
    } else {
      let peakRow = hourly[0];
      hourly.forEach((h) => {
        const curScore = (Number(h.rain_mm) || 0) * 100 + (Number(h.rain_chance) || 0);
        const bestScore = peakRow ? (Number(peakRow.rain_mm) || 0) * 100 + (Number(peakRow.rain_chance) || 0) : -1;
        if (curScore > bestScore) peakRow = h;
      });
      const peakTime = peakRow ? peakRow.label : "";
      const peakText = peakTime ? tr("home.peak_around", { time: peakTime }) : "";
      const totalText = tr("home.total_12h", { mm: totalMm.toFixed(1) });
      summaryEl.textContent = [peakText, totalText].filter(Boolean).join(" · ");
    }

    const maxMm = Math.max(1, ...hourly.map((h) => Number(h.rain_mm) || 0));
    barsEl.innerHTML = hourly
      .map((item, idx) => {
        const mm = Number(item.rain_mm) > 0 ? Number(item.rain_mm) : 0;
        const pct = mm > 0 ? Math.max(12, Math.round((mm / maxMm) * 100)) : 4;
        const timeLabel = idx === 0 ? tr("common.now") : item.label.slice(0, 2);
        const mmText = mm > 0 ? `${mm.toFixed(1)}` : "0";
        return `
          <div class="rain-bar-col" title="${escapeHtml(item.label)}: ${mm.toFixed(1)} mm (${item.rain_chance != null ? item.rain_chance + "%" : "—"})">
            <span class="rain-bar-mm">${escapeHtml(mmText)}</span>
            <span class="rain-bar-track">
              <span class="rain-bar-fill ${mm > 0 ? "is-wet" : ""}" style="height:${pct}%"></span>
            </span>
            <span class="rain-bar-time">${escapeHtml(timeLabel)}</span>
          </div>
        `;
      })
      .join("");
  }

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function rainChanceColor(chance) {
    const c = Number(chance) || 0;
    const accent = cssVar("--accent");
    const warning = cssVar("--warning");
    if (c >= 80) return warning;
    if (c >= 60) return accent;
    if (c >= 35) return "rgba(227, 176, 75, 0.58)";
    if (c >= 15) return "rgba(185, 196, 187, 0.34)";
    return cssVar("--bg-page");
  }

  function polarPoint(cx, cy, r, deg) {
    const rad = (deg * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
  }

  function clockWedgePath(cx, cy, innerR, outerR, startDeg, endDeg) {
    const [x1, y1] = polarPoint(cx, cy, outerR, startDeg);
    const [x2, y2] = polarPoint(cx, cy, outerR, endDeg);
    const [x3, y3] = polarPoint(cx, cy, innerR, endDeg);
    const [x4, y4] = polarPoint(cx, cy, innerR, startDeg);
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${outerR} ${outerR} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${innerR} ${innerR} 0 0 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`;
  }

  function renderRainClock(data) {
    const svg = document.getElementById("rain-clock-svg");
    const summaryEl = document.getElementById("rain-clock-summary");
    if (!svg || !summaryEl) return;

    const hourly = (data && data.hourly ? data.hourly : []).slice(0, 12);
    if (!hourly.length) {
      svg.innerHTML = "";
      summaryEl.textContent = "—";
      return;
    }

    const bySlot = new Array(12).fill(null);
    hourly.forEach((item, idx) => {
      const parsed = parseInt((item.label || "0").slice(0, 2), 10);
      const slot = Number.isFinite(parsed) ? ((parsed % 12) + 12) % 12 : idx % 12;
      bySlot[slot] = { ...item, isNow: idx === 0 };
    });

    const cx = 90;
    const cy = 90;
    const outerR = 68;
    const innerR = 34;

    let maxChance = 0;
    let peakItem = null;
    hourly.forEach((item) => {
      const ch = Number(item.rain_chance) || 0;
      const mm = Number(item.rain_mm) || 0;
      if (ch > maxChance) maxChance = ch;
      if (ch >= 40 || mm >= 0.2) {
        if (!peakItem) {
          peakItem = item;
        } else {
          const curScore = ch + mm * 20;
          const prevScore = (Number(peakItem.rain_chance) || 0) + (Number(peakItem.rain_mm) || 0) * 20;
          if (curScore > prevScore) peakItem = item;
        }
      }
    });

    let wedges = "";
    let nowRing = "";
    for (let slot = 0; slot < 12; slot += 1) {
      const item = bySlot[slot];
      const startDeg = slot * 30 - 90;
      const endDeg = startDeg + 30;
      const chance = item && item.rain_chance != null ? Number(item.rain_chance) : 0;
      const fill = rainChanceColor(chance);
      const titleText = item
        ? `${item.label}: ${chance}% · ${Number(item.rain_mm || 0).toFixed(1)} mm`
        : "—";
      wedges += `<path class="rc-wedge" d="${clockWedgePath(cx, cy, innerR, outerR, startDeg, endDeg)}" fill="${fill}"><title>${escapeHtml(titleText)}</title></path>`;
      if (item && item.isNow) {
        const [ox1, oy1] = polarPoint(cx, cy, outerR + 3, startDeg + 2);
        const [ox2, oy2] = polarPoint(cx, cy, outerR + 3, endDeg - 2);
        nowRing = `<path class="rc-now-ring" d="M ${ox1.toFixed(2)} ${oy1.toFixed(2)} A ${outerR + 3} ${outerR + 3} 0 0 1 ${ox2.toFixed(2)} ${oy2.toFixed(2)}" />`;
      }
    }

    const ticks = [
      { label: "12", x: 90, y: 12 },
      { label: "3", x: 170, y: 94 },
      { label: "6", x: 90, y: 175 },
      { label: "9", x: 10, y: 94 },
    ]
      .map((t) => `<text class="rc-tick-label" x="${t.x}" y="${t.y}" text-anchor="middle">${t.label}</text>`)
      .join("");

    svg.innerHTML = `${wedges}${nowRing}<circle class="rc-center-cap" cx="${cx}" cy="${cy}" r="${innerR - 2}" /><text class="rc-center-pct" x="${cx}" y="${cy + 3}" text-anchor="middle">${Math.round(maxChance)}%</text><text class="rc-center-sub" x="${cx}" y="${cy + 16}" text-anchor="middle">${escapeHtml(tr("home.max_short"))}</text>${ticks}`;

    if (peakItem) {
      summaryEl.textContent = tr("home.rain_expected_around", { time: peakItem.label });
    } else {
      summaryEl.textContent = tr("home.rain_unlikely");
    }
  }

  let trustCacheKey = "";
  let trustDataCache = null;

  function renderTrustFromData(payload) {
    const badge = document.getElementById("trust-badge");
    const bars = document.getElementById("trust-bars");
    const reasonEl = document.getElementById("trust-reason");
    const listEl = document.getElementById("trust-models-list");
    const retryBtn = document.getElementById("trust-retry-btn");
    if (!badge || !bars || !reasonEl || !listEl) return;

    if (retryBtn) retryBtn.hidden = true;
    const models = (payload && payload.models) || [];
    const validHighs = models.map((m) => m.avg_high).filter((v) => v != null && Number.isFinite(Number(v)));
    const validRains = models.map((m) => m.total_rain_mm).filter((v) => v != null && Number.isFinite(Number(v)));

    if (models.length < 3 || validHighs.length < 3) {
      badge.className = "trust-badge";
      badge.textContent = "—";
      bars.className = "trust-bars";
      reasonEl.textContent = tr("home.trust_error");
      listEl.hidden = true;
      if (retryBtn) retryBtn.hidden = false;
      return;
    }

    const tempSpreadC = Math.max(...validHighs) - Math.min(...validHighs);
    const rainSpreadMm = validRains.length >= 2 ? Math.max(...validRains) - Math.min(...validRains) : 0;

    let level = "high";
    if (tempSpreadC > 3.5 || rainSpreadMm > 25) {
      level = "low";
    } else if (tempSpreadC > 1.5 || rainSpreadMm > 8) {
      level = "medium";
    }

    badge.className = `trust-badge is-${level}`;
    badge.textContent = tr(`home.trust_${level}`);
    bars.className = `trust-bars is-${level}`;

    const prefs = window.AppCommon.getPreferences ? window.AppCommon.getPreferences() : { temp_unit: "C" };
    const isF = prefs.temp_unit === "F";
    const tempSpreadDisp = (isF ? tempSpreadC * 1.8 : tempSpreadC).toFixed(1);
    const tempUnit = isF ? "°F" : "°C";
    reasonEl.textContent = tr("home.trust_reason", {
      temp: tempSpreadDisp,
      unit: tempUnit,
      rain: rainSpreadMm.toFixed(1),
    });

    const headRow = `<li class="trust-model-row is-head"><strong>${escapeHtml(tr("home.trust_model"))}</strong><span>${escapeHtml(tr("home.trust_avg_high"))}</span><span>${escapeHtml(tr("home.trust_total_rain"))}</span></li>`;
    const bodyRows = models
      .map((m) => {
        const hi = m.avg_high != null ? formatTemp(m.avg_high, 1) : "—";
        const rn = m.total_rain_mm != null ? `${Number(m.total_rain_mm).toFixed(1)} mm` : "—";
        return `<li class="trust-model-row"><strong>${escapeHtml(m.label)}</strong><span>${escapeHtml(hi)}</span><span>${escapeHtml(rn)}</span></li>`;
      })
      .join("");
    listEl.innerHTML = headRow + bodyRows;
    listEl.hidden = false;
  }

  async function loadForecastTrustMeter(place, forceRetry) {
    const badge = document.getElementById("trust-badge");
    const bars = document.getElementById("trust-bars");
    const reasonEl = document.getElementById("trust-reason");
    const listEl = document.getElementById("trust-models-list");
    const retryBtn = document.getElementById("trust-retry-btn");
    if (!badge || !bars || !reasonEl || !listEl) return;

    if (activeDemoMode) {
      badge.className = "trust-badge";
      badge.textContent = "DEMO";
      bars.className = "trust-bars";
      reasonEl.textContent = tr("home.trust_demo");
      listEl.hidden = true;
      if (retryBtn) retryBtn.hidden = true;
      return;
    }

    if (!place || place.latitude == null || place.longitude == null) return;
    const key = `${Number(place.latitude).toFixed(2)},${Number(place.longitude).toFixed(2)}`;
    if (!forceRetry && key === trustCacheKey && trustDataCache) {
      renderTrustFromData(trustDataCache);
      return;
    }

    trustCacheKey = key;
    trustDataCache = null;
    badge.className = "trust-badge";
    badge.textContent = "…";
    bars.className = "trust-bars";
    reasonEl.textContent = tr("home.trust_loading");
    listEl.hidden = true;
    if (retryBtn) retryBtn.hidden = true;

    try {
      const resp = await fetch(`/api/models?lat=${encodeURIComponent(place.latitude)}&lon=${encodeURIComponent(place.longitude)}`);
      let payload = {};
      try {
        payload = await resp.json();
      } catch (_err) {
        payload = {};
      }
      if (!resp.ok) {
        badge.textContent = "—";
        reasonEl.textContent = payload.error || tr("home.trust_error");
        if (retryBtn) retryBtn.hidden = false;
        return;
      }
      if (key !== trustCacheKey) return;
      trustDataCache = payload;
      renderTrustFromData(payload);
    } catch (_err) {
      badge.textContent = "—";
      reasonEl.textContent = tr("home.trust_error");
      if (retryBtn) retryBtn.hidden = false;
    }
  }

  const trustRetryBtn = document.getElementById("trust-retry-btn");
  if (trustRetryBtn) {
    trustRetryBtn.addEventListener("click", () => {
      loadForecastTrustMeter(activePlace || getActiveLocation(), true);
    });
  }

  document.querySelectorAll("[data-hourly-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeHourlyTab = btn.getAttribute("data-hourly-tab") || "temp";
      if (lastWeatherData) renderUpcomingHours(lastWeatherData);
    });
  });

  const shareBtn = document.getElementById("home-share-btn");
  if (shareBtn) {
    shareBtn.addEventListener("click", async () => {
      const placeTitle = document.getElementById("place-name").textContent || "Weather";
      const tempVal = document.getElementById("current-temp").textContent || "";
      const tempUnit = document.getElementById("current-temp-unit").textContent || "";
      const condVal = document.getElementById("current-condition").textContent || "";
      const shareUrl = window.location.href;
      const shareText = `${placeTitle}: ${tempVal}${tempUnit}, ${condVal}`;

      if (navigator.share) {
        try {
          await navigator.share({ title: shareTitle, text: shareText, url: shareUrl });
          return;
        } catch (_err) {
          // User cancelled or share failed; fall through to copy
        }
      }
      try {
        await navigator.clipboard.writeText(`${shareText} — ${shareUrl}`);
        setStatus(statusBar, "info", tr("home.link_copied"));
      } catch (_err) {
        setStatus(statusBar, "info", shareUrl);
      }
    });
  }

  window.addEventListener("resize", () => {
    if (lastWeatherData || previewScene !== "live") {
      updateHeroScene(lastWeatherData ? lastWeatherData.current : null);
    }
  });

  if (soundToggleBtn) {
    soundToggleBtn.addEventListener("click", handleSoundToggle);
  }
  window.addEventListener("pagehide", () => {
    if (window.WeatherAudio) window.WeatherAudio.stop();
  });

  window.addEventListener("giwp:prefs-changed", () => {
    if (activeDemoMode) {
      enterDemoMode(activeDemoMode);
      return;
    }
    if (activePlace) loadWeather(activePlace);
    else if (lastWeatherData) renderWeather(getActiveLocation(), lastWeatherData);
  });

  demoButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const modeKey = btn.getAttribute("data-demo");
      if (activeDemoMode === modeKey) exitDemoMode();
      else enterDemoMode(modeKey);
    });
  });

  if (demoExitBtn) {
    demoExitBtn.addEventListener("click", () => exitDemoMode());
  }

  // Automatically refresh current weather every 15 minutes while the tab is visible
  setInterval(() => {
    if (!document.hidden && activePlace && !activeDemoMode) {
      loadWeather(activePlace, { silent: true });
    }
  }, REFRESH_MS);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && activePlace && !activeDemoMode && Date.now() - lastFetchAt >= REFRESH_MS) {
      loadWeather(activePlace, { silent: true });
    }
  });

  updateSoundButton("off");
  syncPushState();

  const urlDemo = new URLSearchParams(window.location.search).get("demo");
  if (urlDemo === "rain" || urlDemo === "storm" || urlDemo === "heat") {
    enterDemoMode(urlDemo);
  } else {
    loadWeather(getActiveLocation());
  }
})();
