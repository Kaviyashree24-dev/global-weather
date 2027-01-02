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

  let currentAudio = null;
  let currentAudioUrl = null;
  let currentAudioBtn = null;

  function setReadBtnLabel(btn, text) {
    if (!btn) return;
    const span = btn.querySelector("span:last-child");
    if (span) span.textContent = text;
  }

  function stopPlayback() {
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (_err) {}
    }
    if (currentAudio) {
      try {
        currentAudio.pause();
        currentAudio.src = "";
      } catch (_err) {}
      currentAudio = null;
    }
    if (currentAudioUrl) {
      try {
        URL.revokeObjectURL(currentAudioUrl);
      } catch (_err) {}
      currentAudioUrl = null;
    }
    if (currentAudioBtn) {
      currentAudioBtn.disabled = false;
      currentAudioBtn.classList.remove("is-playing");
      setReadBtnLabel(currentAudioBtn, tr("nila.read_aloud"));
      currentAudioBtn = null;
    }
  }

  function showVoiceNote(message) {
    if (!voiceNoteEl) return;
    voiceNoteEl.textContent = message;
    voiceNoteEl.hidden = false;
  }

  async function playServerTamilTts(text, btn) {
    if (voiceNoteEl) voiceNoteEl.hidden = true;
    if (btn) {
      btn.disabled = true;
      setReadBtnLabel(btn, tr("nila.generating_audio"));
      currentAudioBtn = btn;
    }
    try {
      const resp = await apiFetch("/api/nila/tts", {
        method: "POST",
        body: { text },
      });
      if (!resp.ok) {
        let errText = tr("nila.tts_unavailable");
        try {
          const data = await resp.json();
          if (data && data.error) errText = data.error;
        } catch (_err) {}
        stopPlayback();
        showVoiceNote(errText);
        return;
      }

      const blob = await resp.blob();
      if (!blob || !blob.size) {
        stopPlayback();
        showVoiceNote(tr("nila.tts_unavailable"));
        return;
      }

      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      currentAudio = audio;
      currentAudioUrl = url;
      if (btn) {
        btn.disabled = false;
        btn.classList.add("is-playing");
        setReadBtnLabel(btn, tr("nila.stop_audio"));
        currentAudioBtn = btn;
      }
      audio.onended = () => stopPlayback();
      audio.onerror = () => {
        stopPlayback();
        showVoiceNote(tr("nila.tts_unavailable"));
      };
      await audio.play();
    } catch (_err) {
      stopPlayback();
      showVoiceNote(tr("nila.tts_unavailable"));
    }
  }

  function speakText(text, btn) {
    const wasSameBtn = btn && currentAudioBtn === btn;
    stopPlayback();
    if (wasSameBtn) return;

    const isTamil = detectTamilText(text);
    const targetLang = isTamil ? "ta-IN" : voiceLang;
    const voices = "speechSynthesis" in window ? (window.speechSynthesis.getVoices() || []) : [];
    const hasMatching = voices.some((v) =>
      (v.lang || "").toLowerCase().startsWith(targetLang.slice(0, 2).toLowerCase())
    );

    // When the device has no Tamil voice, generate Tamil speech server-side on tap only
    if (targetLang === "ta-IN" && !hasMatching) {
      playServerTamilTts(text, btn);
      return;
    }

    if (!("speechSynthesis" in window)) {
      showVoiceNote(tr("nila.tts_unavailable"));
      return;
    }

    if (voiceNoteEl) voiceNoteEl.hidden = true;
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = targetLang;
    const exactVoice = voices.find((v) => (v.lang || "").toLowerCase() === targetLang.toLowerCase())
      || voices.find((v) => (v.lang || "").toLowerCase().startsWith(targetLang.slice(0, 2).toLowerCase()));
    if (exactVoice) utter.voice = exactVoice;
    if (btn) {
      currentAudioBtn = btn;
      btn.classList.add("is-playing");
      setReadBtnLabel(btn, tr("nila.stop_audio"));
      utter.onend = () => stopPlayback();
      utter.onerror = () => stopPlayback();
    }
    window.speechSynthesis.speak(utter);
  }

  function appendMessage(role, text, allowSpeak) {
    const wrap = document.createElement("div");
    wrap.className = `nila-msg is-${role}`;
    const p = document.createElement("p");
    p.textContent = text;
    wrap.appendChild(p);

    if (allowSpeak) {
      const readBtn = document.createElement("button");
      readBtn.type = "button";
      readBtn.className = "nila-read-btn";
      readBtn.innerHTML = `${iconSvg("volume", "icon-sm")}<span>${escapeHtml(tr("nila.read_aloud"))}</span>`;
      readBtn.addEventListener("click", () => speakText(text, readBtn));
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
    stopPlayback();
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
          const meta = document.createElement("div");
          meta.className = "nila-sub";
          if (s.mode === "rain_check") {
            if (s.rain_check_scope === "unsupported") {
              meta.textContent = s.lang === "ta"
                ? "ஆதரிக்கப்படும் பட்டியல்: தமிழ்நாடு, இந்தியா, 24 நகரங்கள், அருகிலுள்ள பகுதிகள்"
                : "Supported lists: Tamil Nadu, India, 24 cities, nearby areas";
            } else {
              const checkedText = s.checked_at_local || (s.checked_at
                ? String(s.checked_at).replace("T", " ").replace("+00:00", " UTC")
                : "");
              if (s.lang === "ta") {
                meta.textContent = `ஆதாரம்: Open-Meteo (அரசு தரவு அல்ல)${checkedText ? ` · சரிபார்த்தது ${checkedText}` : ""}${s.rain_check_cached ? " · சேமித்த தரவு" : ""}`;
              } else {
                meta.textContent = `Source: ${s.forecast || "Open-Meteo (not government data)"}${checkedText ? ` · Checked ${checkedText}` : ""}${s.rain_check_cached ? " · cached" : ""}`;
              }
            }
          } else {
            const timeText = s.alerts_checked_at
              ? `checked ${String(s.alerts_checked_at).replace("T", " ").replace("+00:00", " UTC")}`
              : s.alerts_status === "unsupported"
                ? "India only"
                : "unavailable";
            meta.textContent = `Forecast: ${s.forecast || "Open-Meteo (not government data)"} · Alerts: ${s.alerts || "NDMA SACHET"} (${timeText})`;
          }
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
