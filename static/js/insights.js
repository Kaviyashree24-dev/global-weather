/* Insights page: Chart.js 7-day charts, past 30 days, 5-year comparison, and two-place compare. */

(function () {
  const {
    escapeHtml,
    formatCoords,
    getActiveLocation,
    saveActiveLocation,
    setStatus,
  } = window.AppCommon;

  const statusBar = document.getElementById("insights-status");
  const contentWrap = document.getElementById("insights-content");
  const compareStatus = document.getElementById("compare-status");

  if (typeof window.Chart === "undefined") {
    setStatus(statusBar, "error", "Chart library could not load. Check your internet connection and refresh.");
    return;
  }

  // Flat app palette for charts (no dark blue, no gradients, no shadows)
  const rootStyle = getComputedStyle(document.documentElement);
  const COLORS = {
    green: rootStyle.getPropertyValue("--accent").trim(),
    terracotta: rootStyle.getPropertyValue("--warning").trim(),
    ink: rootStyle.getPropertyValue("--text-main").trim(),
    secondary: rootStyle.getPropertyValue("--text-secondary").trim(),
    muted: rootStyle.getPropertyValue("--text-secondary").trim(),
    grid: rootStyle.getPropertyValue("--border").trim(),
    surface: rootStyle.getPropertyValue("--bg-surface").trim(),
  };

  Chart.defaults.font.family = '"IBM Plex Sans", system-ui, -apple-system, sans-serif';
  Chart.defaults.font.size = 12;
  Chart.defaults.color = COLORS.muted;

  const charts = {};
  let placeA = getActiveLocation();
  let placeB = pickDefaultSecondPlace(placeA);

  function pickDefaultSecondPlace(primary) {
    // Provide a real contrasting city immediately while keeping Place B searchable
    const isLondon = primary.name.toLowerCase() === "london";
    if (isLondon) {
      return { name: "Tokyo", region: "Tokyo", country: "Japan", latitude: 35.6895, longitude: 139.6917 };
    }
    return { name: "London", region: "England", country: "United Kingdom", latitude: 51.5085, longitude: -0.1257 };
  }

  function destroyChart(key) {
    if (charts[key]) {
      charts[key].destroy();
      charts[key] = null;
    }
  }

  function baseScales(yLabel, maxTicksX) {
    return {
      x: {
        grid: { display: false },
        border: { color: COLORS.grid },
        ticks: {
          color: COLORS.muted,
          maxRotation: 0,
          autoSkip: true,
          maxTicksLimit: maxTicksX || 7,
        },
      },
      y: {
        grid: { color: COLORS.grid },
        border: { display: false },
        ticks: {
          color: COLORS.muted,
          maxTicksLimit: 6,
        },
        title: {
          display: true,
          text: yLabel,
          color: COLORS.secondary,
          font: { size: 11, weight: "500" },
        },
      },
    };
  }

  function baseOptions(yLabel, maxTicksX, tooltipExtra) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 220 },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          align: "start",
          labels: {
            boxWidth: 12,
            boxHeight: 3,
            usePointStyle: false,
            color: COLORS.secondary,
            padding: 12,
          },
        },
        tooltip: {
          backgroundColor: COLORS.ink,
          titleColor: COLORS.surface,
          bodyColor: COLORS.surface,
          padding: 10,
          cornerRadius: 6,
          displayColors: true,
          callbacks: tooltipExtra || {},
        },
      },
      scales: baseScales(yLabel, maxTicksX),
    };
  }

  function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function avg(values) {
    const valid = values.filter((v) => v != null);
    if (!valid.length) return null;
    return valid.reduce((a, b) => a + b, 0) / valid.length;
  }

  function sum(values) {
    return values.filter((v) => v != null).reduce((a, b) => a + b, 0);
  }

  function renderForecastCharts(daily) {
    const labels = daily.map((d) => d.day);
    const highs = daily.map((d) => d.temp_max);
    const lows = daily.map((d) => d.temp_min);
    const rains = daily.map((d) => d.rain_mm ?? 0);
    const rainChances = daily.map((d) => d.rain_chance ?? 0);

    // 7-day Temperature line chart
    destroyChart("temp7d");
    charts.temp7d = new Chart(document.getElementById("chart-temp-7d"), {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: "High (°C)",
            data: highs,
            borderColor: COLORS.terracotta,
            backgroundColor: COLORS.terracotta,
            borderWidth: 2,
            pointRadius: 3,
            pointHoverRadius: 5,
            tension: 0.25,
            fill: false,
          },
          {
            label: "Low (°C)",
            data: lows,
            borderColor: COLORS.green,
            backgroundColor: COLORS.green,
            borderWidth: 2,
            pointRadius: 3,
            pointHoverRadius: 5,
            tension: 0.25,
            fill: false,
          },
        ],
      },
      options: baseOptions("Temperature (°C)", 7, {
        label: (ctx) => `${ctx.dataset.label.replace(" (°C)", "")}: ${ctx.parsed.y}°C`,
      }),
    });

    const validHighs = daily.filter((d) => d.temp_max != null);
    if (validHighs.length) {
      const warmest = validHighs.reduce((a, b) => (b.temp_max > a.temp_max ? b : a));
      const coolest = validHighs.reduce((a, b) => (b.temp_max < a.temp_max ? b : a));
      setText(
        "summary-temp-7d",
        `Daytime highs range from ${coolest.temp_max}°C on ${coolest.day} to ${warmest.temp_max}°C on ${warmest.day}.`
      );
    }

    // 7-day Rainfall bar chart
    destroyChart("rain7d");
    const rainOpts = baseOptions("Rainfall (mm)", 7, {
      label: (ctx) => {
        const chance = rainChances[ctx.dataIndex];
        return `Rain: ${ctx.parsed.y} mm (${chance}% chance)`;
      },
    });
    rainOpts.scales.y.beginAtZero = true;
    rainOpts.scales.y.suggestedMax = Math.max(...rains, 2);
    rainOpts.plugins.legend.display = false;

    charts.rain7d = new Chart(document.getElementById("chart-rain-7d"), {
      type: "bar",
      data: {
        labels,
        datasets: [
          {
            label: "Rain (mm)",
            data: rains,
            backgroundColor: rains.map((mm) => (mm >= 5 ? COLORS.terracotta : COLORS.green)),
            borderRadius: 4,
            maxBarThickness: 38,
          },
        ],
      },
      options: rainOpts,
    });

    const totalRain = sum(rains);
    if (totalRain <= 0.1) {
      setText("summary-rain-7d", "Little to no rain is expected over the next 7 days.");
    } else {
      const wettest = daily.reduce((a, b) => ((b.rain_mm || 0) > (a.rain_mm || 0) ? b : a));
      setText(
        "summary-rain-7d",
        `Total rainfall is ${totalRain.toFixed(1)} mm over the next 7 days, with the wettest day on ${wettest.day} (${(wettest.rain_mm || 0).toFixed(1)} mm).`
      );
    }
  }

  function renderPast30Days(past) {
    const days = past.days || [];
    setText("past-window-label", `${past.start_date} to ${past.end_date}`);

    destroyChart("past30d");
    charts.past30d = new Chart(document.getElementById("chart-past-30d"), {
      type: "line",
      data: {
        labels: days.map((d) => d.label),
        datasets: [
          {
            label: "High (°C)",
            data: days.map((d) => d.temp_max),
            borderColor: COLORS.terracotta,
            backgroundColor: COLORS.terracotta,
            borderWidth: 2,
            pointRadius: 0,
            pointHoverRadius: 4,
            tension: 0.2,
            fill: false,
          },
          {
            label: "Low (°C)",
            data: days.map((d) => d.temp_min),
            borderColor: COLORS.green,
            backgroundColor: COLORS.green,
            borderWidth: 2,
            pointRadius: 0,
            pointHoverRadius: 4,
            tension: 0.2,
            fill: false,
          },
        ],
      },
      options: baseOptions("Temperature (°C)", 8, {
        label: (ctx) => `${ctx.dataset.label.replace(" (°C)", "")}: ${ctx.parsed.y}°C`,
      }),
    });

    const validMax = days.filter((d) => d.temp_max != null);
    const validMin = days.filter((d) => d.temp_min != null);
    const totalRain = sum(days.map((d) => d.rain_mm));
    if (validMax.length && validMin.length) {
      const hottest = validMax.reduce((a, b) => (b.temp_max > a.temp_max ? b : a));
      const coldest = validMin.reduce((a, b) => (b.temp_min < a.temp_min ? b : a));
      setText(
        "summary-past-30d",
        `Temperatures stayed between ${coldest.temp_min}°C (${coldest.label}) and ${hottest.temp_max}°C (${hottest.label}), with ${totalRain.toFixed(1)} mm of rain recorded.`
      );
    } else {
      setText("summary-past-30d", "Historical readings are incomplete for this period.");
    }
  }

  function renderFiveYearChart(rows) {
    const thisWeek = rows.find((r) => r.is_forecast);
    if (thisWeek && thisWeek.start_date && thisWeek.end_date) {
      setText("five-year-dates-label", `Week window: ${thisWeek.start_date.slice(5)} to ${thisWeek.end_date.slice(5)}`);
    }

    destroyChart("fiveYear");
    const opts = baseOptions("Average high (°C)", 7, {
      label: (ctx) => {
        const row = rows[ctx.dataIndex];
        return `Avg high: ${ctx.parsed.y}°C (Rain: ${row.total_rain_mm ?? 0} mm)`;
      },
    });
    opts.plugins.legend.display = false;

    charts.fiveYear = new Chart(document.getElementById("chart-five-year"), {
      type: "bar",
      data: {
        labels: rows.map((r) => r.label),
        datasets: [
          {
            label: "Average high (°C)",
            data: rows.map((r) => r.avg_high),
            backgroundColor: rows.map((r) => (r.is_forecast ? COLORS.terracotta : COLORS.green)),
            borderRadius: 4,
            maxBarThickness: 48,
          },
        ],
      },
      options: opts,
    });

    const pastRows = rows.filter((r) => !r.is_forecast && r.avg_high != null);
    if (thisWeek && thisWeek.avg_high != null && pastRows.length) {
      const pastAvg = avg(pastRows.map((r) => r.avg_high));
      const diff = thisWeek.avg_high - pastAvg;
      const absDiff = Math.abs(diff).toFixed(1);
      let relation = "close to";
      if (diff >= 0.4) relation = `${absDiff}°C warmer than`;
      else if (diff <= -0.4) relation = `${absDiff}°C cooler than`;
      setText(
        "summary-five-year",
        `This week's average high (${thisWeek.avg_high}°C) is ${relation} the ${pastRows.length}-year average (${pastAvg.toFixed(1)}°C) for these dates.`
      );
    } else {
      setText("summary-five-year", "Not enough past-year data to calculate a comparison.");
    }
  }

  function renderCompare(dataA, dataB) {
    const dailyA = dataA.daily || [];
    const dailyB = dataB.daily || [];
    const labels = dailyA.map((d) => d.day);

    setText("compare-label-a", placeA.name);
    setText("th-place-a", placeA.name);
    setText("th-place-b", placeB.name);

    destroyChart("compare");
    charts.compare = new Chart(document.getElementById("chart-compare"), {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: `${placeA.name} (°C)`,
            data: dailyA.map((d) => d.temp_max),
            borderColor: COLORS.green,
            backgroundColor: COLORS.green,
            borderWidth: 2,
            pointRadius: 3,
            tension: 0.25,
            fill: false,
          },
          {
            label: `${placeB.name} (°C)`,
            data: dailyB.map((d) => d.temp_max),
            borderColor: COLORS.terracotta,
            backgroundColor: COLORS.terracotta,
            borderWidth: 2,
            pointRadius: 3,
            tension: 0.25,
            fill: false,
          },
        ],
      },
      options: baseOptions("Daily high (°C)", 7, {
        label: (ctx) => `${ctx.dataset.label.replace(" (°C)", "")}: ${ctx.parsed.y}°C`,
      }),
    });

    const avgHighA = avg(dailyA.map((d) => d.temp_max));
    const avgHighB = avg(dailyB.map((d) => d.temp_max));
    const avgLowA = avg(dailyA.map((d) => d.temp_min));
    const avgLowB = avg(dailyB.map((d) => d.temp_min));
    const rainA = sum(dailyA.map((d) => d.rain_mm));
    const rainB = sum(dailyB.map((d) => d.rain_mm));
    const warmA = dailyA.reduce((a, b) => ((b.temp_max ?? -999) > (a.temp_max ?? -999) ? b : a), {});
    const warmB = dailyB.reduce((a, b) => ((b.temp_max ?? -999) > (a.temp_max ?? -999) ? b : a), {});

    const body = document.getElementById("compare-table-body");
    body.innerHTML = `
      <tr>
        <td>Avg high</td>
        <td>${avgHighA != null ? `${avgHighA.toFixed(1)}°C` : "—"}</td>
        <td>${avgHighB != null ? `${avgHighB.toFixed(1)}°C` : "—"}</td>
      </tr>
      <tr>
        <td>Avg low</td>
        <td>${avgLowA != null ? `${avgLowA.toFixed(1)}°C` : "—"}</td>
        <td>${avgLowB != null ? `${avgLowB.toFixed(1)}°C` : "—"}</td>
      </tr>
      <tr>
        <td>Total rain</td>
        <td>${rainA.toFixed(1)} mm</td>
        <td>${rainB.toFixed(1)} mm</td>
      </tr>
      <tr>
        <td>Warmest day</td>
        <td>${warmA.temp_max != null ? `${warmA.day} (${warmA.temp_max}°C)` : "—"}</td>
        <td>${warmB.temp_max != null ? `${warmB.day} (${warmB.temp_max}°C)` : "—"}</td>
      </tr>
    `;

    if (avgHighA != null && avgHighB != null) {
      const diff = Math.abs(avgHighA - avgHighB).toFixed(1);
      const warmer = avgHighA >= avgHighB ? placeA.name : placeB.name;
      const cooler = avgHighA >= avgHighB ? placeB.name : placeA.name;
      if (Number(diff) < 0.5) {
        setText("summary-compare", `${placeA.name} and ${placeB.name} have very similar daytime highs this week.`);
      } else {
        setText(
          "summary-compare",
          `${warmer} averages ${diff}°C warmer during the day than ${cooler} over the next 7 days.`
        );
      }
    }
  }

  async function loadComparison() {
    setStatus(compareStatus, "loading", `Comparing ${placeA.name} and ${placeB.name}...`);
    try {
      const url =
        `/api/compare?lat1=${encodeURIComponent(placeA.latitude)}&lon1=${encodeURIComponent(placeA.longitude)}` +
        `&lat2=${encodeURIComponent(placeB.latitude)}&lon2=${encodeURIComponent(placeB.longitude)}`;
      const resp = await fetch(url);
      const data = await resp.json();
      if (!resp.ok) {
        setStatus(compareStatus, "error", data.error || "Could not compare places.");
        return;
      }
      renderCompare(data.place_a, data.place_b);
      setStatus(compareStatus, null, "");
    } catch (_err) {
      setStatus(compareStatus, "error", "Network error while loading comparison data.");
    }
  }

  const modelsStatus = document.getElementById("models-status");

  function renderModels(data) {
    const models = data.models || [];
    const labels = data.labels || [];
    const { convertTemp, tempUnitLabel, formatTemp } = window.AppCommon;
    const uTemp = tempUnitLabel();
    setText("models-unit-label", uTemp);

    const palette = [COLORS.green, COLORS.terracotta, COLORS.secondary];
    const dashPatterns = [[], [], [5, 4]];

    destroyChart("models");
    charts.models = new Chart(document.getElementById("chart-models"), {
      type: "line",
      data: {
        labels,
        datasets: models.map((m, idx) => ({
          label: `${m.label} (${uTemp})`,
          data: (m.temp_max || []).map((v) => (v != null ? Number(convertTemp(v).toFixed(1)) : null)),
          borderColor: palette[idx % palette.length],
          backgroundColor: palette[idx % palette.length],
          borderWidth: 2,
          borderDash: dashPatterns[idx % dashPatterns.length],
          pointRadius: 3,
          tension: 0.2,
          fill: false,
        })),
      },
      options: baseOptions(`Daily high (${uTemp})`, 7, {
        label: (ctx) => `${ctx.dataset.label.replace(` (${uTemp})`, "")}: ${ctx.parsed.y}${uTemp}`,
      }),
    });

    const tbody = document.getElementById("models-table-body");
    if (tbody) {
      tbody.innerHTML = models
        .map(
          (m) => `
            <tr>
              <td>${escapeHtml(m.label)}</td>
              <td>${m.avg_high != null ? formatTemp(m.avg_high, 1) : "—"}</td>
              <td>${m.total_rain_mm != null ? `${m.total_rain_mm.toFixed(1)} mm` : "—"}</td>
            </tr>
          `
        )
        .join("");
    }

    const validAvgs = models.filter((m) => m.avg_high != null);
    if (validAvgs.length >= 2) {
      const sorted = [...validAvgs].sort((a, b) => a.avg_high - b.avg_high);
      const lowM = sorted[0];
      const highM = sorted[sorted.length - 1];
      const spreadC = highM.avg_high - lowM.avg_high;
      const spreadDisp = window.AppCommon.getPreferences().temp_unit === "F"
        ? `${(spreadC * 9 / 5).toFixed(1)}°F`
        : `${spreadC.toFixed(1)}°C`;
      setText(
        "summary-models",
        `${lowM.label} (${formatTemp(lowM.avg_high, 1)}) and ${highM.label} (${formatTemp(highM.avg_high, 1)}) differ by ${spreadDisp} on average over the next 7 days.`
      );
    } else {
      setText("summary-models", "Model comparison data is incomplete for this location.");
    }
  }

  async function loadModels(place) {
    if (!document.getElementById("chart-models")) return;
    setStatus(modelsStatus, "loading", `Loading weather models for ${place.name}...`);
    try {
      const resp = await fetch(`/api/models?lat=${encodeURIComponent(place.latitude)}&lon=${encodeURIComponent(place.longitude)}`);
      const data = await resp.json();
      if (!resp.ok) {
        setStatus(modelsStatus, "error", data.error || "Could not load model comparison.");
        return;
      }
      renderModels(data);
      setStatus(modelsStatus, null, "");
    } catch (_err) {
      setStatus(modelsStatus, "error", "Network error while loading weather models.");
    }
  }

  async function loadInsights(place) {
    placeA = place;
    setText("insights-place-label", place.name);
    setText("insights-coords", formatCoords(place.latitude, place.longitude));
    setStatus(statusBar, "loading", `Loading charts and past records for ${place.name}...`);

    try {
      const url = `/api/historical?lat=${encodeURIComponent(place.latitude)}&lon=${encodeURIComponent(place.longitude)}`;
      const resp = await fetch(url);
      const data = await resp.json();
      if (!resp.ok) {
        setStatus(statusBar, "error", data.error || "Could not load historical weather.");
        return;
      }

      contentWrap.hidden = false;
      renderForecastCharts(data.forecast_daily || []);
      renderPast30Days(data.past_30_days || {});
      renderFiveYearChart(data.five_year_comparison || []);
      saveActiveLocation(place);
      setStatus(statusBar, null, "");

      loadComparison();
      loadModels(place);
    } catch (_err) {
      setStatus(statusBar, "error", "Could not reach the server to load insights. Please try again.");
    }
  }

  window.addEventListener("giwp:prefs-changed", () => {
    loadModels(placeA);
  });

  // Reusable autocomplete wiring for both primary search and Place B search
  function wireSearch({ formId, inputId, clearId, resultsId, statusEl, onSelect }) {
    const form = document.getElementById(formId);
    const input = document.getElementById(inputId);
    const clearBtn = document.getElementById(clearId);
    const resultsBox = document.getElementById(resultsId);
    let timer = null;
    let cached = [];

    function hide() {
      resultsBox.hidden = true;
      resultsBox.innerHTML = "";
    }

    function render(results) {
      cached = results;
      if (!results.length) {
        resultsBox.innerHTML = '<div class="search-empty">No matching city or town found.</div>';
        resultsBox.hidden = false;
        return;
      }
      resultsBox.innerHTML = results
        .map((p, idx) => {
          const sub = [p.region, p.country].filter(Boolean).join(", ");
          return `
            <button type="button" class="search-result-item" data-index="${idx}" role="option">
              <div>
                <div class="result-primary">${escapeHtml(p.name)}</div>
                ${sub ? `<div class="result-secondary">${escapeHtml(sub)}</div>` : ""}
              </div>
              <span class="result-coords">${escapeHtml(formatCoords(p.latitude, p.longitude))}</span>
            </button>
          `;
        })
        .join("");
      resultsBox.hidden = false;
    }

    async function search(query, autoFirst) {
      const clean = query.trim();
      if (clean.length < 2) {
        hide();
        return;
      }
      try {
        const resp = await fetch(`/api/geocode?q=${encodeURIComponent(clean)}`);
        const data = await resp.json();
        if (!resp.ok) {
          hide();
          setStatus(statusEl, "error", data.error || "Could not search locations.");
          return;
        }
        const results = data.results || [];
        if (autoFirst && results.length) {
          choose(results[0]);
          return;
        }
        render(results);
      } catch (_err) {
        hide();
        setStatus(statusEl, "error", "Network error while searching.");
      }
    }

    function choose(place) {
      input.value = place.name;
      clearBtn.hidden = false;
      hide();
      onSelect(place);
    }

    input.addEventListener("input", () => {
      clearBtn.hidden = !input.value;
      clearTimeout(timer);
      if (input.value.trim().length < 2) {
        hide();
        return;
      }
      timer = setTimeout(() => search(input.value, false), 280);
    });

    clearBtn.addEventListener("click", () => {
      input.value = "";
      clearBtn.hidden = true;
      hide();
      input.focus();
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (input.value.trim().length < 2) {
        setStatus(statusEl, "error", "Enter at least 2 letters to search for a city or town.");
        return;
      }
      search(input.value, true);
    });

    resultsBox.addEventListener("click", (e) => {
      const item = e.target.closest(".search-result-item");
      if (!item) return;
      const p = cached[Number(item.dataset.index)];
      if (p) choose(p);
    });

    document.addEventListener("click", (e) => {
      if (!form.contains(e.target)) hide();
    });
  }

  wireSearch({
    formId: "insights-search-form",
    inputId: "insights-search-input",
    clearId: "insights-search-clear",
    resultsId: "insights-search-results",
    statusEl: statusBar,
    onSelect: (place) => loadInsights(place),
  });

  wireSearch({
    formId: "compare-search-form",
    inputId: "compare-search-input",
    clearId: "compare-search-clear",
    resultsId: "compare-search-results",
    statusEl: compareStatus,
    onSelect: (place) => {
      placeB = place;
      loadComparison();
    },
  });

  document.getElementById("compare-search-input").value = placeB.name;
  document.getElementById("compare-search-clear").hidden = false;

  loadInsights(placeA);
})();
