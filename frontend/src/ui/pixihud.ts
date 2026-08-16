/**
 * PixiHud — the entire HUD as painted, in-canvas art (GAME-SPEC §5 NO-CSS rule).
 * Drop-in replacement for the old DOM Hud: same public API consumed by controller/
 * presenter/winfsm, plus an action registry so the controller wires input without
 * touching the DOM. Readouts sit on 9-sliced vault-chrome plaques; every numeral is
 * the LOOT bitmap font; buttons are the painted coin set with hover glow + press
 * compress; the vault meter uses the real MINI/MINOR/MAJOR/GRAND plaque art.
 *
 * Board clamp (complaint #6) is preserved: computeBoard() measures the HUD's own
 * laid-out cluster rects — top bar, controls band, win plaque, getaway gauge, vault
 * panel — at every breakpoint including Popout-S (compact mode drops size floors).
 */
import { Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import { COLS, ROWS, JackpotTier } from '../books';
import { moneyBal, moneyWin } from '../currency';
import { sw } from '../social';
import { LootFont, LootText } from './lootfont';
import { ChromePanel, CORAL, GOLD, INK, MINT, PaintedButton, glowTexture, label } from './widgets';

export interface BoardRect {
  x: number;
  y: number;
  cell: number;
  gap: number;
}

export type HudAction =
  | 'spin'
  | 'auto'
  | 'turbo'
  | 'betUp'
  | 'betDown'
  | 'bonus'
  | 'menu'
  | 'info'
  | 'sound';

export interface HudTextures {
  logo: Texture;
  chrome: Texture;
  spinIdle: Texture;
  spinPress: Texture;
  spinDisabled: Texture;
  btnTurbo: Texture;
  btnAuto: Texture;
  btnBetMinus: Texture;
  btnBetPlus: Texture;
  btnSound: Texture;
  btnMenu: Texture;
  btnInfo: Texture;
  plaqueMini: Texture;
  plaqueMinor: Texture;
  plaqueMajor: Texture;
  plaqueGrand: Texture;
  coin: Texture; // CN — getaway sack cap + toggle knob
}

/** Chrome pill button (GET BONUS CTA). */
class PillButton extends Container {
  private panel: ChromePanel;
  private txt: Text;
  private glow = new Sprite(glowTexture());
  private hovering = false;
  private _enabled = true;
  onTap: (() => void) | null = null;

  constructor(chrome: Texture, text: string, private w: number, private h: number) {
    super();
    this.glow.anchor.set(0.5);
    this.glow.tint = CORAL;
    this.glow.blendMode = 'add';
    this.glow.alpha = 0;
    this.glow.width = w * 1.5;
    this.glow.height = h * 2.6;
    this.panel = new ChromePanel(chrome, w, h);
    this.panel.position.set(-w / 2, -h / 2);
    this.txt = label(text, h * 0.4, { color: GOLD });
    this.txt.anchor.set(0.5);
    this.addChild(this.glow, this.panel, this.txt);
    this.eventMode = 'static';
    this.cursor = 'pointer';
    this.on('pointerover', () => {
      this.hovering = true;
      this.pulse();
      this.scale.set(1.05);
    });
    this.on('pointerout', () => {
      this.hovering = false;
      this.glow.alpha = 0;
      this.scale.set(1);
    });
    this.on('pointerdown', () => this._enabled && this.scale.set(0.95));
    this.on('pointerup', () => this.scale.set(this.hovering ? 1.05 : 1));
    this.on('pointerupoutside', () => this.scale.set(1));
    this.on('pointertap', () => this._enabled && this.onTap?.());
  }
  private pulse(): void {
    if (!this.hovering || this.destroyed) return;
    this.glow.alpha = 0.2 + 0.13 * Math.sin(performance.now() / 190);
    requestAnimationFrame(() => this.pulse());
  }
  setLabel(t: string): void {
    this.txt.text = t;
  }
  setEnabled(on: boolean): void {
    this._enabled = on;
    this.eventMode = on ? 'static' : 'none';
    this.alpha = on ? 1 : 0.55;
  }
  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.panel.resize(w, h);
    this.panel.position.set(-w / 2, -h / 2);
    this.txt.style.fontSize = h * 0.4;
    this.glow.width = w * 1.5;
    this.glow.height = h * 2.6;
  }
}

