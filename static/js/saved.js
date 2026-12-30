/* Saved Places page: stores places, search history, language, and units in browser localStorage.
   Fetches live weather and app warnings via stateless /api/saved-weather. No account needed. */

(function () {
  const {
    iconSvg,
    escapeHtml,
    formatCoords,
    setStatus,
    apiFetch,
    getSavedPlaces,
    addSavedPlace,
    removeSavedPlace,
    clearSavedPlaces,
    getSearchHistory,
    clearSearchHistory,
    getPreferences,
    resetPreferences,
    clearAllBrowserData,
    formatTemp,
    formatWind,
    tr,
    trWeather,
  } = window.AppCommon;

  const statusBar = document.getElementById("saved-status");
  const searchForm = document.getElementById("saved-search-form");
  const searchInput = document.getElementById("saved-search-input");
  const clearBtn = document.getElementById("saved-search-clear");
  const resultsBox = document.getElementById("saved-search-results");

  const favCountEl = document.getElementById("fav-count");
  const favEmpty = document.getElementById("fav-empty");
  const favList = document.getElementById("fav-list");
  const clearSavedBtn = document.getElementById("clear-saved-btn");

  const historyEmpty = document.getElementById("history-empty");
  const historyList = document.getElementById("history-list");
  const clearHistoryBtn = document.getElementById("clear-history-btn");

  const resetPrefsBtn = document.getElementById("reset-prefs-btn");
  const clearAllBtn = document.getElementById("clear-all-data-btn");

  let debounceTimer = null;
  let lastResults = [];

  function openHomeUrl(item) {
    const q = new URLSearchParams({
      lat: item.latitude,
      lon: item.longitude,
      name: item.name,
      region: item.region || "",
      country: item.country || "",
    });
    return `/?${q.toString()}`;
  }

  function renderFavourites(items) {
    const list = items || [];
    if (favCountEl) favCountEl.textContent = String(list.length);
    if (clearSavedBtn) clearSavedBtn.hidden = list.length === 0;

    if (!list.length) {
      favList.hidden = true;
      favList.innerHTML = "";
      favEmpty.hidden = false;
      return;
    }

    favEmpty.hidden = true;
    favList.hidden = false;
    favList.innerHTML = list
      .map((item) => {
        const sub = [item.region, item.country].filter(Boolean).join(", ");
        const cur = item.current;
        const alerts = item.alerts || [];
        const tempText = cur && cur.temp != null ? formatTemp(cur.temp, 0) : "—";
        const condText = cur ? trWeather(cur.condition || "") : (item.weather_error || tr("common.unavailable"));
        const windText = cur && cur.wind != null ? formatWind(cur.wind, 0) : "—";
        const rainText = cur && cur.rain_chance != null ? `${Math.round(cur.rain_chance)}%` : "—";
        const alertHtml = alerts.length
          ? `<span class="fav-alert-pill">${iconSvg("alert-triangle", "icon-sm")}<span>${escapeHtml(tr("saved.alert_count", { count: alerts.length }))}</span></span>`
          : `<span class="fav-ok-pill">${escapeHtml(tr("saved.no_alerts"))}</span>`;

        return `
          <li class="fav-row">
            <div class="fav-row-main">
              <div>
                <a href="${openHomeUrl(item)}" class="fav-name">${escapeHtml(item.name)}</a>
                <p class="fav-meta">${escapeHtml(sub || formatCoords(item.latitude, item.longitude))}</p>
              </div>
              <div class="fav-weather">
                <span class="fav-temp">${escapeHtml(tempText)}</span>
                <span class="fav-cond">${cur ? iconSvg(cur.icon || "cloud", "icon-sm") : ""}${escapeHtml(condText)}</span>
              </div>
            </div>
            <div class="fav-row-foot">
              <div class="fav-chips">
                ${alertHtml}
                <span class="fav-chip">${escapeHtml(tr("home.rain_chance"))}: ${escapeHtml(rainText)}</span>
                <span class="fav-chip">${escapeHtml(tr("home.wind"))}: ${escapeHtml(windText)}</span>
              </div>
              <button
                type="button"
                class="text-action-btn fav-remove-btn"
                data-lat="${escapeHtml(item.latitude)}"
                data-lon="${escapeHtml(item.longitude)}"
              >${escapeHtml(tr("saved.remove"))}</button>
            </div>
          </li>
        `;
      })
      .join("");
  }

  function renderHistory(items) {
    const list = items || [];
    if (clearHistoryBtn) clearHistoryBtn.hidden = list.length === 0;

    if (!list.length) {
      historyList.hidden = true;
      historyList.innerHTML = "";
      historyEmpty.hidden = false;
      return;
    }

    historyEmpty.hidden = true;
    historyList.hidden = false;
    historyList.innerHTML = list
      .map((item) => {
        const sub = [item.region, item.country].filter(Boolean).join(", ");
        const when = (item.searched_at || "").slice(0, 16).replace("T", " ");
        return `
          <li class="history-row">
            <a href="${openHomeUrl(item)}" class="history-link">
              <strong>${escapeHtml(item.name)}</strong>
              <span>${escapeHtml(sub || formatCoords(item.latitude, item.longitude))}</span>
            </a>
            <span class="history-time">${escapeHtml(when)}</span>
          </li>
        `;
      })
      .join("");
  }

  async function loadAll() {
    const saved = getSavedPlaces();
    const history = getSearchHistory();
    renderHistory(history);

    if (!saved.length) {
      renderFavourites([]);
      setStatus(statusBar, null, "");
      return;
    }

    // Show saved places immediately before live weather arrives
    renderFavourites(saved.map((p) => Object.assign({}, p, { current: null, alerts: [] })));
    setStatus(statusBar, "loading", tr("saved.loading_weather"));
    try {
      const prefs = getPreferences();
      const resp = await apiFetch("/api/saved-weather", {
        method: "POST",
        body: {
          places: saved,
          thresholds: {
            rain_limit: prefs.heavy_rain_mm,
            heat_limit: prefs.heat_temp_c,
            wind_limit: prefs.strong_wind_kmh,
          },
        },
      });
      if (!resp.ok) {
        setStatus(statusBar, "error", tr("saved.weather_error"));
        return;
      }
      const data = await resp.json();
      renderFavourites(data.places || saved);
      setStatus(statusBar, null, "");
    } catch (_err) {
      setStatus(statusBar, "error", tr("saved.weather_error"));
    }
  }

  function hideResults() {
    resultsBox.hidden = true;
    resultsBox.innerHTML = "";
  }

  function renderResults(results) {
    lastResults = results;
    if (!results.length) {
      resultsBox.innerHTML = `<div class="search-empty">${escapeHtml(tr("common.no_match"))}</div>`;
      resultsBox.hidden = false;
      return;
    }
    resultsBox.innerHTML = results
      .map((place, index) => {
        const sub = [place.region, place.country].filter(Boolean).join(", ");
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

  function saveChosenPlace(place) {
    const res = addSavedPlace({
      name: place.name,
      region: place.region || "",
      country: place.country || "",
      latitude: Number(place.latitude),
      longitude: Number(place.longitude),
    });
    hideResults();
    searchInput.value = "";
    clearBtn.hidden = true;
    if (res.created) {
      setStatus(statusBar, null, tr("saved.saved_msg", { name: place.name }));
    } else {
      setStatus(statusBar, null, tr("saved.already_saved"));
    }
    loadAll();
  }

  async function runSearch(query, autoFirst) {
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
        setStatus(statusBar, "error", data.error || tr("saved.search_error"));
        return;
      }
      const results = data.results || [];
      if (autoFirst && results.length) {
        saveChosenPlace(results[0]);
        return;
      }
      renderResults(results);
    } catch (_err) {
      hideResults();
      setStatus(statusBar, "error", tr("saved.search_error"));
    }
  }

  if (favList) {
    favList.addEventListener("click", (event) => {
      const btn = event.target.closest(".fav-remove-btn");
      if (!btn) return;
      const lat = Number(btn.dataset.lat);
      const lon = Number(btn.dataset.lon);
      removeSavedPlace(lat, lon);
      setStatus(statusBar, null, tr("saved.removed_msg"));
      loadAll();
    });
  }

  if (clearSavedBtn) {
    clearSavedBtn.addEventListener("click", () => {
      if (!window.confirm(tr("saved.confirm_clear_saved"))) return;
      clearSavedPlaces();
      setStatus(statusBar, null, tr("saved.cleared_saved"));
      loadAll();
    });
  }

  if (clearHistoryBtn) {
    clearHistoryBtn.addEventListener("click", () => {
      clearSearchHistory();
      renderHistory([]);
      setStatus(statusBar, null, tr("saved.cleared_history"));
    });
  }

  if (resetPrefsBtn) {
    resetPrefsBtn.addEventListener("click", () => {
      resetPreferences();
      try {
        localStorage.removeItem("giwp_lang");
      } catch (_err) {
        // Ignore storage errors
      }
      document.cookie = "giwp_lang=en; path=/; max-age=0; SameSite=Lax";
      window.location.reload();
    });
  }

  if (clearAllBtn) {
    clearAllBtn.addEventListener("click", () => {
      if (!window.confirm(tr("saved.confirm_clear_all"))) return;
      clearAllBrowserData();
      window.location.reload();
    });
  }

  searchInput.addEventListener("input", () => {
    clearBtn.hidden = !searchInput.value;
    clearTimeout(debounceTimer);
    if (searchInput.value.trim().length < 2) {
      hideResults();
      return;
    }
    debounceTimer = setTimeout(() => runSearch(searchInput.value, false), 280);
  });

  clearBtn.addEventListener("click", () => {
    searchInput.value = "";
    clearBtn.hidden = true;
    hideResults();
    searchInput.focus();
  });

  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (searchInput.value.trim().length < 2) {
      setStatus(statusBar, "error", tr("saved.min_chars"));
      return;
    }
    runSearch(searchInput.value, true);
  });

  resultsBox.addEventListener("click", (event) => {
    const item = event.target.closest(".search-result-item");
    if (!item) return;
    const place = lastResults[Number(item.dataset.index)];
    if (place) saveChosenPlace(place);
  });

  document.addEventListener("click", (event) => {
    if (!searchForm.contains(event.target)) hideResults();
  });

  window.addEventListener("giwp:prefs-changed", loadAll);

  loadAll();
})();
