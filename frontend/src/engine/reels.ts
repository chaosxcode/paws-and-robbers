/**
 * 5×4 reel engine (GAME-SPEC §3). Column-major board; rAF-driven churn + staggered
 * stops with anticipation extension. Symbols render the real token art (fallback
 * colored tokens only if a texture is missing). Painted chrome frame + backboard +
 * drop shadow around the grid; win-cell white flash; per-column pitched stop cues
 * quantized to the 110-BPM music grid.
 *
 * Cadence: spin-up, per-reel stop stagger [0,120,240,360,480]ms + a 40–80ms breath
 * before reel 5; land squash (y≈0.85, x≈1.10) → elastic settle. Anticipation: an
 * un-stopped flagged reel slows to ~1/3 and recolours Mint, delay ladder
 * [0,0,120,250,400]ms, +600ms hold before the final reel when the score is high.
 */
import { Container, Graphics, NineSliceSprite, Sprite, Text, Texture } from 'pixi.js';
import { COLS, ROWS, SymbolId, cellIdx } from '../books';
import { raf, easeOutBack, timing, ms } from '../anim';
import { audio, BEAT_MS } from '../audio';
import { LootFont, LootText } from '../ui/lootfont';

const PALETTE = {
  gold: 0xffc63b,
  coral: 0xff6b5c,
  grape: 0x6a3fd6,
  mint: 0x2bd9c0,
  magenta: 0xff4fa3,
  ink: 0x241a2e,
  cream: 0xfff3e0,
};

// Fallback token colors so the grid reads if a texture is missing (on-theme).
const SYM_COLOR: Record<SymbolId, number> = {
  W: PALETTE.gold,
  H1: 0xffb020,
  H2: PALETTE.mint,
  H3: PALETTE.coral,
  H4: 0x9d7bff,
  H5: 0x6fd0ff,
  L1: 0xffd24a,
  L2: 0x53d98f,
  L3: 0xff7a7a,
  L4: 0x5aa9ff,
  SC: PALETTE.magenta,
  CN: PALETTE.gold,
  MD: PALETTE.grape,
};

const SYM_LABEL: Record<SymbolId, string> = {
  W: 'W', H1: 'H1', H2: 'H2', H3: 'H3', H4: 'H4', H5: 'H5',
  L1: 'L1', L2: 'L2', L3: 'L3', L4: 'L4', SC: 'SC', CN: '$', MD: 'MD',
};

const SPIN_POOL: SymbolId[] = ['H1', 'H2', 'H3', 'H4', 'H5', 'L1', 'L2', 'L3', 'L4', 'W'];

class ReelCell extends Container {
  private bg = new Graphics();
  private sprite = new Sprite();
  private txt: Text;
  private ring = new Graphics();
  // sticky vault value badge (Stake round 3 #1: the coin's multiplier must stay
  // readable for the WHOLE feature, not just the beat it locks)
  private badgePlate = new Graphics();
  private badgeText: LootText | null = null;
  private badgeLabel: string | null = null;
  private ringColor: number | null = null;
  sym: SymbolId = 'L1';
  locked = false;
  private cell = 100;

  constructor(
    private texOf: (s: SymbolId) => Texture | null,
    private loot: LootFont | null,
  ) {
    super();
    this.sprite.anchor.set(0.5);
    this.txt = new Text({
      text: '',
      style: { fontFamily: 'Baloo 2, system-ui, sans-serif', fontSize: 34, fontWeight: '700', fill: 0x241a2e },
    });
    this.txt.anchor.set(0.5);
    this.addChild(this.bg, this.sprite, this.txt, this.ring, this.badgePlate);
  }

  resize(cell: number): void {
    this.cell = cell;
    this.redraw();
    this.outline(this.ringColor); // the ring is cell-sized — re-stroke it, don't drop it
    this.drawBadge();
  }

  /** Sticky value plate on a locked coin — `null` clears it. */
  setBadge(text: string | null): void {
    this.badgeLabel = text;
    this.drawBadge();
  }

