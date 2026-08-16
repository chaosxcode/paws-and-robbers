/**
 * Real-book adapter (GAME-SPEC §4, engine-STATUS P5).
 *
 * The published math-sdk books (`math/publish_files/books_*.jsonl.zst`, and the
 * identical events the RGS returns on the wire) speak a GRANULAR event vocabulary:
 *   reveal · winInfo · setWin · setTotalWin · finalWin · wincap
 *   vaultTrigger · vaultReveal · coinLock · crewModifier · medalAward · grandAward · vaultCounter · vaultEnd
 *   freeSpinTrigger · freeSpinRetrigger · updateFreeSpin · updateGlobalMult · freeSpinEnd
 * with a 5-reel × 6-row padded board of {name, coin?, medal?, prize?} cells and
 * {reel,row} positions.
 *
 * The Presenter consumes the AGGREGATED engine vocabulary in `books.ts`:
 *   reveal(20-cell column-major) · winInfo · setTotalWin · finalWin
 *   vaultTrigger · vaultStart · vaultRespin(newCoins+ordered crewFires) · vaultGrand · vaultEnd
 *   fsTrigger · fsMultUp · fsRetrigger · fsEnd · getaway
 *
 * `adaptBook()` is the single translation layer used by BOTH the live RGS path and
 * the demo/replay real-book loader. Amounts stay in hundredths-of-bet throughout
 * (100 = 1.00×), matching both formats — no unit conversion.
 *
 * Board window: the math board is 6 rows = 1 top-pad + 4 visible + 1 bottom-pad;
 * {reel,row} positions are in the padded space (rows 1..4 visible). We map
 *   cell = reel*ROWS + (row - topPad),   topPad = (numRows - ROWS) / 2.
 */
import {
  Book,
  BookEvent,
  Criteria,
  CrewFire,
  CrewId,
  EvReveal,
  JackpotTier,
  ModeId,
  ROWS,
  SymbolId,
  VaultCoin,
} from '../books';

// ---- raw math-sdk shapes (only the fields we read) ----
interface RawCell {
  name: string;
  coin?: boolean;
  medal?: boolean;
  prize?: number;
}
interface RawPos {
  reel: number;
  row: number;
  kind?: string; // CN | MD | CD | CP | CC
  value?: number;
}
interface RawEvent {
  index?: number;
  type: string;
  board?: RawCell[][];
  gameType?: string;
  anticipation?: number[];
  // wins
  totalWin?: number;
  wins?: {
    symbol: string;
    kind: number; // count-of-a-kind (3..5)
    win: number; // hundredths, already × globalMult
    positions: RawPos[];
    meta?: { ways?: number };
  }[];
  amount?: number;
  // vault
  totalRespins?: number;
  startCoins?: number;
  positions?: RawPos[];
  position?: RawPos; // medalAward carries a SINGULAR position
  newLocks?: RawPos[];
  totalLocked?: number;
  respinsRemaining?: number;
  coinsLocked?: number;
  crew?: string;
  source?: RawPos;
  targets?: RawPos[];
  valueAfter?: number;
  tier?: string;
  floorTopUp?: number;
  coins?: RawPos[];
  // free spins
  totalFs?: number;
  total?: number;
  globalMult?: number;
}
export interface RawBook {
  id: number;
  payoutMultiplier: number;
  events: RawEvent[];
  criteria?: string;
}

// CN=coin, MD=medal(lookout), CD=doubler, CP=payer, CC=collector.
const CREW_OF_KIND: Record<string, CrewId> = { CD: 'doubler', CP: 'payer', CC: 'collector' };

function topPadOf(board: RawCell[][]): number {
  const rows = board[0]?.length ?? ROWS;
  return Math.max(0, Math.floor((rows - ROWS) / 2));
}
function cellOf(reel: number, row: number, topPad: number): number {
  // engine cell index is COLUMN-MAJOR: col*ROWS + row (books.ts cellIdx)
  return reel * ROWS + (row - topPad);
}
/** hundredths value → medal jackpot tier (mini 15× / minor 50× / major 200×). */
function tierFromValue(v: number): JackpotTier {
  if (v >= 20000) return 'major';
  if (v >= 5000) return 'minor';
  return 'mini';
}
function toVaultCoin(p: RawPos, topPad: number): VaultCoin {
  const cell = cellOf(p.reel, p.row, topPad);
  const value = p.value ?? 0;
  const kind = p.kind ?? 'CN';
  if (kind === 'MD') return { cell, value, kind: 'medal', jackpot: tierFromValue(value) };
  const crew = CREW_OF_KIND[kind];
  if (crew) return { cell, value, kind: 'crew', crew };
  return { cell, value, kind: 'coin' };
}

/** Every coin currently sitting in the VISIBLE window of a vault board, with the
 *  value the math says it now holds. `vaultReveal` carries the whole board each
 *  respin (post previous-respin crew modifiers), so this is the truth the sticky
 *  value badges are painted from — never a client-side re-derivation. */
