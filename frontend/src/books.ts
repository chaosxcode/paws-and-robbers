/**
 * PAWS & ROBBERS book-event vocabulary — the math/frontend contract (GAME-SPEC §3/§4).
 *
 * One book per round: { id, mode, payoutMultiplier (hundredths-of-bet), events[], criteria }.
 * A whole VAULT feature (and a whole free-spins feature) resolves inside ONE book /
 * one /wallet/play — NEVER cross-round (§8, hard compliance rule).
 *
 * Board: 5 columns × 4 rows = 20 cells = 1,024 ways (4^5). Cell index is COLUMN-MAJOR:
 *   idx = col*ROWS + row   (col 0..4 left→right, row 0..3 top→bottom).
 * Amounts inside events are hundredths-of-bet (100 = 1.00x). Wire money is micro-units.
 */

export type SymbolId =
  | 'W' // Rocco wild (subs H/L, reels 2–5; excluded reel 1)
  | 'H1' // Kingpin
  | 'H2' // Blowtorch
  | 'H3' // Getaway Car
  | 'H4' // Lockpicks
  | 'H5' // Grapple Hook
  | 'L1' // gold jewel loot-chip
  | 'L2' // emerald
  | 'L3' // ruby
  | 'L4' // sapphire
  | 'SC' // Siren scatter (FS-trigger only)
  | 'CN' // Vault Coin (hold value)
  | 'MD'; // Vault Medal (jackpot tier)

/** Crew special coins — appear on VR0 (vault) reels only. §2. */
export type CrewId = 'collector' | 'payer' | 'doubler' | 'lookout';

/** Restricted-word-free mode ids (§8 #8 — visible in Provably-Fair modal even in USD). */
export type ModeId = 'BASE' | 'VAULT_BONUS';

export type Criteria =
  | 'dead'
  | 'nearmiss'
  | 'small'
  | 'nice'
  | 'big'
  | 'mega'
  | 'epic'
  | 'vault'
  | 'freespins'
  | 'grand'
  | 'wincap';

// ---- board geometry ----
export const COLS = 5;
export const ROWS = 4;
export const CELLS = COLS * ROWS; // 20
export const WAYS = Math.pow(ROWS, COLS); // 1024
export const VAULT_TRIGGER_COINS = 8; // 8+ coin-tagged symbols (CN+MD) on one reveal
export const VAULT_RESPINS = 3;
export const MAX_WIN_X = 10000;
export const FS_MULT_CAP = 10;
export const MAX_MODIFIER_COINS = 8; // cert cap on persistent crew coins per vault

export const cellIdx = (col: number, row: number): number => col * ROWS + row;
export const colOf = (idx: number): number => Math.floor(idx / ROWS);
export const rowOf = (idx: number): number => idx % ROWS;

/** Ways paytable: hundredths-of-bet for [3,4,5] of a kind.
 *  MUST equal the published math package (config_fe_heist.json symbols[].paytable) —
 *  the books are what actually pay; this table is display + offline-demo only
 *  (Stake round 2: displayed 0.08x while the books paid 0.10x → "how was 0.06
 *  calculated?"). Values are book-x × 100. */
export const PAYTABLE: Record<Exclude<SymbolId, 'SC' | 'CN' | 'MD'>, [number, number, number]> = {
  W: [0, 0, 0], // never on reel 1 → can never start a way; pays via substitution only
  H1: [150, 400, 1000], // Kingpin — top pay 10x
  H2: [100, 240, 600],
  H3: [60, 160, 400],
  H4: [40, 120, 300],
  H5: [30, 80, 200],
  L1: [30, 60, 150],
  L2: [20, 50, 120],
  L3: [20, 40, 100],
  L4: [10, 30, 80],
};

export const SYMBOL_NAMES: Record<SymbolId, string> = {
  W: 'Rocco (Wild)',
  H1: 'Kingpin',
  H2: 'Blowtorch',
  H3: 'Getaway Car',
  H4: 'Lockpicks',
  H5: 'Grapple Hook',
  L1: 'Gold Chip',
  L2: 'Emerald Chip',
  L3: 'Ruby Chip',
  L4: 'Sapphire Chip',
  SC: 'Siren (Scatter)',
  CN: 'Vault Coin',
  MD: 'Vault Medal',
};

export const CREW_NAMES: Record<CrewId, string> = {
  collector: 'Bram — Safecracker (Collector)',
  payer: 'Vera — Wheelman (Payer)',
  doubler: 'Boom — Demolitions (Doubler)',
  lookout: 'Pip — Lookout (Medal)',
};

/** Jackpot tiers, x-bet (§3). Grand grid-fill floors at 500x, scales to cap. */
export const JACKPOTS = { mini: 15, minor: 50, major: 200, grandFloor: 500 } as const;
export type JackpotTier = 'mini' | 'minor' | 'major' | 'grand';

/** Free-spins award by SC scatter count (§3). */
export function fsAward(scCount: number): number {
  if (scCount >= 5) return 20;
  if (scCount === 4) return 15;
  if (scCount === 3) return 10;
  return 0;
}

export interface ModeMeta {
  id: ModeId;
  label: string; // player-facing (goes through social swap at render)
  cost: number; // x base bet — RGS applies this; client never pre-multiplies
  maxWinX: number;
  rtp: string; // displayed to the last decimal (matches LUT)
  bonus: boolean; // a paid feature (needs confirm modal)
}

