/**
 * Win-presentation tier table — GAME-SPEC §5, encoded VERBATIM.
 * x-bet thresholds × durations/shake/particle-budgets/count-up/skip rules.
 * Sub-1x net-loss is Tier-0 neutral (LDW compliance) — never celebratory.
 */

export type TierId = 'tease' | 'nice' | 'big' | 'mega' | 'epic' | 'legendary';

export interface WinTier {
  id: TierId;
  minX: number; // inclusive lower bound in x-bet
  banner: string | null; // bitmap banner word; null = no card
  cinematic: boolean; // Legendary vault-door treatment
  durationMs: number; // full celebration hold
  shake: number; // 0..1 trauma (screen-shake intensity)
  particles: number; // desktop particle budget
  particlesMobile: number; // mobile cap
  countUpMs: number; // odometer count-up duration
  skipMs: number | null; // ms before the celebration is skippable; null = no skip
}

// §5 tier table. Big-Win floor raised to 20x per codex (10x patronises buy players).
export const WIN_TIERS: WinTier[] = [
  { id: 'tease', minX: 0, banner: null, cinematic: false, durationMs: 0, shake: 0, particles: 15, particlesMobile: 15, countUpMs: 400, skipMs: 0 },
  { id: 'nice', minX: 2, banner: 'NICE HAUL', cinematic: false, durationMs: 1500, shake: 0.12, particles: 40, particlesMobile: 40, countUpMs: 800, skipMs: 300 },
  { id: 'big', minX: 20, banner: 'BIG WIN', cinematic: false, durationMs: 3500, shake: 0.3, particles: 80, particlesMobile: 80, countUpMs: 2000, skipMs: 800 },
  { id: 'mega', minX: 50, banner: 'MEGA WIN', cinematic: false, durationMs: 6000, shake: 0.55, particles: 150, particlesMobile: 80, countUpMs: 3500, skipMs: 1500 },
  { id: 'epic', minX: 200, banner: 'EPIC WIN', cinematic: false, durationMs: 9000, shake: 0.8, particles: 250, particlesMobile: 150, countUpMs: 5000, skipMs: 2500 },
  { id: 'legendary', minX: 1000, banner: 'VAULT CRACKED', cinematic: true, durationMs: 14000, shake: 1.0, particles: 400, particlesMobile: 150, countUpMs: 8000, skipMs: null },
];

export function tierFor(winX: number): WinTier {
  let out = WIN_TIERS[0];
  for (const t of WIN_TIERS) if (winX >= t.minX) out = t;
  return out;
}

/** Is this device likely mobile (drives particle cap)? */
export function isMobileViewport(): boolean {
  return Math.min(window.innerWidth, window.innerHeight) < 560;
}

export function particleBudget(tier: WinTier): number {
  return isMobileViewport() ? tier.particlesMobile : tier.particles;
}
