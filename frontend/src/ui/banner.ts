/**
 * Painted win-banner view (GAME-SPEC §5) — replaces the DOM #banner entirely.
 * Full-bleed painted banner art per tier with scale-in overshoot, twin rotating
 * god-ray sprites (additive), and the LOOT-digit odometer for the amount.
 * Legendary uses the vault-door cinematic art, near full-bleed, no skip.
 * The VAULT CRACKED event banner reuses the same machinery via showEvent().
 */
import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { TierId } from '../winlevels';
import { LootFont, LootText } from './lootfont';
import { raf, easeOutBack } from '../anim';

export interface BannerTextures {
  nice: Texture;
  big: Texture;
  mega: Texture;
  epic: Texture;
  legendary: Texture;
  vaultCracked: Texture;
}

function raysTexture(): Texture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 512;
  const ctx = cv.getContext('2d')!;
  ctx.translate(256, 256);
  for (let i = 0; i < 14; i++) {
    ctx.rotate((Math.PI * 2) / 14);
    const g = ctx.createLinearGradient(0, 0, 256, 0);
    g.addColorStop(0, 'rgba(255,220,130,0.55)');
    g.addColorStop(1, 'rgba(255,220,130,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(256, -26);
    ctx.lineTo(256, 26);
    ctx.closePath();
    ctx.fill();
  }
  return Texture.from(cv);
}

export class BannerView {
  readonly view = new Container();
  private scrim = new Graphics();
  private raysA: Sprite;
  private raysB: Sprite;
  private art = new Sprite();
  private amount: LootText;
  private spinning = false;
  private W = 720;
  private H = 1280;

  constructor(
    private tex: BannerTextures,
    loot: LootFont,
  ) {
    const rt = raysTexture();
    this.raysA = new Sprite(rt);
    this.raysB = new Sprite(rt);
    for (const r of [this.raysA, this.raysB]) {
      r.anchor.set(0.5);
      r.blendMode = 'add';
    }
    this.art.anchor.set(0.5);
    this.amount = new LootText(loot, { height: 64, align: 'center' });
    this.view.addChild(this.scrim, this.raysA, this.raysB, this.art, this.amount);
    this.view.visible = false;
    this.view.eventMode = 'none';
  }

  layout(w: number, h: number): void {
    this.W = w;
    this.H = h;
    if (this.view.visible) this.place();
  }

  private place(): void {
    const w = this.W;
    const h = this.H;
    this.scrim.clear().rect(0, 0, w, h).fill({ color: 0x140c1c, alpha: 0.6 });
    this.raysA.position.set(w / 2, h * 0.42);
    this.raysB.position.set(w / 2, h * 0.42);
    const rs = (Math.max(w, h) / 512) * 1.5;
    this.raysA.scale.set(rs);
    this.raysB.scale.set(rs * 0.8);
    this.art.position.set(w / 2, h * 0.40);
    this.amount.position.set(w / 2, h * 0.40 + this.art.height * 0.5 + 18);
  }

  get active(): boolean {
    return this.view.visible;
  }

  /** Tier celebration in (banner art + rays + odometer). */
  show(tier: TierId): void {
    const texMap: Partial<Record<TierId, Texture>> = {
      nice: this.tex.nice,
      big: this.tex.big,
      mega: this.tex.mega,
      epic: this.tex.epic,
      legendary: this.tex.legendary,
    };
    const t = texMap[tier];
    if (!t) return;
    this.view.visible = true;
    this.art.texture = t;
    const isNice = tier === 'nice';
    const isLegend = tier === 'legendary';
    // fit: nice = modest plaque, big+ = wide, legendary = near full-bleed cinematic
    const maxW = this.W * (isNice ? 0.6 : isLegend ? 0.96 : 0.84);
    const maxH = this.H * (isNice ? 0.22 : isLegend ? 0.62 : 0.36);
    const k = Math.min(maxW / t.width, maxH / t.height);
    this.art.scale.set(k);
    this.scrim.visible = !isNice;
    this.raysA.visible = this.raysB.visible = !isNice;
    this.amount.visible = true;
    this.amount.setHeight(Math.min(64, this.W * 0.085) * (isNice ? 0.7 : 1));
    this.amount.setText('');
    this.place();
    // scale-in overshoot
    const base = k;
    this.art.scale.set(base * 0.4);
    this.art.alpha = 0;
    void raf(
      420,
      (p) => {
        this.art.scale.set(base * (0.4 + 0.6 * p));
        this.art.alpha = Math.min(1, p * 2.2);
      },
      { ease: easeOutBack, guard: () => !this.art.destroyed },
    );
    this.startRays();
  }

  /** Event banner (VAULT CRACKED) — art pop, no odometer. */
  async showEvent(kind: 'vault_cracked', holdMs: number): Promise<void> {
    const t = this.tex.vaultCracked;
    this.view.visible = true;
    this.art.texture = t;
    const k = Math.min((this.W * 0.85) / t.width, (this.H * 0.34) / t.height);
    this.scrim.visible = true;
    this.raysA.visible = this.raysB.visible = true;
    this.amount.visible = false;
    this.place();
    const base = k;
    this.art.alpha = 0;
    this.startRays();
    await raf(
      380,
      (p) => {
        this.art.scale.set(base * (0.35 + 0.65 * p));
        this.art.alpha = Math.min(1, p * 2.4);
      },
      { ease: easeOutBack, guard: () => !this.art.destroyed },
    );
    await new Promise((r) => setTimeout(r, holdMs));
    await this.hide();
    void kind;
  }

  setAmount(text: string): void {
    if (!this.amount.visible) return;
    this.amount.setText(text);
    this.amount.position.set(this.W / 2, this.H * 0.40 + this.art.height * 0.5 + 18);
  }

  /** Lock beat: punch the amount. */
  pop(): void {
    const t0 = performance.now();
    const step = (now: number) => {
      if (this.amount.destroyed) return;
      const p = Math.min(1, (now - t0) / 260);
      this.amount.scale.set(1 + 0.22 * Math.sin(Math.PI * p));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  async hide(): Promise<void> {
    this.spinning = false;
    await raf(
      180,
      (p) => {
        this.view.alpha = 1 - p;
      },
      { guard: () => !this.view.destroyed },
    );
    this.view.visible = false;
    this.view.alpha = 1;
  }

  private startRays(): void {
    if (this.spinning) return;
    this.spinning = true;
    const step = () => {
      if (!this.spinning || this.view.destroyed || !this.view.visible) {
        this.spinning = false;
        return;
      }
      this.raysA.rotation += 0.004;
      this.raysB.rotation -= 0.006;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}
