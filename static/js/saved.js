/* Saved Places page: register, login, logout, favourites with weather/alerts, and clearable search history. */

(function () {
  const {
    iconSvg,
    escapeHtml,
    formatCoords,
    setStatus,
    setCsrfToken,
    apiFetch,
  } = window.AppCommon;

  const statusBar = document.getElementById("saved-status");
  const authView = document.getElementById("auth-view");
  const accountView = document.getElementById("account-view");
  const loginForm = document.getElementById("login-form");
  const registerForm = document.getElementById("register-form");
  const logoutBtn = document.getElementById("logout-btn");
  const openDeleteBtn = document.getElementById("open-delete-account-btn");
  const deleteForm = document.getElementById("delete-account-form");
  const deletePasswordInput = document.getElementById("delete-account-password");
  const cancelDeleteBtn = document.getElementById("cancel-delete-account-btn");
  const confirmDeleteBtn = document.getElementById("confirm-delete-account-btn");
  const favList = document.getElementById("fav-list");
  const favEmpty = document.getElementById("fav-empty");
  const favCount = document.getElementById("fav-count");
  const historyList = document.getElementById("history-list");
  const historyEmpty = document.getElementById("history-empty");
  const clearHistoryBtn = document.getElementById("clear-history-btn");

  const searchForm = document.getElementById("fav-search-form");
  const searchInput = document.getElementById("fav-search-input");
  const clearBtn = document.getElementById("fav-search-clear");
  const resultsBox = document.getElementById("fav-search-results");

  let debounceTimer = null;
  let lastResults = [];

  function openHomeUrl(place) {
    const params = new URLSearchParams({
      lat: place.latitude,
      lon: place.longitude,
      name: place.name,
    });
    if (place.region) params.set("region", place.region);
    if (place.country) params.set("country", place.country);
    return `/?${params.toString()}`;
  }

  function renderAccountSummary(account) {
    if (!account) return;
    document.getElementById("account-username").textContent = account.username || "";
    document.getElementById("account-email").textContent = account.email || "";
    const createdEl = document.getElementById("account-created");
    const favStatEl = document.getElementById("account-fav-stat");
    const histStatEl = document.getElementById("account-hist-stat");
    if (createdEl) createdEl.textContent = account.created_at ? String(account.created_at).slice(0, 10) : "—";
    if (favStatEl) favStatEl.textContent = account.favourites_count != null ? String(account.favourites_count) : "—";
    if (histStatEl) histStatEl.textContent = account.history_count != null ? String(account.history_count) : "—";
  }

  function showSignedIn(user) {
    window.APP_CONFIG.currentUser = user;
    document.getElementById("account-username").textContent = user.username;
    document.getElementById("account-email").textContent = user.email;
    if (deleteForm) {
      deleteForm.hidden = true;
      deleteForm.reset();
    }
    if (window.AppCommon.updateUtilityAccountLink) {
      window.AppCommon.updateUtilityAccountLink(user);
    }
    authView.hidden = true;
    accountView.hidden = false;
    loadDashboard();
  }

  function showSignedOut() {
    window.APP_CONFIG.currentUser = null;
    if (deleteForm) {
      deleteForm.hidden = true;
      deleteForm.reset();
    }
    if (window.AppCommon.updateUtilityAccountLink) {
      window.AppCommon.updateUtilityAccountLink(null);
    }
    authView.hidden = false;
    accountView.hidden = true;
    favList.innerHTML = "";
    historyList.innerHTML = "";
  }

  function renderFavourites(items) {
    favCount.textContent = items.length === 1 ? "1 place" : `${items.length} places`;
    if (!items.length) {
      favList.innerHTML = "";
      favEmpty.hidden = false;
      return;
    }

    favEmpty.hidden = true;
    favList.innerHTML = items
      .map((item) => {
        const sub = [item.region, item.country].filter(Boolean).join(", ");
        const cur = item.current;
        const alerts = item.alerts || [];

        let weatherBlock = `<span class="fav-weather-na">${escapeHtml(window.AppCommon.tr("common.unavailable"))}</span>`;
        if (cur && cur.temp != null) {
          weatherBlock = `
            <span class="fav-weather">
              ${iconSvg(cur.icon || "cloud", "icon-sm")}
              <strong>${escapeHtml(window.AppCommon.formatTemp(cur.temp, 0))}</strong>
              <span class="fav-cond">${escapeHtml(window.AppCommon.trWeather(cur.condition))}</span>
            </span>
          `;
        } else if (item.weather_error) {
          weatherBlock = `<span class="fav-weather-na">${escapeHtml(item.weather_error)}</span>`;
        }

        let alertBlock = "";
        if (alerts.length > 0) {
          const first = alerts[0];
          const extra = alerts.length > 1 ? ` (+${alerts.length - 1})` : "";
          const aTitle =
            first.type === "heavy_rain"
              ? window.AppCommon.tr("alerts.heavy_rain_warning")
              : first.type === "heat"
                ? window.AppCommon.tr("alerts.heat_warning")
                : window.AppCommon.tr("alerts.strong_wind_warning");
          alertBlock = `
            <div class="fav-alert">
              ${iconSvg("alert-triangle", "icon-sm")}
              <span>${escapeHtml(aTitle)}: ${escapeHtml(window.AppCommon.formatAlertValue(first))} · ${escapeHtml(first.date_label)}${escapeHtml(extra)} · ${escapeHtml(window.AppCommon.tr("alerts.app_warning"))}</span>
            </div>
          `;
        }

        return `
          <li class="fav-row" data-id="${item.id}">
            <div class="fav-row-main">
              <div>
                <a href="${openHomeUrl(item)}" class="fav-name">${escapeHtml(item.name)}</a>
                <p class="fav-meta">${escapeHtml(sub ? `${sub} · ` : "")}${escapeHtml(formatCoords(item.latitude, item.longitude))}</p>
              </div>
              <div class="fav-row-right">
                ${weatherBlock}
                <button type="button" class="remove-btn" data-remove-id="${item.id}" aria-label="${escapeHtml(window.AppCommon.tr("saved.remove"))} ${escapeHtml(item.name)}">${escapeHtml(window.AppCommon.tr("saved.remove"))}</button>
              </div>
            </div>
            ${alertBlock}
          </li>
        `;
      })
      .join("");
  }

  function renderHistory(items) {
    clearHistoryBtn.hidden = items.length === 0;
    if (!items.length) {
      historyList.innerHTML = "";
      historyEmpty.hidden = false;
      return;
    }

    historyEmpty.hidden = true;
    historyList.innerHTML = items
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

  async function loadDashboard() {
    setStatus(statusBar, "loading", "Loading your saved places and history...");
    try {
      const [accResp, favResp, histResp] = await Promise.all([
        apiFetch("/api/account"),
        apiFetch("/api/favourites?with_weather=1"),
        apiFetch("/api/history"),
      ]);

      if (accResp.status === 401 || favResp.status === 401 || histResp.status === 401) {
        showSignedOut();
        setStatus(statusBar, "error", "Your session expired. Please sign in again.");
        return;
      }

      if (accResp.ok) {
        const accData = await accResp.json();
        renderAccountSummary(accData.account);
      }
      const favData = await favResp.json();
      const histData = await histResp.json();
      renderFavourites(favData.favourites || []);
      renderHistory(histData.history || []);
      setStatus(statusBar, null, "");
    } catch (_err) {
      setStatus(statusBar, "error", "Could not load your saved places right now.");
    }
  }

  async function saveFavourite(place) {
    setStatus(statusBar, "loading", `Saving ${place.name}...`);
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
      const data = await resp.json();
      if (!resp.ok) {
        setStatus(statusBar, "error", data.error || "Could not save this place.");
        return;
      }
      searchInput.value = "";
      clearBtn.hidden = true;
      hideResults();
      await loadDashboard();
    } catch (_err) {
      setStatus(statusBar, "error", "Network error while saving place.");
    }
  }

  // ---------- Auth forms ----------

  async function readJsonSafe(resp) {
    try {
      return await resp.json();
    } catch (_err) {
      return { error: `Request failed (HTTP ${resp.status}).` };
    }
  }

  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(loginForm);
    setStatus(statusBar, "loading", "Signing in...");
    try {
      const resp = await apiFetch("/api/login", {
        method: "POST",
        body: {
          identifier: String(formData.get("identifier") || "").trim(),
          password: String(formData.get("password") || ""),
        },
      });
      const data = await readJsonSafe(resp);
      if (!resp.ok) {
        setStatus(statusBar, "error", data.error || `Sign in failed (HTTP ${resp.status}).`);
        return;
      }
      setCsrfToken(data.csrf_token);
      loginForm.reset();
      showSignedIn(data.user);
    } catch (_err) {
      setStatus(statusBar, "error", "Network error while signing in.");
    }
  });

  registerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(registerForm);
    setStatus(statusBar, "loading", "Creating your account...");
    try {
      const resp = await apiFetch("/api/register", {
        method: "POST",
        body: {
          username: String(formData.get("username") || "").trim(),
          email: String(formData.get("email") || "").trim(),
          password: String(formData.get("password") || ""),
        },
      });
      const data = await readJsonSafe(resp);
      if (!resp.ok) {
        setStatus(statusBar, "error", data.error || `Could not create account (HTTP ${resp.status}).`);
        return;
      }
      setCsrfToken(data.csrf_token);
      registerForm.reset();
      showSignedIn(data.user);
    } catch (_err) {
      setStatus(statusBar, "error", "Network error while creating account.");
    }
  });

  logoutBtn.addEventListener("click", async () => {
    try {
      const resp = await apiFetch("/api/logout", { method: "POST" });
      const data = await resp.json();
      if (data.csrf_token) setCsrfToken(data.csrf_token);
      showSignedOut();
      setStatus(statusBar, "info", "You have signed out.");
    } catch (_err) {
      setStatus(statusBar, "error", "Could not sign out. Please try again.");
    }
  });

  if (openDeleteBtn && deleteForm) {
    openDeleteBtn.addEventListener("click", () => {
      deleteForm.hidden = !deleteForm.hidden;
      if (!deleteForm.hidden && deletePasswordInput) {
        deletePasswordInput.value = "";
        deletePasswordInput.focus();
      }
    });
  }

  if (cancelDeleteBtn && deleteForm) {
    cancelDeleteBtn.addEventListener("click", () => {
      deleteForm.hidden = true;
      deleteForm.reset();
    });
  }

  if (deleteForm) {
    deleteForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const password = deletePasswordInput ? deletePasswordInput.value : "";
      if (!password) {
        setStatus(statusBar, "error", "Enter your current password to confirm account deletion.");
        return;
      }
      if (confirmDeleteBtn) confirmDeleteBtn.disabled = true;
      setStatus(statusBar, "loading", "Deleting your account...");
      try {
        const resp = await apiFetch("/api/account/delete", {
          method: "POST",
          body: { password },
        });
        const data = await readJsonSafe(resp);
        if (!resp.ok) {
          setStatus(statusBar, "error", data.error || window.AppCommon.tr("saved.delete_wrong_password"));
          return;
        }
        if (data.csrf_token) setCsrfToken(data.csrf_token);
        showSignedOut();
        setStatus(statusBar, "info", window.AppCommon.tr("saved.account_deleted"));
      } catch (_err) {
        setStatus(statusBar, "error", "Network error while deleting account.");
      } finally {
        if (confirmDeleteBtn) confirmDeleteBtn.disabled = false;
      }
    });
  }

  // ---------- Remove favourite & clear history ----------

  favList.addEventListener("click", async (event) => {
    const btn = event.target.closest("[data-remove-id]");
    if (!btn) return;
    const id = btn.getAttribute("data-remove-id");
    btn.disabled = true;
    try {
      const resp = await apiFetch(`/api/favourites/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        setStatus(statusBar, "error", data.error || "Could not remove place.");
        btn.disabled = false;
        return;
      }
      await loadDashboard();
    } catch (_err) {
      setStatus(statusBar, "error", "Network error while removing place.");
      btn.disabled = false;
    }
  });

  clearHistoryBtn.addEventListener("click", async () => {
    clearHistoryBtn.disabled = true;
    try {
      const resp = await apiFetch("/api/history", { method: "DELETE" });
      if (!resp.ok) {
        setStatus(statusBar, "error", "Could not clear search history.");
      } else {
        renderHistory([]);
      }
    } catch (_err) {
      setStatus(statusBar, "error", "Network error while clearing history.");
    } finally {
      clearHistoryBtn.disabled = false;
    }
  });

  // ---------- Add favourite search ----------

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
        saveFavourite(results[0]);
        return;
      }
      renderResults(results);
    } catch (_err) {
      hideResults();
      setStatus(statusBar, "error", "Network error while searching.");
    }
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
    if (place) saveFavourite(place);
  });

  document.addEventListener("click", (event) => {
    if (!searchForm.contains(event.target)) hideResults();
  });

  if (window.APP_CONFIG && window.APP_CONFIG.currentUser) {
    loadDashboard();
  }
})();
