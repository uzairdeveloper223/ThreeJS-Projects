// Procedural forest soundscape built entirely from Web Audio nodes.
// Nothing is downloaded: wind, leaves, reverb, songbirds, woodpeckers, owls,
// crickets, footsteps and planting plucks are all synthesised in the browser.
// The AudioContext is only created inside a user gesture (start()/toggle()).

const MASTER_VOLUME = 0.62;

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const rand = (a, b) => a + Math.random() * (b - a);

/** Fill a stereo buffer with white or pink noise (independent L/R channels). */
function makeNoiseBuffer(ctx, seconds, pink) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      if (pink) {
        // Paul Kellet's refined pink-noise filter.
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.969 * b2 + white * 0.153852;
        b3 = 0.8665 * b3 + white * 0.3104856;
        b4 = 0.55 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.016898;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.095;
        b6 = white * 0.115926;
      } else {
        data[i] = white * 0.5;
      }
    }
  }
  return buf;
}

/**
 * A forest impulse response: stereo noise that decays exponentially, with a
 * one-pole low-pass so the tail is warm (foliage absorbs the highs) and a
 * couple of discrete early reflections off nearby trunks.
 */
function makeForestImpulse(ctx, seconds, decay) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, decay) * (1 - Math.exp(-t * 60));
      const white = Math.random() * 2 - 1;
      // Low-pass coefficient opens up over time: early reflections are brighter.
      const k = 0.12 + 0.3 * (1 - t);
      lp += (white - lp) * k;
      d[i] = lp * env;
    }
    // Two early trunk bounces.
    for (let r = 0; r < 2; r++) {
      const at = Math.floor(ctx.sampleRate * (0.018 + r * 0.027 + ch * 0.004 + Math.random() * 0.006));
      for (let j = 0; j < 90 && at + j < len; j++) {
        d[at + j] += (Math.random() * 2 - 1) * Math.exp(-j / 22) * (r === 0 ? 0.55 : 0.32);
      }
    }
  }
  return buf;
}

function chain(...nodes) {
  for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
  return nodes[nodes.length - 1];
}