// §4 RTP split target 96.50. Mode ids UPPERCASE, restricted-word-free.
// Mode ids match the published math package (base / vault_bonus), sent UPPERCASE
// on the wire per RGS convention. Single buy mode — the shipped math has no FS buy.
export const MODES: Record<ModeId, ModeMeta> = {
  BASE: { id: 'BASE', label: 'Base Game', cost: 1, maxWinX: 10000, rtp: '96.50', bonus: false },
  VAULT_BONUS: { id: 'VAULT_BONUS', label: 'Vault Direct', cost: 100, maxWinX: 10000, rtp: '96.50', bonus: true },
};

// =====================================================================
// EVENT VOCABULARY
// =====================================================================

export interface EvReveal {
  index: number;
  type: 'reveal';
  board: SymbolId[]; // 20 cells, column-major
  mode: ModeId;
  /** per-reel anticipation ladder (0 = normal, >0 = slow/extend). SDK-style. */
  anticipation?: number[];
  scatterCells?: number[]; // SC positions
  coinCells?: number[]; // CN+MD positions (vault-trigger tally)
  fsSpin?: number; // present during free spins: which spin index
  fsMult?: number; // active only-up multiplier during FS
}

export interface WayWin {
  symbol: SymbolId;
  count: number; // reels in the chain (3..5)
  ways: number; // ways multiplier
  pay: number; // hundredths-of-bet (base × ways)
  cells: number[]; // contributing cells (left→right)
}

export interface EvWinInfo {
  index: number;
  type: 'winInfo';
  wins: WayWin[];
  totalWin: number; // this evaluation total (hundredths-of-bet)
}

export interface EvSetTotalWin {
  index: number;
  type: 'setTotalWin';
  amount: number; // round-cumulative, monotonically increasing (hundredths-of-bet)
}

export interface EvFinalWin {
  index: number;
  type: 'finalWin';
  amount: number; // must equal payoutMultiplier
}

// ---- VAULT RESPIN ----
export interface VaultCoin {
  cell: number;
  value: number; // hundredths-of-bet; MD carries a jackpot instead
  kind: 'coin' | 'medal' | 'crew';
  crew?: CrewId;
  jackpot?: JackpotTier;
}

export interface EvVaultTrigger {
  index: number;
  type: 'vaultTrigger';
  coinCells: number[]; // the 8+ that opened the vault
  fromFreeSpins: boolean;
}

export interface EvVaultStart {
  index: number;
  type: 'vaultStart';
  coins: VaultCoin[]; // snapshot of landing coins → sticky
  respins: number;
}

/** One respin: newly-locked coins + crew fires in the fixed resolution order. */
export interface EvVaultRespin {
  index: number;
  type: 'vaultRespin';
  newCoins: VaultCoin[]; // locked this respin (empty → respin decrements)
  crewFires: CrewFire[]; // ordered: doubler → payer → collector → medal
  respinsLeft: number;
  reset: boolean; // true when a new coin reset respins to 3
  coinsOnBoard: number; // total sticky coins after this respin (20 = full)
  /** Authoritative value of EVERY sticky coin as this respin was revealed — i.e.
   *  BEFORE this respin's crewFires are applied (the math's own board snapshot).
   *  The presenter paints the sticky value badges from this, so the numbers shown
   *  on the coins can never drift from the book (Stake round 3 #1). */
  boardCoins?: VaultCoin[];
}

export interface CrewFire {
  crew: CrewId;
  cell: number; // the crew coin firing
  targets: number[]; // affected cells
  deltas: number[]; // value delta applied to each target (parallel to targets)
  sourceAfter?: number; // the firing coin's own value after it resolved (collector)
  jackpot?: JackpotTier; // lookout/medal awards
  award?: number; // hundredths-of-bet awarded (medal jackpot)
}

export interface EvVaultGrand {
  index: number;
  type: 'vaultGrand';
  fillCount: number; // should be 20
}

export interface EvVaultEnd {
  index: number;
  type: 'vaultEnd';
  total: number; // Σ coin values + medals + grand floor top-up (hundredths-of-bet)
  peakCoins: number;
  grand: boolean;
  coins?: VaultCoin[]; // FINAL value of every sticky coin (last word on the badges)
}

// ---- FREE SPINS ----
export interface EvFsTrigger {
  index: number;
  type: 'fsTrigger';
  scatterCells: number[];
  spins: number;
}

export interface EvFsMultUp {
  index: number;
  type: 'fsMultUp';
  mult: number; // new only-up multiplier (caps at 10)
}

export interface EvFsRetrigger {
  index: number;
  type: 'fsRetrigger';
  scatterCells: number[];
  added: number; // +5
  spins: number; // new total
}

export interface EvFsEnd {
  index: number;
  type: 'fsEnd';
  total: number;
  peakMult: number;
}

// ---- cosmetic getaway meter (zero RTP, no gate) ----
export interface EvGetaway {
  index: number;
  type: 'getaway';
  fill: number; // 0..1 cosmetic fill
}

export type BookEvent =
  | EvReveal
  | EvWinInfo
  | EvSetTotalWin
  | EvFinalWin
  | EvVaultTrigger
  | EvVaultStart
  | EvVaultRespin
  | EvVaultGrand
  | EvVaultEnd
  | EvFsTrigger
  | EvFsMultUp
  | EvFsRetrigger
  | EvFsEnd
  | EvGetaway;

export interface Book {
  id: number;
  mode: ModeId;
  payoutMultiplier: number; // hundredths-of-bet (finalWin must equal this)
  events: BookEvent[];
  criteria: Criteria;
}

/** hundredths-of-bet → "x" string for equations/paytable. */
export const fmtX = (h: number): string => (h / 100).toFixed(h % 100 === 0 ? 0 : 2);
