/**
 * Offline mock book generator (GAME-SPEC §9 P2 "frontend math mirror"). Emits the
 * SAME event vocabulary as the real books so the offline loop is identical to the
 * RGS path. PREVIEW ONLY — real RTP is server-authoritative; this biases toward
 * wins/features so the demo is lively. Deterministic given a seed (mulberry32).
 *
 * DOM-free on purpose: also imported by tools/emit_seed_books.ts to write the
 * hand-tuned seed JSONs under public/books/.
 */
import {
  Book,
  BookEvent,
  Criteria,
  CrewFire,
  CrewId,
  ModeId,
  ROWS,
  COLS,
  SymbolId,
  VaultCoin,
  cellIdx,
  fsAward,
  JackpotTier,
} from '../books';
import { evaluateWays } from '../engine/ways';
import { Rng } from './rng';

const LOWS: SymbolId[] = ['L1', 'L2', 'L3', 'L4'];
const HIGHS: SymbolId[] = ['H1', 'H2', 'H3', 'H4', 'H5'];
const FILLERS: SymbolId[] = ['H2', 'H3', 'H4', 'H5', 'L1', 'L2', 'L3', 'L4'];
const MEDAL_VALUE: Record<JackpotTier, number> = { mini: 1500, minor: 5000, major: 20000, grand: 50000 };

// distributive Omit so a concrete event literal (missing only `index`) matches
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type EvInput = DistributiveOmit<BookEvent, 'index'>;

class BookBuilder {
  private events: BookEvent[] = [];
  private i = 0;
  private total = 0; // running hundredths-of-bet
  constructor(
    public mode: ModeId,
    private rng: Rng,
  ) {}

  private push(e: EvInput): void {
    this.events.push({ ...e, index: this.i++ } as BookEvent);
  }

  reveal(board: SymbolId[], extra: Partial<import('../books').EvReveal> = {}): void {
    const scatterCells: number[] = [];
    const coinCells: number[] = [];
    board.forEach((s, k) => {
      if (s === 'SC') scatterCells.push(k);
      if (s === 'CN' || s === 'MD') coinCells.push(k);
    });
    this.push({ type: 'reveal', board, mode: this.mode, scatterCells, coinCells, ...extra } as BookEvent);
  }

  winInfo(board: SymbolId[]): number {
    const r = evaluateWays(board);
    if (r.wins.length) {
      this.push({ type: 'winInfo', wins: r.wins, totalWin: r.totalWin } as BookEvent);
      this.total += r.totalWin;
      this.push({ type: 'setTotalWin', amount: this.total } as BookEvent);
    }
    return r.totalWin;
  }

  addWin(amount: number): void {
    this.total += amount;
    this.push({ type: 'setTotalWin', amount: this.total } as BookEvent);
  }

  getaway(fill: number): void {
    this.push({ type: 'getaway', fill } as BookEvent);
  }

  raw(e: EvInput): void {
    this.push(e);
  }

  finalize(criteria: Criteria, cap = 10000 * 100): Book {
    this.total = Math.min(this.total, cap);
    this.push({ type: 'finalWin', amount: this.total } as BookEvent);
    return { id: 0, mode: this.mode, payoutMultiplier: this.total, events: this.events, criteria };
  }
}

// ---- board helpers (column-major idx = col*ROWS + row) ----
function fillBoard(rng: Rng): SymbolId[] {
  const b: SymbolId[] = new Array(COLS * ROWS);
  for (let i = 0; i < b.length; i++) b[i] = rng.pick(FILLERS);
  return b;
}

/** Place symbol S across reels 0..count-1 (one per reel) to force a ways win. */
function placeLine(b: SymbolId[], rng: Rng, S: SymbolId, count: number): number[] {
  const cells: number[] = [];
  for (let col = 0; col < count; col++) {
    const row = rng.int(ROWS);
    const idx = cellIdx(col, row);
    b[idx] = S;
    cells.push(idx);
  }
  return cells;
}