export function createAudio() {
  const state = { wind: 0.4, night: 0 };
  let ctx = null;
  let started = false;
  let enabled = true;
  let built = false;
  let lastApply = -1;

  let master = null;
  let reverbSend = null;
  let windBus = null;
  let leafBus = null;
  let gustGain = null;
  let gustFilter = null;
  let gustHigh = null;
  let gustHighGain = null;
  let gustPan = null;
  let birdBus = null;
  let cricketBus = null;
  let owlBus = null;
  let birdTimer = null;
  let birdInterval = 0;
  let whiteBuf = null;

  // -------------------------------------------------------------------------
  // Graph
  // -------------------------------------------------------------------------

  function build() {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();

    const pink = makeNoiseBuffer(ctx, 3.2, true);
    const white = makeNoiseBuffer(ctx, 2.0, false);
    whiteBuf = white;

    master = ctx.createGain();
    master.gain.value = 0;
    // Gentle master low-pass keeps digital harshness off the top end.
    const masterLp = ctx.createBiquadFilter();
    masterLp.type = 'lowpass';
    masterLp.frequency.value = 13500;
    masterLp.Q.value = 0.4;
    chain(master, masterLp, ctx.destination);

    // --- shared reverb (the glade's natural ambience) -----------------------
    reverbSend = ctx.createGain();
    reverbSend.gain.value = 0.42;
    const convolver = ctx.createConvolver();
    convolver.normalize = true;
    convolver.buffer = makeForestImpulse(ctx, 2.8, 2.6);
    const wet = ctx.createGain();
    wet.gain.value = 0.5;
    chain(reverbSend, convolver, wet, master);

    // --- wind bed -----------------------------------------------------------
    windBus = ctx.createGain();
    windBus.gain.value = 0.45;
    windBus.connect(master);
    const windSend = ctx.createGain();
    windSend.gain.value = 0.25;
    windBus.connect(windSend);
    windSend.connect(reverbSend);

    // Two decorrelated stereo copies of each band give the wind width.
    function windBand(buffer, rate, offset, filterType, freq, q, gain, pan) {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.playbackRate.value = rate;
      const f = ctx.createBiquadFilter();
      f.type = filterType;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = gain;
      let out = chain(src, f, g);
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        g.connect(p);
        out = p;
      }
      out.connect(windBus);
      src.start(0, offset % buffer.duration);
      return { src, f, g };
    }

    // Low rumble that swells slowly.
    const lowA = windBand(pink, 0.86, 0.2, 'lowpass', 230, 0.5, 0.9, -0.35);
    const lowB = windBand(pink, 0.92, 1.7, 'lowpass', 260, 0.5, 0.9, 0.35);
    for (const band of [lowA, lowB]) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = rand(0.05, 0.09);
      const depth = ctx.createGain();
      depth.gain.value = band.g.gain.value * 0.3;
      lfo.connect(depth);
      depth.connect(band.g.gain);
      lfo.start();
    }

    // Mid band: air moving between the trunks.
    const midA = windBand(pink, 1.13, 0.9, 'bandpass', 520, 0.7, 0.5, -0.6);
    const midB = windBand(pink, 1.21, 2.3, 'bandpass', 610, 0.7, 0.5, 0.6);
    for (const band of [midA, midB]) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = rand(0.09, 0.15);
      const depth = ctx.createGain();
      depth.gain.value = band.g.gain.value * 0.42;
      lfo.connect(depth);
      depth.connect(band.g.gain);
      lfo.start();
      const flfo = ctx.createOscillator();
      flfo.frequency.value = rand(0.05, 0.1);
      const fdepth = ctx.createGain();
      fdepth.gain.value = 180;
      flfo.connect(fdepth);
      fdepth.connect(band.f.frequency);
      flfo.start();
    }

    // --- leaf hiss + canopy roar --------------------------------------------
    leafBus = ctx.createGain();
    leafBus.gain.value = 0.2;
    leafBus.connect(master);
    const leafWidth = [-0.7, 0.7];
    leafWidth.forEach((pan, i) => {
      const src = ctx.createBufferSource();
      src.buffer = white;
      src.loop = true;
      src.playbackRate.value = 0.95 + i * 0.12;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 2300 + i * 400;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 5200 + i * 700;
      bp.Q.value = 0.55;
      const g = ctx.createGain();
      g.gain.value = 0.14;
      let out = chain(src, hp, bp, g);
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        g.connect(p);
        out = p;
      }
      out.connect(leafBus);
      src.start(0, i * 0.7);
      const lfo = ctx.createOscillator();
      lfo.type = 'triangle';
      lfo.frequency.value = 0.23 + i * 0.11;
      const depth = ctx.createGain();
      depth.gain.value = 0.075;
      lfo.connect(depth);
      depth.connect(g.gain);
      lfo.start();
      const lfo2 = ctx.createOscillator();
      lfo2.frequency.value = 0.13 + i * 0.05;
      const depth2 = ctx.createGain();
      depth2.gain.value = 0.04;
      lfo2.connect(depth2);
      depth2.connect(g.gain);
      lfo2.start();
    });

    // --- gust whoosh --------------------------------------------------------
    const gustSrc = ctx.createBufferSource();
    gustSrc.buffer = pink;
    gustSrc.loop = true;
    gustSrc.playbackRate.value = 1.35;
    gustFilter = ctx.createBiquadFilter();
    gustFilter.type = 'bandpass';
    gustFilter.frequency.value = 300;
    gustFilter.Q.value = 0.75;
    gustGain = ctx.createGain();
    gustGain.gain.value = 0;
    let gustOut = chain(gustSrc, gustFilter, gustGain);
    if (ctx.createStereoPanner) {
      gustPan = ctx.createStereoPanner();
      gustPan.pan.value = 0;
      gustGain.connect(gustPan);
      gustOut = gustPan;
    }
    gustOut.connect(master);
    gustOut.connect(reverbSend);
    gustSrc.start();

    // High leaf "chatter" that rides on top of the gust.
    const gustHighSrc = ctx.createBufferSource();
    gustHighSrc.buffer = white;
    gustHighSrc.loop = true;
    const gustHp = ctx.createBiquadFilter();
    gustHp.type = 'highpass';
    gustHp.frequency.value = 3200;
    gustHigh = ctx.createBiquadFilter();
    gustHigh.type = 'bandpass';
    gustHigh.frequency.value = 5200;
    gustHigh.Q.value = 0.5;
    gustHighGain = ctx.createGain();
    gustHighGain.gain.value = 0;
    chain(gustHighSrc, gustHp, gustHigh, gustHighGain, gustOut);
    gustHighSrc.start();

    // --- birds --------------------------------------------------------------
    birdBus = ctx.createGain();
    birdBus.gain.value = 1;
    birdBus.connect(master);
    const birdSend = ctx.createGain();
    birdSend.gain.value = 0.75;
    birdBus.connect(birdSend);
    birdSend.connect(reverbSend);

    // --- crickets & katydids ------------------------------------------------
    cricketBus = ctx.createGain();
    cricketBus.gain.value = 0;
    cricketBus.connect(master);
    const cricketSend = ctx.createGain();
    cricketSend.gain.value = 0.35;
    cricketBus.connect(cricketSend);
    cricketSend.connect(reverbSend);
    const voices = [
      // carrier Hz, trill pulse Hz, slow swell Hz, level, pan
      [4350, 21, 0.9, 0.013, -0.55],
      [3950, 27, 0.63, 0.01, 0.5],
      [4720, 17, 1.2, 0.007, 0.15],
      [3450, 33, 0.47, 0.008, -0.2],
    ];
    for (const [freq, pulse, slow, vol, pan] of voices) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      // Square-wave gate at ~20 Hz turns the carrier into a cricket trill.
      const gate = ctx.createGain();
      gate.gain.value = 0.5;
      const pulseLfo = ctx.createOscillator();
      pulseLfo.type = 'square';
      pulseLfo.frequency.value = pulse;
      const pulseDepth = ctx.createGain();
      pulseDepth.gain.value = 0.5;
      pulseLfo.connect(pulseDepth);
      pulseDepth.connect(gate.gain);
      pulseLfo.start();
      // Slow swell so each voice fades in and out.
      const trem = ctx.createGain();
      trem.gain.value = vol;
      const slowLfo = ctx.createOscillator();
      slowLfo.frequency.value = slow;
      const slowDepth = ctx.createGain();
      slowDepth.gain.value = vol * 0.9;
      slowLfo.connect(slowDepth);
      slowDepth.connect(trem.gain);
      slowLfo.start();
      let out = chain(osc, gate, trem);
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        trem.connect(p);
        out = p;
      }
      out.connect(cricketBus);
      osc.start();
    }

    // --- night owl voice bus -------------------------------------------------
    owlBus = ctx.createGain();
    owlBus.gain.value = 0;
    owlBus.connect(master);
    const owlSend = ctx.createGain();
    owlSend.gain.value = 0.9;
    owlBus.connect(owlSend);
    owlSend.connect(reverbSend);

    birdInterval = window.setInterval(scheduleBirds, 200);
    built = true;
    applyState(true);
  }

  // -------------------------------------------------------------------------
  // Layers
  // -------------------------------------------------------------------------

  function applyState(force = false) {
    if (!ctx || !built) return;
    const t = ctx.currentTime;
    if (!force && t - lastApply < 0.12) return;
    lastApply = t;
    const w = state.wind;
    windBus.gain.setTargetAtTime(0.07 + w * 0.78 + w * w * 0.12, t, 0.45);
    leafBus.gain.setTargetAtTime(0.03 + w * 0.34 + w * w * 0.2, t, 0.4);
    birdBus.gain.setTargetAtTime(clamp01(1 - state.night * 1.7), t, 0.7);
    const night = clamp01((state.night - 0.32) / 0.5);
    cricketBus.gain.setTargetAtTime(night * 0.95, t, 0.7);
    owlBus.gain.setTargetAtTime(clamp01((state.night - 0.55) / 0.35), t, 0.9);
  }

  /** Route a node into a bus with optional stereo placement. */
  function place(node, bus, pan, gain = 1) {
    let out = node;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      node.connect(p);
      out = p;
    }
    if (gain !== 1) {
      const g = ctx.createGain();
      g.gain.value = gain;
      out.connect(g);
      out = g;
    }
    out.connect(bus);
  }

  /**
   * One synthesised note: pitch glides f0 -> f1 over `glide` and then to f2
   * over the remainder, shaped by an attack/decay envelope.
   */
  function note(when, o) {
    const {
      f0, f1 = f0, f2 = null, dur, vol, type = 'sine',
      pan = 0, vib = 0, vibRate = 28, attack = 0.18, bus = birdBus, glide = 1,
    } = o;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, when);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), when + dur * glide);
    if (f2) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f2), when + dur);
    const g = ctx.createGain();
    const a = Math.max(0.004, dur * attack);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), when + a);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    osc.connect(g);
    if (vib > 0) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = vibRate;
      const depth = ctx.createGain();
      depth.gain.value = vib;
      lfo.connect(depth);
      depth.connect(osc.frequency);
      lfo.start(when);
      lfo.stop(when + dur + 0.05);
    }
    place(g, bus, pan);
    osc.start(when);
    osc.stop(when + dur + 0.04);
  }

  /** Filtered noise burst helper (used by knocks, footsteps, rustles). */
  function burst(when, dur, vol, type, freq, q, rate = 1, pan = 0, attack = 0.012, bus = master) {
    if (!ctx || !built) return;
    const src = ctx.createBufferSource();
    src.buffer = whiteBuf;
    src.playbackRate.value = rate;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(vol, when + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    src.connect(f);
    f.connect(g);
    place(g, bus, pan);
    src.start(when, Math.random() * Math.max(0.01, whiteBuf.duration - 1.5), dur + 0.06);
  }

  // -------------------------------------------------------------------------
  // Bird song
  // -------------------------------------------------------------------------

  // A few song species, each with its own phrasing and register.
  const SPECIES = [
    // 0: chickadee "fee-bee" — two clear whistled notes, second a tone lower.
    (t, pan) => {
      const base = rand(3450, 3750);
      note(t, { f0: base, f1: base * 0.94, dur: 0.24, vol: 0.085, pan, attack: 0.25 });
      note(t + rand(0.3, 0.38), { f0: base * 0.88, f1: base * 0.8, dur: 0.26, vol: 0.075, pan, attack: 0.22 });
    },
    // 1: wren trill — a rapid run of descending chirps.
    (t, pan) => {
      const n = 9 + Math.floor(Math.random() * 6);
      const step = rand(0.045, 0.062);
      const f = rand(4300, 5200);
      for (let i = 0; i < n; i++) {
        const p = i / n;
        note(t + i * step, {
          f0: f * (1.06 - 0.1 * p), f1: f * (0.74 - 0.08 * p), dur: step * 0.88,
          vol: 0.05 * (1 - 0.35 * p), pan, attack: 0.14, glide: 0.7,
        });
      }
    },
    // 2: thrush flute phrase — slow, mellow, vibrato-touched notes.
    (t, pan) => {
      const scale = [2200, 2470, 2770, 3110, 3500, 2770, 2470];
      const n = 3 + Math.floor(Math.random() * 3);
      let at = t;
      let idx = Math.floor(Math.random() * 3);
      for (let i = 0; i < n; i++) {
        idx = Math.max(0, Math.min(scale.length - 1, idx + (Math.random() < 0.5 ? 1 : -1) * (Math.random() < 0.7 ? 1 : 0)));
        const f = scale[idx] * rand(0.97, 1.03);
        const dur = rand(0.16, 0.3);
        note(at, { f0: f * 1.03, f1: f, f2: f * 0.97, dur, vol: 0.07, pan, attack: 0.3, vib: 28, vibRate: 6.2 });
        at += dur + rand(0.03, 0.08);
      }
    },
    // 3: sparrow chips — short, bright, slightly noisy chirps.
    (t, pan) => {
      const n = 2 + Math.floor(Math.random() * 3);
      const base = rand(4200, 5200);
      for (let i = 0; i < n; i++) {
        const at = t + i * rand(0.13, 0.22);
        note(at, { f0: base * rand(0.95, 1.06), f1: base * 0.72, dur: 0.07, vol: 0.06, pan, attack: 0.12, glide: 0.8 });
        burst(at, 0.05, 0.018, 'bandpass', base, 2.5, 1.4, pan, 0.006, birdBus);
      }
    },
    // 4: great-spotted woodpecker drum — accelerating knocks that fade.
    (t, pan) => {
      const n = 8 + Math.floor(Math.random() * 5);
      let at = t;
      for (let i = 0; i < n; i++) {
        const p = i / n;
        const v = 0.075 * (1 - 0.55 * p);
        note(at, { f0: rand(980, 1140), f1: 760, dur: 0.035, vol: v, pan, attack: 0.05, bus: birdBus, type: 'triangle' });
        burst(at, 0.022, v * 0.7, 'bandpass', rand(1700, 2300), 2.2, 1.1, pan, 0.003, birdBus);
        at += rand(0.055, 0.075) + 0.022 * p; // speeds up slightly, then settles
      }
    },
    // 5: distant cuckoo — two soft hollow notes.
    (t, pan) => {
      const f = rand(600, 660);
      note(t, { f0: f, f1: f * 0.97, dur: 0.24, vol: 0.06, pan, type: 'triangle', attack: 0.18 });
      note(t + 0.33, { f0: f * 0.84, f1: f * 0.82, dur: 0.3, vol: 0.05, pan, type: 'triangle', attack: 0.18 });
    },
  ];

  function scheduleBirds() {
    if (!ctx || !started || !enabled) return;
    const night = state.night;
    // Day birds quiet down at dusk.
    if (night < 0.62 && Math.random() < 0.62 * (1 - night * 1.25)) {
      const t = ctx.currentTime + 0.06 + Math.random() * 0.25;
      // Choose a singer somewhere in the wood.
      const pan = rand(-0.85, 0.85);
      const weight = night > 0.3 ? [3, 1, 2, 2, 1, 1] : [2, 2, 2, 2, 1, 1];
      let pick = Math.floor(Math.random() * weight.reduce((a, b) => a + b, 0));
      let variant = 0;
      for (let i = 0; i < weight.length; i++) {
        if (pick < weight[i]) { variant = i; break; }
        pick -= weight[i];
      }
      SPECIES[variant](t, pan);
      // Occasional answer from a different part of the wood.
      if (Math.random() < 0.4) {
        SPECIES[Math.floor(Math.random() * 3)](t + rand(0.7, 1.5), -pan * rand(0.5, 1));
      }
    }
    // Crickets are continuous; add an owl hoot at night.
    if (night > 0.6 && Math.random() < 0.2) {
      const t = ctx.currentTime + 0.05;
      const pan = rand(-0.8, 0.8);
      const f = rand(330, 385);
      const type = 'sine';
      note(t, { f0: f * 1.05, f1: f, dur: 0.34, vol: 0.1, pan, type, attack: 0.3, vib: 3, vibRate: 5.5, bus: owlBus });
      const gap = rand(0.28, 0.42);
      note(t + 0.36 + gap, { f0: f * 1.02, f1: f * 0.95, dur: 0.22, vol: 0.075, pan, type, attack: 0.28, vib: 3, vibRate: 6, bus: owlBus });
      note(t + 0.36 + gap + 0.3, { f0: f * 0.98, f1: f * 0.9, dur: 0.36, vol: 0.085, pan, type, attack: 0.3, vib: 3, vibRate: 5, bus: owlBus });
    }
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  function applyEnabled() {
    if (!master) return;
    const t = ctx.currentTime;
    master.gain.cancelScheduledValues(t);
    master.gain.setTargetAtTime(enabled ? MASTER_VOLUME : 0, t, 0.18);
  }

  /** Must be called from a user gesture at least once. */
  function start() {
    if (!ctx) build();
    if (ctx.state === 'suspended') ctx.resume();
    started = true;
    applyEnabled();
  }

  /** Toggle sound on/off. Creates the context on first use. */
  function toggle() {
    if (!ctx) {
      enabled = true;
      start();
      return enabled;
    }
    enabled = !enabled;
    started = true;
    if (ctx.state === 'suspended') ctx.resume();
    applyEnabled();
    return enabled;
  }

  function pause() {
    enabled = false;
    applyEnabled();
    return enabled;
  }

  /** A rising whoosh that sweeps across the stereo field with a gust. */
  function gust(strength = 1, pan = 0) {
    if (!ctx || !built || !enabled) return;
    const t = ctx.currentTime;
    const peak = 0.55 * strength;
    gustGain.gain.cancelScheduledValues(t);
    gustGain.gain.setValueAtTime(Math.max(0.0001, gustGain.gain.value), t);
    gustGain.gain.linearRampToValueAtTime(peak, t + 0.6);
    gustGain.gain.linearRampToValueAtTime(0.0001, t + 3.0);
    gustFilter.frequency.cancelScheduledValues(t);
    gustFilter.frequency.setValueAtTime(240, t);
    gustFilter.frequency.exponentialRampToValueAtTime(1500, t + 0.55);
    gustFilter.frequency.exponentialRampToValueAtTime(1700, t + 0.95);
    gustFilter.frequency.exponentialRampToValueAtTime(320, t + 3.0);
    // Foliage chatter peaks a touch after the low air.
    gustHighGain.gain.cancelScheduledValues(t);
    gustHighGain.gain.setValueAtTime(Math.max(0.0001, gustHighGain.gain.value), t);
    gustHighGain.gain.linearRampToValueAtTime(0.16 * strength, t + 0.85);
    gustHighGain.gain.exponentialRampToValueAtTime(0.3 * strength, t + 1.15);
    gustHighGain.gain.linearRampToValueAtTime(0.0001, t + 3.1);
    gustHigh.frequency.cancelScheduledValues(t);
    gustHigh.frequency.setValueAtTime(4200, t);
    gustHigh.frequency.exponentialRampToValueAtTime(6400, t + 1.0);
    gustHigh.frequency.exponentialRampToValueAtTime(4600, t + 3.1);
    if (gustPan) {
      gustPan.pan.cancelScheduledValues(t);
      gustPan.pan.setValueAtTime(-0.6 * (pan >= 0 ? 1 : -1), t);
      gustPan.pan.linearRampToValueAtTime(0.6 * (pan >= 0 ? 1 : -1), t + 2.2);
    }
  }

  /** Woody thump + soil crunch + leafy chime when a tree is planted. */
  function pluck(species = 'pine') {
    if (!ctx || !built || !enabled) return;
    const t = ctx.currentTime;
    const base = species === 'broadleaf' ? 300 : 205;

    // 1. Thump of the root ball dropping into the soil.
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base * 2.1, t);
    osc.frequency.exponentialRampToValueAtTime(base * 0.72, t + 0.13);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.42, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    chain(osc, g, master);
    osc.start(t);
    osc.stop(t + 0.27);

    // 2. Soil + needle crumble.
    burst(t, 0.14, 0.2, 'lowpass', 700, 0.8, 0.9);
    burst(t + 0.015, 0.2, 0.13, 'bandpass', 2300, 0.7, 1.4);
    burst(t + 0.05, 0.16, 0.07, 'highpass', 4200, 0.6, 1.6);

    // 3. A little rising arpeggio: the sapling "waking up".
    const notes = species === 'broadleaf' ? [523.25, 659.25, 783.99, 1046.5] : [440, 554.37, 659.25, 880];
    notes.forEach((f, i) => {
      note(t + 0.07 + i * 0.075, {
        f0: f, f1: f * 1.01, dur: 0.32, vol: 0.085 - i * 0.012, type: 'triangle',
        pan: -0.3 + i * 0.2, attack: 0.12, vib: 3, vibRate: 9, bus: master,
      });
    });
  }

  /**
   * A footstep on the forest floor.
   * `green` 0..1 blends dry needles/twigs (0) with soft grass and ferns (1).
   * `heavy` 0..1 scales the weight (walking vs. running). `pan` -1..1.
   */
  function footstep(green = 0.5, heavy = 0.5, pan = 0) {
    if (!ctx || !built || !enabled) return;
    const t = ctx.currentTime;
    const v = 0.55 + 0.45 * Math.random();
    const dry = clamp01(1 - green);

    // Heel: a soft low thud through the soil.
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const f0 = rand(92, 118);
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.44, t + 0.1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.15 * (0.6 + heavy * 0.6) * v, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    osc.connect(g);
    place(g, master, pan * 0.5);
    osc.start(t);
    osc.stop(t + 0.19);

    // Ball of the foot: a dull low-mid scuff.
    burst(t + 0.012, 0.12, 0.1 * (0.7 + 0.5 * heavy) * v, 'lowpass', rand(420, 680), 0.8, rand(0.75, 1.2), pan * 0.5, 0.01);

    // Dry layer: needles and twigs crackling under the sole.
    if (dry > 0.05) {
      const grains = 2 + Math.floor(Math.random() * 3);
      for (let i = 0; i < grains; i++) {
        const at = t + rand(0.004, 0.09);
        burst(at, rand(0.025, 0.055), 0.075 * dry * v * rand(0.6, 1), 'bandpass', rand(2400, 5200), rand(1.2, 2.4), rand(1.0, 1.8), pan * 0.6, 0.003);
      }
      if (Math.random() < 0.3 * dry) {
        // The odd twig snap.
        burst(t + rand(0.01, 0.04), 0.03, 0.09 * dry * v, 'bandpass', rand(1300, 1900), 4.5, 1.1, pan * 0.6, 0.002);
      }
    }

    // Green layer: grass blades and fronds swishing aside.
    if (green > 0.05) {
      burst(t + 0.008, rand(0.16, 0.24), 0.09 * green * v * (0.8 + 0.4 * heavy), 'bandpass', rand(2100, 3300), 0.55, rand(1.1, 1.6), -pan * 0.3, 0.05);
      burst(t + 0.04, rand(0.14, 0.2), 0.045 * green * v, 'highpass', 5200, 0.5, rand(1.5, 2.0), pan * 0.3, 0.06);
    }
  }

  /** Foliage swishing aside when walking through ferns or tall grass. */
  function rustle(strength = 0.6, pan = 0) {
    if (!ctx || !built || !enabled) return;
    const t = ctx.currentTime;
    const v = 0.7 + 0.3 * Math.random();
    // A rustle is a flurry of tiny overlapping swishes.
    const n = 3 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const at = t + i * rand(0.035, 0.075);
      const s = strength * v * (1 - i * 0.18);
      burst(at, rand(0.16, 0.3), 0.085 * s, 'bandpass', rand(2500, 4400), rand(0.5, 0.8), rand(1.2, 1.9), pan + rand(-0.25, 0.25), rand(0.02, 0.05));
      if (i % 2 === 0) burst(at + 0.02, rand(0.12, 0.2), 0.04 * s, 'highpass', 5600, 0.5, rand(1.6, 2.1), pan, 0.04);
    }
  }

  /** Called every frame; smoothly follows wind + night state. */
  function update(wind, night) {
    state.wind = wind;
    state.night = night;
    applyState(false);
  }

  return {
    start,
    toggle,
    pause,
    gust,
    pluck,
    footstep,
    rustle,
    update,
    get enabled() {
      return enabled;
    },
    get started() {
      return started;
    },
    get context() {
      return ctx;
    },
    dispose() {
      if (birdInterval) window.clearInterval(birdInterval);
      birdInterval = 0;
      if (ctx) ctx.close();
      ctx = null;
      built = false;
    },
  };
}
