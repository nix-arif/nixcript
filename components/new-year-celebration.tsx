"use client";

import { useEffect, useRef, useState } from "react";
import { Volume2Icon, VolumeXIcon, XIcon } from "lucide-react";
import { FireworkSound } from "@/lib/firework-sound";

// New-year fireworks over the page, with real firework recordings. A rocket bursts and the sparks
// gather into the nixcrip logo; a second one gathers into "HAPPY NEW YEAR 2027". The page stays usable.
// Plays once a day per browser (the first visit of each day), only inside the dates below (the visitor's own date).
// To preview it any time, add ?newyear=1 to any address.
const FROM = new Date(2026, 11, 30).getTime();
const UNTIL = new Date(2027, 0, 4).getTime();
const SEEN_KEY = "newyear-2027-last-played"; // holds the date (YYYY-MM-DD) it last played on
const SHOW_MS = 18000;
const LOGO_LAUNCH = 1800; // ms: the rocket that builds the logo leaves
const LOGO_RELEASE = 10200; // ms: the logo lets go and falls
const YEAR_LAUNCH = 9800; // ms: the rocket that builds "2027" leaves
const YEAR_RELEASE = 15600;
const ROCKET_G = 0.22;

const COLORS_DARK = [
  "#10b981",
  "#34d399",
  "#6ee7b7",
  "#fbbf24",
  "#f9fafb",
  "#38bdf8",
  "#f472b6",
  "#fb923c",
];
const COLORS_LIGHT = [
  "#059669",
  "#10b981",
  "#f59e0b",
  "#0ea5e9",
  "#ec4899",
  "#f97316",
  "#7c3aed",
  "#0d9488",
];

type Kind = "peony" | "ring" | "willow";
type Shape = "logo" | "year";
type Spark = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
  size: number;
  g: number;
  drag: number;
};
type Rocket = {
  x: number;
  y: number;
  vy: number;
  targetY: number;
  color: string;
  kind: Kind;
  big: boolean;
  shape?: Shape;
};
type Dot = {
  x: number;
  y: number;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  color: string;
  start: number;
  release: number;
  vy: number;
  life: number;
  phase: number;
  settled: boolean;
};
type Target = { x: number; y: number; color: string };

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);