  private drawBadge(): void {
    const c = this.cell;
    if (!this.badgeLabel) {
      this.badgePlate.clear();
      if (this.badgeText) this.badgeText.visible = false;
      return;
    }
    const h = Math.max(9, c * 0.27);
    const cy = c * 0.29;
    if (!this.badgeText && this.loot) {
      this.badgeText = new LootText(this.loot, { height: h * 0.74, align: 'center' });
      this.addChild(this.badgeText);
    }
    let w = c * 0.62;
    const t = this.badgeText;
    if (t) {
      t.visible = true;
      t.setHeight(h * 0.74);
      t.setText(this.badgeLabel);
      const maxW = c * 0.88;
      const k = t.textWidth > maxW ? maxW / t.textWidth : 1;
      t.scale.set(k);
      t.position.set(0, cy - h * 0.37 * k);
      w = Math.min(c * 0.98, t.textWidth * k + h * 0.5);
    }
    this.badgePlate
      .clear()
      .roundRect(-w / 2, cy - h / 2, w, h, h * 0.42)
      .fill({ color: 0x1b1226, alpha: 0.86 })
      .stroke({ width: Math.max(1, c * 0.022), color: PALETTE.gold, alpha: 0.95 });
  }

  setSymbol(s: SymbolId): void {
    this.sym = s;
    this.redraw();
  }

  private redraw(): void {
    const c = this.cell;
    const tex = this.texOf(this.sym);
    if (tex) {
      this.sprite.texture = tex;
      this.sprite.visible = true;
      const scale = (c * 0.9) / Math.max(tex.width, tex.height);
      this.sprite.scale.set(scale);
      this.bg.clear().roundRect(-c / 2 + 3, -c / 2 + 3, c - 6, c - 6, c * 0.14).fill({ color: 0x2c2140, alpha: 0.35 });
      this.txt.visible = false;
    } else {
      this.sprite.visible = false;
      const label = SYM_LABEL[this.sym] as string | undefined;
      if (label == null) {
        // unknown/blank filler (math 'BL' on coin-trigger boards) — dim empty tile,
        // never a crash (Text.text must never be undefined).
        this.txt.visible = false;
        this.bg
          .clear()
          .roundRect(-c / 2 + 3, -c / 2 + 3, c - 6, c - 6, c * 0.16)
          .fill({ color: 0x2c2140, alpha: 0.5 });
      } else {
        this.txt.visible = true;
        this.txt.text = label;
        this.txt.style.fontSize = Math.round(c * 0.34);
        this.bg
          .clear()
          .roundRect(-c / 2 + 3, -c / 2 + 3, c - 6, c - 6, c * 0.16)
          .fill({ color: SYM_COLOR[this.sym] ?? 0x2c2140 })
          .stroke({ width: Math.max(2, c * 0.03), color: 0x241a2e, alpha: 0.55 });
      }
    }
  }

  outline(color: number | null): void {
    const c = this.cell;
    this.ringColor = color;
    if (color == null) {
      this.ring.clear();
      return;
    }
    this.ring
      .clear()
      .roundRect(-c / 2 + 2, -c / 2 + 2, c - 4, c - 4, c * 0.16)
      .stroke({ width: Math.max(3, c * 0.05), color, alpha: 0.95 });
  }

  highlight(on: boolean): void {
    this.outline(on ? 0xffffff : null);
    this.zIndex = on ? 5 : 0;
  }

  setLocked(on: boolean): void {
    this.locked = on;
    this.outline(on ? PALETTE.gold : null);
  }
}

export interface SpinOptions {
  anticipation?: number[]; // per-reel: >0 extends & recolours
  turbo?: boolean;
}

export class ReelEngine {
  readonly view = new Container();
  private grid = new Container();
  private cells: ReelCell[][] = []; // [col][row]
  private symTex = new Map<SymbolId, Texture>();
  private cell = 100;
  private gap = 8;
  x = 0;
  y = 0;
  // painted board chrome (§5 juice pass): drop shadow + dark backboard + 9-slice frame
  private boardShadow = new Graphics();
  private backboard = new Graphics();
  private frame: NineSliceSprite | null = null;
  private flashLayer = new Container();

