/* Gentle Web Audio ambient sound generator (rain or distant birds), strictly off by default. */

(function () {
  let ctx = null;
  let masterGain = null;
  let rainNodes = null;
  let birdTimer = null;
  let currentMode = "off";

  function isSupported() {
    return Boolean(window.AudioContext || window.webkitAudioContext);
  }

  function ensureContext() {
    if (!isSupported()) return null;
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      ctx = new AudioCtx();
      masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
      masterGain.connect(ctx.destination);
    }
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  // Create a warm looping pink-noise buffer so rain sounds soft rather than harsh static
  function createRainBuffer(audioCtx) {
    const sampleRate = audioCtx.sampleRate;
    const length = sampleRate * 4;
    const buffer = audioCtx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;

    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.045;
      b6 = white * 0.115926;
    }
    return buffer;
  }

  function startRain(audioCtx) {
    stopRain();
    const source = audioCtx.createBufferSource();
    source.buffer = createRainBuffer(audioCtx);
    source.loop = true;

    const lowpass = audioCtx.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.setValueAtTime(1180, audioCtx.currentTime);

    const highpass = audioCtx.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.setValueAtTime(220, audioCtx.currentTime);

    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    gain.gain.linearRampToValueAtTime(0.85, audioCtx.currentTime + 0.55);

    source.connect(highpass);
    highpass.connect(lowpass);
    lowpass.connect(gain);
    gain.connect(masterGain);
    source.start();

    rainNodes = { source, gain };
  }

  function stopRain() {
    if (!rainNodes || !ctx) return;
    const { source, gain } = rainNodes;
    rainNodes = null;
    try {
      const now = ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(Math.max(gain.gain.value, 0.0001), now);
      gain.gain.linearRampToValueAtTime(0.0001, now + 0.25);
      source.stop(now + 0.3);
    } catch (_err) {
      // Ignore stop errors if already ended
    }
  }

  // Schedule soft, sparse lakeside bird notes
  function playChirp(audioCtx, startOffset, baseFreq, peakFreq, duration, volume) {
    const osc = audioCtx.createOscillator();
    const env = audioCtx.createGain();
    const t0 = audioCtx.currentTime + startOffset;

    osc.type = "sine";
    osc.frequency.setValueAtTime(baseFreq, t0);
    osc.frequency.exponentialRampToValueAtTime(peakFreq, t0 + duration * 0.45);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.96, t0 + duration);

    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(volume, t0 + duration * 0.25);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(env);
    env.connect(masterGain);
    osc.start(t0);
    osc.stop(t0 + duration + 0.03);
  }

  function scheduleBirdPhrase(audioCtx) {
    if (currentMode !== "birds") return;
    const choice = Math.random();
    const base = 2050 + Math.random() * 550;

    if (choice < 0.45) {
      // Gentle two-note call
      playChirp(audioCtx, 0, base, base * 1.22, 0.14, 0.06);
      playChirp(audioCtx, 0.22, base * 1.06, base * 1.28, 0.16, 0.05);
    } else if (choice < 0.8) {
      // Soft single distant whistle
      playChirp(audioCtx, 0, base * 0.92, base * 1.15, 0.2, 0.048);
    } else {
      // Quiet three-note morning trill
      playChirp(audioCtx, 0, base, base * 1.18, 0.1, 0.05);
      playChirp(audioCtx, 0.16, base * 1.08, base * 1.24, 0.1, 0.045);
      playChirp(audioCtx, 0.34, base * 0.98, base * 1.12, 0.15, 0.04);
    }

    const nextDelayMs = 2400 + Math.random() * 3400;
    birdTimer = window.setTimeout(() => scheduleBirdPhrase(audioCtx), nextDelayMs);
  }

  function stopBirds() {
    if (birdTimer !== null) {
      window.clearTimeout(birdTimer);
      birdTimer = null;
    }
  }

  function stop() {
    currentMode = "off";
    stopBirds();
    stopRain();
    if (ctx && masterGain) {
      const now = ctx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(Math.max(masterGain.gain.value, 0.0001), now);
      masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.22);
    }
  }

  function start(mode) {
    if (mode !== "rain" && mode !== "birds") {
      stop();
      return false;
    }
    const audioCtx = ensureContext();
    if (!audioCtx) return false;

    currentMode = mode;
    stopBirds();
    stopRain();

    const now = audioCtx.currentTime;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(Math.max(masterGain.gain.value, 0.0001), now);
    masterGain.gain.linearRampToValueAtTime(mode === "rain" ? 0.28 : 0.42, now + 0.35);

    if (mode === "rain") {
      startRain(audioCtx);
    } else {
      scheduleBirdPhrase(audioCtx);
    }
    return true;
  }

  function getMode() {
    return currentMode;
  }

  window.WeatherAudio = { start, stop, getMode, isSupported };
})();