function scatterBoard(rng: Rng, scCount: number): SymbolId[] {
  const b = fillBoard(rng);
  // SC on distinct reels for a clean tally
  const reels = rng.shuffle([0, 1, 2, 3, 4]).slice(0, scCount);
  for (const col of reels) b[cellIdx(col, rng.int(ROWS))] = 'SC';
  return b;
}

function coinBoard(rng: Rng, coinCount: number): { board: SymbolId[]; cells: number[] } {
  const b = fillBoard(rng);
  const all = [...Array(COLS * ROWS).keys()];
  const cells = rng.shuffle(all).slice(0, coinCount);
  for (const c of cells) b[c] = rng.chance(0.15) ? 'MD' : 'CN';
  return { board: b, cells };
}

// ---- vault simulation (crew fires in the fixed resolution order) ----
function makeCoin(cell: number, rng: Rng, allowCrew = true): VaultCoin {
  const roll = rng.next();
  if (allowCrew && roll < 0.18) {
    const crew = rng.pick<CrewId>(['collector', 'payer', 'doubler', 'lookout']);
    if (crew === 'lookout') {
      const jp = rng.pick<JackpotTier>(['mini', 'minor', 'major']);
      return { cell, value: MEDAL_VALUE[jp], kind: 'medal', crew, jackpot: jp };
    }
    return { cell, value: rng.weighted([[100, 5], [200, 4], [300, 2], [500, 1]]), kind: 'crew', crew };
  }
  if (allowCrew && roll < 0.22) {
    const jp = rng.pick<JackpotTier>(['mini', 'minor', 'major']);
    return { cell, value: MEDAL_VALUE[jp], kind: 'medal', jackpot: jp };
  }
  return { cell, value: rng.weighted([[100, 6], [150, 5], [200, 4], [300, 2], [500, 1]]), kind: 'coin' };
}

/** Run one respin's crew fires: doubler → payer → collector → medal. */
function resolveCrew(coins: VaultCoin[], rng: Rng): CrewFire[] {
  const fires: CrewFire[] = [];
  const valueCoins = () => coins.filter((c) => c.kind !== 'medal');

  for (const c of coins.filter((c) => c.crew === 'doubler')) {
    const others = valueCoins().filter((o) => o !== c);
    const n = Math.min(others.length, rng.range(1, 3));
    const picks = rng.shuffle(others).slice(0, n);
    const targets: number[] = [];
    const deltas: number[] = [];
    for (const t of picks) {
      const before = t.value;
      t.value = Math.min(t.value * 2, 10000 * 100);
      targets.push(t.cell);
      deltas.push(t.value - before);
    }
    if (targets.length) fires.push({ crew: 'doubler', cell: c.cell, targets, deltas });
  }
  for (const c of coins.filter((c) => c.crew === 'payer')) {
    const others = valueCoins().filter((o) => o !== c);
    const targets: number[] = [];
    const deltas: number[] = [];
    for (const t of others) {
      t.value = Math.min(t.value + c.value, 10000 * 100);
      targets.push(t.cell);
      deltas.push(c.value);
    }
    if (targets.length) fires.push({ crew: 'payer', cell: c.cell, targets, deltas });
  }
  for (const c of coins.filter((c) => c.crew === 'collector')) {
    const others = valueCoins().filter((o) => o !== c);
    const sum = others.reduce((a, o) => a + o.value, 0);
    c.value = Math.min(c.value + sum, 10000 * 100);
    fires.push({ crew: 'collector', cell: c.cell, targets: [c.cell], deltas: [sum] });
  }
  for (const c of coins.filter((c) => c.kind === 'medal' && c.jackpot)) {
    fires.push({ crew: 'lookout', cell: c.cell, targets: [], deltas: [], jackpot: c.jackpot, award: c.value });
  }
  return fires;
}

