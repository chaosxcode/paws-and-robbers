/**
 * Painted UI widget kit — everything on screen is game art (GAME-SPEC §5 NO-CSS rule).
 * PaintedButton: texture-state button (hover 1.05 + coral glow pulse, press 0.95,
 * disabled texture/tint). ChromePanel: 9-slice of the riveted vault-chrome sheet.
 * Label helper renders the one self-hosted webfont (Baloo 2) with gold fill + ink
 * stroke so text sits inside painted chrome without reading as DOM.
 */
import { Container, NineSliceSprite, Sprite, Text, TextStyleOptions, Texture } from 'pixi.js';

export const INK = 0x241a2e;
export const GOLD = 0xffc63b;
export const CORAL = 0xff6b5c;
export const MINT = 0x2bd9c0;
export const CREAM = 0xfff3e0;

export function label(
  text: string,
  size: number,
  opts: Partial<TextStyleOptions> & { color?: number; strokeW?: number } = {},
): Text {
  const { color = CREAM, strokeW = Math.max(2, size * 0.14), ...rest } = opts;
  return new Text({
    text,
    style: {
      fontFamily: 'Baloo 2, sans-serif',
      fontWeight: '800',
      fontSize: size,
      fill: color,
      stroke: { color: INK, width: strokeW },
      letterSpacing: size * 0.04,
      ...rest,
    },
  });
}

/** Soft radial glow texture, shared. */
let _glowTex: Texture | null = null;
export function glowTexture(): Texture {
  if (_glowTex) return _glowTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const ctx = cv.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.35)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  _glowTex = Texture.from(cv);
  return _glowTex;
}

export interface PaintedButtonOpts {
  idle: Texture;
  press?: Texture;
  disabled?: Texture;
  size: number; // rendered width/height (square art)
  labelText?: string;
  labelSize?: number;
  glowColor?: number;
}

export class PaintedButton extends Container {
  private face = new Sprite();
  private glow = new Sprite(glowTexture());
  private txt: Text | null = null;
  private hovering = false;
  private pressed = false;
  private _enabled = true;
  private baseScale = 1;
  private pulseT0 = 0;
  onTap: (() => void) | null = null;

  constructor(private o: PaintedButtonOpts) {
    super();
    this.glow.anchor.set(0.5);
    this.glow.tint = o.glowColor ?? CORAL;
    this.glow.blendMode = 'add';
    this.glow.alpha = 0;
    this.glow.width = this.glow.height = o.size * 1.7;
    this.face.anchor.set(0.5);
    this.setFace(o.idle);
    this.addChild(this.glow, this.face);
    if (o.labelText) {
      this.txt = label(o.labelText, o.labelSize ?? o.size * 0.22);
      this.txt.anchor.set(0.5);
      this.txt.position.set(0, o.size * 0.52);
      this.addChild(this.txt);
    }
    this.eventMode = 'static';
    this.cursor = 'pointer';
    this.on('pointerover', () => {
      this.hovering = true;
      this.pulseT0 = performance.now();
      this.pulse();
      this.applyScale();
    });
    this.on('pointerout', () => {
      this.hovering = false;
      this.glow.alpha = this.toggled ? 0.34 : 0;
      this.applyScale();
    });
    this.on('pointerdown', () => {
      if (!this._enabled) return;
      this.pressed = true;
      if (this.o.press) this.setFace(this.o.press);
      this.applyScale();
    });
    const release = () => {
      if (!this.pressed) return;
      this.pressed = false;
      if (this._enabled) this.setFace(this.o.idle);
      this.elasticRelease();
    };
    this.on('pointerup', release);
    this.on('pointerupoutside', release);
    this.on('pointertap', () => {
      if (this._enabled) this.onTap?.();
    });
  }

  /** Swap the face texture preserving the art's aspect (slices aren't all square). */
  private setFace(t: Texture): void {
    this.face.texture = t;
    const k = this.o.size / Math.max(t.width, t.height);
    this.face.scale.set(k);
  }

