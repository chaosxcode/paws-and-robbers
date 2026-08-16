/**
 * Book presenter — walks a round's predetermined events (GAME-SPEC §3/§5) and drives
 * reels, painted HUD, FX, the mascot, audio, scenes/lighting, and the win-tier FSM.
 * One presenter; present() resolves when the book has fully played out. Handles base
 * spins, the VAULT RESPIN hold-and-win (crew fires in the fixed resolution order with
 * escalating stingers + per-coin gold lighting + heartbeat loop), and free spins with
 * the only-up multiplier (neon warms as it climbs) — all inside ONE book.
 */
import {
  Book,
  CrewFire,
  EvFsEnd,
  EvFsMultUp,
  EvFsRetrigger,
  EvFsTrigger,
  EvGetaway,
  EvReveal,
  EvVaultEnd,
  EvVaultGrand,
  EvVaultRespin,
  EvVaultStart,
  EvVaultTrigger,
  EvWinInfo,
  MODES,
  SymbolId,
  VaultCoin,
  VAULT_TRIGGER_COINS,
  CELLS,
  fmtX,
} from '../books';
import { ReelEngine } from '../engine/reels';
import { PixiHud } from '../ui/pixihud';
import { Fx } from '../engine/fx';
import { MascotActor } from '../mascot/MascotActor';
import { WinFSM } from './winfsm';
import { BannerView } from '../ui/banner';
import { SceneManager } from '../scenes/scenes';
import { audio } from '../audio';
import { ms, wait } from '../anim';
import { moneyWin } from '../currency';
import { tierFor } from '../winlevels';

export interface PresentOptions {
  bet: number;
  onEventIndex?: (index: number) => void;
  onTotalWin?: (amount: number) => void;
}

const CREW_SFX: Record<string, string> = {
  doubler: 'crew_doubler',
  payer: 'crew_payer',
  collector: 'crew_collector',
  lookout: 'medal_land',
};

/** What a locked coin permanently reads (§3 hold-and-win): its own multiplier. */
const coinBadge = (valueH: number): string => fmtX(valueH) + '×';

export class Presenter {
  constructor(
    private reels: ReelEngine,
    private hud: PixiHud,
    private fx: Fx,
    private mascot: MascotActor,
    private win: WinFSM,
    private scenes: SceneManager,
    private banner: BannerView,
  ) {}

  private hold(standard: number, turbo?: number): Promise<void> {
    return wait(ms(standard, turbo));
  }

