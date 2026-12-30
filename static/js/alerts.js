/* Alerts page: checks 7-day forecast against configured app warning limits. */

(function () {
  const {
    iconSvg,
    escapeHtml,
    formatCoords,
    getActiveLocation,
    saveActiveLocation,
    setStatus,
    thresholdQuery,
    formatTemp,
    formatWind,
    formatAlertValue,
  } = window.AppCommon;

  const searchForm = document.getElementById("alerts-search-form");
  const searchInput = document.getElementById("alerts-search-input");
  const clearBtn = document.getElementById("alerts-search-clear");
  const resultsBox = document.getElementById("alerts-search-results");
  const statusBar = document.getElementById("alerts-status");
  const contentWrap = document.getElementById("alerts-content");
  const alertsList = document.getElementById("alerts-list");
  const emptyBox = document.getElementById("alerts-empty");

  let debounceTimer = null;
  let lastResults = [];
  let activePlace = null;

  function renderThresholds(thresholds) {
    const { tr } = window.AppCommon;
    const el = document.getElementById("thresholds-list");
    el.innerHTML = `
      <div class="threshold-row">
        <dt>${iconSvg("rain", "icon-sm")}<span>${escapeHtml(tr("alerts.heavy_rain"))}</span></dt>
        <dd>${escapeHtml(thresholds.heavy_rain_mm)} mm/day ${escapeHtml(tr("alerts.or_more"))}</dd>
      </div>
      <div class="threshold-row">
        <dt>${iconSvg("thermometer", "icon-sm")}<span>${escapeHtml(tr("alerts.heat"))}</span></dt>
        <dd>${escapeHtml(formatTemp(thresholds.heat_temp_c, 1).replace(/\.0(°[CF])$/, "$1"))} ${escapeHtml(tr("alerts.max_or_more"))}</dd>
      </div>
      <div class="threshold-row">
        <dt>${iconSvg("wind", "icon-sm")}<span>${escapeHtml(tr("alerts.strong_wind"))}</span></dt>
        <dd>${escapeHtml(formatWind(thresholds.strong_wind_kmh, 0))} ${escapeHtml(tr("alerts.or_more"))}</dd>
      </div>
    `;
  }

  function renderCheckedPlaces(places) {
    const { tr } = window.AppCommon;
    const el = document.getElementById("checked-places-list");
    el.innerHTML = places
      .map((p) => {
        const src = p.source === "Saved place" ? tr("common.saved_place") : tr("common.selected_place");
        return `
          <li>
            <strong>${escapeHtml(p.name)}</strong>
            <span>${escapeHtml(src)} · ${escapeHtml(formatCoords(p.latitude, p.longitude))}</span>
          </li>
        `;
      })
      .join("");
  }

  function renderAlerts(place, data) {
    const { tr } = window.AppCommon;
    const alerts = data.alerts || [];
    const checked = data.checked_places || [];

    document.getElementById("alerts-place-label").textContent = place.name;
    document.getElementById("alerts-count").textContent = `${alerts.length} · ${tr("alerts.app_warning")}`;

    renderThresholds(data.thresholds || {});
    renderCheckedPlaces(checked);

    if (!alerts.length) {
      alertsList.hidden = true;
      alertsList.innerHTML = "";
      emptyBox.hidden = false;
      document.getElementById("alerts-empty-sub").textContent = tr("alerts.no_warnings_sub", { name: place.name });
      return;
    }

    emptyBox.hidden = true;
    alertsList.hidden = false;
    alertsList.innerHTML = alerts
      .map((item) => {
        const isHigh = item.severity === "High";
        const rowClass = isHigh ? "alert-row is-high" : "alert-row is-moderate";
        const badgeClass = isHigh ? "alert-badge is-high" : "alert-badge is-moderate";
        const title =
          item.type === "heavy_rain"
            ? tr("alerts.heavy_rain_warning")
            : item.type === "heat"
              ? tr("alerts.heat_warning")
              : tr("alerts.strong_wind_warning");
        const tip =
          item.type === "heavy_rain"
            ? tr("alerts.tip_rain")
            : item.type === "heat"
              ? tr("alerts.tip_heat")
              : tr("alerts.tip_wind");
        const sevLabel = isHigh ? tr("alerts.severity_high") : tr("alerts.severity_moderate");
        return `
          <li class="${rowClass}">
            <div class="alert-row-head">
              <div class="alert-title-group">
                <span class="alert-icon">${iconSvg(item.icon, "icon-md")}</span>
                <div>
                  <h3 class="alert-title">${escapeHtml(title)}</h3>
                  <p class="alert-meta">${escapeHtml(item.place)} · ${escapeHtml(item.date_label)} (${escapeHtml(item.date)})</p>
                </div>
              </div>
              <div class="alert-value-group">
                <span class="alert-value">${escapeHtml(formatAlertValue(item))}</span>
                <span class="${badgeClass}">${escapeHtml(sevLabel)} · ${escapeHtml(tr("alerts.app_warning"))}</span>
              </div>
            </div>
            <p class="alert-tip"><strong>${escapeHtml(tr("alerts.safety_tip"))}</strong> ${escapeHtml(tip)}</p>
          </li>
        `;
      })
      .join("");
  }

  async function loadAlerts(place) {
    activePlace = place;
    setStatus(statusBar, "loading", `Checking 7-day forecast for ${place.name}...`);
    try {
      const { getSavedPlaces } = window.AppCommon;
      const params = new URLSearchParams({
        lat: String(place.latitude),
        lon: String(place.longitude),
        name: place.name || "Selected location",
      });
      getSavedPlaces()
        .slice(0, 10)
        .forEach((p) => {
          params.append("extra", `${p.name}|${p.latitude}|${p.longitude}`);
        });
      const url = `/api/alerts?${params.toString()}&${thresholdQuery()}`;
      const resp = await fetch(url);
      const data = await resp.json();
      if (!resp.ok) {
        setStatus(statusBar, "error", data.error || "Could not check alerts right now.");
        return;
      }
      contentWrap.hidden = false;
      renderAlerts(place, data);
      saveActiveLocation(place);
      setStatus(statusBar, null, "");
      loadOfficialAlerts(place);
    } catch (_err) {
      setStatus(statusBar, "error", "Could not reach the server to check alerts. Please try again.");
      loadOfficialAlerts(place);
    }
  }

  async function loadOfficialAlerts(place) {
    const { tr } = window.AppCommon;
    const statusEl = document.getElementById("official-alerts-status");
    const listEl = document.getElementById("official-alerts-list");
    if (!statusEl || !listEl || !place) return;

    statusEl.className = "official-alerts-status";
    statusEl.textContent = tr("alerts.official_loading");
    statusEl.hidden = false;
    listEl.hidden = true;
    listEl.innerHTML = "";

    try {
      const qs = new URLSearchParams({
        lat: String(place.latitude),
        lon: String(place.longitude),
        name: place.name || "",
        region: place.region || "",
        country: place.country || "",
      });
      const resp = await fetch(`/api/official-alerts?${qs.toString()}`);
      if (!resp.ok) {
        statusEl.className = "official-alerts-status is-warn";
        statusEl.textContent = tr("alerts.official_unavailable");
        return;
      }
      const data = await resp.json();

      if (data.status === "unsupported") {
        statusEl.textContent = tr("alerts.official_unsupported");
        return;
      }
      if (data.status !== "ok") {
        statusEl.className = "official-alerts-status is-warn";
        statusEl.textContent = data.message || tr("alerts.official_unavailable");
        return;
      }

      const items = data.alerts || [];
      if (!items.length) {
        statusEl.textContent = tr("alerts.official_none");
        return;
      }

      statusEl.hidden = true;
      listEl.innerHTML = items
        .map((item) => {
          const sev = escapeHtml(item.severity || "Alert");
          const eventTitle = escapeHtml(item.event || "Official alert");
          const agency = escapeHtml(item.agency || "NDMA SACHET");
          const area = escapeHtml(item.area || "");
          const start = item.start ? escapeHtml(item.start.replace("T", " ").slice(0, 16)) : "";
          const expires = item.expires ? escapeHtml(item.expires.replace("T", " ").slice(0, 16)) : "";
          const headline = item.headline ? `<p class="official-alert-text">${escapeHtml(item.headline)}</p>` : "";
          const instr = item.instruction
            ? `<p class="official-alert-instr"><strong>${escapeHtml(tr("alerts.official_instructions"))}:</strong> ${escapeHtml(item.instruction)}</p>`
            : "";
          const linkHtml = item.source_url
            ? `<a href="${escapeHtml(item.source_url)}" target="_blank" rel="noopener noreferrer" class="panel-link">${escapeHtml(tr("alerts.official_source_link"))}</a>`
            : "";
          return `
            <li class="official-alert-card">
              <div class="official-alert-head">
                <span class="official-sev-badge">${sev}</span>
                <strong>${eventTitle}</strong>
              </div>
              ${headline}
              <p class="official-alert-meta">
                <span><strong>${escapeHtml(tr("alerts.official_agency"))}:</strong> ${agency}</span>
                ${area ? ` · <span><strong>${escapeHtml(tr("alerts.official_area"))}:</strong> ${area}</span>` : ""}
              </p>
              ${(start || expires) ? `<p class="official-alert-meta">${start ? `${start}` : ""}${expires ? ` · <strong>${escapeHtml(tr("alerts.official_expires"))}:</strong> ${expires}` : ""}</p>` : ""}
              ${instr}
              ${linkHtml}
            </li>
          `;
        })
        .join("");
      listEl.hidden = false;
    } catch (_err) {
      statusEl.className = "official-alerts-status is-warn";
      statusEl.textContent = tr("alerts.official_unavailable");
    }
  }

  window.addEventListener("giwp:prefs-changed", () => {
    if (activePlace) loadAlerts(activePlace);
  });

  function hideResults() {
    resultsBox.hidden = true;
    resultsBox.innerHTML = "";
  }

  function renderResults(results) {
    lastResults = results;
    if (!results.length) {
      resultsBox.innerHTML = '<div class="search-empty">No matching city or town found.</div>';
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
        setStatus(statusBar, "error", data.error || "Could not search locations.");
        return;
      }
      const results = data.results || [];
      if (autoFirst && results.length) {
        choose(results[0]);
        return;
      }
      renderResults(results);
    } catch (_err) {
      hideResults();
      setStatus(statusBar, "error", "Network error while searching.");
    }
  }

  function choose(place) {
    searchInput.value = place.name;
    clearBtn.hidden = false;
    hideResults();
    loadAlerts(place);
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
      setStatus(statusBar, "error", "Enter at least 2 letters to search for a city or town.");
      return;
    }
    runSearch(searchInput.value, true);
  });

  resultsBox.addEventListener("click", (event) => {
    const item = event.target.closest(".search-result-item");
    if (!item) return;
    const place = lastResults[Number(item.dataset.index)];
    if (place) choose(place);
  });

  document.addEventListener("click", (event) => {
    if (!searchForm.contains(event.target)) hideResults();
  });

  loadAlerts(getActiveLocation());
})();
