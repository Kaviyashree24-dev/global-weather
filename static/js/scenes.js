/* Realistic lakeside weather single-photo switcher + moving overlays:
   rain streaks + lake ripples, falling snowflakes, drifting clouds, drifting fog,
   soft lightning, twinkling stars, and warm sunlight.
   Zero dark blue/navy. Motion stops under prefers-reduced-motion: reduce. */

window.WeatherScenes = (function () {
  const PHOTO_BASE = "/static/images/weather/";

  const SCENE_PHOTOS = {
    "clear-day": "sun.jpg",
    "heat": "sun.jpg",
    "clear-night": "night.jpg",
    "cloudy-day": "cloud.jpg",
    "windy": "cloud.jpg",
    "cloudy-night": "night.jpg",
    "fog": "fog.jpg",
    "drizzle": "rain.jpg",
    "drizzle-night": "rain.jpg",
    "rain": "rain.jpg",
    "rain-night": "rain.jpg",
    "heavy-rain": "rain.jpg",
    "thunderstorm": "storm.jpg",
    "snow-light": "snow.jpg",
    "snow": "snow.jpg",
    "snow-heavy": "snow.jpg",
    "snow-night": "snow.jpg",
  };

  function isSnowScene(sceneKey) {
    return (
      sceneKey === "snow-light" ||
      sceneKey === "snow" ||
      sceneKey === "snow-heavy" ||
      sceneKey === "snow-night"
    );
  }

  function resolveScene(code, isDay, windKmh, tempC) {
    const c = code == null ? -1 : Number(code);
    const day = isDay !== 0 && isDay !== false;
    const wind = windKmh != null ? Number(windKmh) : 0;
    const temp = tempC != null ? Number(tempC) : null;

    if (c === 95 || c === 96 || c === 99) return "thunderstorm";
    if (c === 65 || c === 82) return "heavy-rain";
    if (c === 56 || c === 57 || c === 61 || c === 63 || c === 66 || c === 67 || c === 80 || c === 81) {
      return day ? "rain" : "rain-night";
    }
    if (c === 51 || c === 53 || c === 55) {
      return day ? "drizzle" : "drizzle-night";
    }
    // Open-Meteo WMO snow & snow shower codes: 71, 73, 75, 77, 85, 86
    if (c === 75 || c === 86) return day ? "snow-heavy" : "snow-night";
    if (c === 73) return day ? "snow" : "snow-night";
    if (c === 71 || c === 77 || c === 85) return day ? "snow-light" : "snow-night";
    if (c === 45 || c === 48) return "fog";
    if (temp != null && temp >= 37 && day && (c === 0 || c === 1 || c === 2)) return "heat";
    if (wind >= 30 && (c === 0 || c === 1 || c === 2 || c === 3)) return "windy";
    if (c === 2 || c === 3) return day ? "cloudy-day" : "cloudy-night";
    if (c === 0 || c === 1) return day ? "clear-day" : "clear-night";
    return day ? "cloudy-day" : "cloudy-night";
  }

  function rainOverlayMarkup(count, durationMin, durationMax, opacity, lengthPx) {
    let html = "";
    for (let i = 0; i < count; i += 1) {
      const left = ((i * 37.3 + (i % 5) * 3.1) % 100).toFixed(1);
      const delay = (-((i * 0.27) % durationMax)).toFixed(2);
      const dur = (durationMin + ((i * 19) % 100) / 100 * (durationMax - durationMin)).toFixed(2);
      const len = Math.round(lengthPx + (i % 4) * 5);
      html += `<span class="photo-raindrop" style="left:${left}%;height:${len}px;opacity:${opacity};animation-duration:${dur}s;animation-delay:${delay}s;"></span>`;
    }
    return html;
  }

  function rippleMarkup(count) {
    const spots = [
      [14, 68], [26, 75], [38, 63], [48, 79], [20, 84],
      [34, 71], [54, 66], [42, 86], [10, 77], [58, 74],
    ];
    let html = "";
    for (let i = 0; i < Math.min(count, spots.length); i += 1) {
      const [left, top] = spots[i];
      const dur = (2.1 + (i % 4) * 0.45).toFixed(2);
      const delay = (-((i * 0.55) % 2.8)).toFixed(2);
      html += `<span class="photo-ripple" style="left:${left}%;top:${top}%;animation-duration:${dur}s;animation-delay:${delay}s;"></span>`;
    }
    return html;
  }

  function snowOverlayMarkup(count) {
    let html = "";
    for (let i = 0; i < count; i += 1) {
      const left = ((i * 29.7 + (i % 7) * 2.4) % 100).toFixed(1);
      const size = (3.5 + (i % 4) * 1.4).toFixed(1);
      const delay = (-((i * 0.65) % 8.5)).toFixed(2);
      const dur = (6.0 + (i % 6) * 1.1).toFixed(2);
      const drift = (i % 2 === 0 ? 1 : -1) * (10 + (i % 4) * 6);
      html += `<span class="photo-snowflake" style="left:${left}%;width:${size}px;height:${size}px;--drift:${drift}px;animation-duration:${dur}s;animation-delay:${delay}s;"></span>`;
    }
    return html;
  }

  function cloudOverlayMarkup(count, durationBase) {
    let html = "";
    for (let i = 0; i < count; i += 1) {
      const top = (6 + i * 11).toFixed(0);
      const width = (150 + (i % 3) * 70).toFixed(0);
      const dur = (durationBase + i * 7).toFixed(0);
      const delay = (-i * 9).toFixed(0);
      html += `<span class="photo-cloud-puff" style="top:${top}%;width:${width}px;animation-duration:${dur}s;animation-delay:${delay}s;"></span>`;
    }
    return html;
  }

  function starsOverlayMarkup(count) {
    let html = "";
    for (let i = 0; i < count; i += 1) {
      const left = ((i * 41.7 + 7) % 92 + 4).toFixed(1);
      const top = ((i * 23.3 + 5) % 38 + 4).toFixed(1);
      const size = (i % 3 === 0 ? 2.8 : 1.9).toFixed(1);
      const dur = (2.6 + (i % 5) * 0.7).toFixed(2);
      const delay = (-((i * 0.43) % 3.5)).toFixed(2);
      html += `<span class="photo-star" style="left:${left}%;top:${top}%;width:${size}px;height:${size}px;animation-duration:${dur}s;animation-delay:${delay}s;"></span>`;
    }
    return html;
  }

  function sunlightOverlayMarkup() {
    return `<span class="photo-sun-warmth"></span><span class="photo-sun-ray ray-a"></span><span class="photo-sun-ray ray-b"></span>`;
  }

  function buildOverlay(sceneKey) {
    if (sceneKey === "drizzle" || sceneKey === "drizzle-night") {
      return rainOverlayMarkup(26, 1.0, 1.5, 0.34, 14) + rippleMarkup(4);
    }
    if (sceneKey === "rain" || sceneKey === "rain-night") {
      return rainOverlayMarkup(52, 0.72, 1.1, 0.46, 22) + rippleMarkup(7);
    }
    if (sceneKey === "heavy-rain") {
      return rainOverlayMarkup(84, 0.52, 0.85, 0.56, 28) + rippleMarkup(10);
    }
    if (sceneKey === "thunderstorm") {
      return `<span class="photo-lightning-wash"></span>` + rainOverlayMarkup(76, 0.56, 0.9, 0.54, 26) + rippleMarkup(9);
    }
    if (sceneKey === "snow-light") {
      return snowOverlayMarkup(18);
    }
    if (sceneKey === "snow" || sceneKey === "snow-night") {
      return snowOverlayMarkup(34);
    }
    if (sceneKey === "snow-heavy") {
      return snowOverlayMarkup(58);
    }
    if (sceneKey === "fog") {
      return `<span class="photo-mist-band band-a"></span><span class="photo-mist-band band-b"></span>`;
    }
    if (sceneKey === "cloudy-day") {
      return cloudOverlayMarkup(3, 28);
    }
    if (sceneKey === "windy") {
      return cloudOverlayMarkup(4, 16);
    }
    if (sceneKey === "cloudy-night") {
      return cloudOverlayMarkup(2, 34) + starsOverlayMarkup(10);
    }
    if (sceneKey === "clear-night") {
      return starsOverlayMarkup(24);
    }
    if (sceneKey === "clear-day" || sceneKey === "heat") {
      return sunlightOverlayMarkup();
    }
    return "";
  }

  let swapToken = 0;

  function swapPhoto(heroEl, targetSrc) {
    const imgEl = heroEl.querySelector("#hero-photo-a");
    if (!imgEl) return;

    const token = ++swapToken;
    const show = () => {
      if (token !== swapToken) return;
      imgEl.classList.add("is-active");
    };
    const hide = () => {
      if (token !== swapToken) return;
      imgEl.classList.remove("is-active");
    };

    const curSrc = imgEl.getAttribute("src") || "";
    if (curSrc === targetSrc) {
      if (imgEl.complete && imgEl.naturalWidth > 0) {
        imgEl.onload = null;
        imgEl.onerror = null;
        show();
      } else {
        imgEl.onload = show;
        imgEl.onerror = hide;
      }
      return;
    }

    // Remove the old image immediately so two people can never overlap
    imgEl.onload = null;
    imgEl.onerror = null;
    imgEl.classList.remove("is-active");
    imgEl.removeAttribute("src");

    imgEl.onload = show;
    imgEl.onerror = hide;
    imgEl.setAttribute("src", targetSrc);
    if (imgEl.complete && imgEl.naturalWidth > 0) {
      show();
    }
  }

  function applyScene(heroEl, overlayEl, _legacyLakesideEl, sceneKey) {
    if (!heroEl) return;
    const key = SCENE_PHOTOS[sceneKey] ? sceneKey : "cloudy-day";
    const isDayStage = heroEl.classList.contains("day-stage-scene");
    heroEl.className = isDayStage
      ? `photo-hero day-stage-scene scene-${key}`
      : `photo-hero scene-${key}`;

    if (overlayEl) {
      overlayEl.innerHTML = "";
      overlayEl.dataset.sceneKey = key;
      overlayEl.innerHTML = buildOverlay(key);
    }

    swapPhoto(heroEl, `${PHOTO_BASE}${SCENE_PHOTOS[key]}`);
  }

  return {
    resolveScene,
    applyScene,
    isSnowScene,
  };
})();