function buildVault(b: BookBuilder, rng: Rng, startCoinCount: number, fromFS: boolean): void {
  const { board, cells } = coinBoard(rng, Math.max(startCoinCount, 8));
  b.reveal(board);
  b.raw({ type: 'vaultTrigger', coinCells: cells, fromFreeSpins: fromFS } as BookEvent);

  const coins: VaultCoin[] = cells.map((c) => makeCoin(c, rng));
  b.raw({ type: 'vaultStart', coins: coins.map((c) => ({ ...c })), respins: 3 } as BookEvent);

  let respins = 3;
  const occupied = new Set(cells);
  const freeCells = () => [...Array(COLS * ROWS).keys()].filter((k) => !occupied.has(k));

  while (respins > 0 && coins.length < COLS * ROWS) {
    const free = freeCells();
    const landNew = rng.chance(0.55) && free.length > 0;
    const newCoins: VaultCoin[] = [];
    if (landNew) {
      const n = Math.min(free.length, rng.range(1, 2));
      for (const cell of rng.shuffle(free).slice(0, n)) {
        const nc = makeCoin(cell, rng);
        coins.push(nc);
        occupied.add(cell);
        newCoins.push({ ...nc });
      }
    }
    // snapshot BEFORE the fires — `boardCoins` is the as-revealed state (the real
    // books' vaultReveal board); the presenter applies each fire's delta on top.
    const boardCoins = coins.map((c) => ({ ...c }));
    const fires = resolveCrew(coins, rng);
    respins = landNew ? 3 : respins - 1;
    b.raw({
      type: 'vaultRespin',
      newCoins,
      crewFires: fires,
      respinsLeft: respins,
      reset: landNew,
      coinsOnBoard: coins.length,
      boardCoins,
    } as BookEvent);
  }

  const grand = coins.length >= COLS * ROWS;
  if (grand) b.raw({ type: 'vaultGrand', fillCount: coins.length } as BookEvent);

  let total = coins.reduce((a, c) => a + c.value, 0);
  if (grand) total = Math.max(total, 500 * 100); // Grand floors at 500×
  total = Math.min(total, 10000 * 100);
  b.addWin(total);
  b.raw({
    type: 'vaultEnd',
    total,
    peakCoins: coins.length,
    grand,
    coins: coins.map((c) => ({ ...c })),
  } as BookEvent);
}

function buildFreeSpins(b: BookBuilder, rng: Rng, scCount: number): void {
  const spins = fsAward(Math.max(3, scCount));
  b.raw({ type: 'fsTrigger', scatterCells: [], spins });
  let mult = 1;
  let triggeredVault = false;
  for (let s = 1; s <= spins; s++) {
    const win = rng.chance(0.6);
    if (win) {
      const S = rng.pick([...HIGHS, ...LOWS]);
      const count = rng.weighted([[3, 6], [4, 3], [5, 1]]);
      const board = fillBoard(rng);
      placeLine(board, rng, S, count);
      b.reveal(board, { fsSpin: s, fsMult: mult });
      const raw = evaluateWays(board).totalWin * mult;
      b.raw({ type: 'winInfo', wins: evaluateWays(board).wins, totalWin: raw } as BookEvent);
      b.addWin(raw);
      mult = Math.min(mult + 1, 10);
      b.raw({ type: 'fsMultUp', mult } as BookEvent);
    } else {
      b.reveal(fillBoard(rng), { fsSpin: s, fsMult: mult });
    }
    // one in-FS vault (stacked jackpot-on-jackpot), does not consume a spin
    if (!triggeredVault && s === Math.ceil(spins / 2) && rng.chance(0.5)) {
      triggeredVault = true;
      buildVault(b, rng, 8, true);
    }
  }
  b.raw({ type: 'fsEnd', total: 0, peakMult: mult } as BookEvent);
}

// ---- criteria roller ----
function rollCriteria(rng: Rng): Criteria {
  const r = rng.next();
  if (r < 0.32) return 'dead';
  if (r < 0.55) return 'small';
  if (r < 0.72) return 'nice';
  if (r < 0.82) return 'big';
  if (r < 0.88) return 'nearmiss';
  if (r < 0.95) return 'vault';
  return 'freespins';
}