/** Chrome plaque with a caption + LOOT value (BALANCE / PLAY / WIN / LAST WIN). */
class ReadoutPlaque extends Container {
  private panel: ChromePanel;
  private cap: Text;
  readonly value: LootText;
  private pw: number;
  private ph: number;
  constructor(chrome: Texture, loot: LootFont, caption: string, w: number, h: number) {
    super();
    this.pw = w;
    this.ph = h;
    this.panel = new ChromePanel(chrome, w, h);
    this.cap = label(caption, h * 0.19, { color: 0xd9c8ef, strokeW: 2 });
    this.cap.anchor.set(0.5, 0);
    this.value = new LootText(loot, { height: h * 0.36, align: 'center' });
    this.addChild(this.panel, this.cap, this.value);
    this.place(w, h);
  }
  private place(w: number, h: number): void {
    this.cap.position.set(w / 2, h * 0.16);
    this.value.position.set(w / 2, h * 0.42);
  }
  resize(w: number, h: number): void {
    this.pw = w;
    this.ph = h;
    this.panel.resize(w, h);
    this.cap.style.fontSize = h * 0.19;
    this.value.setHeight(h * 0.36);
    this.place(w, h);
    this.fit();
  }
  /** Set the value AND keep it inside the plaque — a long amount (1,000,000.99)
   *  must never overflow the chrome (Stake round 1: "text is overflowing"). */
  setValue(text: string): void {
    this.value.setText(text);
    this.fit();
  }
  private fit(): void {
    const maxW = this.pw * 0.88;
    const tw = this.value.textWidth;
    this.value.scale.set(tw > 0 && tw > maxW ? maxW / tw : 1);
  }
  setCaption(t: string): void {
    this.cap.text = t;
  }
}

export class PixiHud {
  readonly view = new Container();

  private tex: HudTextures;
  private loot: LootFont;
  private actions = new Map<HudAction, () => void>();

  // top bar
  private topBar = new Container();
  private logo = new Sprite();
  private balancePlaque!: ReadoutPlaque;
  private lastWinPlaque!: ReadoutPlaque;
  private netText = label('', 12, { color: MINT });
  private sessionText = label('', 12, { color: 0xd9c8ef });
  private btnInfo!: PaintedButton;
  private btnSound!: PaintedButton;
  private btnMenu!: PaintedButton;

  // controls band
  private controls = new Container();
  private controlsBack = new Graphics();
  private btnAuto!: PaintedButton;
  private btnTurbo!: PaintedButton;
  private btnBetMinus!: PaintedButton;
  private btnBetPlus!: PaintedButton;
  private betPlaque!: ReadoutPlaque;
  private spin!: PaintedButton;
  private bonusPill!: PillButton;

  // overlays
  private winPlaque!: ReadoutPlaque;
  private vaultPanel = new Container();
  private vaultChrome!: ChromePanel;
  private vaultCaption!: Text;
  private vaultDigit!: LootText;
  private jackpotPlaques = new Map<JackpotTier, Sprite>();
  private vaultAlarmT0 = 0;
  private vaultAlarm = false;
  private getaway = new Container();
  private getawayFill = new Graphics();
  private getawayFillH = 0;
  private getawayLevel = 0;
  private fsBadge = new Container();
  private fsBadgeChrome!: ChromePanel;
  private fsText!: Text;
  private fsMultText!: LootText;
  private flashText!: Text;
  private flashTimer: number | null = null;

  // geometry (CSS px == Pixi units)
  private W = 720;
  private H = 1280;
  private u = 1;
  private ctrlH = 120;
  private topH = 60;
  private vaultVisible = false;
  private compact = false;
  private hidden = new Set<HudAction>();
  // vault panel dock: a bottom band in portrait, a side column in landscape —
  // landscape (incl. Popout-S) has no spare height for a band, which is how the
  // respin counter ended up covering the bottom row (Stake round 3 #2).
  private vaultVertical = false;
  private vaultW = 0; // reserved board width when side-docked
  private vaultH = 0; // reserved board height when bottom-docked
  private relayout: (() => void) | null = null;

  constructor(tex: HudTextures, loot: LootFont) {
    this.tex = tex;
    this.loot = loot;
    this.build();
  }

  onAction(a: HudAction, cb: () => void): void {
    this.actions.set(a, cb);
  }
  /** Boot registers the full stage relayout so the HUD can re-clamp the board when
   *  a cluster appears or disappears mid-round (the vault panel). */
  onRelayout(cb: () => void): void {
    this.relayout = cb;
  }
  private fire(a: HudAction): void {
    this.actions.get(a)?.();
  }