  constructor(private loot: LootFont | null = null) {
    this.view.addChild(this.boardShadow, this.backboard);
    this.view.addChild(this.grid);
    this.view.addChild(this.flashLayer);
    this.grid.sortableChildren = true;
    for (let col = 0; col < COLS; col++) {
      this.cells[col] = [];
      for (let row = 0; row < ROWS; row++) {
        const c = new ReelCell((s) => this.symTex.get(s) ?? null, this.loot);
        // idle boot board: a natural scatter, never a uniform wall of one symbol
        c.sym = SPIN_POOL[(col * 7 + row * 3 + ((col * row) % 2)) % SPIN_POOL.length];
        this.grid.addChild(c);
        this.cells[col][row] = c;
      }
    }
  }

  setSymbolTextures(map: Map<SymbolId, Texture>): void {
    this.symTex = map;
    this.forEach((c) => c.setSymbol(c.sym));
  }

  /** Install the painted vault-chrome frame around the board. */
  setChrome(tex: Texture): void {
    if (this.frame) this.frame.destroy();
    const k = tex.width / 512;
    this.frame = new NineSliceSprite({
      texture: tex,
      leftWidth: 46 * k,
      rightWidth: 46 * k,
      topHeight: 44 * k,
      bottomHeight: 44 * k,
    });
    // frame sits behind the symbols but over the backboard
    this.view.addChildAt(this.frame, 2);
    this.layoutChrome();
  }

  private layoutChrome(): void {
    const pad = Math.max(8, this.cell * 0.16);
    const fx = this.x - pad;
    const fy = this.y - pad;
    const fw = this.gridWidth + pad * 2;
    const fh = this.gridHeight + pad * 2;
    if (this.frame) {
      // A 9-slice draws its corners at a FIXED texture-pixel size (46px here), so a
      // small board kept a fat painted bevel that swallowed the outer column/row —
      // the reported "symbols render outside the board frame" in Popout S (round 3).
      // Scale the whole sprite instead and inflate the geometry to compensate: the
      // frame still measures fw×fh, but the bevel now shrinks with the cell.
      const s = Math.max(0.26, Math.min(1, this.cell / 100));
      this.frame.scale.set(s);
      this.frame.position.set(fx, fy);
      this.frame.width = fw / s;
      this.frame.height = fh / s;
    }
    // layered soft drop shadow (3 expanding passes)
    this.boardShadow.clear();
    for (let i = 0; i < 3; i++) {
      const grow = 6 + i * 7;
      this.boardShadow
        .roundRect(fx - grow, fy - grow + 8, fw + grow * 2, fh + grow * 2, 26 + grow)
        .fill({ color: 0x120a18, alpha: 0.16 - i * 0.045 });
    }
    this.backboard
      .clear()
      .roundRect(fx + 4, fy + 4, fw - 8, fh - 8, Math.min(22, this.cell * 0.22))
      .fill({ color: 0x2a1e3f, alpha: 0.92 });
  }

  /** Win-cell white tint flash, 80–120ms (§3 reveal juice). */
  flashCells(cells: number[]): void {
    for (const idx of cells) {
      const col = Math.floor(idx / ROWS);
      const row = idx % ROWS;
      const c = this.cells[col][row];
      const g = new Graphics();
      const s = this.cell;
      g.roundRect(-s / 2 + 3, -s / 2 + 3, s - 6, s - 6, s * 0.16).fill({ color: 0xffffff, alpha: 0.85 });
      g.position.copyFrom(c.position);
      this.flashLayer.addChild(g);
      void raf(
        110,
        (k) => {
          g.alpha = 0.85 * (1 - k);
        },
        { ease: (t) => t, guard: () => !g.destroyed },
      ).then(() => !g.destroyed && g.destroy());
    }
  }

  private forEach(fn: (c: ReelCell, col: number, row: number) => void): void {
    for (let col = 0; col < COLS; col++)
      for (let row = 0; row < ROWS; row++) fn(this.cells[col][row], col, row);
  }