function coinsFromBoard(board: RawCell[][], topPad: number): VaultCoin[] {
  const out: VaultCoin[] = [];
  for (let reel = 0; reel < board.length; reel++) {
    for (let r = 0; r < ROWS; r++) {
      const src = board[reel]?.[r + topPad];
      if (!src) continue;
      const kind = src.name;
      const isCoin = src.coin === true || src.medal === true || kind in CREW_OF_KIND || kind === 'CN' || kind === 'MD';
      if (!isCoin) continue;
      out.push(toVaultCoin({ reel, row: r + topPad, kind, value: src.prize ?? 0 }, topPad));
    }
  }
  return out;
}

function adaptReveal(
  ev: RawEvent,
  mode: ModeId,
  fs: { active: boolean; spin: number; mult: number },
): EvReveal {
  const board = ev.board!;
  const topPad = topPadOf(board);
  const cells: SymbolId[] = new Array(ROWS * 5);
  const scatterCells: number[] = [];
  const coinCells: number[] = [];
  for (let reel = 0; reel < 5; reel++) {
    for (let r = 0; r < ROWS; r++) {
      const src = board[reel][r + topPad];
      const cell = reel * ROWS + r;
      cells[cell] = (src?.name ?? 'L4') as SymbolId;
      if (src?.name === 'SC') scatterCells.push(cell);
      if (src?.coin === true || src?.name === 'CN' || src?.name === 'MD') coinCells.push(cell);
    }
  }
  const out: EvReveal = {
    index: 0,
    type: 'reveal',
    board: cells,
    mode,
    anticipation: ev.anticipation,
    scatterCells,
    coinCells,
  };
  if (fs.active) {
    out.fsSpin = fs.spin;
    out.fsMult = fs.mult;
  }
  return out;
}

function adaptCrewFire(ev: RawEvent, topPad: number): CrewFire {
  const crew = (ev.crew as CrewId) ?? 'doubler';
  const cell = ev.source ? cellOf(ev.source.reel, ev.source.row, topPad) : 0;
  const targets = (ev.targets ?? []).map((t) => cellOf(t.reel, t.row, topPad));
  // doubler → ×2 (label ignores delta); payer → adds its own value to each target
  // (valueAfter = the payer coin's value); collector sweeps into itself (no targets).
  const deltas =
    crew === 'payer' ? targets.map(() => ev.valueAfter ?? 0) : targets.map(() => 0);
  return { crew, cell, targets, deltas, sourceAfter: ev.valueAfter };
}

/** Map a math-sdk criteria string (or payout) → the engine Criteria enum. */
function mapCriteria(raw: string | undefined, payoutH: number): Criteria {
  const c = (raw ?? '').toLowerCase();
  if (c.includes('wincap')) return 'wincap';
  if (c.includes('grand')) return 'grand';
  if (c.includes('vault') || c.includes('buy')) return 'vault';
  if (c.includes('free')) return 'freespins';
  const x = payoutH / 100;
  if (x <= 0) return 'dead';
  if (x < 2) return 'small';
  if (x < 20) return 'nice';
  if (x < 50) return 'big';
  if (x < 200) return 'mega';
  if (x < 1000) return 'epic';
  return 'wincap';
}

/**
 * Translate one raw math-sdk book (from a .jsonl.zst line OR the RGS wire round)
 * into the engine Book the Presenter plays. `payoutMultiplier` is taken from the
 * finalWin event (hundredths) so it is correct whether the source carries it as
 * hundredths (book file) or the caller passes it separately.
 */