  private pulse(): void {
    if (!this.hovering || this.destroyed) return;
    const t = (performance.now() - this.pulseT0) / 1000;
    this.glow.alpha = 0.22 + 0.14 * Math.sin(t * 5.2);
    requestAnimationFrame(() => this.pulse());
  }

  private applyScale(): void {
    const s = this.pressed ? 0.95 : this.hovering ? 1.05 : 1;
    this.scale.set(this.baseScale * s);
  }

  private elasticRelease(): void {
    // spec: compress + elastic bounce back BEFORE result returns
    const t0 = performance.now();
    const from = 0.95;
    const step = (now: number) => {
      if (this.destroyed) return;
      const p = Math.min(1, (now - t0) / 240);
      const c4 = (2 * Math.PI) / 3;
      const e = p === 1 ? 1 : Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * c4) + 1;
      const target = this.hovering ? 1.05 : 1;
      this.scale.set(this.baseScale * (from + (target - from) * e));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  setEnabled(on: boolean): void {
    this._enabled = on;
    this.eventMode = on ? 'static' : 'none';
    this.cursor = on ? 'pointer' : 'default';
    if (this.o.disabled) this.setFace(on ? this.o.idle : this.o.disabled);
    else this.face.tint = on ? 0xffffff : 0x8a8098;
    this.alpha = on ? 1 : 0.82;
    if (this.txt) this.txt.alpha = on ? 1 : 0.6;
  }

  /** External press-state driver (spin button during a round). */
  setPressedVisual(on: boolean): void {
    if (on && this.o.press) this.setFace(this.o.press);
    else if (this._enabled) this.setFace(this.o.idle);
    this.scale.set(this.baseScale * (on ? 0.9 : 1));
    if (!on) this.elasticRelease();
  }

  setBaseScale(s: number): void {
    this.baseScale = s;
    this.applyScale();
  }

  /** Persistent toggle-on glow ring (e.g. TURBO active). */
  private toggled = false;
  setToggled(on: boolean, color = MINT): void {
    this.toggled = on;
    if (on) {
      this.glow.tint = color;
      this.glow.alpha = 0.34;
    } else if (!this.hovering) {
      this.glow.alpha = 0;
      this.glow.tint = this.o.glowColor ?? CORAL;
    }
  }

  setBadge(text: string | null): void {
    // small count badge used by autoplay (■ N)
    const existing = this.getChildByLabel?.('badge') as Text | null;
    if (!text) {
      existing?.destroy();
      return;
    }
    let t = existing;
    if (!t) {
      t = label(text, this.o.size * 0.3, { color: CREAM });
      t.label = 'badge';
      t.anchor.set(0.5);
      this.addChild(t);
    }
    t.text = text;
  }
}

/** 9-slice chrome panel — insets tuned for the 512×329 riveted sheet.
 *  A 9-slice draws its corners at a FIXED texture-pixel size, so a small panel keeps
 *  a fat painted bevel that swallows its own contents. `resize(w, h, chromeScale)`
 *  scales the whole sprite and inflates the geometry to compensate: the panel still
 *  measures w×h, but its bevel thins to `inset × chromeScale`. */
export class ChromePanel extends Container {
  readonly nine: NineSliceSprite;
  readonly inset: number;
  constructor(tex: Texture, w: number, h: number, inset = 46) {
    super();
    const kx = tex.width / 512; // insets scale with the source art
    this.inset = inset * kx;
    this.nine = new NineSliceSprite({
      texture: tex,
      leftWidth: this.inset,
      rightWidth: this.inset,
      topHeight: this.inset,
      bottomHeight: this.inset,
    });
    this.addChild(this.nine);
    this.resize(w, h);
  }
  resize(w: number, h: number, chromeScale = 1): void {
    const s = Math.max(0.1, Math.min(1, chromeScale));
    this.nine.scale.set(s);
    this.nine.width = w / s;
    this.nine.height = h / s;
  }
}