  private build(): void {
    const { tex } = this;
    // --- top bar ---
    this.logo.texture = tex.logo;
    this.balancePlaque = new ReadoutPlaque(tex.chrome, this.loot, sw('BALANCE'), 170, 52);
    this.lastWinPlaque = new ReadoutPlaque(tex.chrome, this.loot, sw('LAST WIN'), 150, 52);
    this.btnInfo = new PaintedButton({ idle: tex.btnInfo, size: 44 });
    this.btnSound = new PaintedButton({ idle: tex.btnSound, size: 44 });
    this.btnMenu = new PaintedButton({ idle: tex.btnMenu, size: 44 });
    this.btnInfo.onTap = () => this.fire('info');
    this.btnSound.onTap = () => this.fire('sound');
    this.btnMenu.onTap = () => this.fire('menu');
    this.netText.visible = false;
    this.sessionText.visible = false;
    this.topBar.addChild(
      this.logo, this.balancePlaque, this.lastWinPlaque,
      this.btnInfo, this.btnSound, this.btnMenu, this.netText, this.sessionText,
    );

    // --- controls ---
    this.btnAuto = new PaintedButton({ idle: tex.btnAuto, size: 58 });
    this.btnTurbo = new PaintedButton({ idle: tex.btnTurbo, size: 58 });
    this.btnBetMinus = new PaintedButton({ idle: tex.btnBetMinus, size: 46 });
    this.btnBetPlus = new PaintedButton({ idle: tex.btnBetPlus, size: 46 });
    this.betPlaque = new ReadoutPlaque(tex.chrome, this.loot, sw('PLAY'), 110, 52);
    this.spin = new PaintedButton({
      idle: tex.spinIdle, press: tex.spinPress, disabled: tex.spinDisabled, size: 108,
      glowColor: GOLD,
    });
    this.bonusPill = new PillButton(tex.chrome, sw('GET BONUS'), 128, 50);
    this.btnAuto.onTap = () => this.fire('auto');
    this.btnTurbo.onTap = () => this.fire('turbo');
    this.btnBetMinus.onTap = () => this.fire('betDown');
    this.btnBetPlus.onTap = () => this.fire('betUp');
    this.spin.onTap = () => this.fire('spin');
    this.bonusPill.onTap = () => this.fire('bonus');
    this.controls.addChild(
      this.controlsBack, this.btnAuto, this.btnBetMinus, this.betPlaque,
      this.btnBetPlus, this.spin, this.bonusPill, this.btnTurbo,
    );

    // --- win plaque ---
    this.winPlaque = new ReadoutPlaque(this.tex.chrome, this.loot, sw('WIN'), 190, 56);
    this.winPlaque.alpha = 0.5;

    // --- vault panel ---
    this.vaultChrome = new ChromePanel(tex.chrome, 560, 104);
    this.vaultCaption = label('RESPINS', 22, { color: 0xd9c8ef });
    this.vaultDigit = new LootText(this.loot, { height: 34, align: 'center' });
    this.vaultPanel.addChild(this.vaultChrome, this.vaultCaption, this.vaultDigit);
    const tiers: JackpotTier[] = ['mini', 'minor', 'major', 'grand'];
    const pt: Record<JackpotTier, Texture> = {
      mini: tex.plaqueMini, minor: tex.plaqueMinor, major: tex.plaqueMajor, grand: tex.plaqueGrand,
    };
    for (const t of tiers) {
      const s = new Sprite(pt[t]);
      s.anchor.set(0.5);
      s.alpha = 0.42;
      s.tint = 0x9a8fae;
      this.jackpotPlaques.set(t, s);
      this.vaultPanel.addChild(s);
    }
    this.vaultPanel.visible = false;

    // --- getaway sack (cosmetic) ---
    const sackChrome = new ChromePanel(tex.chrome, 30, 300);
    sackChrome.label = 'sackChrome';
    const coinCap = new Sprite(tex.coin);
    coinCap.anchor.set(0.5);
    coinCap.label = 'coinCap';
    this.getaway.addChild(sackChrome, this.getawayFill, coinCap); // fill ABOVE the plate

    // --- FS badge ---
    this.fsBadgeChrome = new ChromePanel(tex.chrome, 210, 46);
    this.fsText = label('', 18, { color: 0xffffff });
    this.fsMultText = new LootText(this.loot, { height: 22, align: 'left' });
    this.fsBadge.addChild(this.fsBadgeChrome, this.fsText, this.fsMultText);
    this.fsBadge.visible = false;

    // --- flash ---
    this.flashText = label('', 44, { color: 0xfff3e0, strokeW: 7 });
    this.flashText.anchor.set(0.5);
    this.flashText.visible = false;

    this.view.addChild(
      this.getaway, this.vaultPanel, this.winPlaque, this.fsBadge,
      this.topBar, this.controls, this.flashText,
    );
    this.view.eventMode = 'static';
  }