// The nixcrip logo (same drawing as branding/authlogo.svg) as an image, to read the sparks' positions from
function logoSvgUrl(width: number, height: number) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 280 80">
<defs><mask id="m" maskUnits="userSpaceOnUse" x="40" y="0" width="70" height="70"><rect x="40" y="0" width="70" height="70" fill="#fff"/><circle cx="70" cy="36" r="7" fill="#000"/></mask></defs>
<style>.t{font-family:'Inter','Plus Jakarta Sans','Segoe UI',sans-serif;font-weight:800;font-size:52px;fill:#000;letter-spacing:-1.5px}</style>
<g transform="translate(10,10)"><text x="0" y="50" class="t">n</text><text x="32" y="50" class="t">ı</text><rect x="34" y="8" width="8" height="8" rx="1" fill="#10b981"/>
<g mask="url(#m)"><line x1="56" y1="22" x2="84" y2="50" stroke="#000" stroke-width="8" stroke-linecap="round"/><line x1="84" y1="22" x2="56" y2="50" stroke="#000" stroke-width="8" stroke-linecap="round"/></g>
<text x="94" y="50" class="t">crip</text></g></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function sample(
  draw: (c: CanvasRenderingContext2D) => void,
  w: number,
  h: number,
  step: number,
  colorOf: (r: number, g: number, b: number, x: number, y: number) => string,
): Target[] {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const c = cv.getContext("2d", { willReadFrequently: true });
  if (!c) return [];
  draw(c);
  const data = c.getImageData(0, 0, w, h).data;
  const out: Target[] = [];
  for (let y = 0; y < h; y += step)
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4;
      if (data[i + 3] > 128)
        out.push({
          x,
          y,
          color: colorOf(data[i], data[i + 1], data[i + 2], x, y),
        });
    }
  const cap = 1700;
  return out.length > cap
    ? out.filter((_, i) => i % Math.ceil(out.length / cap) === 0)
    : out;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function buildTargets(
  w: number,
  h: number,
  dark: boolean,
): Promise<Record<Shape, Target[]>> {
  const ink = dark ? "#f8fafc" : "#09090b";
  // the logo, centred a little above the middle of the screen
  const lw = Math.min(w * 0.72, 780),
    lh = (lw * 80) / 280;
  const ox = Math.round((w - lw) / 2),
    oy = Math.round(h * 0.4 - lh / 2);
  const img = await loadImage(logoSvgUrl(Math.round(lw), Math.round(lh)));
  const logo = img
    ? sample(
        (c) => c.drawImage(img, ox, oy, lw, lh),
        w,
        h,
        Math.max(4, Math.round(lw / 105)),
        (r, g, b) => (g > r + 40 && g > b + 20 ? "#10b981" : ink),
      )
    : [];

  // "HAPPY NEW YEAR" over "2027", shaded from green to gold
  const size = Math.min((w * 0.8) / 2.5, h * 0.28);
  const g0 = dark ? [52, 211, 153] : [5, 150, 105],
    g1 = dark ? [251, 191, 36] : [245, 158, 11];
  const x0 = (w - size * 2.5) / 2;
  const shade = (_r: number, _g: number, _b: number, x: number) => {
    const k = Math.max(0, Math.min(1, (x - x0) / (size * 2.5)));
    return `rgb(${g0.map((v, i) => Math.round(v + (g1[i] - v) * k)).join(",")})`;
  };
  const year = [
    ...sample(
      (c) => {
        c.fillStyle = "#fff";
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.font = `900 ${size}px system-ui, -apple-system, "Segoe UI", Arial, sans-serif`;
        c.fillText("2027", w / 2, h * 0.5);
      },
      w,
      h,
      Math.max(5, Math.round(size / 20)),
      shade,
    ),
    ...sample(
      (c) => {
        c.fillStyle = "#fff";
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.font = `800 ${size * 0.2}px system-ui, -apple-system, "Segoe UI", Arial, sans-serif`;
        (
          c as CanvasRenderingContext2D & { letterSpacing?: string }
        ).letterSpacing = `${size * 0.05}px`;
        c.fillText("HAPPY NEW YEAR", w / 2, h * 0.5 - size * 0.72);
      },
      w,
      h,
      Math.max(3, Math.round(size / 36)),
      shade,
    ),
  ];
  return { logo, year };
}

function useFireworks(
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
  audioRef: React.RefObject<FireworkSound | null>,
  active: boolean,
) {
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!active || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dark = document.documentElement.classList.contains("dark");
    const COLORS = dark ? COLORS_DARK : COLORS_LIGHT;
    const blend: GlobalCompositeOperation = dark ? "lighter" : "source-over"; // glowing on a dark page, solid ink on a light one

    let w = 0,
      h = 0;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    const sparks: Spark[] = [],
      rockets: Rocket[] = [],
      dots: Dot[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    let targets: Record<Shape, Target[]> = { logo: [], year: [] };
    let cancelled = false;
    buildTargets(w, h, dark).then((t) => {
      if (!cancelled) targets = t;
    });
    const pan = (x: number) => (x / w) * 1.6 - 0.8;

    const launch = (x: number, big = false, kind?: Kind, shape?: Shape) => {
      const k: Kind = kind ?? pick(["peony", "peony", "ring", "willow"]);
      const targetY = shape
        ? h * (shape === "logo" ? 0.4 : 0.5)
        : big
          ? rand(h * 0.18, h * 0.34)
          : rand(h * 0.14, h * 0.5);
      // pick the launch speed so the rocket slows to a stop right at its target height
      rockets.push({
        x,
        y: h,
        vy: -Math.sqrt(2 * ROCKET_G * (h - targetY)),
        targetY,
        color: pick(COLORS),
        kind: k,
        big,
        shape,
      });
    };

    const burst = (
      x: number,
      y: number,
      color: string,
      kind: Kind,
      big: boolean,
      shape?: Shape,
      now = 0,
    ) => {
      const n = big ? 130 : kind === "ring" ? 60 : kind === "willow" ? 80 : 90;
      for (let i = 0; i < n; i++) {
        const a = (Math.PI * 2 * i) / n + rand(-0.04, 0.04);
        const s =
          kind === "ring" ? 4 + rand(-0.1, 0.1) : rand(1.2, big ? 7 : 5.5);
        sparks.push({
          x,
          y,
          vx: Math.cos(a) * s,
          vy: Math.sin(a) * s,
          life: 1,
          size: rand(1.2, 2.6),
          color:
            kind === "willow"
              ? dark
                ? "#fbbf24"
                : "#f59e0b"
              : !dark || Math.random() > 0.25
                ? color
                : "#ffffff",
          g: kind === "willow" ? 0.05 : 0.07,
          drag: kind === "willow" ? 0.975 : 0.985,
        });
      }
      // the real recordings: a boom for every burst, a crack with some, crackling after the willows
      const a = audioRef.current,
        p = pan(x);
      a?.boom(big ? 0.95 : 0.55 + Math.random() * 0.2, p);
      if (big || Math.random() < 0.5) a?.crack(big ? 0.6 : 0.35, p);
      if (kind === "willow") a?.crackle(0.45, p);

      if (shape) {
        // the sparks of this burst gather into the logo or the year
        const list = targets[shape],
          release = shape === "logo" ? LOGO_RELEASE : YEAR_RELEASE;
        list.forEach((t) =>
          dots.push({
            x,
            y,
            sx: x,
            sy: y,
            tx: t.x,
            ty: t.y,
            color: t.color,
            start: now + rand(0, 350),
            release: release + rand(0, 700),
            vy: 0,
            life: 1,
            phase: Math.random() * 6.28,
            settled: false,
          }),
        );
        timers.push(
          setTimeout(
            () =>
              shape === "year"
                ? audioRef.current?.chime()
                : audioRef.current?.sparkle(6),
            1300,
          ),
        );
        timers.push(
          setTimeout(
            () => audioRef.current?.sparkle(9),
            shape === "year" ? 1700 : 1900,
          ),
        );
      }
    };

    let raf = 0,
      nextLaunch = 0,
      last = performance.now(),
      logoSent = false,
      yearSent = false;
    const t0 = last;
    const frame = (now: number) => {
      const dt = Math.min((now - last) / 16.67, 3);
      last = now;
      const elapsed = now - t0;

      // a few ordinary rockets to set the scene, then quieter while the logo and the year are up
      const busyWithShape =
        (elapsed > LOGO_LAUNCH && elapsed < LOGO_RELEASE + 400) ||
        (elapsed > YEAR_LAUNCH && elapsed < YEAR_RELEASE + 400);
      if (elapsed > 300 && elapsed < SHOW_MS - 3000 && now >= nextLaunch) {
        const x = rand(w * 0.08, w * 0.92);
        // keep ordinary bursts out of the middle while a shape is being drawn there
        launch(
          busyWithShape && x > w * 0.2 && x < w * 0.8
            ? Math.random() < 0.5
              ? rand(w * 0.04, w * 0.18)
              : rand(w * 0.82, w * 0.96)
            : x,
        );
        nextLaunch = now + (busyWithShape ? rand(900, 1600) : rand(550, 1100));
      }
      if (elapsed >= LOGO_LAUNCH && !logoSent) {
        logoSent = true;
        launch(w / 2, true, "peony", "logo");
      }
      if (elapsed >= YEAR_LAUNCH && !yearSent) {
        yearSent = true;
        launch(w / 2, true, "ring", "year");
      }

      // fade the last frame instead of wiping it, so the sparks leave trails
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "rgba(0,0,0,0.2)";
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = blend;

      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i];
        r.y += r.vy * dt;
        r.vy += ROCKET_G * dt;
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = dark ? "#fde68a" : "#f59e0b";
        ctx.beginPath();
        ctx.arc(r.x, r.y, 2, 0, Math.PI * 2);
        ctx.fill();
        if (r.y <= r.targetY || r.vy >= -0.4) {
          burst(r.x, r.y, r.color, r.kind, r.big, r.shape, elapsed);
          rockets.splice(i, 1);
        }
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += p.g * dt;
        p.vx *= p.drag;
        p.vy *= p.drag;
        p.life -= (p.g > 0.06 ? 0.014 : 0.009) * dt;
        if (p.life <= 0) {
          sparks.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = Math.max(p.life, 0);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let i = dots.length - 1; i >= 0; i--) {
        const d = dots[i];
        if (elapsed < d.start) continue;
        if (elapsed < d.release) {
          // fly out from the burst along a gentle curve, then hold in place and glitter
          const k = Math.min(1, (elapsed - d.start) / 1300),
            e = easeOut(k);
          d.x = d.sx + (d.tx - d.sx) * e + Math.sin(d.phase) * (1 - e) * 40;
          d.y = d.sy + (d.ty - d.sy) * e + Math.cos(d.phase) * (1 - e) * 40;
          ctx.globalAlpha =
            k < 1
              ? 0.6 + 0.4 * k
              : 0.82 + 0.18 * Math.sin(elapsed * 0.008 + d.phase);
        } else {
          d.vy += 0.12 * dt;
          d.y += d.vy * dt;
          d.life -= 0.012 * dt;
          if (d.life <= 0) {
            dots.splice(i, 1);
            continue;
          }
          ctx.globalAlpha = Math.max(d.life, 0);
        }
        ctx.fillStyle = d.color;
        ctx.beginPath();
        ctx.arc(d.x, d.y, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      if (elapsed < SHOW_MS || rockets.length + sparks.length + dots.length > 0)
        raf = requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, w, h);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      timers.forEach(clearTimeout);
      window.removeEventListener("resize", resize);
      ctx.clearRect(0, 0, w, h);
    };
  }, [active, canvasRef, audioRef]);
}

