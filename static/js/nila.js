/* Ask Nila weather assistant: Gemini API via Flask, works without sign-in
   with per-visitor and overall daily limits, typed or voice input (ta-IN / en-IN). */

(function () {
  const { escapeHtml, iconSvg, getActiveLocation, tr, apiFetch } = window.AppCommon;

  const fab = document.getElementById("nila-fab");
  const drawer = document.getElementById("nila-drawer");
  const closeBtn = document.getElementById("nila-close-btn");
  const messagesEl = document.getElementById("nila-messages");
  const form = document.getElementById("nila-form");
  const input = document.getElementById("nila-input");
  const sendBtn = document.getElementById("nila-send-btn");
  const micBtn = document.getElementById("nila-mic-btn");
  const quotaEl = document.getElementById("nila-quota");
  const voiceNoteEl = document.getElementById("nila-voice-note");
  const langBtns = document.querySelectorAll("[data-voice-lang]");

  if (!fab || !drawer) return;

  let voiceLang = window.APP_LANG === "ta" ? "ta-IN" : "en-IN";
  let recognition = null;
  let isListening = false;

  function syncVoiceLangButtons() {
    langBtns.forEach((btn) => {
      const match = btn.getAttribute("data-voice-lang") === voiceLang;
      btn.classList.toggle("is-active", match);
      btn.setAttribute("aria-pressed", match ? "true" : "false");
    });
  }
  syncVoiceLangButtons();

  langBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      voiceLang = btn.getAttribute("data-voice-lang") || "en-IN";
      syncVoiceLangButtons();
      if (voiceNoteEl) voiceNoteEl.hidden = true;
    });
  });

  function updateQuotaLabel(remaining, limit) {
    if (!quotaEl) return;
    if (remaining == null || limit == null) {
      quotaEl.hidden = true;
      return;
    }
    quotaEl.textContent = tr("nila.remaining", { n: remaining, limit });
    quotaEl.hidden = false;
  }

  async function refreshStatus() {
    try {
      const resp = await fetch("/api/nila/status");
      if (!resp.ok) return;
      const data = await resp.json();
      updateQuotaLabel(data.remaining, data.limit);
    } catch (_err) {
      // Quiet fallback
    }
  }

  function detectTamilText(text) {
    return /[\u0B80-\u0BFF]/.test(text || "");
  }

  function speakText(text) {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const targetLang = detectTamilText(text) ? "ta-IN" : voiceLang;
    const voices = window.speechSynthesis.getVoices() || [];
    const hasMatching = voices.some((v) => (v.lang || "").toLowerCase().startsWith(targetLang.slice(0, 2).toLowerCase()));

    if (targetLang === "ta-IN" && !hasMatching) {
      if (voiceNoteEl) {
        voiceNoteEl.textContent = tr("nila.no_tamil_voice");
        voiceNoteEl.hidden = false;
      }
      return;
    }

    if (voiceNoteEl) voiceNoteEl.hidden = true;
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = targetLang;
    const exactVoice = voices.find((v) => (v.lang || "").toLowerCase() === targetLang.toLowerCase())
      || voices.find((v) => (v.lang || "").toLowerCase().startsWith(targetLang.slice(0, 2).toLowerCase()));
    if (exactVoice) utter.voice = exactVoice;
    window.speechSynthesis.speak(utter);
  }

  function appendMessage(role, text, allowSpeak) {
    const wrap = document.createElement("div");
    wrap.className = `nila-msg is-${role}`;
    const p = document.createElement("p");
    p.textContent = text;
    wrap.appendChild(p);

    if (allowSpeak && "speechSynthesis" in window) {
      const readBtn = document.createElement("button");
      readBtn.type = "button";
      readBtn.className = "nila-read-btn";
      readBtn.innerHTML = `${iconSvg("volume", "icon-sm")}<span>${escapeHtml(tr("nila.read_aloud"))}</span>`;
      readBtn.addEventListener("click", () => speakText(text));
      wrap.appendChild(readBtn);
    }

    messagesEl.appendChild(wrap);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return wrap;
  }

  function openDrawer() {
    drawer.hidden = false;
    fab.setAttribute("aria-expanded", "true");
    refreshStatus();
    if (input && form && !form.hidden) {
      setTimeout(() => input.focus(), 50);
    }
  }

  function closeDrawer() {
    drawer.hidden = true;
    fab.setAttribute("aria-expanded", "false");
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    if (recognition && isListening) {
      try {
        recognition.stop();
      } catch (_err) {}
    }
  }

  fab.addEventListener("click", () => {
    if (drawer.hidden) openDrawer();
    else closeDrawer();
  });

  if (closeBtn) {
    closeBtn.addEventListener("click", closeDrawer);
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !drawer.hidden) {
      closeDrawer();
      fab.focus();
    }
  });

  // Voice recognition (ta-IN / en-IN where supported by the browser)
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (micBtn) {
    micBtn.addEventListener("click", () => {
      if (!SpeechRecognition) {
        if (voiceNoteEl) {
          voiceNoteEl.textContent = tr("nila.voice_unsupported");
          voiceNoteEl.hidden = false;
        }
        return;
      }
      if (isListening && recognition) {
        recognition.stop();
        return;
      }
      recognition = new SpeechRecognition();
      recognition.lang = voiceLang;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        isListening = true;
        micBtn.classList.add("is-listening");
        const label = micBtn.querySelector("span:last-child");
        if (label) label.textContent = tr("nila.listening");
      };
      recognition.onresult = (event) => {
        const transcript = event.results && event.results[0] && event.results[0][0]
          ? event.results[0][0].transcript
          : "";
        if (transcript && input) {
          input.value = transcript;
          input.focus();
        }
      };
      recognition.onerror = () => {
        if (voiceNoteEl) {
          voiceNoteEl.textContent = tr("nila.voice_unsupported");
          voiceNoteEl.hidden = false;
        }
      };
      recognition.onend = () => {
        isListening = false;
        micBtn.classList.remove("is-listening");
        const label = micBtn.querySelector("span:last-child");
        if (label) label.textContent = tr("nila.speak");
      };

      try {
        recognition.start();
      } catch (_err) {
        isListening = false;
      }
    });
  }

  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const question = (input.value || "").trim();
      if (!question) return;

      const place = getActiveLocation();
      appendMessage("user", question, false);
      input.value = "";
      if (sendBtn) sendBtn.disabled = true;
      const pending = appendMessage("bot", tr("nila.thinking"), false);

      try {
        const resp = await apiFetch("/api/nila/chat", {
          method: "POST",
          body: {
            question,
            latitude: place.latitude,
            longitude: place.longitude,
            place_name: place.name,
            region: place.region || "",
            country: place.country || "",
          },
        });
        let data = {};
        try {
          data = await resp.json();
        } catch (_err) {
          data = {};
        }

        pending.remove();
        if (!resp.ok) {
          appendMessage("error", data.error || "Nila could not answer right now.", false);
          if (data.remaining != null && data.limit != null) {
            updateQuotaLabel(data.remaining, data.limit);
          }
          return;
        }

        const msgWrap = appendMessage("bot", data.reply || "—", true);
        if (data.sources && msgWrap) {
          const s = data.sources;
          const timeText = s.alerts_checked_at
            ? `checked ${String(s.alerts_checked_at).replace("T", " ").replace("+00:00", " UTC")}`
            : s.alerts_status === "unsupported"
              ? "India only"
              : "unavailable";
          const meta = document.createElement("div");
          meta.className = "nila-sub";
          meta.textContent = `Forecast: ${s.forecast || "Open-Meteo (not government data)"} · Alerts: ${s.alerts || "NDMA SACHET"} (${timeText})`;
          msgWrap.appendChild(meta);
        }
        if (data.remaining != null && data.limit != null) {
          updateQuotaLabel(data.remaining, data.limit);
        }
      } catch (_err) {
        pending.remove();
        appendMessage("error", "Could not reach Nila right now. Please check your connection.", false);
      } finally {
        if (sendBtn) sendBtn.disabled = false;
        input.focus();
      }
    });
  }
})();