  // ============================ layout ============================

  layout(w: number, h: number): void {
    this.W = w;
    this.H = h;
    const qs = new URLSearchParams(location.search);
    this.compact = w <= 480 || h <= 620 || qs.get('device') === 's';
    document.body.classList.toggle('popout', this.compact);
    // The HUD unit was authored against 720×1280 PORTRAIT; on a landscape desktop the
    // h/1280 term froze every chip at phone size while the board grew (Stake round 1:
    // "certain elements are too small in the desktop view"). Landscape scales off
    // h/720 instead so the HUD grows with the stage (1080p → u≈1.5).
    const landscape = w > h;
    const u = (this.u =
      Math.max(
        0.5,
        landscape ? Math.min(w / 720, h / 720, 1.9) : Math.min(w / 720, h / 1280, 1.25),
      ) * (this.compact ? 0.82 : 1));

    // --- top bar ---
    const safeT = 6;
    const logoH = (this.compact ? 30 : 46) * u * 1.35;
    const lk = logoH / this.tex.logo.height;
    this.logo.scale.set(lk);
    this.logo.position.set(10, safeT);
    const iconS = (this.compact ? 34 : 44) * u;
    this.btnInfo.setBaseScale(iconS / 44);
    this.btnSound.setBaseScale(iconS / 44);
    this.btnMenu.setBaseScale(iconS / 44);
    this.btnMenu.position.set(w - iconS * 0.7 - 8, safeT + logoH / 2);
    this.btnSound.position.set(w - iconS * 1.85 - 8, safeT + logoH / 2);
    this.btnInfo.position.set(w - iconS * 3.0 - 8, safeT + logoH / 2);
    // centered plaques between logo and icons
    const pw = Math.min(180 * u, w * 0.24);
    const ph = 54 * u;
    this.balancePlaque.resize(pw, ph);
    this.lastWinPlaque.resize(pw * 0.88, ph);
    const spaceL = this.logo.x + this.tex.logo.width * lk + 10;
    const spaceR = this.btnInfo.x - iconS * 0.7;
    const cx = (spaceL + spaceR) / 2;
    const totalPW = pw + pw * 0.88 + 10 * u;
    this.balancePlaque.position.set(cx - totalPW / 2, safeT + (logoH - ph) / 2);
    this.lastWinPlaque.position.set(cx - totalPW / 2 + pw + 10 * u, safeT + (logoH - ph) / 2);
    this.netText.position.set(cx - totalPW / 2, safeT + logoH + 2);
    this.sessionText.position.set(cx, safeT + logoH + 2);
    const extras = this.netText.visible || this.sessionText.visible ? 16 * u : 0;
    this.topH = safeT + Math.max(logoH, ph) + 8 + extras;

    // --- controls band ---
    // compact floors are tuned so a 4-row board still FITS at Popout-S 400×225
    this.ctrlH = Math.max(this.compact ? 58 : 84, Math.min(h * 0.15, 150 * u));
    const cy = h - this.ctrlH / 2;
    this.controlsBack
      .clear()
      .rect(0, h - this.ctrlH - 14 * u, w, this.ctrlH + 14 * u)
      .fill({ color: INK, alpha: 0.0 }); // hit-area only; art carries the visuals
    const spinS = Math.max(this.compact ? 50 : 80, Math.min(108 * u * 1.35, 190));
    this.spin.setBaseScale(spinS / 108);
    this.spin.position.set(w / 2, cy);
    const secS = (this.compact ? 40 : 56) * u * 1.2;
    this.btnAuto.setBaseScale(secS / 58);
    this.btnTurbo.setBaseScale(secS / 58);
    this.btnAuto.position.set(secS * 0.75 + 6, cy);
    this.btnTurbo.position.set(w - secS * 0.75 - 6, cy);
    // bet cluster between AUTO and SPIN
    const bw = Math.min(112 * u, w * 0.17);
    const bh = 52 * u;
    this.betPlaque.resize(bw, bh);
    const betCx = (this.btnAuto.x + secS * 0.6 + this.spin.x - spinS * 0.62) / 2;
    this.betPlaque.position.set(betCx - bw / 2, cy - bh / 2);
    const stepS = (this.compact ? 30 : 40) * u * 1.15;
    this.btnBetMinus.setBaseScale(stepS / 46);
    this.btnBetPlus.setBaseScale(stepS / 46);
    this.btnBetMinus.position.set(betCx - bw / 2 - stepS * 0.62, cy);
    this.btnBetPlus.position.set(betCx + bw / 2 + stepS * 0.62, cy);
    // GET BONUS between SPIN and TURBO
    const pillW = Math.min(140 * u, w * 0.2);
    const pillH = 50 * u;
    this.bonusPill.resize(pillW, pillH);
    this.bonusPill.position.set(
      (this.spin.x + spinS * 0.62 + this.btnTurbo.x - secS * 0.6) / 2,
      cy,
    );

    // --- win plaque (reserved zone above controls) ---
    const wpW = Math.min(210 * u, w * 0.4);
    const wpH = 56 * u;
    this.winPlaque.resize(wpW, wpH);
    this.winPlaque.position.set(w / 2 - wpW / 2, h - this.ctrlH - wpH - 8 * u);

    // --- vault panel (respins + jackpot ladder) ---
    // PORTRAIT keeps the painted band under the board (the board is width-clamped
    // there, so reserving the strip costs it nothing). LANDSCAPE — desktop, laptop
    // and Popout-S alike — docks it as a column in the empty band beside the reels:
    // a band would have to eat a third of the board's height (round 3 #2).
    const tiers: JackpotTier[] = ['mini', 'minor', 'major', 'grand'];
    this.vaultVertical = landscape;
    if (this.vaultVertical) {
      this.vaultH = 0;
      const vw = (this.vaultW = Math.max(58, Math.min(150 * u, w * 0.15)));
      const top = this.availTop();
      const vh = Math.max(90, Math.min(this.availBottom() - top, 330 * u));
      // thin the painted bevel with the column, then keep every element inside it
      const chromeScale = Math.max(0.16, Math.min(1, vw / 330));
      this.vaultChrome.resize(vw, vh, chromeScale);
      this.vaultPanel.position.set(w - vw - 6, top);
      const bevel = this.vaultChrome.inset * chromeScale;
      const capS = Math.min(17 * u, vw * 0.2);
      this.vaultCaption.style.fontSize = capS;
      this.vaultCaption.position.set(vw / 2 - this.vaultCaption.width / 2, bevel * 0.55);
      const digitH = Math.min(30 * u, vh * 0.13);
      this.vaultDigit.setHeight(digitH);
      this.vaultDigit.position.set(vw / 2, bevel * 0.55 + capS * 1.15);
      const ladderTop = bevel * 0.55 + capS * 1.15 + digitH * 1.3;
      const slotH = Math.max(8, (vh - bevel * 0.9 - ladderTop) / 4);
      tiers.forEach((t, i) => {
        const s = this.jackpotPlaques.get(t)!;
        const k = Math.min((vw - bevel * 1.4) / s.texture.width, (slotH * 0.84) / s.texture.height);
        s.scale.set(k);
        s.position.set(vw / 2, ladderTop + slotH * (i + 0.5));
      });
    } else {
      this.vaultW = 0;
      const vw = Math.min(560 * u, w - 20);
      const vh = (this.vaultH = 104 * u);
      this.vaultChrome.resize(vw, vh);
      this.vaultPanel.position.set(w / 2 - vw / 2, h - this.ctrlH - wpH - 8 * u - vh - 6 * u);
      this.vaultCaption.style.fontSize = 20 * u;
      this.vaultCaption.position.set(vw * 0.32 - this.vaultCaption.width / 2, vh * 0.12);
      this.vaultDigit.setHeight(30 * u);
      this.vaultDigit.position.set(vw * 0.66, vh * 0.10);
      tiers.forEach((t, i) => {
        const s = this.jackpotPlaques.get(t)!;
        const tw = (vw - 40 * u) / 4;
        const k = Math.min(tw / s.texture.width, (vh * 0.4) / s.texture.height);
        s.scale.set(k);
        s.position.set(20 * u + tw * (i + 0.5), vh * 0.68);
      });
    }

    // --- getaway sack ---
    const sackH = h * 0.32;
    const sackW = (this.compact ? 18 : 28) * u;
    const sc = this.getaway.getChildByLabel('sackChrome') as ChromePanel;
    sc.resize(sackW, sackH);
    const cap = this.getaway.getChildByLabel('coinCap') as Sprite;
    const ck = (sackW * 1.4) / cap.texture.width;
    cap.scale.set(ck);
    cap.position.set(sackW / 2, 0);
    this.getaway.position.set(6, h * 0.30);
    this.getawayFillH = sackH;
    this.redrawGetaway();
    this.redrawGetaway();

    // --- fs badge ---
    const fbW = 215 * u;
    const fbH = 44 * u;
    this.fsBadgeChrome.resize(fbW, fbH);
    this.fsText.style.fontSize = 17 * u;
    this.fsText.position.set(14 * u, fbH * 0.24);
    this.fsMultText.setHeight(20 * u);
    this.fsMultText.position.set(fbW - 62 * u, fbH * 0.26);
    this.fsBadge.position.set(w - fbW - 8, this.topH + 6);

    // --- flash ---
    this.flashText.style.fontSize = Math.min(46 * u * 1.3, w * 0.08);
    this.flashText.position.set(w / 2, h * 0.30);
  }

