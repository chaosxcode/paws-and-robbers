/**
 * Win-presentation FSM (GAME-SPEC §5).
 *   IDLE → EVALUATING → SMALL_WIN | TIER_CELEBRATION → COUNTER_RUNNING →
 *   COUNTER_LOCKING (final ~200ms) → COMPLETE.
 * The next spin is blocked until COMPLETE (autoplay/respin race is a known bug).
 *
 * Presentation is 100% painted: banner art via BannerView (scale-in overshoot,
 * god rays), amounts in the LOOT bitmap odometer (log1p front-load, per-digit
 * pop, Math.round(v*100)/100 every frame), particle budgets + trauma shake from
 * the §5 tier table, coin fountain on Big+.
 */
import { Container } from 'pixi.js';
import { Fx } from '../engine/fx';
import { PixiHud } from '../ui/pixihud';
import { BannerView } from '../ui/banner';
import { audio } from '../audio';
import { moneyWin } from '../currency';
import { timing } from '../anim';
import { WIN_TIERS, WinTier, particleBudget, tierFor } from '../winlevels';

const TIER_SFX: Record<string, string> = {
  tease: 'win_tease',
  nice: 'win_nice',
  big: 'win_big',
  mega: 'win_mega',
  epic: 'win_epic',
  legendary: 'win_legend_loop',
};

type FsmState = 'idle' | 'evaluating' | 'celebration' | 'counting' | 'locking' | 'complete';

export class WinFSM {
  private state: FsmState = 'idle';

  constructor(
    private hud: PixiHud,
    private fx: Fx,
    private shakeTarget: Container,
    private banner: BannerView,
  ) {}

  get busy(): boolean {
    return this.state !== 'idle' && this.state !== 'complete';
  }

  /** Front-loaded odometer curve: ~0.40 of value at 10% time, ~0.80 at 50%. */
  private shaped(p: number): number {
    const k = 28;
    return Math.log1p(k * p) / Math.log1p(k);
  }

  /**
   * Present one round win. `winX` = win / bet. Blocks until COMPLETE.
   * Sub-2x is Tier-0 (LDW-neutral): a quick count-up on the HUD readout, no card.
   */
  async present(winX: number, amount: number, bet: number): Promise<void> {
    this.state = 'evaluating';
    if (amount <= 0) {
      this.state = 'complete';
      this.state = 'idle';
      return;
    }
    const tier = tierFor(winX);

    if (tier.id === 'tease') {
      await this.countUp(0, amount, bet, tier, null);
      this.state = 'idle';
      return;
    }

    this.state = 'celebration';
    this.banner.show(tier.id);
    audio.play(TIER_SFX[tier.id]);
    audio.duck(0.4);
    const budget = particleBudget(tier);
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight * 0.42;
    this.fx.burst(cx, cy, Math.round(budget * 0.4), 120, 0xffc63b);
    if (tier.shake > 0) this.fx.shake(this.shakeTarget, tier.shake);
    if (tier.id !== 'nice') this.fx.coinFountain(cx, cy + 80, Math.round(budget * 0.12));
    if (tier.id === 'mega' || tier.id === 'epic' || tier.id === 'legendary') {
      this.fx.goldStorm(tier.durationMs * 0.4);
    }

    await this.countUp(0, amount, bet, tier, (v) => this.banner.setAmount(moneyWin(v, bet)));

    // COUNTER_LOCKING: short drum-roll → one cymbal + amount punch
    this.state = 'locking';
    audio.play('countup_lock');
    this.banner.pop();
    this.fx.burst(cx, cy, Math.round(budget * 0.6), 160, 0xff4fa3);
    if (tier.id !== 'nice') this.fx.coinFountain(cx, cy + 60, Math.round(budget * 0.1));

    await this.holdWithSkip(tier);
    await this.banner.hide();
    audio.duck(1, 500);
    this.state = 'complete';
    this.state = 'idle';
  }

  private countUp(
    from: number,
    to: number,
    bet: number,
    tier: WinTier,
    onFrame: ((v: number) => void) | null,
  ): Promise<void> {
    this.state = 'counting';
    const dur = timing.turbo ? tier.countUpMs * 0.4 : tier.countUpMs;
    return new Promise((resolve) => {
      const t0 = performance.now();
      let lastTick = 0;
      const step = (now: number) => {
        const p = dur <= 0 ? 1 : Math.min(1, (now - t0) / dur);
        const v = Math.round((from + (to - from) * this.shaped(p)) * 100) / 100;
        this.hud.setWinDisplay(v, bet);
        onFrame?.(v);
        if (now - lastTick > 80) {
          lastTick = now;
          if (p < 1) audio.play('countup_tick', { overlap: true });
        }
        if (p < 1) requestAnimationFrame(step);
        else {
          this.hud.setWinDisplay(to, bet);
          onFrame?.(to);
          resolve();
        }
      };
      requestAnimationFrame(step);
    });
  }

  private holdWithSkip(tier: WinTier): Promise<void> {
    return new Promise((resolve) => {
      const t0 = performance.now();
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        document.removeEventListener('pointerdown', onTap);
        resolve();
      };
      const onTap = () => {
        if (tier.skipMs == null) return; // legendary: no skip
        if (performance.now() - t0 >= tier.skipMs) finish();
      };
      document.addEventListener('pointerdown', onTap);
      setTimeout(finish, tier.durationMs);
    });
  }
}

export { WIN_TIERS };
