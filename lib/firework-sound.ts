// Sounds for the new-year celebration. The fireworks are real recordings (public domain, see
// public/sounds/newyear/CREDITS.txt); only the bell chime and sparkle are made in the browser.
// Browsers keep sound off until the visitor has clicked or pressed a key on the page, so
// `running` is false until then and every call below is silently skipped.
const BASE = "/sounds/newyear/";
const FILES = { boom: ["boom-1", "boom-2", "boom-3", "boom-4"], crack: ["crack-1", "crack-2", "crack-3"], crackle: ["crackle"] } as const;
type Group = keyof typeof FILES;

export class FireworkSound {
  private ctx: AudioContext;
  private master: GainNode;
  private samples: Record<Group, AudioBuffer[]> = { boom: [], crack: [], crackle: [] };
  muted = false;

  constructor() {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(this.ctx.destination);
  }

  get running() { return this.ctx.state === "running"; }
  onStateChange(fn: () => void) { this.ctx.onstatechange = fn; }
  // Turn sound on. Called from a tap or key press. iPhones also want a sound started inside the
  // tap itself, so a one-sample silent clip is played along with the resume.
  resume() {
    try {
      const src = this.ctx.createBufferSource();
      src.buffer = this.ctx.createBuffer(1, 1, 22050);
      src.connect(this.ctx.destination);
      src.start(0);
    } catch { /* not supported: resume alone is enough elsewhere */ }
    return this.ctx.resume().catch(() => {});
  }
  close() { this.ctx.onstatechange = null; return this.ctx.close().catch(() => {}); }
  setMuted(m: boolean) { this.muted = m; this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.03); }

  // fetch and decode the recordings (about 230 KB in all); sounds that come before they are ready are skipped
  async load() {
    await Promise.all((Object.keys(FILES) as Group[]).map(async (group) => {
      const bufs = await Promise.all(FILES[group].map(async (name) => {
        try {
          const res = await fetch(`${BASE}${name}.m4a`);
          if (!res.ok) return null;
          return await this.ctx.decodeAudioData(await res.arrayBuffer());
        } catch { return null; }
      }));
      this.samples[group] = bufs.filter((b): b is AudioBuffer => !!b);
    }));
  }

  private ok() { return this.running && !this.muted; }

  // play one recording of a kind, a little different each time. pan: -1 (left) .. 1 (right)
  private play(group: Group, volume: number, pan: number) {
    if (!this.ok()) return;
    const list = this.samples[group];
    if (!list.length) return;
    const src = this.ctx.createBufferSource();
    src.buffer = list[Math.floor(Math.random() * list.length)];
    src.playbackRate.value = 0.93 + Math.random() * 0.14;
    const g = this.ctx.createGain(); g.gain.value = volume;
    let node: AudioNode = g;
    src.connect(g);
    if (typeof this.ctx.createStereoPanner === "function") {
      const p = this.ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p); node = p;
    }
    node.connect(this.master);
    src.start();
  }

  boom(volume = 0.7, pan = 0) { this.play("boom", volume, pan); }
  crack(volume = 0.5, pan = 0) { this.play("crack", volume, pan); }
  crackle(volume = 0.5, pan = 0) { this.play("crackle", volume, pan); }

  // a glittering run of high blips, as the shine sweeps past
  sparkle(count = 7) {
    if (!this.ok()) return;
    const t0 = this.ctx.currentTime;
    for (let i = 0; i < count; i++) {
      const t = t0 + i * 0.055 + Math.random() * 0.02;
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = "sine"; o.frequency.value = 2400 + Math.random() * 3600;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.05, t + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      o.connect(g).connect(this.master);
      o.start(t); o.stop(t + 0.25);
    }
  }

  // a bright bell arpeggio for the "2027" moment
  chime() {
    if (!this.ok()) return;
    const t0 = this.ctx.currentTime;
    [880, 1108.73, 1318.51, 1760, 2217.46].forEach((f, i) => {
      const t = t0 + i * 0.12;
      for (const [mult, vol] of [[1, 0.09], [2.01, 0.03]] as const) {
        const o = this.ctx.createOscillator(), g = this.ctx.createGain();
        o.type = "sine"; o.frequency.value = f * mult;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 1.8);
        o.connect(g).connect(this.master);
        o.start(t); o.stop(t + 1.9);
      }
    });
  }
}