  // ---- measured free space around the painted clusters (complaint #6) ----
  private padU(): number {
    return this.compact ? 6 : 12;
  }
  private availTop(): number {
    return this.topH + (this.fsBadge.visible ? 52 * this.u : 0) + this.padU();
  }
  private availBottom(): number {
    // controls + win plaque, plus the vault band when it is docked at the bottom
    let b = this.H - this.ctrlH - 56 * this.u - 8 * this.u - this.padU();
    if (this.vaultVisible && !this.vaultVertical) b -= this.vaultH + 6 * this.u + this.padU();
    return b;
  }
  private availLeft(): number {
    return Math.max(this.padU(), this.getaway.x + 30 * this.u + this.padU());
  }
  private availRight(): number {
    const vault = this.vaultVisible && this.vaultVertical ? this.vaultW + 6 + this.padU() : 0;
    return this.W - this.padU() - vault;
  }

  /** Board clamped between MEASURED painted clusters (complaint #6). */
  computeBoard(): BoardRect {
    const availTop = this.availTop();
    const availBottom = this.availBottom();
    const availLeft = this.availLeft();
    const availRight = this.availRight();
    const availW = Math.max(80, availRight - availLeft);
    const availH = Math.max(80, availBottom - availTop);
    const gap = this.compact ? 4 : Math.max(4, Math.round(Math.min(availW, availH) * 0.015));
    const cap = this.compact ? 96 : 168;
    // the compact floor has to be small enough that 4 rows fit inside a 225px-tall
    // popout — a 24px floor forced the grid to overflow its own frame (round 3 #3)
    const cell = Math.max(
      this.compact ? 14 : 24,
      Math.floor(Math.min((availW - (COLS - 1) * gap) / COLS, (availH - (ROWS - 1) * gap) / ROWS, cap)),
    );
    const gridW = COLS * cell + (COLS - 1) * gap;
    const gridH = ROWS * cell + (ROWS - 1) * gap;
    return {
      x: Math.round(availLeft + (availW - gridW) / 2),
      y: Math.round(availTop + (availH - gridH) / 2),
      cell,
      gap,
    };
  }