export function NewYearCelebration() {
  const [show, setShow] = useState(false);
  const [still, setStill] = useState(false); // visitor asked for less motion: a plain greeting, no fireworks
  const [sound, setSound] = useState<"none" | "tap" | "on" | "muted">("none");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<FireworkSound | null>(null);

  useEffect(() => {
    const forced = new URLSearchParams(window.location.search).has("newyear");
    const now = Date.now();
    if (!forced && (now < FROM || now >= UNTIL)) return;
    try {
      const today = new Date().toLocaleDateString("en-CA"); // the visitor's own date, as YYYY-MM-DD
      if (!forced) {
        if (localStorage.getItem(SEEN_KEY) === today) return;
        localStorage.setItem(SEEN_KEY, today);
      }
    } catch {
      /* storage blocked: just play it */
    }

    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    let audio: FireworkSound | null = null;
    if (!reduced) {
      try {
        audio = new FireworkSound();
        audio.load();
      } catch {
        audio = null;
      }
    }
    audioRef.current = audio;

    // Browsers keep sound off until the visitor has clicked, tapped or pressed a key. Turn it on at the
    // very first one, anywhere on the page (Safari only counts click/touchend/keydown, Chrome counts
    // them all), and play a short boom so they can hear it came on.
    const UNLOCK_EVENTS = [
      "pointerdown",
      "pointerup",
      "click",
      "touchend",
      "keydown",
    ] as const;
    // No lock here on purpose: on a phone the first event (pointerdown) does not count as a real tap
    // and the browser refuses, so every later tap, touchend or click has to be allowed to try again.
    let announced = false;
    const unlock = () => {
      if (!audio || audio.running) return;
      audio.resume().then(() => {
        if (audio.running && !announced) {
          announced = true;
          audio.boom(0.6, 0);
          audio.crack(0.3, 0);
        }
      });
    };
    UNLOCK_EVENTS.forEach((e) =>
      window.addEventListener(e, unlock, { capture: true }),
    );
    const sync = () => {
      if (!audio) return setSound("none");
      setSound(audio.muted ? "muted" : audio.running ? "on" : "tap");
    };
    audio?.onStateChange(sync);

    const start = setTimeout(() => {
      setStill(reduced);
      setShow(true);
      sync();
    }, 0);
    const stop = setTimeout(
      () => setShow(false),
      reduced ? 8000 : SHOW_MS + 1500,
    );
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShow(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(start);
      clearTimeout(stop);
      window.removeEventListener("keydown", onKey);
      UNLOCK_EVENTS.forEach((e) =>
        window.removeEventListener(e, unlock, { capture: true }),
      );
      audio?.close();
      audioRef.current = null;
    };
  }, []);

  useFireworks(canvasRef, audioRef, show && !still);
  if (!show) return null;

  function toggleSound() {
    const a = audioRef.current;
    if (!a) return;
    if (!a.running) return; // the click itself already turned the sound on
    a.setMuted(!a.muted);
    setSound(a.muted ? "muted" : "on");
  }

  const chip =
    "pointer-events-auto flex items-center gap-1 rounded-full border border-border bg-background/90 p-1 text-sm text-foreground shadow-lg backdrop-blur-md";
  return (
    <div
      className="pointer-events-none fixed inset-0 z-[70]"
      role="status"
      aria-label="Happy New Year 2027"
    >
      {!still && (
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      )}
      <div className="absolute inset-x-0 bottom-[max(1.25rem,env(safe-area-inset-bottom))] flex flex-col items-center gap-3 px-4">
        {/* sound is still off: a big, obvious prompt (a tap anywhere turns it on; this just says so) */}
        {sound === "tap" && (
          <button
            type="button"
            className="pointer-events-auto relative inline-flex min-h-12 items-center gap-2 rounded-full bg-primary px-6 text-base font-semibold text-primary-foreground shadow-xl"
          >
            <span
              aria-hidden
              className="absolute inset-0 animate-ping rounded-full bg-primary/40"
            />
            <Volume2Icon className="relative h-5 w-5" />
            <span className="relative">Tap for sound</span>
          </button>
        )}
        <div className={chip}>
          {still && (
            <span className="px-3 py-2 font-semibold">
              Happy New Year 2027 — wishing you a healthy and prosperous year
              ahead
            </span>
          )}
          {(sound === "on" || sound === "muted") && (
            <button
              type="button"
              onClick={toggleSound}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 transition-colors hover:bg-muted active:bg-muted"
            >
              {sound === "on" ? (
                <Volume2Icon className="h-4 w-4" />
              ) : (
                <VolumeXIcon className="h-4 w-4" />
              )}
              {sound === "on" ? "Sound on" : "Sound off"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShow(false)}
            aria-label="Close"
            className="inline-flex h-11 w-11 items-center justify-center rounded-full transition-colors hover:bg-muted active:bg-muted"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
