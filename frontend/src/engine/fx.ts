/**
 * Particle + juice layer (GAME-SPEC §5). Additive pooled sprites, trauma-squared
 * screen shake, floating win amounts. Particle counts come from the tier table's
 * budget (mobile-capped). rAF-driven so bursts never freeze-then-snap under load.
 */
import { Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import { raf, easeOutCubic, timing } from '../anim';

const COLORS = {
  gold: 0xffc63b,
  coral: 0xff6b5c,
  mint: 0x2bd9c0,
  magenta: 0xff4fa3,
  grape: 0x6a3fd6,
};

export class Fx {
  readonly view = new Container();
  private dot: Texture;
  private live: Array<{ s: Sprite; vx: number; vy: number; life: number; born: number; ttl: number }> = [];
  private running = false;

  constructor() {
    // one soft radial dot reused for all particles
    const g = new Graphics();
    g.circle(16, 16, 15).fill({ color: 0xffffff });
    this.dot = Texture.WHITE; // fallback
    // render a circle via a small canvas for a soft particle
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const ctx = cv.getContext('2d')!;
    const grad = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(16, 16, 16, 0, Math.PI * 2);
    ctx.fill();
    this.dot = Texture.from(cv);
    this.view.eventMode = 'none';
    g.destroy();
  }

  burst(x: number, y: number, count: number, spread = 90, color = COLORS.gold): void {
    if (timing.reduceMotion) count = Math.min(count, 8);
    for (let i = 0; i < count; i++) {
      const s = new Sprite(this.dot);
      s.anchor.set(0.5);
      s.position.set(x, y);
      s.tint = color;
      s.blendMode = 'add';
      const ang = Math.random() * Math.PI * 2;
      const spd = 2 + Math.random() * (spread / 12);
      s.scale.set(0.3 + Math.random() * 0.6);
      this.view.addChild(s);
      this.live.push({ s, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 3, life: 1, born: performance.now(), ttl: 600 + Math.random() * 500 });
    }
    this.ensureLoop();
  }

  private coinTex: Texture | null = null;
  setCoinTexture(t: Texture): void {
    this.coinTex = t;
  }

  /** Coin fountain — CN vault-coin art arcs up and rains down (win juice, §5). */
  coinFountain(x: number, y: number, count = 12): void {
    if (!this.coinTex || timing.reduceMotion) return;
    const k0 = this.uiScale();
    for (let i = 0; i < count; i++) {
      const s = new Sprite(this.coinTex);
      s.anchor.set(0.5);
      s.position.set(x + (Math.random() - 0.5) * 30, y);
      const size = (22 + Math.random() * 22) * k0;
      s.width = size;
      s.height = size;
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * 1.1;
      const spd = 7 + Math.random() * 7;
      this.view.addChild(s);
      const p = {
        s,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 1,
        born: performance.now(),
        ttl: 1100 + Math.random() * 500,
      };
      // reuse the shared particle loop; coins also spin
      const spin = (Math.random() - 0.5) * 0.25;
      const baseStep = (now: number) => {
        if (s.destroyed) return;
        s.rotation += spin;
        if (now - p.born < p.ttl) requestAnimationFrame(baseStep);
      };
      requestAnimationFrame(baseStep);
      this.live.push(p);
    }
    this.ensureLoop();
  }

  /** Confetti rain for big tiers (§5). */
  goldStorm(durationMs = 1600): void {
    if (timing.reduceMotion) return;
    const t0 = performance.now();
    const w = window.innerWidth;
    const spawn = (now: number) => {
      if (now - t0 > durationMs) return;
      for (let i = 0; i < 4; i++) {
        const s = new Sprite(this.dot);
        s.anchor.set(0.5);
        s.position.set(Math.random() * w, -10);
        s.tint = [COLORS.gold, COLORS.coral, COLORS.magenta, COLORS.mint][(Math.random() * 4) | 0];
        s.blendMode = 'add';
        s.scale.set(0.4 + Math.random() * 0.7);
        this.view.addChild(s);
        this.live.push({ s, vx: (Math.random() - 0.5) * 2, vy: 3 + Math.random() * 4, life: 1, born: now, ttl: 1800 });
      }
      requestAnimationFrame(spawn);
    };
    requestAnimationFrame(spawn);
    this.ensureLoop();
  }

  private ensureLoop(): void {
    if (this.running) return;
    this.running = true;
    const step = (now: number) => {
      for (let i = this.live.length - 1; i >= 0; i--) {
        const p = this.live[i];
        const age = (now - p.born) / p.ttl;
        if (age >= 1 || p.s.destroyed) {
          if (!p.s.destroyed) p.s.destroy();
          this.live.splice(i, 1);
          continue;
        }
        p.s.x += p.vx;
        p.s.y += p.vy;
        p.vy += 0.16;
        p.s.alpha = 1 - age;
      }
      if (this.live.length) requestAnimationFrame(step);
      else this.running = false;
    };
    requestAnimationFrame(step);
  }

  /** Juice scale: 1 on phones/desktop, smaller only on a genuinely tiny stage —
   *  at Popout-S (400×225) the fixed 32px floats covered the whole board. */
  private uiScale(): number {
    const w = window.innerWidth;
    const h = window.innerHeight;
    return Math.max(0.4, Math.min(1, Math.max(w, h) / 900, Math.min(w, h) / 380));
  }

  /** Float a win amount up from a board cell. */
  async amountFloat(x: number, y: number, text: string, big = false): Promise<void> {
    const k0 = this.uiScale();
    const t = new Text({
      text,
      style: {
        fontFamily: 'Anton, Chakra Petch, system-ui, sans-serif',
        fontSize: (big ? 46 : 32) * k0,
        fontWeight: '700',
        fill: big ? COLORS.gold : 0xffffff,
        stroke: { color: 0x241a2e, width: (big ? 6 : 4) * k0 },
      },
    });
    t.anchor.set(0.5);
    t.position.set(x, y);
    this.view.addChild(t);
    await raf(
      big ? 1200 : 850,
      (k) => {
        t.y = y - 60 * k0 * k;
        t.alpha = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
        t.scale.set(0.7 + 0.4 * easeOutCubic(Math.min(1, k * 2)));
      },
      { ease: (v) => v, guard: () => !t.destroyed },
    );
    if (!t.destroyed) t.destroy();
  }

  /** Trauma-squared screen shake with chromatic peak (§5: max 6–12px). */
  shake(target: Container, trauma = 0.5): void {
    if (timing.reduceMotion) return;
    const maxPx = 6 + trauma * 6;
    const ox = target.x;
    const oy = target.y;
    const dur = 260 + trauma * 260;
    void raf(
      dur,
      (k) => {
        const t = (1 - k) * (1 - k);
        target.x = ox + (Math.random() * 2 - 1) * maxPx * t;
        target.y = oy + (Math.random() * 2 - 1) * maxPx * t;
      },
      { ease: (v) => v, guard: () => !target.destroyed },
    ).then(() => {
      if (!target.destroyed) {
        target.x = ox;
        target.y = oy;
      }
    });
  }
}