  mascotDock(board: BoardRect): { x: number; y: number; scale: number } {
    // §5: docked beside/behind the reels, never over the grid — over the background,
    // behind the reel layer (mascotLayer sits under reels.view, so any overlap with
    // the opaque frame backboard is clipped and never shows over the grid).
    //
    // There are TWO candidate pockets. In PORTRAIT the room is the sand strip BELOW
    // the frame; in LANDSCAPE/DESKTOP the grid squares up and near-fills the height,
    // leaving that strip ~0 but opening a wide empty SIDE column beside the reels.
    // The old dock only ever used the bottom strip, so on wide aspects it clamped to
    // the floor scale and placed the actor inside the grid's x-range → crushed to a
    // sliver and hidden behind the backboard (the reported "missing in landscape").
    // Pick whichever pocket yields the larger, clearly-visible mascot.
    const RIG = 800; // rig authoring box (rig_data canvas = [800,800]; Spine matches)
    const gridW = COLS * board.cell + (COLS - 1) * board.gap;
    const gridH = ROWS * board.cell + (ROWS - 1) * board.gap;
    const gridLeft = board.x;
    const gridRight = board.x + gridW;
    const gridTop = board.y;
    const gridBottom = board.y + gridH;
    const frameBottom = gridBottom + Math.max(10, board.cell * 0.16) + 8;
    const winPlaqueTop = this.H - this.ctrlH - 56 * this.u - 8 * this.u;

    // Candidate A — bottom pocket (portrait): strip between frame bottom and WIN plaque.
    const bottomPocketH = Math.max(0, winPlaqueTop - frameBottom - 6);
    const bottomScale =
      Math.min((Math.min(this.W, this.H) * 0.34) / RIG, bottomPocketH / RIG) * 1.35;

    // Candidate B — side column (landscape/desktop): empty band beside the reels.
    const gaugeRight = this.getaway.x + 30 * this.u + 8; // clear the getaway sack
    const leftColW = Math.max(0, gridLeft - gaugeRight);
    const vaultCol = this.vaultVisible && this.vaultVertical ? this.vaultW + 6 : 0;
    const rightColW = Math.max(0, this.W - gridRight - 8 - vaultCol);
    const onLeft = leftColW >= rightColW * 0.6; // strong left preference (owner: mascot lives left)
    const colW = onLeft ? leftColW : rightColW;
    const colH = frameBottom - gridTop; // may stand the full grid height
    // rig is ~0.52× as wide as tall; keep a margin inside the column both ways.
    // Owner-tuned desktop framing: BIGGER, feet dangling off the bottom of the
    // screen, body visible down to ~1/3 into the pants (rig y≈640/800), shifted
    // left in the column; tail + upper body stay fully visible.
    const sideScale = Math.min((colW * 1.12) / (RIG * 0.52), (colH * 1.05) / RIG);

    if (colW >= 90 && sideScale > bottomScale) {
      const scale = sideScale;
      const bodyHalf = RIG * 0.52 * scale * 0.5;
      const colCenter = onLeft ? gaugeRight + colW / 2 : gridRight + colW / 2;
      const x = onLeft
        ? Math.max(Math.min(colCenter - colW * 0.10, gridLeft - bodyHalf - 2), bodyHalf * 0.62)
        : Math.min(Math.max(colCenter + colW * 0.10, gridRight + bodyHalf + 2), this.W - bodyHalf * 0.62);
      // feet pushed below the screen edge: bottom cutoff lands ~rig y640 (1/3 of pants)
      const y = this.H + RIG * scale * 0.2;
      return { x, y, scale };
    }

    // Portrait (owner-tuned): BIG BUST — face + upper torso only, hat top slightly
    // clipped behind the board frame (mascotLayer renders under the reel layer),
    // anchored bottom-right behind the HUD buttons.
    const bustVisible = 450; // rig px from hat top (~24) to mid-torso cutoff (~474)
    const scale = Math.min(
      (this.H - frameBottom + 26 * this.u) / bustVisible,
      (this.W * 0.66) / (RIG * 0.52),
    );
    const bodyHalf = RIG * 0.52 * scale * 0.5;
    // owner: LEFT side (tail wags into view), raised ~5% so the hat tucks behind the board
    const x = bodyHalf * 0.78;
    const y = this.H + (RIG - 474) * scale - this.H * 0.05;
    return { x, y, scale };
  }