  async present(book: Book, opts: PresentOptions): Promise<void> {
    const bet = opts.bet;
    const capX = MODES[book.mode].maxWinX;
    let displayedTotal = 0;
    let inFreeSpins = false;
    let fsMult = 1;

    for (const ev of book.events) {
      switch (ev.type) {
        case 'reveal':
          await this.onReveal(ev as EvReveal);
          break;

        case 'winInfo':
          await this.onWinInfo(ev as EvWinInfo, bet, displayedTotal, capX);
          break;

        case 'setTotalWin': {
          const amount = (ev as { amount: number }).amount;
          displayedTotal = (Math.min(amount, capX * 100) / 100) * bet;
          this.hud.setWinDisplay(displayedTotal, bet);
          opts.onTotalWin?.(displayedTotal);
          break;
        }

        case 'getaway': {
          const e = ev as EvGetaway;
          this.hud.setGetaway(e.fill);
          audio.play(e.fill >= 1 ? 'getaway_full' : 'getaway_tick', { overlap: true });
          break;
        }

        // ---- VAULT ----
        case 'vaultTrigger':
          await this.onVaultTrigger(ev as EvVaultTrigger);
          break;
        case 'vaultStart':
          await this.onVaultStart(ev as EvVaultStart, bet);
          break;
        case 'vaultRespin':
          await this.onVaultRespin(ev as EvVaultRespin, bet);
          break;
        case 'vaultGrand':
          await this.onVaultGrand(ev as EvVaultGrand);
          break;
        case 'vaultEnd': {
          const e = ev as EvVaultEnd;
          // last word on the plates: the book's FINAL per-coin values, held on
          // screen while the vault closes so the total can be read off the board
          for (const c of e.coins ?? []) this.paintCoin(c);
          await this.hold(400, 200);
          audio.stopLoop('vault_heartbeat_loop');
          this.hud.showVaultPanel(false);
          this.hud.resetVaultLadder();
          this.scenes.lighting.setAlarm(false);
          this.reels.clearLocks();
          this.reels.clearBadges();
          this.vaultCoins.clear();
          this.scenes.goto(inFreeSpins ? 'freespins' : 'base');
          break;
        }

        // ---- FREE SPINS ----
        case 'fsTrigger': {
          const e = ev as EvFsTrigger;
          inFreeSpins = true;
          fsMult = 1;
          audio.play('scatter_trigger'); // siren fanfare (fs_start fires on scene enter)
          audio.duck(0.35);
          this.mascot.play('bonus_trigger');
          this.reels.highlight(e.scatterCells);
          this.reels.flashCells(e.scatterCells);
          this.fx.goldStorm(1400);
          this.hud.flashMessage(`FREE SPINS — ${e.spins} SPINS`, 2200);
          await this.hold(1400, 700);
          audio.duck(1, 600);
          this.reels.clearHighlights();
          this.scenes.goto('freespins');
          this.hud.setFsBadge(e.spins, fsMult);
          break;
        }
        case 'fsMultUp': {
          fsMult = (ev as EvFsMultUp).mult;
          audio.play('fs_mult_up');
          this.hud.setFsBadge(null, fsMult);
          this.scenes.lighting.setFsWarmth(fsMult / 10);
          this.hud.flashMessage(`MULTIPLIER ×${fsMult}`, 1000);
          break;
        }
        case 'fsRetrigger': {
          const e = ev as EvFsRetrigger;
          audio.play('fs_retrigger');
          this.mascot.play('idle_excited');
          this.hud.flashMessage(`+${e.added} SPINS`, 1600);
          this.hud.setFsBadge(e.spins, fsMult);
          await this.hold(1200, 600);
          break;
        }
        case 'fsEnd': {
          const e = ev as EvFsEnd;
          inFreeSpins = false;
          audio.play('fs_end');
          this.hud.hideFsBadge();
          this.scenes.lighting.setFsWarmth(0);
          this.scenes.goto('base');
          void e;
          break;
        }

        case 'finalWin': {
          const amount = ((ev as { amount: number }).amount / 100) * bet;
          const winX = (ev as { amount: number }).amount / 100;
          const tier = tierFor(winX);
          this.mascot.play(tier.id === 'tease' ? 'idle_neutral' : 'win_big');
          // Legendary earns the big-band celebration bed for its whole hold
          if (tier.id === 'legendary') audio.setMusic('bgm_celebration');
          await this.win.present(winX, amount, bet);
          // base-mode engagement stem: run hot after a real win, cool on a dead spin
          if (this.scenes.scene === 'base') {
            audio.setMusic(winX >= 2 ? 'bgm_base_hot' : 'bgm_base');
          } else if (tier.id === 'legendary') {
            audio.setMusic(this.scenes.scene === 'vault' ? 'bgm_vault' : 'bgm_fs');
          }
          this.hud.setLastWin(amount, bet);
          opts.onTotalWin?.(amount);
          break;
        }
      }
      opts.onEventIndex?.(ev.index ?? 0);
    }
    this.mascot.play('idle_neutral');
  }

  // ---------- base spin ----------
  private vaultLocked = new Set<number>();
  private getawayFill = 0.08;

  private async onReveal(e: EvReveal): Promise<void> {
    // a normal spin means the vault is behind us — never let a value plate survive
    // into the next round (a book that ends without vaultEnd would strand them)
    if (this.vaultCoins.size) {
      this.vaultCoins.clear();
      this.reels.clearBadges();
    }
    if (e.fsSpin != null) this.hud.setFsBadge(null, e.fsMult ?? 1);
    this.mascot.play('idle_excited');
    audio.play('ui_spin_press');
    const antic = e.anticipation ?? [];
    const teasing = antic.some((a) => a > 0) || (e.scatterCells?.length ?? 0) >= 2 || (e.coinCells?.length ?? 0) >= 6;
    if (teasing) {
      this.scenes.setLighting('anticipation');
      audio.play('antic_riser');
    }
    await this.reels.spinBoard(e.board, { anticipation: e.anticipation });
    // cosmetic getaway meter (§3 zero-RTP): fills as loot is SEEN, incl. losing spins
    const loot = (e.coinCells?.length ?? 0) + (e.scatterCells?.length ?? 0);
    this.getawayFill = Math.min(1, this.getawayFill + 0.012 + loot * 0.035);
    this.hud.setGetaway(this.getawayFill);
    if (loot > 0) audio.play('getaway_tick', { overlap: true });
    if (this.getawayFill >= 1) {
      audio.play('getaway_full');
      window.setTimeout(() => {
        this.getawayFill = 0.12;
        this.hud.setGetaway(this.getawayFill);
      }, 1400);
    }
    if (teasing) {
      const scNear = (e.scatterCells?.length ?? 0) === 2;
      const coinNear = (e.coinCells?.length ?? 0) >= 6 && (e.coinCells?.length ?? 0) < VAULT_TRIGGER_COINS;
      if (scNear || coinNear) {
        this.mascot.play('near_miss');
        audio.play('near_miss_deflate');
      }
      this.scenes.setLighting('base');
    }
    if ((e.scatterCells?.length ?? 0) >= 1) audio.play('scatter_land', { overlap: true });
    if ((e.coinCells?.length ?? 0) >= 1) audio.play('coin_land', { overlap: true });
  }

