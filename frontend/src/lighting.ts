/**
 * Theme-lighting FSM (GAME-SPEC §1) — real color overlays above the board layers,
 * below the HUD. Four states:
 *   base          warm golden-hour flood (bg art carries it; overlay transparent)
 *   anticipation  cool-shift: grape-blue wash + narrowed vignette
 *   vault         gold chamber glow that INTENSIFIES per coin locked; alarm-red
 *                 pulse at 1 respin left
 *   freespins     night-neon magenta wash that WARMS toward gold as the only-up
 *                 multiplier climbs
 */
import { Container, Graphics, Sprite, Texture } from 'pixi.js';

export type LightState = 'base' | 'anticipation' | 'vault' | 'freespins';

function vignetteTexture(): Texture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const ctx = cv.getContext('2d')!;
  const g = ctx.createRadialGradient(128, 128, 60, 128, 128, 180);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,1)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return Texture.from(cv);
}

export class LightingLayer {
  readonly view = new Container();
  private wash = new Graphics();
  private vignette: Sprite;
  private glow: Sprite;
  private state: LightState = 'base';
  private vaultK = 0; // 0..1 coins locked
  private fsWarm = 0; // 0..1 multiplier progress
  private alarm = false;
  private alarmT0 = 0;
  private W = 720;
  private H = 1280;
  private running = false;

  constructor() {
    this.vignette = new Sprite(vignetteTexture());
    this.vignette.alpha = 0;
    // reuse the vignette gradient inverted as a center glow
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const ctx = cv.getContext('2d')!;
    const g = ctx.createRadialGradient(128, 128, 10, 128, 128, 128);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
    this.glow = new Sprite(Texture.from(cv));
    this.glow.anchor.set(0.5);
    this.glow.blendMode = 'add';
    this.glow.alpha = 0;
    this.view.addChild(this.wash, this.glow, this.vignette);
    this.view.eventMode = 'none';
  }

  layout(w: number, h: number): void {
    this.W = w;
    this.H = h;
    this.vignette.width = w;
    this.vignette.height = h;
    this.glow.position.set(w / 2, h * 0.45);
    this.glow.width = w * 1.6;
    this.glow.height = h * 1.2;
    this.apply();
  }

  set(state: LightState): void {
    this.state = state;
    if (state !== 'vault') this.alarm = false;
    if (state === 'base') {
      this.vaultK = 0;
      this.fsWarm = 0;
    }
    this.apply();
  }

  /** Vault: 0..1 fraction of grid locked — gold glow intensifies per coin (§1). */
  setVaultGlow(k: number): void {
    this.vaultK = Math.max(0, Math.min(1, k));
    if (this.state === 'vault') this.apply();
  }

  /** Alarm-red pulse at 1 respin left. */
  setAlarm(on: boolean): void {
    if (on && !this.alarm) {
      this.alarm = true;
      this.alarmT0 = performance.now();
      this.tick();
    }
    this.alarm = on;
    if (!on) this.apply();
  }

  /** FS neon warms as the only-up multiplier climbs (0..1). */
  setFsWarmth(k: number): void {
    this.fsWarm = Math.max(0, Math.min(1, k));
    if (this.state === 'freespins') this.apply();
  }

  private lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
  }
  private lerpColor(c1: number, c2: number, t: number): number {
    const r = this.lerp((c1 >> 16) & 255, (c2 >> 16) & 255, t);
    const g = this.lerp((c1 >> 8) & 255, (c2 >> 8) & 255, t);
    const b = this.lerp(c1 & 255, c2 & 255, t);
    return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
  }

  private apply(): void {
    const w = this.W;
    const h = this.H;
    this.wash.clear();
    switch (this.state) {
      case 'base':
        this.vignette.alpha = 0;
        this.glow.alpha = 0;
        break;
      case 'anticipation':
        // cool-shift + spotlight narrows
        this.wash.rect(0, 0, w, h).fill({ color: 0x30306a, alpha: 0.2 });
        this.vignette.alpha = 0.42;
        this.glow.alpha = 0;
        break;
      case 'vault': {
        // gold chamber glow intensifying per locked coin
        this.wash.rect(0, 0, w, h).fill({ color: 0x2a1608, alpha: 0.14 + 0.08 * this.vaultK });
        this.glow.tint = 0xffc63b;
        this.glow.alpha = 0.10 + 0.30 * this.vaultK;
        this.vignette.alpha = 0.25;
        break;
      }
      case 'freespins': {
        // magenta night wash that warms toward gold with the multiplier
        const c = this.lerpColor(0xff4fa3, 0xffc63b, this.fsWarm);
        this.wash.rect(0, 0, w, h).fill({ color: 0x241a4e, alpha: 0.16 });
        this.glow.tint = c;
        this.glow.alpha = 0.08 + 0.2 * this.fsWarm;
        this.vignette.alpha = 0.3;
        break;
      }
    }
  }

  private tick(): void {
    if (this.running) return;
    this.running = true;
    const step = () => {
      if (!this.alarm || this.view.destroyed) {
        this.running = false;
        this.apply();
        return;
      }
      const t = (performance.now() - this.alarmT0) / 1000;
      const k = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 1.3);
      this.wash
        .clear()
        .rect(0, 0, this.W, this.H)
        .fill({ color: 0x8a1010, alpha: 0.10 + 0.14 * k });
      this.vignette.alpha = 0.3 + 0.18 * k;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}
