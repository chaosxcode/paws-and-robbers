/**
 * LOOT bitmap display font (GAME-SPEC §5) — chunky gold bevel glyphs 0-9 . , × + $.
 * Consumes the asset pipeline's per-glyph output: assets/fonts/font_loot.json +
 * assets/fonts/loot/<glyph>.png.
 *
 * LootText: pooled glyph sprites (no per-frame allocation — winfsm drives the
 * odometer every rAF), baseline-aligned via per-glyph yoffset, kerned by advance.
 * A changed digit gets a tiny scale pop = the per-digit odometer roll. Characters
 * outside the glyph set (currency codes, letters) render in the Baloo 2 webfont,
 * gold-filled + ink-stroked so mixed runs still read as one painted lockup.
 */
import { Assets, Container, Sprite, Text, Texture } from 'pixi.js';

interface GlyphMeta {
  file: string;
  w: number;
  h: number;
  yoffset: number;
  advance: number;
}

interface LootMeta {
  lineHeight: number;
  glyphs: Record<string, GlyphMeta>;
}

const ALIAS: Record<string, string> = { x: '×', X: '×', '*': '×' };

export class LootFont {
  private constructor(
    readonly lineHeight: number,
    readonly glyphs: Map<string, { tex: Texture; g: GlyphMeta }>,
  ) {}

  /** Boot must NEVER hang on a glyph: every load races a timeout; a missing glyph
   *  simply renders via the webfont fallback run in LootText. */
  static async load(base = 'assets/fonts/', timeoutMs = 8000): Promise<LootFont> {
    const withTimeout = <T,>(p: Promise<T>, fb: T): Promise<T> =>
      Promise.race([p.catch(() => fb), new Promise<T>((r) => setTimeout(() => r(fb), timeoutMs))]);
    const meta = await withTimeout(
      fetch(base + 'font_loot.json').then((r) => r.json() as Promise<LootMeta>),
      { lineHeight: 100, glyphs: {} },
    );
    const glyphs = new Map<string, { tex: Texture; g: GlyphMeta }>();
    await Promise.all(
      Object.entries(meta.glyphs).map(async ([ch, g]) => {
        const tex = await withTimeout(Assets.load<Texture>(base + 'loot/' + g.file), undefined as unknown as Texture);
        if (tex) glyphs.set(ch, { tex, g });
      }),
    );
    return new LootFont(meta.lineHeight, glyphs);
  }

  has(ch: string): boolean {
    return this.glyphs.has(ALIAS[ch] ?? ch);
  }
  get(ch: string): { tex: Texture; g: GlyphMeta } | undefined {
    return this.glyphs.get(ALIAS[ch] ?? ch);
  }
}

export interface LootTextOpts {
  height: number; // rendered glyph line height in px
  align?: 'left' | 'center' | 'right';
  tint?: number;
  /** webfont fallback size factor for non-glyph runs (default 0.72 of height) */
  fallbackScale?: number;
}

export class LootText extends Container {
  private pool: Sprite[] = [];
  private fallbacks: Text[] = [];
  private current = '';
  private chars: string[] = [];
  private _textWidth = 0;
  private opts: Required<LootTextOpts>;

  constructor(
    private font: LootFont,
    opts: LootTextOpts,
  ) {
    super();
    this.opts = {
      align: 'left',
      tint: 0xffffff,
      fallbackScale: 0.72,
      ...opts,
    };
  }

  get textWidth(): number {
    return this._textWidth;
  }

  setHeight(h: number): void {
    if (h === this.opts.height) return;
    this.opts.height = h;
    const t = this.current;
    this.current = '';
    this.setText(t);
  }