  // ============================ readouts ============================

  setBalance(n: number): void {
    this.balancePlaque.setValue(moneyBal(n));
  }
  setBet(n: number): void {
    this.betPlaque.setValue(moneyBal(n));
  }
  setLastWin(n: number, bet: number): void {
    this.lastWinPlaque.setValue(n > 0 ? moneyWin(n, bet) : moneyBal(0));
  }
  setWinDisplay(n: number, bet: number): void {
    this.winPlaque.setValue(moneyWin(n, bet));
    this.winPlaque.alpha = n > 0 ? 1 : 0.5;
  }
  resetWin(): void {
    this.winPlaque.setValue(moneyBal(0));
    this.winPlaque.alpha = 0.5;
  }
  setNet(net: number): void {
    this.netText.text = (net >= 0 ? '+' : '−') + moneyBal(Math.abs(net));
  }
  showNet(on: boolean): void {
    this.netText.visible = on;
  }
  setSessionTime(t: string): void {
    this.sessionText.text = t;
  }
  showSession(on: boolean): void {
    this.sessionText.visible = on;
  }

  // ============================ controls state ============================

  setSpinEnabled(on: boolean): void {
    this.spin.setEnabled(on);
  }
  setSpinState(state: 'idle' | 'press' | 'disabled'): void {
    if (state === 'disabled') this.spin.setEnabled(false);
    else {
      this.spin.setEnabled(true);
      this.spin.setPressedVisual(state === 'press');
    }
  }
  setBetEnabled(down: boolean, up: boolean): void {
    this.btnBetMinus.setEnabled(down);
    this.btnBetPlus.setEnabled(up);
  }
  setBonusEnabled(on: boolean): void {
    this.bonusPill.setEnabled(on);
  }
  setAutoCount(n: number): void {
    this.btnAuto.setBadge(n > 0 ? String(n) : null);
  }
  setTurboOn(on: boolean): void {
    this.btnTurbo.setToggled(on, MINT);
  }
  setSoundMuted(m: boolean): void {
    this.btnSound.alpha = m ? 0.55 : 1;
  }
  hideControl(a: HudAction): void {
    this.hidden.add(a);
    const map: Partial<Record<HudAction, Container>> = {
      turbo: this.btnTurbo,
      auto: this.btnAuto,
      bonus: this.bonusPill,
    };
    const el = map[a];
    if (el) el.visible = false;
  }