  /** Position the grid so its top-left corner is (x,y), cells sized `cell`. */
  layout(x: number, y: number, cell: number, gap = 8): void {
    this.x = x;
    this.y = y;
    this.cell = cell;
    this.gap = gap;
    this.forEach((c, col, row) => {
      c.resize(cell);
      c.position.set(x + col * (cell + gap) + cell / 2, y + row * (cell + gap) + cell / 2);
    });
    this.layoutChrome();
  }

  get gridWidth(): number {
    return COLS * this.cell + (COLS - 1) * this.gap;
  }
  get gridHeight(): number {
    return ROWS * this.cell + (ROWS - 1) * this.gap;
  }

  /** Instantly show a board (no animation) — for resume/replay pre-roll. */
  setBoard(board: SymbolId[]): void {
    this.forEach((c, col, row) => c.setSymbol(board[cellIdx(col, row)]));
  }

  cellGlobal(idx: number): { x: number; y: number } {
    const col = Math.floor(idx / ROWS);
    const row = idx % ROWS;
    const c = this.cells[col][row];
    return c.getGlobalPosition();
  }

  highlight(cells: number[]): void {
    for (const idx of cells) this.cells[Math.floor(idx / ROWS)][idx % ROWS].highlight(true);
  }
  clearHighlights(): void {
    this.forEach((c) => c.highlight(false));
  }
  paintLocked(cells: number[]): void {
    for (const idx of cells) this.cells[Math.floor(idx / ROWS)][idx % ROWS].setLocked(true);
  }
  clearLocks(): void {
    this.forEach((c) => c.setLocked(false));
  }

  /** Swap ONE cell's art (a cell that locks mid-vault must actually become a coin). */
  setCellSymbol(idx: number, sym: SymbolId): void {
    this.cells[Math.floor(idx / ROWS)][idx % ROWS].setSymbol(sym);
  }

  /** Sticky value plate on a locked coin (`null` clears that cell's plate). */
  setCoinBadge(idx: number, text: string | null): void {
    this.cells[Math.floor(idx / ROWS)][idx % ROWS].setBadge(text);
  }
  clearBadges(): void {
    this.forEach((c) => c.setBadge(null));
  }