export function generateBook(mode: ModeId, seed?: number, forced?: Criteria): Book {
  const rng = new Rng(seed ?? (Math.random() * 2 ** 31) | 0);
  const b = new BookBuilder(mode, rng);

  if (mode === 'VAULT_BONUS') {
    // richer 9–12 starting-coin distribution (a genuinely better entry)
    buildVault(b, rng, rng.range(9, 12), false);
    return b.finalize('vault');
  }

  const crit = forced ?? rollCriteria(rng);
  b.getaway(rng.next());

  switch (crit) {
    case 'dead': {
      b.reveal(fillBoardNoWin(rng));
      return b.finalize('dead');
    }
    case 'nearmiss': {
      // 2 scatters OR 6–7 coins + anticipation on the last reels; tension only
      const twoScatter = rng.chance(0.5);
      const board = twoScatter ? scatterBoard(rng, 2) : coinBoard(rng, rng.range(6, 7)).board;
      b.reveal(board, { anticipation: [0, 0, 1, 1, 1] });
      // small consolation win sometimes (never celebratory)
      const s = rng.pick(LOWS);
      const wb = fillBoard(rng);
      placeLine(wb, rng, s, 3);
      b.reveal(wb);
      b.winInfo(wb);
      return b.finalize('nearmiss');
    }
    case 'vault': {
      buildVault(b, rng, 8, false);
      return b.finalize('vault');
    }
    case 'freespins': {
      const sc = rng.weighted([[3, 6], [4, 3], [5, 1]]);
      b.reveal(scatterBoard(rng, sc));
      b.raw({ type: 'fsTrigger', scatterCells: [], spins: fsAward(sc) });
      // reuse the FS builder body without a second trigger event
      buildFreeSpinsAfterTrigger(b, rng, fsAward(sc));
      return b.finalize('freespins');
    }
    default: {
      // small / nice / big base win
      const S =
        crit === 'big' ? rng.pick(HIGHS) : crit === 'nice' ? rng.pick([...HIGHS, ...LOWS]) : rng.pick(LOWS);
      const count = crit === 'big' ? rng.weighted([[4, 2], [5, 3]]) : rng.weighted([[3, 6], [4, 2], [5, 1]]);
      const board = fillBoard(rng);
      placeLine(board, rng, S, count);
      b.reveal(board);
      b.winInfo(board);
      return b.finalize(crit);
    }
  }
}

function buildFreeSpinsAfterTrigger(b: BookBuilder, rng: Rng, spins: number): void {
  let mult = 1;
  for (let s = 1; s <= spins; s++) {
    if (rng.chance(0.6)) {
      const S = rng.pick([...HIGHS, ...LOWS]);
      const count = rng.weighted([[3, 6], [4, 3], [5, 1]]);
      const board = fillBoard(rng);
      placeLine(board, rng, S, count);
      b.reveal(board, { fsSpin: s, fsMult: mult });
      const wins = evaluateWays(board).wins;
      const raw = evaluateWays(board).totalWin * mult;
      b.raw({ type: 'winInfo', wins, totalWin: raw } as BookEvent);
      b.addWin(raw);
      mult = Math.min(mult + 1, 10);
      b.raw({ type: 'fsMultUp', mult } as BookEvent);
    } else {
      b.reveal(fillBoard(rng), { fsSpin: s, fsMult: mult });
    }
  }
  b.raw({ type: 'fsEnd', total: 0, peakMult: mult } as BookEvent);
}

/** A guaranteed no-win board (avoid accidental 3-in-a-row of any paying symbol). */
function fillBoardNoWin(rng: Rng): SymbolId[] {
  for (let attempt = 0; attempt < 40; attempt++) {
    const b = fillBoard(rng);
    if (evaluateWays(b).totalWin === 0) return b;
  }
  // fallback: alternate two symbols per reel so no chain reaches 3
  const b: SymbolId[] = new Array(COLS * ROWS);
  for (let col = 0; col < COLS; col++)
    for (let row = 0; row < ROWS; row++) b[cellIdx(col, row)] = col % 2 === 0 ? 'L1' : 'L2';
  return b;
}