  /** Layout the string; pops any digit whose glyph changed (odometer roll). */
  setText(s: string): void {
    if (s === this.current) return;
    const prev = this.chars;
    this.current = s;
    this.chars = [...s];
    const k = this.opts.height / this.font.lineHeight;
    const space = this.font.lineHeight * 0.36;

    let x = 0;
    let spriteIdx = 0;
    let fbIdx = 0;
    let fbRun = '';
    let fbRunStart = 0;

    const flushFallback = () => {
      if (!fbRun) return;
      let t = this.fallbacks[fbIdx];
      if (!t) {
        t = new Text({
          text: '',
          style: {
            fontFamily: 'Baloo 2, sans-serif',
            fontWeight: '800',
            fontSize: 10,
            fill: 0xffc63b,
            stroke: { color: 0x241a2e, width: 3 },
          },
        });
        this.fallbacks.push(t);
        this.addChild(t);
      }
      t.visible = true;
      t.text = fbRun;
      t.style.fontSize = this.opts.height * this.opts.fallbackScale;
      t.style.stroke = { color: 0x241a2e, width: Math.max(2, this.opts.height * 0.06) };
      t.position.set(fbRunStart, this.opts.height - t.height * 0.94);
      x = fbRunStart + t.width + this.opts.height * 0.06;
      fbIdx++;
      fbRun = '';
    };

    for (let i = 0; i < this.chars.length; i++) {
      const ch = this.chars[i];
      if (ch === ' ') {
        flushFallback();
        x += space * k;
        continue;
      }
      const entry = this.font.get(ch);
      if (!entry) {
        if (!fbRun) fbRunStart = x;
        fbRun += ch;
        continue;
      }
      flushFallback();
      let sp = this.pool[spriteIdx];
      if (!sp) {
        sp = new Sprite();
        sp.anchor.set(0.5);
        this.pool.push(sp);
        this.addChild(sp);
      }
      sp.visible = true;
      const changed = sp.texture !== entry.tex;
      sp.texture = entry.tex;
      sp.tint = this.opts.tint;
      const gw = entry.g.w * k;
      const gh = entry.g.h * k;
      sp.width = gw;
      sp.height = gh;
      sp.position.set(x + gw / 2, entry.g.yoffset * k + gh / 2);
      if (changed && prev.length && prev[i] !== ch) {
        // odometer pop on the changed digit
        sp.scale.set(sp.scale.x * 1.18, sp.scale.y * 1.18);
        const target = { x: gw / entry.tex.width, y: gh / entry.tex.height };
        const t0 = performance.now();
        const settle = (now: number) => {
          if (sp.destroyed) return;
          const p = Math.min(1, (now - t0) / 120);
          const s = 1.18 - 0.18 * p;
          sp.scale.set(target.x * s, target.y * s);
          if (p < 1) requestAnimationFrame(settle);
        };
        requestAnimationFrame(settle);
      }
      x += entry.g.advance * k;
      spriteIdx++;
    }
    flushFallback();

    for (let i = spriteIdx; i < this.pool.length; i++) this.pool[i].visible = false;
    for (let i = fbIdx; i < this.fallbacks.length; i++) this.fallbacks[i].visible = false;

    this._textWidth = x;
    this.pivot.x =
      this.opts.align === 'center' ? x / 2 : this.opts.align === 'right' ? x : 0;
  }
}

/**
 * DOM-side renderer: draws a LOOT string onto a canvas and returns a dataURL —
 * used by the (art-skinned) DOM modals so prices/paytable digits are painted art
 * there too. Caches glyph HTMLImages independently of Pixi.
 */
let domCache: { meta: LootMeta; imgs: Map<string, HTMLImageElement> } | null = null;

export async function lootDataURL(text: string, heightPx: number): Promise<string> {
  if (!domCache) {
    const meta = (await fetch('assets/fonts/font_loot.json').then((r) => r.json())) as LootMeta;
    const imgs = new Map<string, HTMLImageElement>();
    await Promise.all(
      Object.entries(meta.glyphs).map(
        ([ch, g]) =>
          new Promise<void>((res) => {
            const im = new Image();
            im.onload = () => {
              imgs.set(ch, im);
              res();
            };
            im.onerror = () => res();
            im.src = 'assets/fonts/loot/' + g.file;
          }),
      ),
    );
    domCache = { meta, imgs };
  }
  const { meta, imgs } = domCache;
  const k = heightPx / meta.lineHeight;
  const chars = [...text];
  let w = 0;
  for (const c of chars) {
    const ch = ALIAS[c] ?? c;
    const g = meta.glyphs[ch];
    w += g ? g.advance * k : meta.lineHeight * 0.36 * k;
  }
  const cv = document.createElement('canvas');
  cv.width = Math.max(2, Math.ceil(w));
  cv.height = Math.ceil(heightPx * 1.06);
  const ctx = cv.getContext('2d')!;
  let x = 0;
  for (const c of chars) {
    const ch = ALIAS[c] ?? c;
    const g = meta.glyphs[ch];
    if (!g) {
      x += meta.lineHeight * 0.36 * k;
      continue;
    }
    const im = imgs.get(ch);
    if (im) ctx.drawImage(im, x, g.yoffset * k, g.w * k, g.h * k);
    x += g.advance * k;
  }
  return cv.toDataURL('image/png');
}
