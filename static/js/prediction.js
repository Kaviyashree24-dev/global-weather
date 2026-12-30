/* Prediction page: saved Random Forest output, Why this prediction (permutation importance),
   live Accuracy tracker (7/30-day chart & locked log), and held-out test metrics. */

(function () {
  const {
    escapeHtml,
    formatCoords,
    getActiveLocation,
    saveActiveLocation,
    setStatus,
    apiFetch,
    tr,
  } = window.AppCommon;

  const searchForm = document.getElementById("pred-search-form");
  const searchInput = document.getElementById("pred-search-input");
  const clearBtn = document.getElementById("pred-search-clear");
  const resultsBox = document.getElementById("pred-search-results");
  const statusBar = document.getElementById("pred-status");
  const contentWrap = document.getElementById("pred-content");
  const trackerRunBtn = document.getElementById("tracker-run-btn");
  const trackerStatusEl = document.getElementById("tracker-status");

  let debounceTimer = null;
  let lastResults = [];
  let activePlace = null;
  let lastImportance = null;
  let selectedWhyTarget = "max_temp";
  let trackerScope = "all";
  let trackerChart = null;

  function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  function pct(value) {
    return value != null ? `${(value * 100).toFixed(1)}%` : "—";
  }

  // ---------- Why this prediction (permutation importance) ----------

  function renderWhyList() {
    const listEl = document.getElementById("why-list");
    const metaEl = document.getElementById("why-split-meta");
    if (!listEl) return;

    if (!lastImportance || !Array.isArray(lastImportance[selectedWhyTarget])) {
      listEl.innerHTML = `<li class="why-row"><span class="why-score">${escapeHtml(tr("prediction.why_unavailable"))}</span></li>`;
      return;
    }

    if (metaEl && lastImportance.rows) {
      metaEl.textContent = `${tr("prediction.why_sub")} (${lastImportance.split}, ${lastImportance.rows.toLocaleString()} rows)`;
    }

    const items = lastImportance[selectedWhyTarget];
    const maxVal = Math.max(0.001, ...items.map((item) => Math.max(0, Number(item.importance) || 0)));

    listEl.innerHTML = items
      .map((item, idx) => {
        const val = Math.max(0, Number(item.importance) || 0);
        const widthPct = Math.max(4, Math.min(100, (val / maxVal) * 100));
        const label = tr(`features.${item.feature}`) || item.label || item.feature;
        const scoreText =
          item.unit === "pct"
            ? tr("prediction.why_drop_rain", { val: val.toFixed(1) })
            : tr("prediction.why_drop_temp", { val: val.toFixed(2) });
        return `
          <li class="why-row">
            <div class="why-row-top">
              <span class="why-name"><span class="why-rank">${idx + 1}.</span>${escapeHtml(label)}</span>
              <span class="why-score">${escapeHtml(scoreText)}</span>
            </div>
            <div class="why-bar-track" aria-hidden="true">
              <div class="why-bar-fill" style="width:${widthPct.toFixed(1)}%"></div>
            </div>
          </li>
        `;
      })
      .join("");
  }

  // ---------- Accuracy tracker (7 & 30 day windows + Chart.js + log) ----------

  function renderTrackerWindow(elId, stats) {
    const el = document.getElementById(elId);
    if (!el) return;

    if (!stats || !stats.has_enough_data) {
      const count = stats ? stats.count : 0;
      const minNeeded = stats ? stats.min_results : 7;
      el.innerHTML = `
        <p class="tracker-empty-msg">${escapeHtml(tr("prediction.tracker_not_enough"))}</p>
        <p class="tracker-progress-text">${escapeHtml(tr("prediction.tracker_progress", { count, min: minNeeded }))}</p>
      `;
      return;
    }

    const fmtErr = (v) => (v != null ? `${v.toFixed(2)}°C` : "—");
    const fmtPct = (v) => (v != null ? `${v.toFixed(1)}%` : "—");

    el.innerHTML = `
      <p class="eval-meta">${escapeHtml(tr("prediction.tracker_progress", { count: stats.count, min: stats.min_results }))}</p>
      <div class="table-scroll">
        <table class="data-table eval-table">
          <thead>
            <tr>
              <th>Metric</th>
              <th>${escapeHtml(tr("prediction.tracker_col_rf"))}</th>
              <th>${escapeHtml(tr("prediction.tracker_col_om"))}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>${escapeHtml(tr("prediction.tracker_avg_max_err"))}</td>
              <td><strong>${fmtErr(stats.rf_max_mae)}</strong></td>
              <td>${fmtErr(stats.om_max_mae)}</td>
            </tr>
            <tr>
              <td>${escapeHtml(tr("prediction.tracker_avg_min_err"))}</td>
              <td><strong>${fmtErr(stats.rf_min_mae)}</strong></td>
              <td>${fmtErr(stats.om_min_mae)}</td>
            </tr>
            <tr>
              <td>${escapeHtml(tr("prediction.tracker_rain_acc"))}</td>
              <td><strong>${fmtPct(stats.rf_rain_accuracy)}</strong></td>
              <td>${fmtPct(stats.om_rain_accuracy)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    `;
  }

  function renderTrackerChart(series, hasEnoughData) {
    const emptyEl = document.getElementById("tracker-chart-empty");
    const wrapEl = document.getElementById("tracker-chart-wrap");
    const canvas = document.getElementById("tracker-chart");
    if (!emptyEl || !wrapEl || !canvas) return;

    if (!hasEnoughData || !series || series.length < 7 || typeof window.Chart === "undefined") {
      emptyEl.hidden = false;
      wrapEl.hidden = true;
      if (trackerChart) {
        trackerChart.destroy();
        trackerChart = null;
      }
      return;
    }

    emptyEl.hidden = true;
    wrapEl.hidden = false;

    const labels = series.map((item) => item.date.slice(5));
    const rfData = series.map((item) => item.rf_max_err);
    const omData = series.map((item) => item.om_max_err);

    if (trackerChart) trackerChart.destroy();
    const cs = getComputedStyle(document.documentElement);
    const accent = cs.getPropertyValue("--accent").trim();
    const warning = cs.getPropertyValue("--warning").trim();
    const textMain = cs.getPropertyValue("--text-main").trim();
    const textSub = cs.getPropertyValue("--text-secondary").trim();
    const border = cs.getPropertyValue("--border").trim();

    trackerChart = new window.Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: tr("prediction.tracker_col_rf"),
            data: rfData,
            borderColor: accent,
            backgroundColor: accent,
            borderWidth: 2,
            tension: 0.25,
            pointRadius: 3,
            fill: false,
          },
          {
            label: tr("prediction.tracker_col_om"),
            data: omData,
            borderColor: warning,
            backgroundColor: warning,
            borderWidth: 2,
            borderDash: [5, 4],
            tension: 0.25,
            pointRadius: 3,
            fill: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: {
            labels: { color: textMain, boxWidth: 14, font: { size: 12 } },
          },
        },
        scales: {
          x: {
            ticks: { color: textSub, maxRotation: 0, autoSkip: true },
            grid: { display: false },
          },
          y: {
            beginAtZero: true,
            title: { display: true, text: "°C", color: textSub },
            ticks: { color: textSub },
            grid: { color: border },
          },
        },
      },
    });
  }

  function formatLogEntry(tMax, tMin, rainYes) {
    if (tMax == null && tMin == null) return "—";
    const tempPart = `${tMax != null ? tMax.toFixed(1) : "—"} / ${tMin != null ? tMin.toFixed(1) : "—"}°C`;
    if (rainYes == null) return tempPart;
    const rainText = Number(rainYes) === 1 ? tr("prediction.yes") : tr("prediction.no");
    return `${tempPart} · ${rainText}`;
  }

  function renderTrackerLogs(logs) {
    const emptyEl = document.getElementById("tracker-log-empty");
    const wrapEl = document.getElementById("tracker-log-wrap");
    const bodyEl = document.getElementById("tracker-log-body");
    if (!emptyEl || !wrapEl || !bodyEl) return;

    if (!logs || !logs.length) {
      emptyEl.hidden = false;
      wrapEl.hidden = true;
      bodyEl.innerHTML = "";
      return;
    }

    emptyEl.hidden = true;
    wrapEl.hidden = false;
    bodyEl.innerHTML = logs
      .map((row) => {
        const verified = row.actual_temp_max != null;
        const badgeClass = verified ? "tracker-badge is-verified" : "tracker-badge";
        const badgeText = verified
          ? tr("prediction.tracker_status_verified")
          : tr("prediction.tracker_status_pending");
        const actualText = verified
          ? formatLogEntry(row.actual_temp_max, row.actual_temp_min, row.actual_rain_yes)
          : "—";
        return `
          <tr>
            <td>${escapeHtml(row.made_date)}</td>
            <td><strong>${escapeHtml(row.target_date)}</strong></td>
            <td>${escapeHtml(row.place_name)}</td>
            <td>${escapeHtml(formatLogEntry(row.rf_temp_max, row.rf_temp_min, row.rf_rain_yes))}</td>
            <td>${escapeHtml(formatLogEntry(row.om_temp_max, row.om_temp_min, row.om_rain_yes))}</td>
            <td>${escapeHtml(actualText)}</td>
            <td><span class="${badgeClass}">${escapeHtml(badgeText)}</span></td>
          </tr>
        `;
      })
      .join("");
  }

  async function loadTracker() {
    try {
      let url = "/api/prediction/tracker";
      if (trackerScope === "place" && activePlace) {
        url += `?lat=${encodeURIComponent(activePlace.latitude)}&lon=${encodeURIComponent(activePlace.longitude)}`;
      }
      const resp = await fetch(url);
      if (!resp.ok) return;
      const data = await resp.json();

      renderTrackerWindow("tracker-7d-body", data.last_7_days);
      renderTrackerWindow("tracker-30d-body", data.last_30_days);
      renderTrackerChart(data.daily_series || [], Boolean(data.last_30_days && data.last_30_days.has_enough_data));
      renderTrackerLogs(data.recent_logs || []);
    } catch (_err) {
      // Leave current tracker view unchanged on transient error
    }
  }

  function showTrackerStatus(message, isError) {
    if (!trackerStatusEl) return;
    if (!message) {
      trackerStatusEl.hidden = true;
      trackerStatusEl.textContent = "";
      return;
    }
    trackerStatusEl.textContent = message;
    trackerStatusEl.classList.toggle("is-error", Boolean(isError));
    trackerStatusEl.hidden = false;
  }

  // ---------- Evaluation tables ----------

  function renderEvalRows(tbodyId, split) {
    const rf = split.random_forest;
    const base = split.baseline;
    const tbody = document.getElementById(tbodyId);
    tbody.innerHTML = `
      <tr>
        <td>Max temp average error</td>
        <td><strong>${rf.temp_max_mae.toFixed(2)}°C</strong></td>
        <td>${base.temp_max_mae.toFixed(2)}°C</td>
      </tr>
      <tr>
        <td>Min temp average error</td>
        <td><strong>${rf.temp_min_mae.toFixed(2)}°C</strong></td>
        <td>${base.temp_min_mae.toFixed(2)}°C</td>
      </tr>
      <tr>
        <td>Rain accuracy</td>
        <td><strong>${pct(rf.rain_accuracy)}</strong></td>
        <td>${pct(base.rain_accuracy)}</td>
      </tr>
      <tr>
        <td>Rain precision</td>
        <td><strong>${pct(rf.rain_precision)}</strong></td>
        <td>${pct(base.rain_precision)}</td>
      </tr>
      <tr>
        <td>Rain recall</td>
        <td><strong>${pct(rf.rain_recall)}</strong></td>
        <td>${pct(base.rain_recall)}</td>
      </tr>
    `;
  }

  function renderPrediction(place, data) {
    const rf = data.model_prediction;
    const om = data.open_meteo_forecast;
    const diff = data.differences;
    const base = data.baseline_same_as_today;
    const loc = data.location;
    const metrics = data.metrics;
    const rainCutoff = data.rain_threshold_mm;

    setText("pred-place-label", place.name);
    setText("pred-coords", formatCoords(loc.latitude, loc.longitude));
    setText("pred-target-date", `Target date: ${data.target_date}`);
    setText("pred-elev-label", `Elevation ${loc.elevation} m · ${loc.timezone || "local time"}`);

    // Random Forest card
    setText("rf-max", window.AppCommon.formatTemp(rf.temp_max, 1));
    setText("rf-min", window.AppCommon.formatTemp(rf.temp_min, 1));
    setText(
      "rf-rain",
      `${rf.rain_yes ? tr("prediction.yes") : tr("prediction.no")} (${rf.rain_probability_pct}%)`
    );

    // Open-Meteo card
    setText("om-max", om.temp_max != null ? window.AppCommon.formatTemp(om.temp_max, 1) : "—");
    setText("om-min", om.temp_min != null ? window.AppCommon.formatTemp(om.temp_min, 1) : "—");
    if (om.rain_yes != null) {
      const chanceText = om.rain_probability_pct != null ? `${om.rain_probability_pct}%` : "";
      const mmText = om.rain_mm != null ? `${om.rain_mm} mm` : "";
      setText(
        "om-rain",
        `${om.rain_yes ? tr("prediction.yes") : tr("prediction.no")} (${[chanceText, mmText].filter(Boolean).join(", ")})`
      );
    } else {
      setText("om-rain", "—");
    }

    // Plain difference summary including same-as-today baseline
    const parts = [];
    const uTemp = window.AppCommon.tempUnitLabel();
    const scale = window.AppCommon.getPreferences().temp_unit === "F" ? 9 / 5 : 1;
    if (diff.temp_max_diff != null) {
      const dMax = diff.temp_max_diff * scale;
      const sign = dMax > 0 ? "+" : "";
      parts.push(`High differs by ${sign}${dMax.toFixed(1)}${uTemp}`);
    }
    if (diff.temp_min_diff != null) {
      const dMin = diff.temp_min_diff * scale;
      const sign = dMin > 0 ? "+" : "";
      parts.push(`Low differs by ${sign}${dMin.toFixed(1)}${uTemp}`);
    }
    const baseText = `Same-as-today baseline: ${window.AppCommon.formatTemp(base.temp_max, 1)} / ${window.AppCommon.formatTemp(base.temp_min, 1)}, rain ${base.rain_yes ? "Yes" : "No"} (${base.rain_mm} mm).`;
    setText("pred-diff-line", `${parts.join(" · ")} vs. Open-Meteo. ${baseText}`);

    // Last 3 days table
    const inputsBody = document.getElementById("pred-inputs-body");
    inputsBody.innerHTML = (data.last_3_days || [])
      .map(
        (d) => `
          <tr>
            <td><strong>${escapeHtml(d.label)}</strong></td>
            <td>${escapeHtml(d.date)}</td>
            <td>${d.temp_max}</td>
            <td>${d.temp_min}</td>
            <td>${d.humidity}</td>
            <td>${d.pressure}</td>
            <td>${d.wind}</td>
            <td>${d.rain}</td>
          </tr>
        `
      )
      .join("");

    // Why this prediction (permutation importance from metrics.json)
    lastImportance = metrics.feature_importance || null;
    renderWhyList();

    // Evaluation tables
    setText(
      "pred-train-summary",
      `Trained on ${metrics.train_years} (${metrics.train_rows.toLocaleString()} rows across ${metrics.train_cities.length} cities)`
    );

    const seen = metrics.test_seen_cities;
    const unseen = metrics.test_new_locations;
    setText(
      "seen-split-meta",
      `${metrics.test_year} · ${seen.random_forest.rows.toLocaleString()} days · rainy days: ${(seen.random_forest.rain_rate * 100).toFixed(1)}%`
    );
    setText(
      "new-split-meta",
      `${metrics.test_year} · ${unseen.random_forest.rows.toLocaleString()} days · rainy days: ${(unseen.random_forest.rain_rate * 100).toFixed(1)}%`
    );

    renderEvalRows("eval-seen-body", seen);
    renderEvalRows("eval-new-body", unseen);

    setText(
      "pred-model-note",
      `Rainy day is defined as ${rainCutoff} mm or more of daily precipitation. ` +
      `Historical data downloaded from Open-Meteo Archive (${metrics.data_start} to ${metrics.data_end}) and saved locally. ` +
      `Held-out cities never used in training: ${metrics.holdout_cities.join("; ")}.`
    );
  }

  async function loadPrediction(place) {
    activePlace = place;
    setStatus(statusBar, "loading", `Running saved model for ${place.name}...`);
    try {
      const url = `/api/predict?lat=${encodeURIComponent(place.latitude)}&lon=${encodeURIComponent(place.longitude)}`;
      const resp = await fetch(url);
      const data = await resp.json();
      if (!resp.ok) {
        contentWrap.hidden = true;
        setStatus(statusBar, "error", data.error || "Could not run prediction.");
        return;
      }
      renderPrediction(place, data);
      saveActiveLocation(place);
      contentWrap.hidden = false;
      setStatus(statusBar, null, "");
      loadTracker();
    } catch (_err) {
      setStatus(statusBar, "error", "Could not reach the server to load the prediction.");
    }
  }

  // ---------- Event wiring ----------

  document.querySelectorAll(".why-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedWhyTarget = btn.getAttribute("data-target") || "max_temp";
      document.querySelectorAll(".why-tab").forEach((tab) => {
        const active = tab === btn;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-selected", active ? "true" : "false");
      });
      renderWhyList();
    });
  });

  document.querySelectorAll(".tracker-scope-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      trackerScope = btn.getAttribute("data-scope") || "all";
      document.querySelectorAll(".tracker-scope-btn").forEach((tab) => {
        const active = tab === btn;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-pressed", active ? "true" : "false");
      });
      loadTracker();
    });
  });

  if (trackerRunBtn) {
    trackerRunBtn.addEventListener("click", async () => {
      trackerRunBtn.disabled = true;
      showTrackerStatus(tr("prediction.tracker_running"), false);
      try {
        const resp = await apiFetch("/api/prediction/tracker/run", { method: "POST" });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          showTrackerStatus(data.error || "Could not run tracker check.", true);
        } else if (data.places_tracked === 0) {
          showTrackerStatus(tr("prediction.tracker_run_no_places"), false);
        } else {
          showTrackerStatus(
            tr("prediction.tracker_run_done", {
              places: data.places_tracked,
              saved: data.saved,
              skipped: data.skipped_existing,
              verified: data.verified,
            }),
            false
          );
        }
        await loadTracker();
      } catch (_err) {
        showTrackerStatus("Could not reach the server to run the tracker check.", true);
      } finally {
        trackerRunBtn.disabled = false;
      }
    });
  }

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
    clearTimeout(debounceTimer);
    searchInput.value = place.name;
    clearBtn.hidden = false;
    hideResults();
    loadPrediction(place);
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
    clearTimeout(debounceTimer);
    hideResults();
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

  loadPrediction(getActiveLocation());
})();