  // ============================ overlays ============================

  flashMessage(text: string, ms = 1600): void {
    this.flashText.text = sw(text);
    this.flashText.visible = true;
    this.flashText.scale.set(0.7);
    const t0 = performance.now();
    const pop = (now: number) => {
      if (this.flashText.destroyed) return;
      const p = Math.min(1, (now - t0) / 180);
      const c1 = 1.70158;
      const e = 1 + (c1 + 1) * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
      this.flashText.scale.set(0.7 + 0.3 * e);
      if (p < 1) requestAnimationFrame(pop);
    };
    requestAnimationFrame(pop);
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => (this.flashText.visible = false), ms);
  }

  showVaultPanel(on: boolean): void {
    const changed = this.vaultVisible !== on;
    this.vaultVisible = on;
    this.vaultPanel.visible = on;
    if (!on) this.vaultAlarm = false;
    // re-clamp the board around the panel: without this the counter simply landed
    // on top of the bottom row for the whole feature (Stake round 3 #2)
    if (changed) this.relayout?.();
  }
  setVaultRespins(n: number, alarm = false): void {
    this.vaultDigit.setText(String(n));
    if (alarm && !this.vaultAlarm) {
      this.vaultAlarm = true;
      this.vaultAlarmT0 = performance.now();
      this.alarmPulse();
    }
    if (!alarm) this.vaultAlarm = false;
  }
  private alarmPulse(): void {
    if (!this.vaultAlarm || this.vaultPanel.destroyed) {
      this.vaultChrome.nine.tint = 0xffffff;
      return;
    }
    const t = (performance.now() - this.vaultAlarmT0) / 1000;
    const k = 0.5 + 0.5 * Math.sin(t * 2 * Math.PI * 1.4);
    this.vaultChrome.nine.tint = 0xffffff - Math.round(0x50 * k) * 0x100 - Math.round(0x60 * k); // pull G+B → red
    requestAnimationFrame(() => this.alarmPulse());
  }
  lightJackpot(tier: JackpotTier): void {
    const s = this.jackpotPlaques.get(tier);
    if (!s) return;
    s.alpha = 1;
    s.tint = 0xffffff;
    // celebratory pop
    const base = s.scale.x;
    const t0 = performance.now();
    const pop = (now: number) => {
      if (s.destroyed) return;
      const p = Math.min(1, (now - t0) / 300);
      s.scale.set(base * (1 + 0.35 * Math.sin(Math.PI * p)));
      if (p < 1) requestAnimationFrame(pop);
    };
    requestAnimationFrame(pop);
  }
  resetVaultLadder(): void {
    for (const s of this.jackpotPlaques.values()) {
      s.alpha = 0.42;
      s.tint = 0x9a8fae;
    }
    this.vaultAlarm = false;
    this.vaultChrome.nine.tint = 0xffffff;
  }
  meterScreenPos(): { x: number; y: number } {
    const b = this.vaultPanel.getBounds();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }

  setGetaway(fill: number): void {
    this.getawayLevel = Math.max(0, Math.min(1, fill));
    this.redrawGetaway();
  }
  private redrawGetaway(): void {
    const sackW = (this.compact ? 18 : 28) * this.u;
    const h = this.getawayFillH * this.getawayLevel;
    this.getawayFill
      .clear()
      .roundRect(3, this.getawayFillH - h + 3, sackW - 6, Math.max(0, h - 6), sackW * 0.3)
      .fill({ color: GOLD, alpha: 0.92 });
  }

  setFsBadge(spins: number | null, mult: number): void {
    this.fsBadge.visible = true;
    if (spins != null) this.fsText.text = sw(`${spins} FREE SPINS`);
    this.fsMultText.setText(`×${mult}`);
  }
  hideFsBadge(): void {
    this.fsBadge.visible = false;
  }

  get fsBadgeVisible(): boolean {
    return this.fsBadge.visible;
  }
}