  private async onWinInfo(e: EvWinInfo, bet: number, displayedTotal: number, capX: number): Promise<void> {
    if (!e.wins.length) return;
    const tier = tierFor(e.totalWin / 100);
    if (tier.id !== 'tease') this.mascot.play('win_small');
    this.hud.setWinDisplay(Math.min(displayedTotal + (e.totalWin / 100) * bet, capX * bet), bet);
    // §3 reveal: white tint flash 80–120ms on winning cells, then floats left→right
    const allCells = e.wins.flatMap((w) => w.cells);
    this.reels.flashCells(allCells);
    const floats: Promise<void>[] = [];
    e.wins.forEach((w, i) => {
      this.reels.highlight(w.cells);
      const anchor = w.cells[Math.floor(w.cells.length / 2)];
      const p = this.reels.cellGlobal(anchor);
      const amt = (w.pay / 100) * bet;
      floats.push(
        (async () => {
          await wait(i * ms(150, 60));
          audio.play('coin_land', { overlap: true });
          this.fx.burst(p.x, p.y, 10, 60);
          if (w.pay >= 500) this.fx.coinFountain(p.x, p.y, 6);
          await this.fx.amountFloat(p.x, p.y, moneyWin(amt, bet), w.pay >= 2000);
        })(),
      );
    });
    await Promise.all(floats);
    await this.hold(260 + (e.wins.length - 1) * 40, 120);
    this.reels.clearHighlights();
  }

  // ---------- vault ----------
  /** Live value of every sticky coin, keyed by cell — mirrors the book so the
   *  badges painted on the coins are always the math's own numbers (round 3 #1). */
  private vaultCoins = new Map<number, number>();

  /** Lock a coin visually: real coin art + its permanent value plate. */
  private paintCoin(c: VaultCoin): void {
    if (!this.vaultLocked.has(c.cell)) return; // only cells the vault actually holds
    this.vaultCoins.set(c.cell, c.value);
    this.reels.setCellSymbol(c.cell, c.kind === 'medal' ? 'MD' : 'CN');
    this.reels.setCoinBadge(c.cell, coinBadge(c.value));
  }

  private setCoinValue(cell: number, value: number): void {
    if (!this.vaultCoins.has(cell)) return;
    this.vaultCoins.set(cell, value);
    this.reels.setCoinBadge(cell, coinBadge(value));
  }

  private async onVaultTrigger(e: EvVaultTrigger): Promise<void> {
    audio.duck(0.3); // stinger over ducked bed = the premium tell
    audio.play('vault_trigger_burst');
    this.mascot.play('bonus_trigger');
    this.reels.highlight(e.coinCells);
    this.reels.flashCells(e.coinCells);
    this.fx.goldStorm(1800);
    // painted VAULT CRACKED banner = the cinematic hype buffer before respin 1 (§3)
    await this.banner.showEvent('vault_cracked', ms(2200, 1000));
    audio.duck(1, 600);
    this.reels.clearHighlights();
    this.scenes.goto('vault');
  }

  private async onVaultStart(e: EvVaultStart, bet: number): Promise<void> {
    this.hud.showVaultPanel(true);
    this.hud.setVaultRespins(e.respins);
    this.scenes.lighting.setVaultGlow(e.coins.length / CELLS);
    audio.playLoop('vault_heartbeat_loop');
    this.vaultLocked = new Set(e.coins.map((c) => c.cell));
    this.vaultCoins.clear();
    this.reels.clearBadges();
    const cells = e.coins.map((c) => c.cell);
    this.reels.paintLocked(cells);
    for (const c of e.coins) {
      const p = this.reels.cellGlobal(c.cell);
      audio.play('coin_lock', { overlap: true });
      if (c.kind === 'medal' && c.jackpot) this.hud.lightJackpot(c.jackpot);
      this.paintCoin(c); // value plate STAYS for the whole feature
      void this.fx.amountFloat(p.x, p.y, c.kind === 'medal' ? c.jackpot!.toUpperCase() : coinBadge(c.value), false);
    }
    audio.play('vault_reveal');
    void bet;
    await this.hold(700, 350);
  }