  /** Vault respin motion: churn ONLY the unlocked cells briefly with staggered
   *  per-column stops, then restore each cell's pre-churn symbol. Locked coins
   *  never move. (The hold-and-win "always one coin away" beat — §3.) */
  async respinUnlocked(locked: ReadonlySet<number>, turbo = false): Promise<void> {
    const spinUp = turbo ? 90 : 170;
    const step = turbo ? 45 : 85;
    const snap = new Map<number, SymbolId>();
    this.forEach((c, col, row) => {
      const i = cellIdx(col, row);
      if (!locked.has(i)) snap.set(i, c.sym);
    });
    if (snap.size === 0) return;
    audio.playLoop('reel_churn_loop');
    const t0 = performance.now();
    const stopAt = Array.from({ length: COLS }, (_, col) => spinUp + col * step);
    const done = new Array(COLS).fill(false);
    let cycle = 0;
    await new Promise<void>((resolve) => {
      const tick = (now: number) => {
        const el = now - t0;
        cycle++;
        let all = true;
        for (let col = 0; col < COLS; col++) {
          if (done[col]) continue;
          let hasUnlocked = false;
          for (let row = 0; row < ROWS; row++) if (!locked.has(cellIdx(col, row))) hasUnlocked = true;
          if (el >= stopAt[col] || !hasUnlocked) {
            done[col] = true;
            if (hasUnlocked) audio.play(`reel_stop_col${col + 1}`, { overlap: true });
            for (let row = 0; row < ROWS; row++) {
              const i = cellIdx(col, row);
              if (locked.has(i)) continue;
              const c = this.cells[col][row];
              c.setSymbol(snap.get(i)!);
              c.y = this.y + row * (this.cell + this.gap) + this.cell / 2;
              this.landSquash(c);
            }
          } else {
            all = false;
            if (cycle % 2 === 0) {
              for (let row = 0; row < ROWS; row++) {
                const i = cellIdx(col, row);
                if (locked.has(i)) continue;
                const c = this.cells[col][row];
                c.setSymbol(SPIN_POOL[(Math.random() * SPIN_POOL.length) | 0]);
                c.y = this.y + row * (this.cell + this.gap) + this.cell / 2 + (el % 60 < 30 ? -2 : 2);
              }
            }
          }
        }
        if (all) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    audio.stopLoop('reel_churn_loop');
  }

  /** Land the given board with staggered stops + anticipation extension.
   *  Stops are quantized to the 110-BPM music grid (§3) and each column fires
   *  its own pitched vault-bolt clunk; anticipation columns land gold; the last
   *  reel gets the heavy conclusive slam. */
  async spinBoard(board: SymbolId[], opts: SpinOptions = {}): Promise<void> {
    const turbo = opts.turbo ?? timing.turbo;
    const antic = opts.anticipation ?? new Array(COLS).fill(0);
    const spinUp = ms(340, 140);
    // per-reel base stop times
    const step = turbo ? 60 : 130;
    const grid = BEAT_MS / 4; // sixteenth at 110 BPM ≈ 136ms — inside the §3 120–180 band
    const stopAt: number[] = [];
    for (let col = 0; col < COLS; col++) {
      let t = spinUp + col * step;
      if (col === COLS - 1) t += turbo ? 20 : 60; // micro-breath before reel 5
      // anticipation ladder [0,0,120,250,400]ms on flagged un-stopped reels
      const ladder = [0, 0, 120, 250, 400];
      const anticScore = antic.reduce((a, b) => a + (b > 0 ? 1 : 0), 0) / COLS;
      if (antic[col] > 0) t += ladder[Math.min(col, 4)] + (anticScore > 0.8 && col === COLS - 1 ? 600 : 0);
      if (!turbo) t = Math.ceil(t / grid) * grid; // quantize to the music grid
      stopAt.push(t);
    }

    audio.playLoop('reel_churn_loop');
    const t0 = performance.now();
    const done = new Array(COLS).fill(false);
    let cycle = 0;

    await new Promise<void>((resolve) => {
      const tick = (now: number) => {
        const el = now - t0;
        cycle++;
        let all = true;
        for (let col = 0; col < COLS; col++) {
          if (done[col]) continue;
          if (el >= stopAt[col]) {
            done[col] = true;
            const stopCue =
              antic[col] > 0 ? 'antic_stop_gold' : col === COLS - 1 ? 'reel_stop_final' : `reel_stop_col${col + 1}`;
            audio.play(stopCue, { overlap: true });
            for (let row = 0; row < ROWS; row++) {
              const c = this.cells[col][row];
              c.setSymbol(board[cellIdx(col, row)]);
              c.outline(null);
              this.landSquash(c);
            }
          } else {
            all = false;
            // churn: swap random symbols every few frames + recolour on anticipation
            if (cycle % 2 === 0) {
              for (let row = 0; row < ROWS; row++) {
                const c = this.cells[col][row];
                c.setSymbol(SPIN_POOL[(Math.random() * SPIN_POOL.length) | 0]);
                if (antic[col] > 0) c.outline(PALETTE.mint);
                c.y = this.y + row * (this.cell + this.gap) + this.cell / 2 + (el % 60 < 30 ? -3 : 3);
              }
            }
          }
        }
        if (all) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    audio.stopLoop('reel_churn_loop');
    // settle y positions exactly
    this.forEach((c, col, row) => {
      c.y = this.y + row * (this.cell + this.gap) + this.cell / 2;
    });
  }

  private landSquash(c: ReelCell): void {
    void raf(
      160,
      (k) => {
        // squash then elastic overshoot back to 1
        const sx = 1 + 0.1 * (1 - k);
        const sy = 0.85 + 0.15 * k;
        c.scale.set(sx, sy);
      },
      { ease: easeOutBack, guard: () => !c.destroyed },
    ).then(() => {
      if (!c.destroyed) c.scale.set(1, 1);
    });
  }
}
