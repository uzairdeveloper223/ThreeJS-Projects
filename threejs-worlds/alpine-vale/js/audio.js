// Procedural alpine soundscape built entirely from Web Audio nodes.
// Nothing is downloaded: the waterfall roar, stream babble, wind, birds, owl,
// gusts, ice cracks and stone splashes are all synthesised in the browser.
// The AudioContext is only created inside a user gesture (start()/toggle()).

const MASTER_VOLUME = 0.62;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const rand = (a, b) => a + Math.random() * (b - a);

/** Stereo white or pink noise buffer with independent L/R channels. */
function makeNoiseBuffer(ctx, seconds, pink) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      if (pink) {
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.969 * b2 + white * 0.153852;
        b3 = 0.8665 * b3 + white * 0.3104856;
        b4 = 0.55 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.095;
        b6 = white * 0.115926;
      } else {
        d[i] = white * 0.5;
      }
    }
  }
  return buf;
}

/**
 * A mountain-valley impulse: a long, darkening tail (sound bouncing off the
 * far cirque) with a few discrete early slapbacks from the cliff walls.
 */
function makeValleyImpulse(ctx, seconds, decay) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, decay) * (1 - Math.exp(-t * 28));
      const white = Math.random() * 2 - 1;
      // Progressively darker tail: air and snow absorb the high frequencies.
      const k = 0.05 + 0.16 * (1 - t);
      lp += (white - lp) * k;
      d[i] = lp * env;
    }
    // Early slapbacks off the cliff face opposite the falls.
    const slaps = [
      [0.085 + ch * 0.011, 0.5],
      [0.19 + ch * 0.017, 0.34],
      [0.31 + ch * 0.009, 0.22],
    ];
    for (const [at, amp] of slaps) {
      const s = Math.floor(ctx.sampleRate * at);
      for (let j = 0; j < 260 && s + j < len; j++) {
        d[s + j] += (Math.random() * 2 - 1) * Math.exp(-j / 55) * amp * 0.35;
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
  const state = { wind: 0.4, night: 0, falls: 0.6, stream: 0.3 };
  let ctx = null;
  let started = false;
  let enabled = true;
  let built = false;
  let lastApply = -1;

  let master = null;
  let reverbSend = null;
  let windBus = null;
  let fallsBus = null;
  let streamBus = null;
  let birdBus = null;
  let owlBus = null;
  let gustGain = null;
  let gustFilter = null;
  let gustPan = null;
  let timer = null;
  let whiteBuf = null;
  let pinkBuf = null;

  // -------------------------------------------------------------------------
  // Graph
  // -------------------------------------------------------------------------

  function panned(node, pan) {
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      node.connect(p);
      return p;
    }
    return node;
  }

  /** Looping filtered noise voice. Returns { src, filter, gain, out }. */
  function noiseVoice(buffer, rate, offset, type, freq, q, gain, pan, dest, filterLfo = null, gainLfo = null) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.playbackRate.value = rate;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = gain;
    chain(src, f, g);
    const out = pan ? panned(g, pan) : g;
    out.connect(dest);
    src.start(0, offset % buffer.duration);
    if (filterLfo) {
      const [hz, depth] = filterLfo;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = hz;
      const d = ctx.createGain();
      d.gain.value = depth;
      lfo.connect(d);
      d.connect(f.frequency);
      lfo.start();
    }
    if (gainLfo) {
      const [hz, depth] = gainLfo;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = hz;
      const d = ctx.createGain();
      d.gain.value = depth;
      lfo.connect(d);
      d.connect(g.gain);
      lfo.start();
    }
    return { src, filter: f, gain: g, out };
  }

  function build() {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    pinkBuf = makeNoiseBuffer(ctx, 3.4, true);
    whiteBuf = makeNoiseBuffer(ctx, 2.2, false);

    master = ctx.createGain();
    master.gain.value = 0;
    const masterLp = ctx.createBiquadFilter();
    masterLp.type = 'lowpass';
    masterLp.frequency.value = 13000;
    masterLp.Q.value = 0.4;
    chain(master, masterLp, ctx.destination);

    // --- shared valley reverb ------------------------------------------------
    reverbSend = ctx.createGain();
    reverbSend.gain.value = 0.36;
    const convolver = ctx.createConvolver();
    convolver.normalize = true;
    convolver.buffer = makeValleyImpulse(ctx, 4.2, 2.3);
    const wet = ctx.createGain();
    wet.gain.value = 0.55;
    chain(reverbSend, convolver, wet, master);

    // --- waterfall roar ------------------------------------------------------
    fallsBus = ctx.createGain();
    fallsBus.gain.value = 0;
    fallsBus.connect(master);
    const fallsSend = ctx.createGain();
    fallsSend.gain.value = 0.38;
    fallsBus.connect(fallsSend);
    fallsSend.connect(reverbSend);

    // Deep body of the falling mass.
    noiseVoice(pinkBuf, 0.82, 0.3, 'lowpass', 190, 0.5, 0.85, -0.25, fallsBus, null, [0.09, 0.16]);
    noiseVoice(pinkBuf, 0.9, 1.9, 'lowpass', 230, 0.5, 0.85, 0.25, fallsBus, null, [0.07, 0.14]);
    // Mid water mass.
    noiseVoice(pinkBuf, 1.05, 0.7, 'bandpass', 470, 0.55, 0.72, -0.35, fallsBus, [0.11, 130], [0.13, 0.12]);
    noiseVoice(pinkBuf, 1.12, 2.4, 'bandpass', 560, 0.55, 0.72, 0.35, fallsBus, [0.09, 110], [0.1, 0.11]);
    // Sizzling hiss where the sheet breaks up.
    noiseVoice(whiteBuf, 0.97, 0.4, 'highpass', 2300, 0.5, 0.16, -0.5, fallsBus, null, [0.19, 0.05]);
    noiseVoice(whiteBuf, 1.06, 1.3, 'highpass', 2700, 0.5, 0.16, 0.5, fallsBus, null, [0.23, 0.05]);
    noiseVoice(pinkBuf, 1.3, 1.1, 'bandpass', 1350, 0.45, 0.34, 0, fallsBus, [0.16, 220]);

    // --- stream babble -------------------------------------------------------
    streamBus = ctx.createGain();
    streamBus.gain.value = 0;
    streamBus.connect(master);
    const streamSend = ctx.createGain();
    streamSend.gain.value = 0.3;
    streamBus.connect(streamSend);
    streamSend.connect(reverbSend);
    // Continuous rush over stones.
    noiseVoice(whiteBuf, 0.9, 0.2, 'bandpass', 1050, 0.7, 0.2, -0.4, streamBus, [0.17, 200], [0.21, 0.07]);
    noiseVoice(whiteBuf, 1.05, 1.4, 'bandpass', 1400, 0.7, 0.2, 0.4, streamBus, [0.13, 240], [0.16, 0.06]);
    noiseVoice(pinkBuf, 1.1, 2.6, 'highpass', 2900, 0.5, 0.07, 0, streamBus);

    // --- wind beds -----------------------------------------------------------
    windBus = ctx.createGain();
    windBus.gain.value = 0.2;
    windBus.connect(master);
    const windSend = ctx.createGain();
    windSend.gain.value = 0.22;
    windBus.connect(windSend);
    windSend.connect(reverbSend);
    noiseVoice(pinkBuf, 0.85, 0.1, 'lowpass', 240, 0.5, 0.85, -0.4, windBus, null, [0.06, 0.26]);
    noiseVoice(pinkBuf, 0.93, 1.5, 'lowpass', 270, 0.5, 0.85, 0.4, windBus, null, [0.07, 0.24]);
    noiseVoice(pinkBuf, 1.15, 0.6, 'bandpass', 560, 0.65, 0.42, -0.65, windBus, [0.07, 170], [0.11, 0.18]);
    noiseVoice(pinkBuf, 1.22, 2.1, 'bandpass', 660, 0.65, 0.42, 0.65, windBus, [0.06, 190], [0.09, 0.17]);

    // --- gust whoosh ---------------------------------------------------------
    const gustSrc = ctx.createBufferSource();
    gustSrc.buffer = pinkBuf;
    gustSrc.loop = true;
    gustSrc.playbackRate.value = 1.3;
    gustFilter = ctx.createBiquadFilter();
    gustFilter.type = 'bandpass';
    gustFilter.frequency.value = 280;
    gustFilter.Q.value = 0.7;
    gustGain = ctx.createGain();
    gustGain.gain.value = 0;
    chain(gustSrc, gustFilter, gustGain);
    gustPan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    let gustOut = gustGain;
    if (gustPan) {
      gustGain.connect(gustPan);
      gustOut = gustPan;
    }
    gustOut.connect(master);
    gustOut.connect(reverbSend);
    gustSrc.start();

    // --- birds ---------------------------------------------------------------
    birdBus = ctx.createGain();
    birdBus.gain.value = 1;
    birdBus.connect(master);
    const birdSend = ctx.createGain();
    birdSend.gain.value = 0.7;
    birdBus.connect(birdSend);
    birdSend.connect(reverbSend);

    owlBus = ctx.createGain();
    owlBus.gain.value = 0;
    owlBus.connect(master);
    const owlSend = ctx.createGain();
    owlSend.gain.value = 0.9;
    owlBus.connect(owlSend);
    owlSend.connect(reverbSend);

    timer = window.setInterval(tick, 110);
    built = true;
    applyState(true);
  }

  // -------------------------------------------------------------------------
  // State-driven mix
  // -------------------------------------------------------------------------

  function applyState(force = false) {
    if (!ctx || !built) return;
    const t = ctx.currentTime;
    if (!force && t - lastApply < 0.12) return;
    lastApply = t;
    const w = state.wind;
    windBus.gain.setTargetAtTime(0.05 + w * 0.72 + w * w * 0.16, t, 0.45);
    fallsBus.gain.setTargetAtTime(0.05 + state.falls * 0.95, t, 0.6);
    streamBus.gain.setTargetAtTime(0.02 + state.stream * 0.8, t, 0.5);
    birdBus.gain.setTargetAtTime(clamp01(1 - state.night * 1.7), t, 0.7);
    owlBus.gain.setTargetAtTime(clamp01((state.night - 0.55) / 0.35), t, 0.9);
  }

  // -------------------------------------------------------------------------
  // Voices
  // -------------------------------------------------------------------------

  /** One synthesised note with pitch glide and an attack/decay envelope. */
  function note(when, o) {
    const { f0, f1 = f0, f2 = null, dur, vol, type = 'sine', pan = 0, vib = 0, vibRate = 26, attack = 0.2, bus = birdBus, glide = 1 } = o;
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
    const out = pan ? panned(g, pan) : g;
    out.connect(bus);
    osc.start(when);
    osc.stop(when + dur + 0.04);
  }

  /** Filtered noise burst. */
  function burst(when, dur, vol, type, freq, q, rate = 1, pan = 0, attack = 0.01, bus = master, freqEnd = null) {
    if (!ctx || !built) return;
    const src = ctx.createBufferSource();
    src.buffer = whiteBuf;
    src.playbackRate.value = rate;
    if (freqEnd) src.playbackRate.exponentialRampToValueAtTime(Math.max(0.1, rate * (freqEnd / freq)), when + dur);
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
    const out = pan ? panned(g, pan) : g;
    out.connect(bus);
    src.start(when, Math.random() * Math.max(0.01, whiteBuf.duration - 2.0), dur + 0.08);
  }

  /** A single water "bloop": sine chirp that rises in pitch then cuts. */
  function bubble(when, f0, f1, dur, vol, pan, bus = streamBus) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, when);
    osc.frequency.exponentialRampToValueAtTime(f1, when + dur * 0.7);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(vol, when + dur * 0.25);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    chain(osc, g);
    const out = panned(g, pan);
    out.connect(bus);
    osc.start(when);
    osc.stop(when + dur + 0.03);
  }

  // Alpine birds: (1) clear two-note whistler, (2) fast finch twitter,
  // (3) ringing chough "chee-ow", (4) distant raptor-ish whistle.
  const SPECIES = [
    (t, pan) => {
      const base = rand(3150, 3600);
      note(t, { f0: base, f1: base * 0.92, dur: 0.22, vol: 0.075, pan, attack: 0.24 });
      note(t + rand(0.3, 0.4), { f0: base * 0.84, f1: base * 0.78, dur: 0.28, vol: 0.065, pan, attack: 0.22 });
    },
    (t, pan) => {
      const n = 5 + Math.floor(Math.random() * 6);
      const step = rand(0.07, 0.1);
      const f = rand(4000, 4900);
      for (let i = 0; i < n; i++) {
        const p = i / n;
        note(t + i * step, { f0: f * (1.05 - 0.08 * p), f1: f * (0.72 - 0.08 * p), dur: step * 0.8, vol: 0.045 * (1 - 0.4 * p), pan, attack: 0.15, glide: 0.75 });
      }
    },
    (t, pan) => {
      // "Chee-ow": a bright rising squeal falling into a lower note.
      const f = rand(2400, 2800);
      note(t, { f0: f, f1: f * 1.22, dur: 0.16, vol: 0.055, pan, attack: 0.2, type: 'triangle' });
      note(t + 0.19, { f0: f * 1.02, f1: f * 0.7, dur: 0.3, vol: 0.05, pan, attack: 0.2, type: 'triangle', vib: 16, vibRate: 34 });
    },
    (t, pan) => {
      const f = rand(1900, 2150);
      for (let i = 0; i < 3; i++) note(t + i * rand(0.16, 0.24), { f0: f * 1.06, f1: f * 0.86, dur: 0.14, vol: 0.04, pan, attack: 0.3, vib: 8, vibRate: 20 });
    },
  ];

  // -------------------------------------------------------------------------
  // Scheduler (birds, bubbles, owl, ice)
  // -------------------------------------------------------------------------

  let lastStep = 0;
  function tick() {
    if (!ctx || !started || !enabled) return;
    const now = ctx.currentTime;
    if (now - lastStep < 0.05) return;
    lastStep = now;
    const night = state.night;

    // Stream bubbles: a constant trickle of tiny pitch-rising chirps.
    if (state.stream > 0.04 && Math.random() < 0.25 + state.stream * 0.45) {
      const t = now + Math.random() * 0.1;
      const pan = rand(-0.7, 0.7);
      const g = state.stream * 0.9;
      bubble(t, rand(340, 620), rand(720, 1250), rand(0.035, 0.075), 0.028 * g, pan);
      if (Math.random() < 0.4) bubble(t + rand(0.03, 0.07), rand(500, 800), rand(900, 1500), rand(0.03, 0.06), 0.02 * g, pan + rand(-0.2, 0.2));
    }
    // Plunge-pool gurgle: low bubbles under the roar, only when the falls are near.
    if (state.falls > 0.25 && Math.random() < 0.1 + state.falls * 0.12) {
      const t = now + Math.random() * 0.12;
      bubble(t, rand(140, 220), rand(260, 400), rand(0.06, 0.11), 0.03 * state.falls, rand(-0.25, 0.25), master);
    }

    // Day birds.
    if (night < 0.62 && Math.random() < 0.5 * (1 - night * 1.3)) {
      const t = now + 0.08 + Math.random() * 0.3;
      const pan = rand(-0.85, 0.85);
      const v = Math.floor(Math.random() * SPECIES.length);
      SPECIES[v](t, pan);
      if (Math.random() < 0.35) SPECIES[Math.floor(Math.random() * 2)](t + rand(0.7, 1.6), -pan * rand(0.5, 1));
    }

    // Night: occasional owl hoot.
    if (night > 0.6 && Math.random() < 0.16) {
      const t = now + 0.06;
      const pan = rand(-0.8, 0.8);
      const f = rand(320, 372);
      note(t, { f0: f * 1.05, f1: f, dur: 0.34, vol: 0.09, pan, attack: 0.3, vib: 3, vibRate: 5.5, bus: owlBus });
      const gap = rand(0.28, 0.42);
      note(t + 0.36 + gap, { f0: f * 1.02, f1: f * 0.95, dur: 0.22, vol: 0.07, pan, attack: 0.28, vib: 3, vibRate: 6, bus: owlBus });
      note(t + 0.36 + gap + 0.3, { f0: f * 0.98, f1: f * 0.9, dur: 0.36, vol: 0.08, pan, attack: 0.3, vib: 3, vibRate: 5, bus: owlBus });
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

  /** Rising whoosh that sweeps across the stereo field with a gust. */
  function gust(strength = 1, pan = 0) {
    if (!ctx || !built || !enabled) return;
    const t = ctx.currentTime;
    gustGain.gain.cancelScheduledValues(t);
    gustGain.gain.setValueAtTime(Math.max(0.0001, gustGain.gain.value), t);
    gustGain.gain.linearRampToValueAtTime(0.5 * strength, t + 0.6);
    gustGain.gain.linearRampToValueAtTime(0.0001, t + 3.2);
    gustFilter.frequency.cancelScheduledValues(t);
    gustFilter.frequency.setValueAtTime(220, t);
    gustFilter.frequency.exponentialRampToValueAtTime(1300, t + 0.6);
    gustFilter.frequency.exponentialRampToValueAtTime(1500, t + 1.0);
    gustFilter.frequency.exponentialRampToValueAtTime(300, t + 3.2);
    if (gustPan) {
      gustPan.pan.cancelScheduledValues(t);
      gustPan.pan.setValueAtTime(-0.6 * (pan >= 0 ? 1 : -1), t);
      gustPan.pan.linearRampToValueAtTime(0.6 * (pan >= 0 ? 1 : -1), t + 2.3);
    }
  }

  /**
   * Stone hitting the tarn: a low plunge thump, a noisy slap that darkens as
   * the cavity collapses, then a run of bubbles and a hissing ring of droplets.
   */
  function splash(strength = 1, pan = 0) {
    if (!ctx || !built || !enabled) return;
    const s = Math.max(0.25, Math.min(1.6, strength));
    const t = ctx.currentTime + 0.01;

    // 1. Plunge thump (cavity volume collapsing).
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(rand(150, 190), t);
    osc.frequency.exponentialRampToValueAtTime(rand(44, 58), t + 0.16);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t);
    og.gain.exponentialRampToValueAtTime(0.42 * s, t + 0.012);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    chain(osc, og);
    panned(og, pan * 0.6).connect(master);
    osc.start(t);
    osc.stop(t + 0.34);

    // 2. Splash body: bright noise slap that closes down quickly.
    burst(t, 0.34, 0.3 * s, 'bandpass', rand(1700, 2400), 0.6, rand(0.9, 1.2), pan * 0.6, 0.006);
    burst(t + 0.02, 0.55, 0.2 * s, 'lowpass', 900, 0.5, 0.8, pan * 0.5, 0.03);

    // 3. Droplets pattering back: a scatter of short bright tics.
    const n = 5 + Math.floor(Math.random() * 5);
    for (let i = 0; i < n; i++) {
      const at = t + rand(0.16, 0.9);
      burst(at, rand(0.02, 0.05), 0.05 * s * rand(0.5, 1), 'bandpass', rand(2600, 5200), rand(1.5, 3), rand(1, 1.7), pan * 0.6 + rand(-0.3, 0.3), 0.003);
    }

    // 4. A few sinking bubbles.
    const nb = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < nb; i++) {
      bubble(t + rand(0.06, 0.34), rand(300, 520), rand(640, 1050), rand(0.04, 0.08), 0.035 * s, pan * 0.5 + rand(-0.25, 0.25), master);
    }
  }

  /** A sharp ice crack followed by a resonant ping and a little slushy settle. */
  function crack(pan = 0) {
    if (!ctx || !built || !enabled) return;
    const t = ctx.currentTime + 0.01;
    burst(t, 0.045, 0.2, 'highpass', 2400, 0.6, 1.7, pan, 0.002);
    burst(t + 0.012, 0.016, 0.16, 'bandpass', rand(3800, 5200), 4.5, 1.3, pan, 0.001);
    burst(t + 0.055, 0.03, 0.08, 'bandpass', rand(2200, 3200), 3.0, 1.1, pan * 0.8, 0.002);
    // Resonant ping of the ice sheet under the crack.
    note(t, { f0: rand(820, 1050), f1: rand(700, 820), dur: 0.42, vol: 0.05, type: 'sine', pan, attack: 0.02, vib: 6, vibRate: 11, bus: master });
    // Slushy settle.
    burst(t + 0.06, 0.5, 0.05, 'lowpass', 700, 0.6, 0.9, pan, 0.08);
  }

  /** Called every frame; smoothly follows wind, night, waterfall and stream proximity. */
  function update(wind, night, falls = state.falls, stream = state.stream) {
    state.wind = wind;
    state.night = night;
    state.falls = falls;
    state.stream = stream;
    applyState(false);
  }

  return {
    start,
    toggle,
    pause,
    gust,
    splash,
    crack,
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
      if (timer) window.clearInterval(timer);
      timer = null;
      if (ctx) ctx.close();
      ctx = null;
      built = false;
    },
  };
}