export function adaptBook(raw: RawBook, mode: ModeId): Book {
  const out: BookEvent[] = [];
  let idx = 0;
  const push = (e: BookEvent): void => {
    e.index = idx++;
    out.push(e);
  };

  const fs = { active: false, spin: 0, mult: 1 };
  let grandSeen = false;
  let finalH = raw.payoutMultiplier ?? 0;

  // vault group accumulator (one vaultRespin per vaultCounter)
  let group: {
    newCoins: VaultCoin[];
    crewFires: CrewFire[];
    topPad: number;
    boardCoins: VaultCoin[];
  } | null = null;
  const flushGroupInto = (respinsLeft: number, coinsOnBoard: number): void => {
    if (!group) return;
    push({
      index: 0,
      type: 'vaultRespin',
      newCoins: group.newCoins,
      crewFires: group.crewFires,
      respinsLeft,
      reset: group.newCoins.length > 0, // §3: a new coin resets respins to 3
      coinsOnBoard,
      boardCoins: group.boardCoins,
    });
    group = null;
  };

  for (const ev of raw.events) {
    switch (ev.type) {
      case 'reveal':
        // vault reveals are presented via coinLock/vaultRespin, not as spins.
        if (ev.gameType === 'vault') break;
        push(adaptReveal(ev, mode, fs));
        break;

      case 'winInfo': {
        const topPad = 1; // winInfo has no board; positions are in the padded space
        push({
          index: 0,
          type: 'winInfo',
          totalWin: ev.totalWin ?? 0,
          wins: (ev.wins ?? []).map((w) => ({
            symbol: w.symbol as SymbolId,
            count: w.kind,
            ways: w.meta?.ways ?? 1,
            pay: w.win,
            cells: w.positions.map((p) => cellOf(p.reel, p.row, topPad)),
          })),
        });
        break;
      }

      case 'setWin':
        break; // engine derives the per-spin win from winInfo + setTotalWin

      case 'setTotalWin':
        push({ index: 0, type: 'setTotalWin', amount: ev.amount ?? 0 });
        break;

      case 'finalWin':
        finalH = ev.amount ?? finalH;
        push({ index: 0, type: 'finalWin', amount: ev.amount ?? 0 });
        break;

      case 'wincap':
        break; // finalWin already carries the capped payout

      // ---- free spins ----
      case 'freeSpinTrigger':
        fs.active = true;
        fs.mult = 1;
        push({
          index: 0,
          type: 'fsTrigger',
          scatterCells: (ev.positions ?? []).map((p) => cellOf(p.reel, p.row, 1)),
          spins: ev.totalFs ?? 0,
        });
        break;

      case 'freeSpinRetrigger':
        push({
          index: 0,
          type: 'fsRetrigger',
          scatterCells: (ev.positions ?? []).map((p) => cellOf(p.reel, p.row, 1)),
          added: 5,
          spins: ev.totalFs ?? 0,
        });
        break;

      case 'updateFreeSpin':
        fs.spin = ev.amount ?? fs.spin; // annotates the NEXT reveal's fsSpin
        break;

      case 'updateGlobalMult':
        if ((ev.globalMult ?? fs.mult) !== fs.mult) {
          fs.mult = ev.globalMult ?? fs.mult;
          push({ index: 0, type: 'fsMultUp', mult: fs.mult });
        }
        break;

      case 'freeSpinEnd':
        fs.active = false;
        push({ index: 0, type: 'fsEnd', total: ev.amount ?? 0, peakMult: fs.mult });
        break;

      // ---- vault ----
      case 'vaultTrigger': {
        const topPad = 1;
        push({
          index: 0,
          type: 'vaultTrigger',
          coinCells: (ev.positions ?? []).map((p) => cellOf(p.reel, p.row, topPad)),
          fromFreeSpins: fs.active,
        });
        push({
          index: 0,
          type: 'vaultStart',
          coins: (ev.positions ?? []).map((p) => toVaultCoin(p, topPad)),
          respins: ev.totalRespins ?? 3,
        });
        break;
      }

      case 'vaultReveal': {
        // start a fresh respin group; its coinLock/crewModifier/medalAward attach here,
        // and vaultCounter flushes it. The reveal board is also the authoritative
        // snapshot of every sticky coin's CURRENT value (Stake round 3 #1).
        flushGroupInto(0, 0); // (defensive) a dangling group would be malformed
        const tp = topPadOf(ev.board!);
        group = { newCoins: [], crewFires: [], topPad: tp, boardCoins: coinsFromBoard(ev.board!, tp) };
        break;
      }

      case 'coinLock':
        if (group) {
          const tp = group.topPad;
          group.newCoins = (ev.newLocks ?? []).map((p) => toVaultCoin(p, tp));
        }
        break;

      case 'crewModifier':
        if (group) group.crewFires.push(adaptCrewFire(ev, group.topPad));
        break;

      case 'medalAward':
        // a medal locked THIS respin → §6 mid-vault jackpot stinger via a lookout fire
        // (fires LAST, after doubler→payer→collector). Also set the tier on the newly
        // locked medal coin so its plaque lights.
        if (group) {
          const tp = group.topPad;
          // the published books spell this `position` (singular); positions/source
          // are tolerated too. Without it the stinger fired on cell 0 (wrong tile).
          const at = ev.position ?? ev.positions?.[0] ?? ev.source;
          const cell = at ? cellOf(at.reel, at.row, tp) : -1;
          const tier = (ev.tier as JackpotTier) ?? tierFromValue(ev.amount ?? 0);
          const medalCoin = group.newCoins.find((c) => c.cell === cell && c.kind === 'medal');
          if (medalCoin) medalCoin.jackpot = tier;
          group.crewFires.push({
            crew: 'lookout',
            cell: cell >= 0 ? cell : 0,
            targets: [],
            deltas: [],
            jackpot: tier,
            award: ev.amount ?? 0,
          });
        }
        break;

      case 'vaultCounter':
        flushGroupInto(ev.respinsRemaining ?? 0, ev.coinsLocked ?? 0);
        break;

      case 'grandAward':
        grandSeen = true;
        push({ index: 0, type: 'vaultGrand', fillCount: 20 });
        break;

      case 'vaultEnd':
        push({
          index: 0,
          type: 'vaultEnd',
          total: finalH,
          peakCoins: (ev.coins ?? []).length,
          grand: grandSeen,
          // final values incl. the LAST respin's crew modifiers → the closing badges
          coins: (ev.coins ?? []).map((p) => toVaultCoin(p, 1)),
        });
        break;

      default:
        break; // unknown events are ignored
    }
  }

  return {
    id: raw.id ?? 0,
    mode,
    payoutMultiplier: finalH,
    events: out,
    criteria: mapCriteria(raw.criteria, finalH),
  };
}