  private async onVaultRespin(e: EvVaultRespin, bet: number): Promise<void> {
    // the respin BEAT: unlocked cells visibly churn + stop before the outcome lands
    await this.reels.respinUnlocked(this.vaultLocked);
    if (e.newCoins.length) {
      for (const c of e.newCoins) this.vaultLocked.add(c.cell);
      this.reels.paintLocked(e.newCoins.map((c) => c.cell));
      this.reels.flashCells(e.newCoins.map((c) => c.cell));
      let ratchet = 1;
      for (const c of e.newCoins) {
        const p = this.reels.cellGlobal(c.cell);
        audio.play('coin_lock', { overlap: true, rate: 1 + 0.05 * ratchet++ });
        if (c.kind === 'medal' && c.jackpot) this.hud.lightJackpot(c.jackpot);
        this.paintCoin(c);
        void this.fx.amountFloat(p.x, p.y, c.kind === 'medal' ? c.jackpot!.toUpperCase() : coinBadge(c.value), false);
      }
      if (e.reset) {
        audio.play('vault_reset_relief');
        this.mascot.play('idle_excited');
      }
    } else {
      this.mascot.play('bonus_active');
    }
    // the book's own board snapshot re-asserts every sticky value (a coin the crew
    // grew in an earlier respin keeps showing its CURRENT worth, never a stale one)
    for (const c of e.boardCoins ?? []) this.paintCoin(c);
    for (const fire of e.crewFires) {
      await this.playCrewFire(fire, bet);
    }
    // §1: gold chamber glow intensifies per locked coin; alarm-red at 1 respin left
    this.scenes.lighting.setVaultGlow(e.coinsOnBoard / CELLS);
    this.hud.setVaultRespins(e.respinsLeft, e.respinsLeft <= 1);
    this.scenes.lighting.setAlarm(e.respinsLeft <= 1);
    if (e.respinsLeft <= 1) audio.play('vault_tension_last');
    // choir riser takes over when the vault is ~3/4 full (§6 meter-80% mapping)
    if (e.coinsOnBoard >= CELLS * 0.75) audio.setMusic('bgm_choir_riser');
    await this.hold(e.newCoins.length ? 520 : 380, 200);
  }

  private async playCrewFire(fire: CrewFire, bet: number): Promise<void> {
    audio.play(CREW_SFX[fire.crew] ?? 'coin_lock');
    const src = this.reels.cellGlobal(fire.cell);
    this.fx.burst(src.x, src.y, 14, 80, fire.crew === 'doubler' ? 0xff6b5c : 0xffc63b);
    if (fire.crew === 'lookout' && fire.jackpot) {
      this.hud.lightJackpot(fire.jackpot);
      audio.duck(0.4);
      audio.play(`jackpot_${fire.jackpot}`);
      setTimeout(() => audio.duck(1, 500), 900);
      if (fire.award) {
        void this.fx.amountFloat(src.x, src.y, fmtX(fire.award) + '×', true);
      }
    }
    fire.targets.forEach((t, i) => {
      const p = this.reels.cellGlobal(t);
      const label =
        fire.crew === 'doubler' ? '×2' : '+' + fmtX(fire.deltas[i] ?? 0) + '×';
      void this.fx.amountFloat(p.x, p.y, label, false);
      // the plate follows the crew maths immediately; the next respin's board
      // snapshot (and vaultEnd) re-assert the book's own values regardless
      const before = this.vaultCoins.get(t);
      if (before != null) {
        this.setCoinValue(t, fire.crew === 'doubler' ? before * 2 : before + (fire.deltas[i] ?? 0));
      }
    });
    if (fire.crew === 'collector' && fire.sourceAfter != null) {
      this.setCoinValue(fire.cell, fire.sourceAfter);
    }
    void bet;
    await this.hold(360, 160);
  }

  private async onVaultGrand(e: EvVaultGrand): Promise<void> {
    audio.stopLoop('vault_heartbeat_loop');
    audio.duck(0.3);
    audio.play('jackpot_grand');
    setTimeout(() => audio.duck(1, 700), 1600);
    this.mascot.play('win_big');
    this.fx.goldStorm(2600);
    this.fx.burst(window.innerWidth / 2, window.innerHeight * 0.4, 60, 200, 0xffc63b);
    this.fx.coinFountain(window.innerWidth / 2, window.innerHeight * 0.5, 26);
    this.hud.lightJackpot('grand');
    this.hud.flashMessage('GRAND — VAULT FILLED!', 3000);
    void e;
    await this.hold(2200, 1100);
  }
}

// board-shaping helper kept here so mock + presenter agree on the blank vault look
export function blankVaultBoard(): SymbolId[] {
  return new Array(20).fill('L4');
}
