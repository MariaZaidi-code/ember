// Optional text-to-speech presentation layer for EMBER.
// Voice never drives the simulation: it only reads messages the simulation
// already produced. Without speechSynthesis support everything degrades to
// silent subtitles.

const PROFILES = {
  coordinator: { pitch: 0.8, rate: 0.95, match: /(daniel|david|alex|male|google uk english male)/i },
  firefighter: { pitch: 0.65, rate: 1.05, match: /(daniel|david|alex|male|fred)/i },
  rescue: { pitch: 0.95, rate: 1.0, match: /(samantha|karen|female|zira)/i },
  medical: { pitch: 1.05, rate: 1.0, match: /(samantha|karen|female|zira)/i },
  logistics: { pitch: 0.88, rate: 1.0, match: /(daniel|male|david)/i },
  citizen: { pitch: 1.28, rate: 1.08, match: /(female|samantha|karen|zira|google us english)/i },
};

export function voiceProfileFor(sim, from) {
  if (from === 'C-1') return 'coordinator';
  if (/^C-\d+/.test(String(from))) return 'citizen';
  if (from === 'ENV' || from === 'citizens' || from === 'TRUCK-1') return 'coordinator';
  const a = sim?.agentById?.(from);
  if (!a) return 'coordinator';
  if (a.role === 'coordinator') return 'coordinator';
  if (a.role === 'firefighter') return 'firefighter';
  if (a.role === 'rescue') return 'rescue';
  if (a.role === 'medical') return 'medical';
  return 'logistics';
}

export class VoiceController {
  constructor() {
    this.synth = typeof globalThis !== 'undefined' && globalThis.speechSynthesis ? globalThis.speechSynthesis : null;
    this.enabled = false;
    this.volume = 0.8;
    this.voices = [];
    this.lastSpokenAt = 0;
    this.recent = [];
    this.active = null;
    if (this.synth) {
      this.loadVoices();
      if (typeof this.synth.addEventListener === 'function') this.synth.addEventListener('voiceschanged', () => this.loadVoices());
    }
  }

  get supported() { return Boolean(this.synth && typeof globalThis.SpeechSynthesisUtterance === 'function'); }

  loadVoices() {
    try { this.voices = this.synth.getVoices?.() || []; } catch { this.voices = []; }
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag && this.supported);
    if (!this.enabled) this.stop();
    return this.enabled;
  }

  setVolume(v) {
    const n = Number(v);
    if (Number.isFinite(n)) this.volume = Math.max(0, Math.min(1, n));
  }

  stop() {
    try { this.synth?.cancel(); } catch { /* ignore */ }
    this.active = null;
  }

  pickVoice(profileKey) {
    if (!this.voices.length) this.loadVoices();
    const profile = PROFILES[profileKey] || PROFILES.coordinator;
    const en = this.voices.filter((v) => /^en/i.test(v.lang || ''));
    const pool = en.length ? en : this.voices;
    const matched = pool.find((v) => profile.match.test(v.name || ''));
    if (matched) return matched;
    const idx = Object.keys(PROFILES).indexOf(profileKey);
    return pool[(idx >= 0 ? idx : 0) % Math.max(1, pool.length)] || null;
  }

  // Speak one real simulation message. Returns true when speech was queued.
  speak(sim, { from, text, kind = 'message', priority = 'normal', force = false }) {
    if (!this.enabled || !this.supported || !text) return false;
    const now = Date.now();
    // Avoid flooding: at most one line per 1.1 s and three lines per 8 s.
    this.recent = this.recent.filter((t) => now - t < 8000);
    const urgent = kind === 'alert' || kind === 'warning' || priority === 'critical';
    if (!force) {
      if (now - this.lastSpokenAt < (urgent ? 700 : 1400)) return false;
      if (this.recent.length >= (urgent ? 5 : 3)) return false;
    }
    const profileKey = voiceProfileFor(sim, from);
    const profile = PROFILES[profileKey] || PROFILES.coordinator;
    try {
      const u = new globalThis.SpeechSynthesisUtterance(String(text).slice(0, 180));
      const voice = this.pickVoice(profileKey);
      if (voice) u.voice = voice;
      u.lang = voice?.lang || 'en-US';
      u.pitch = profile.pitch;
      u.rate = profile.rate;
      u.volume = this.volume;
      u.onend = () => { if (this.active === u) this.active = null; };
      u.onerror = () => { if (this.active === u) this.active = null; };
      if (this.recent.length > 1 && !urgent) this.synth.cancel();
      this.synth.speak(u);
      this.active = u;
      this.lastSpokenAt = now;
      this.recent.push(now);
      return true;
    } catch {
      return false;
    }
  }
}
