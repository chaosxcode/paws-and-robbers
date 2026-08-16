/**
 * 1,024-ways evaluator — the CLIENT MIRROR (GAME-SPEC §3).
 *
 * Preview/demo authority only. Real-money outcomes come from the RGS book; this
 * mirrors the paytable SHAPE so the offline mock loop and win-highlighting agree.
 * Ways: for each paying symbol, walk reels left→right, multiply matches-per-reel,
 * pay when the chain reaches 3+. W substitutes H/L on reels 2–5, never reel 1.
 */
import {
  Book,
  COLS,
  ROWS,
  PAYTABLE,
  SymbolId,
  WayWin,
  cellIdx,
} from '../books';

const PAYING: Array<Exclude<SymbolId, 'W' | 'SC' | 'CN' | 'MD'>> = [
  'H1', 'H2', 'H3', 'H4', 'H5', 'L1', 'L2', 'L3', 'L4',
];

/** Cells (indices) of one reel, top→bottom. */
export function reelCells(col: number): number[] {
  const out: number[] = [];
  for (let r = 0; r < ROWS; r++) out.push(cellIdx(col, r));
  return out;
}

/** W subs H/L on reels 2–5 (col ≥ 1); never reel 1 (col 0). */
function matchesSymbol(sym: SymbolId, want: SymbolId, col: number): boolean {
  if (sym === want) return true;
  return sym === 'W' && col >= 1;
}

export interface WaysResult {
  wins: WayWin[];
  totalWin: number; // hundredths-of-bet
  scatterCells: number[];
  coinCells: number[]; // CN + MD
}

export function evaluateWays(board: SymbolId[]): WaysResult {
  const wins: WayWin[] = [];
  let totalWin = 0;

  for (const S of PAYING) {
    let ways = 1;
    let chainLen = 0;
    const chainCells: number[] = [];
    for (let col = 0; col < COLS; col++) {
      const matched: number[] = [];
      for (let r = 0; r < ROWS; r++) {
        const idx = cellIdx(col, r);
        if (matchesSymbol(board[idx], S, col)) matched.push(idx);
      }
      if (matched.length === 0) break;
      ways *= matched.length;
      chainLen = col + 1;
      chainCells.push(...matched);
    }
    if (chainLen >= 3) {
      const base = PAYTABLE[S][chainLen - 3];
      const pay = base * ways;
      if (pay > 0) {
        wins.push({ symbol: S, count: chainLen, ways, pay, cells: chainCells });
        totalWin += pay;
      }
    }
  }

  const scatterCells: number[] = [];
  const coinCells: number[] = [];
  board.forEach((s, i) => {
    if (s === 'SC') scatterCells.push(i);
    if (s === 'CN' || s === 'MD') coinCells.push(i);
  });

  // forced left-to-right presentation order (§3)
  wins.sort((a, b) => b.pay - a.pay);
  return { wins, totalWin, scatterCells, coinCells };
}

/** Sum a book's finalWin from events — sanity check for the mock generator. */
export function bookFinalCents(book: Book): number {
  const fin = book.events.find((e) => e.type === 'finalWin');
  return fin ? (fin as { amount: number }).amount : book.payoutMultiplier;
}
