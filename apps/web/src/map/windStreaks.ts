// Animated wind streaks: thin white lines drifting across the map the way
// the air moves, each leaving a fading tail. Faster wind = faster, longer
// streaks.
//
// How it works: a transparent <canvas> sits on top of the map (under the
// pins). Every animation frame we
//   1. fade what's already drawn a little (that makes the tails), then
//   2. move each "particle" a few pixels downwind and draw the step.
// Particles live a random number of frames, then restart somewhere random,
// so the streaks never line up into a pattern.
//
// The wind is the same over the whole ranch (one forecast point), so every
// particle moves the same way; it's drawn only over the property and a
// margin around it, not the whole screen, to keep that honest.
import type { Map as MapLibreMap } from 'maplibre-gl';
import { downwind, type WindHour } from '@ok-hunt/shared';

type Box = [number, number, number, number]; // west, south, east, north
interface Particle { x: number; y: number; age: number; life: number }

export class WindStreaks {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private particles: Particle[] = [];
  private wind: WindHour | null = null;
  private box: Box | null = null;
  private frame = 0;
  private reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private map: MapLibreMap) {
    this.canvas.className = 'wind-streaks';
    // Right after the map's own canvas: above the imagery, below the pins.
    map.getCanvas().after(this.canvas);
    map.on('resize', this.resize);
    // While the map moves, old tails would smear: wipe them.
    map.on('move', this.clear);
    map.on('moveend', this.redrawStill);
    this.resize();
  }

  /** Show this wind over this area (null hides the streaks). */
  set(wind: WindHour | null, box: Box | null) {
    this.wind = wind;
    this.box = box;
    this.clear();
    this.particles = [];
    cancelAnimationFrame(this.frame);
    if (!wind || !box) return;
    if (this.reducedMotion) this.redrawStill();
    else this.frame = requestAnimationFrame(this.tick);
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.map.off('resize', this.resize);
    this.map.off('move', this.clear);
    this.map.off('moveend', this.redrawStill);
    this.canvas.remove();
  }

  private resize = () => {
    const el = this.map.getCanvas();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = el.clientWidth * dpr;
    this.canvas.height = el.clientHeight * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.particles = [];
  };

  private clear = () => {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  };

  /** The property plus a margin, in screen pixels: [x0, y0, x1, y1]. */
  private area(): [number, number, number, number] | null {
    if (!this.box) return null;
    const [w, s, e, n] = this.box;
    const pad = Math.max((e - w) * 0.25, (n - s) * 0.25, 0.004);
    const corners = [[w - pad, s - pad], [w - pad, n + pad], [e + pad, s - pad], [e + pad, n + pad]]
      .map(([lng, lat]) => this.map.project([lng, lat]));
    const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
    const W = this.canvas.clientWidth || this.map.getCanvas().clientWidth;
    const H = this.canvas.clientHeight || this.map.getCanvas().clientHeight;
    const a: [number, number, number, number] = [
      Math.max(0, Math.min(...xs)), Math.max(0, Math.min(...ys)),
      Math.min(W, Math.max(...xs)), Math.min(H, Math.max(...ys)),
    ];
    return a[2] - a[0] < 4 || a[3] - a[1] < 4 ? null : a;
  }

  /** Screen direction of travel (unit vector) and pixels per frame. */
  private motion() {
    const w = this.wind!;
    // Map bearing: if the map is rotated, the screen's "up" isn't north.
    const angle = ((downwind(w.deg) - this.map.getBearing()) * Math.PI) / 180;
    const speed = 0.25 + Math.min(w.mph, 30) * 0.09; // calm creeps, 30 mph races
    return { dx: Math.sin(angle), dy: -Math.cos(angle), speed };
  }

  private spawn(p: Particle, a: [number, number, number, number], fresh: boolean) {
    p.x = a[0] + Math.random() * (a[2] - a[0]);
    p.y = a[1] + Math.random() * (a[3] - a[1]);
    p.life = 40 + Math.random() * 70;
    p.age = fresh ? Math.random() * p.life : 0; // stagger the first batch
  }

  private ensureParticles(a: [number, number, number, number]) {
    // Density by area: about one streak per 2,000 px², capped for old phones.
    const want = Math.min(700, Math.round(((a[2] - a[0]) * (a[3] - a[1])) / 2000));
    while (this.particles.length < want) {
      const p = { x: 0, y: 0, age: 0, life: 0 };
      this.spawn(p, a, true);
      this.particles.push(p);
    }
    this.particles.length = want;
  }

  private tick = () => {
    this.frame = requestAnimationFrame(this.tick);
    const a = this.area();
    const g = this.ctx;
    // Fade everything drawn so far: keeps 92% each frame, so tails trail off.
    g.globalCompositeOperation = 'destination-in';
    g.fillStyle = 'rgba(0, 0, 0, 0.92)';
    g.fillRect(0, 0, this.canvas.width, this.canvas.height);
    g.globalCompositeOperation = 'source-over';
    if (!a) return;
    this.ensureParticles(a);

    const { dx, dy, speed } = this.motion();
    g.beginPath();
    for (const p of this.particles) {
      const nx = p.x + dx * speed, ny = p.y + dy * speed;
      g.moveTo(p.x, p.y);
      g.lineTo(nx, ny);
      p.x = nx; p.y = ny; p.age++;
      if (p.age > p.life || nx < a[0] || nx > a[2] || ny < a[1] || ny > a[3]) this.spawn(p, a, false);
    }
    strokeStreaks(g);
  };

  /** For "reduce motion": short still streaks instead of an animation. */
  private redrawStill = () => {
    if (!this.reducedMotion || !this.wind) return;
    this.clear();
    const a = this.area();
    if (!a) return;
    this.ensureParticles(a);
    const { dx, dy, speed } = this.motion();
    const len = 6 + speed * 8;
    const g = this.ctx;
    g.beginPath();
    for (const p of this.particles) {
      g.moveTo(p.x, p.y);
      g.lineTo(p.x + dx * len, p.y + dy * len);
    }
    strokeStreaks(g);
  };
}

/** Thin white streaks. (Their faint dark edge, so they show on pale topo
 *  maps too, is a CSS drop-shadow on the whole canvas: drawing it per step
 *  would make the tails look beaded.) */
function strokeStreaks(g: CanvasRenderingContext2D) {
  g.lineCap = 'round';
  g.lineWidth = 1.8;
  g.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  g.stroke();
}
