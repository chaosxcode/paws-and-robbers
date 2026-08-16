/**
 * Game controller — round state machine + all player-facing wiring (GAME-SPEC §3/§8).
 * DEMO path (mock books) and STAKE path (RGS bridge) feed the same Presenter.
 *
 * Compliance built in from day one:
 *  #2 active-round resume seeds the bet index from round.amount (snap to nearest).
 *  #4 two money formatters routed everywhere (moneyBal / moneyWin).
 *  #7 autoplay stop works MID-ROUND (spin button doubles as stop; spin() no-ops
 *     unless idle; steppers/buy locked while autoplaying incl. inter-spin gaps).
 *  Settle gated on WIRE payoutMultiplier>0 (sub-cent deadlock). Confirm modal
 *  before every paid mode. Spacebar spin + held-spin. Jurisdiction flags honoured.
 *  Fail-closed auth is handled by boot (main.ts).
 *
 * HUD input arrives through the PixiHud action registry (painted buttons);
 * only the DOM modals keep DOM listeners.
 */
import { Book, MODES, ModeId } from './books';
import { generateBook } from './mock/bookgen';
import { adaptBook, RawBook } from './adapter/realbook';
import { RealBookSource } from './adapter/realsource';
import { Presenter } from './present/presenter';
import { WinFSM } from './present/winfsm';
import { PixiHud } from './ui/pixihud';
import { lootDataURL } from './ui/lootfont';
import { audio } from './audio';
import { timing } from './anim';
import { askConfirm, closeModal, currentModal, openModal } from './modals';
import { moneyBal } from './currency';
import { sw, sweepDom } from './social';
import { renderInfo } from './info';
import { StakeBridge, eventsOf, fromMicros, getStakeBridge, resolveDefaultBet, toMicros } from './rgs';
import type { Criteria } from './books';

type RoundState = 'idle' | 'resuming' | 'playing' | 'presenting' | 'settling';

const DEMO_LEVELS = [0.1, 0.2, 0.5, 1, 2, 3, 5, 10, 20, 50, 100];

export class Controller {
  private state: RoundState = 'idle';
  private betLevels = DEMO_LEVELS;
  private betIdx = 3;
  private balance = 1000;
  private autoCount = 0;
  private autoPending = false;
  private autoTimer: number | null = null;
  private buyPending = false;
  private rgs: StakeBridge | null = null;
  private jur: Record<string, boolean> = {};
  private selectedAuto = 0;
  private selectedBuy: ModeId | null = null;
  private forcedCriteria: Criteria | null = null;
  private minRoundMs = 0;
  private netPosition = 0;
  private realSource: RealBookSource | null = null; // demo: play REAL published books
  private forcedBook: string | null = null; // ?book=<forced-seed scenario>, one-shot
  private demoSpins = 0; // dev-only: rounds actually started (QA sweep telemetry)

  constructor(
    private presenter: Presenter,
    private win: WinFSM,
    private hud: PixiHud,
  ) {}

  get bet(): number {
    return this.betLevels[this.betIdx];
  }
  private get autoplaying(): boolean {
    return this.autoCount > 0 || this.autoPending || this.autoTimer != null;
  }
  private get locked(): boolean {
    return this.state !== 'idle' || this.autoplaying || this.buyPending;
  }

  async init(): Promise<void> {
    this.rgs = getStakeBridge();
    if (this.rgs?.auth) {
      const a = this.rgs.auth;
      const cfg = a.config;
      if (cfg?.betLevels?.length) {
        this.betLevels = cfg.betLevels.map(fromMicros).filter((v) => v > 0).sort((x, y) => x - y);
      } else if (cfg?.minBet && cfg?.maxBet) {
        const min = fromMicros(cfg.minBet);
        const max = fromMicros(cfg.maxBet);
        const step = cfg.stepBet ? fromMicros(cfg.stepBet) : min;
        const lv: number[] = [];
        for (let v = min; v <= max + 1e-9 && lv.length < 500; v += step) lv.push(Number(v.toFixed(6)));
        if (lv.length) this.betLevels = lv;
      }
      const lo = cfg?.minBet != null ? fromMicros(cfg.minBet) : 0;
      const hi = cfg?.maxBet != null ? fromMicros(cfg.maxBet) : Infinity;
      this.betLevels = this.betLevels.filter((v) => v >= lo && v <= hi);
      if (!this.betLevels.length) this.betLevels = [lo > 0 ? lo : 1];
      // #2: restore the bet level the active round was played at; default otherwise
      const roundBet = a.round?.active === true && a.round.amount != null ? fromMicros(a.round.amount) : null;
      const def = roundBet ?? resolveDefaultBet(cfg, 1);
      const fi = this.betLevels.findIndex((l) => Math.abs(l - def) < 1e-9);
      const nearest = (t: number) =>
        this.betLevels.reduce((b, l, i) => (Math.abs(l - t) < Math.abs(this.betLevels[b] - t) ? i : b), 0);
      this.betIdx = fi >= 0 ? fi : roundBet != null ? nearest(roundBet) : 0;
      if (a.balance) this.balance = fromMicros(a.balance.amount);
      const j = (cfg?.jurisdiction ?? {}) as Record<string, boolean | number>;
      this.jur = j as Record<string, boolean>;
      if (j.disabledTurbo) this.hud.hideControl('turbo');
      if (j.disabledAutoplay) this.hud.hideControl('auto');
      if (j.disabledBuyFeature) this.hud.hideControl('bonus');
      if (j.displaySessionTimer) this.startSessionTimer();
      if (j.displayNetPosition) this.hud.showNet(true);
      this.minRoundMs = Number(j.minimumRoundDuration ?? 0) * 1000 || 0;
    }
    this.wireControls();
    this.refresh();
    this.hud.setBalance(this.balance);
    this.hud.setSoundMuted(audio.muted);
    this.hud.resetWin();
    this.hud.setLastWin(0, this.bet);

    if (!this.rgs) {
      // DEMO real-book switch: ?real=1 or ?book=<scenario> plays genuine published
      // books (sampled bundle) instead of the lively mock generator.
      const qs = new URLSearchParams(location.search);
      this.forcedBook = qs.get('book');
      if (qs.get('real') === '1' || this.forcedBook) {
        const src = new RealBookSource();
        await src.load();
        if (src.loaded) this.realSource = src;
      }
      (window as unknown as { __paws?: unknown }).__paws = {
        spin: (criteria?: Criteria, mode?: ModeId) => {
          this.forcedCriteria = criteria ?? null;
          void this.spin(mode);
        },
        // play a specific forced-seed scenario from real books (QA hook)
        book: (name: string) => {
          this.forcedBook = name;
          const mode = this.realSource?.forcedEntry(name)?.mode === 'vault_bonus' ? 'VAULT_BONUS' : 'BASE';
          void this.spin(mode as ModeId);
        },
        scenarios: () => this.realSource?.scenarios() ?? [],
        // dev-only QA telemetry for the headless sweep harness
        stats: () => ({ spins: this.demoSpins, busy: this.state !== 'idle' }),
        buyMenu: () => this.openBuyMenu(),
        info: () => {
          renderInfo(this.bet);
          openModal('m-info');
        },
      };
    }
  }

  /** Watch-or-Skip on an active round left open server-side. Call AFTER the loader is gone. */
  async maybeOfferResume(): Promise<void> {
    const round = this.rgs?.auth?.round;
    if (round?.active !== true) return;
    const events = eventsOf(round as never);
    document.getElementById('resume-body')!.textContent = sw('You have an unfinished round.');
    this.state = 'resuming';
    this.refresh();
    openModal('m-resume');
    await new Promise<void>((resolve) => {
      const watch = document.getElementById('resume-watch') as HTMLButtonElement;
      const skip = document.getElementById('resume-skip') as HTMLButtonElement;
      const bet = fromMicros((round as { amount?: number }).amount ?? toMicros(this.bet));
      const done = async (mode: 'watch' | 'skip') => {
        watch.onclick = null;
        skip.onclick = null;
        closeModal();
        this.state = 'presenting';
        this.refresh();
        try {
          if (mode === 'watch' && events.length) {
            const book = adaptBook(
              {
                id: 0,
                payoutMultiplier: Math.round(((round as { payoutMultiplier?: number }).payoutMultiplier ?? 0) * 100),
                events: events as unknown as RawBook['events'],
                criteria: (round as { criteria?: string }).criteria,
              },
              (round.mode?.toUpperCase() as ModeId) ?? 'BASE',
            );
            await this.presenter.present(book, { bet });
          } else {
            this.hud.setWinDisplay(fromMicros((round as { payout?: number }).payout ?? 0), bet);
          }
        } finally {
          await this.settle((round as { payoutMultiplier?: number }).payoutMultiplier ?? 0);
          this.state = 'idle';
          this.refresh();
          resolve();
        }
      };
      watch.onclick = () => void done('watch');
      skip.onclick = () => void done('skip');
    });
  }

  private async settle(wirePayoutMultiplier: number): Promise<void> {
    if (!this.rgs) return;
    if (wirePayoutMultiplier > 0) {
      try {
        const r = await this.rgs.endRound();
        if (r.balance) this.balance = fromMicros(r.balance.amount);
      } catch {
        try {
          const b = await this.rgs.balance();
          if (b.balance) this.balance = fromMicros(b.balance.amount);
        } catch {
          /* keep local */
        }
      }
      this.hud.setBalance(this.balance);
    }
  }

  /** @returns whether a round actually started. */
  async spin(mode?: ModeId): Promise<boolean> {
    if (this.state !== 'idle') return false;
    const m = mode ?? 'BASE';
    const cost = this.bet * MODES[m].cost;
    if (this.balance < cost) {
      this.stopAutoplay();
      this.hud.flashMessage('Balance too low for this play.');
      return false;
    }
    this.state = 'playing';
    this.hud.resetWin();
    this.hud.setSpinState('press');
    this.refresh();
    audio.unlock();
    audio.play('ui_spin_press');
    const roundStart = performance.now();
    this.updateNet(-cost);

    let started = true;
    try {
      let book: Book;
      const bet = this.bet;
      if (this.rgs) {
        const resp = await this.rgs.play(toMicros(this.bet), m); // m already UPPERCASE
        if (resp.balance) {
          this.balance = fromMicros(resp.balance.amount);
          this.hud.setBalance(this.balance);
        }
        const events = eventsOf(resp.round ?? null);
        if (!events.length) throw new Error('Empty state in round');
        // Stake serves the published math-sdk book shape → adapt to the engine
        // vocabulary the presenter reads (payoutMultiplier is re-derived from the
        // finalWin event inside adaptBook; settle still gates on the wire value).
        book = adaptBook(
          {
            id: 0,
            payoutMultiplier: Math.round((resp.round?.payoutMultiplier ?? 0) * 100),
            events: events as unknown as RawBook['events'],
            criteria: (resp.round as { criteria?: string } | undefined)?.criteria,
          },
          m,
        );
      } else {
        this.balance -= cost;
        this.hud.setBalance(this.balance);
        this.demoSpins++;
        // DEMO: a forced scenario, then the real sample, else the mock generator.
        let real: Book | null = null;
        if (this.realSource) {
          if (this.forcedBook) {
            real = this.realSource.forced(this.forcedBook);
            this.forcedBook = null;
          }
          real = real ?? this.realSource.next(m);
        }
        book = real ?? generateBook(m, undefined, this.forcedCriteria ?? undefined);
        this.forcedCriteria = null;
      }

      this.state = 'presenting';
      await this.presenter.present(book, {
        bet,
        onEventIndex: (idx) => {
          if (this.rgs && book.events.length > 25 && idx % 20 === 0) void this.rgs.event(String(idx)).catch(() => {});
        },
      });

      this.state = 'settling';
      const winX = book.payoutMultiplier / 100;
      this.updateNet(winX * bet);
      if (this.rgs) {
        await this.settle(winX);
      } else {
        this.balance += winX * bet;
        this.hud.setBalance(this.balance);
      }
      const elapsed = performance.now() - roundStart;
      if (this.minRoundMs > elapsed) await new Promise((r) => setTimeout(r, this.minRoundMs - elapsed));
    } catch (err) {
      this.stopAutoplay();
      started = false;
      const code = (err as { code?: string })?.code ?? '';
      const blocking = code === 'ERR_GLE' || code === 'ERR_LOC' || code === 'ERR_MAINTENANCE';
      if (blocking || code === 'ERR_IB') this.updateNet(cost);
      const msgs: Record<string, string> = {
        ERR_GLE: 'This play would exceed a limit on your account. The play was not placed.',
        ERR_LOC: 'Play is not available from your current location.',
        ERR_MAINTENANCE: 'The game server is briefly down for maintenance. Please try again shortly.',
        ERR_IB: 'Balance too low for this play.',
      };
      document.getElementById('error-body')!.textContent = sw(
        msgs[code] ?? 'Connection hiccup. Your balance is safe — the round will resolve when you reconnect.',
      );
      const retry = document.getElementById('error-retry') as HTMLButtonElement;
      retry.textContent = sw(blocking || code === 'ERR_IB' ? 'OK' : 'Retry');
      openModal('m-error');
      await new Promise<void>((res) => (retry.onclick = () => { retry.onclick = null; closeModal(); res(); }));
      if (this.rgs && !blocking) {
        try { await this.rgs.endRound(); } catch { /* no open round */ }
        try {
          const b = await this.rgs.balance();
          if (b.balance) this.balance = fromMicros(b.balance.amount);
          this.hud.setBalance(this.balance);
        } catch { /* offline */ }
      }
    } finally {
      this.buyPending = false;
      this.state = 'idle';
      this.hud.setSpinState('idle');
      this.refresh();
      this.maybeAutoNext();
    }
    return started;
  }

  // ---------- autoplay ----------
  private maybeAutoNext(): void {
    if (this.autoCount <= 0) return;
    this.autoCount--;
    this.hud.setAutoCount(this.autoCount);
    if (this.autoCount <= 0) return void this.stopAutoplay();
    if (this.balance < this.bet) {
      this.stopAutoplay();
      this.hud.flashMessage('Autoplay stopped — balance too low.');
      return;
    }
    this.autoPending = true;
    this.autoTimer = window.setTimeout(() => {
      this.autoTimer = null;
      this.autoPending = false;
      void this.spin();
    }, 380);
  }

  private stopAutoplay(): void {
    this.autoCount = 0;
    this.autoPending = false;
    if (this.autoTimer) {
      clearTimeout(this.autoTimer);
      this.autoTimer = null;
    }
    this.hud.setAutoCount(0);
    this.refresh();
  }

  // ---------- UI ----------
  private refresh(): void {
    this.hud.setBet(this.bet);
    // #7: spin stays live during autoplay (doubles as STOP); spin() no-ops unless idle
    this.hud.setSpinEnabled(this.autoplaying || (this.state === 'idle' && !this.autoPending));
    const lock = this.locked;
    this.hud.setBetEnabled(!(lock || this.betIdx === 0), !(lock || this.betIdx === this.betLevels.length - 1));
    this.hud.setBonusEnabled(!lock);
  }

  private updateNet(delta: number): void {
    this.netPosition += delta;
    this.hud.setNet(this.netPosition);
  }

  private startSessionTimer(): void {
    this.hud.showSession(true);
    const t0 = Date.now();
    setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      this.hud.setSessionTime(`${pad(s / 3600)}:${pad((s % 3600) / 60)}:${pad(s % 60)}`);
    }, 1000);
  }

  private wireControls(): void {
    const $ = (id: string) => document.getElementById(id)!;
    const uiBlocked = () => {
      if (currentModal() != null) return true;
      const loader = document.getElementById('loader');
      return !!loader && loader.style.display !== 'none' && loader.offsetParent !== null;
    };

    // ---- painted HUD actions ----
    this.hud.onAction('spin', () => {
      if (uiBlocked()) return;
      if (this.autoplaying) return void this.stopAutoplay();
      void this.spin();
    });
    this.hud.onAction('betDown', () => {
      if (this.locked || this.betIdx === 0) return;
      this.betIdx--;
      audio.play('ui_tap');
      this.refresh();
    });
    this.hud.onAction('betUp', () => {
      if (this.locked || this.betIdx === this.betLevels.length - 1) return;
      this.betIdx++;
      audio.play('ui_tap');
      this.refresh();
    });
    this.hud.onAction('turbo', () => this.toggleTurbo());
    this.hud.onAction('sound', () => this.toggleSound());
    this.hud.onAction('menu', () => {
      this.syncMenuToggles();
      openModal('m-menu');
    });
    this.hud.onAction('info', () => {
      renderInfo(this.bet);
      openModal('m-info');
    });
    this.hud.onAction('bonus', () => {
      if (uiBlocked() || this.locked) return;
      audio.unlock();
      audio.play('ui_tap');
      this.openBuyMenu();
    });
    this.hud.onAction('auto', () => {
      if (this.autoplaying) return void this.stopAutoplay();
      if (this.state !== 'idle') return;
      this.selectedAuto = 0;
      setDisabled('auto-start', true);
      $('auto-cost').textContent = '';
      document.querySelectorAll('#auto-counts .chip').forEach((b) => b.classList.remove('on'));
      openModal('m-auto');
    });

    // spacebar → spin; HOLD to keep spinning
    if (!(this.jur as { disabledSpacebar?: boolean }).disabledSpacebar) {
      let spaceHeld = false;
      let looping = false;
      const runHeld = async () => {
        if (looping) return;
        looping = true;
        while (spaceHeld && !uiBlocked() && !this.autoplaying) {
          const ok = await this.spin();
          if (!ok) break;
        }
        looping = false;
      };
      window.addEventListener('keydown', (e) => {
        if (e.code !== 'Space') return;
        e.preventDefault();
        if (e.repeat || uiBlocked()) return;
        if (this.autoplaying) return void this.stopAutoplay();
        spaceHeld = true;
        void runHeld();
      });
      window.addEventListener('keyup', (e) => {
        if (e.code === 'Space') spaceHeld = false;
      });
    }
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)) e.preventDefault();
    });

    // ---- modal internals (DOM, skinned by chrome art) ----
    document.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => closeModal()));

    // menu painted coin-toggles
    $('tgl-sound').addEventListener('click', () => this.toggleSound());
    $('tgl-turbo').addEventListener('click', () => this.toggleTurbo());

    // buy modal
    $('buy-accept').addEventListener('click', () => void this.onBuyAccept());
    document.querySelectorAll<HTMLElement>('.buy-card[data-buy]').forEach((card) => {
      card.addEventListener('click', () => {
        document.querySelectorAll('.buy-card').forEach((c) => c.classList.remove('selected'));
        card.classList.add('selected');
        this.selectedBuy = card.dataset.buy as ModeId;
        setDisabled('buy-accept', false);
        audio.play('ui_tap');
      });
    });
    $('buy-bet-down').addEventListener('click', () => {
      if (this.betIdx === 0) return;
      this.betIdx--;
      this.refreshBuyModal();
      this.refresh();
    });
    $('buy-bet-up').addEventListener('click', () => {
      if (this.betIdx === this.betLevels.length - 1) return;
      this.betIdx++;
      this.refreshBuyModal();
      this.refresh();
    });

    // autoplay setup
    document.querySelectorAll<HTMLButtonElement>('#auto-counts [data-n]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#auto-counts .chip').forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        this.selectedAuto = Number(b.dataset.n);
        $('auto-cost').textContent = sw(`${this.selectedAuto} automatic spins at ${moneyBal(this.bet)} per spin.`);
        sweepDom($('m-auto'));
        setDisabled('auto-start', false);
        audio.play('ui_tap');
      });
    });
    $('auto-start').addEventListener('click', () => {
      if (!this.selectedAuto) return;
      closeModal();
      this.autoCount = this.selectedAuto;
      this.hud.setAutoCount(this.autoCount);
      this.refresh();
      audio.play('ui_toggle');
      void this.spin();
    });
  }

  private toggleTurbo(): void {
    timing.turbo = !timing.turbo;
    this.hud.setTurboOn(timing.turbo);
    this.syncMenuToggles();
    audio.play('ui_toggle');
  }

  private toggleSound(): void {
    audio.setMuted(!audio.muted);
    if (!audio.muted) audio.unlock();
    this.hud.setSoundMuted(audio.muted);
    this.syncMenuToggles();
    audio.play('ui_toggle');
  }

  private syncMenuToggles(): void {
    document.getElementById('tgl-sound')?.classList.toggle('on', !audio.muted);
    document.getElementById('tgl-turbo')?.classList.toggle('on', timing.turbo);
  }

  private openBuyMenu(): void {
    if (this.locked) return;
    document.querySelectorAll('.buy-card').forEach((c) => c.classList.remove('selected'));
    this.selectedBuy = null;
    setDisabled('buy-accept', true);
    // single-card menu: auto-select it so Get Bonus is immediately tappable
    const cards = document.querySelectorAll<HTMLElement>('.buy-card[data-buy]');
    if (cards.length === 1) {
      cards[0].classList.add('selected');
      this.selectedBuy = cards[0].dataset.buy as ModeId;
      setDisabled('buy-accept', false);
    }
    this.refreshBuyModal();
    openModal('m-buy');
  }

  /** Prices painted in LOOT digits (canvas-rendered) on the card's blank plaque. */
  private refreshBuyModal(): void {
    void this.paintPrice('buy-bet-value', moneyBal(this.bet));
    document.querySelectorAll<HTMLElement>('[data-cost]').forEach((el) => {
      void this.paintPrice(el.id, moneyBal(this.bet * Number(el.dataset.cost)));
    });
    setDisabled('buy-bet-down', this.betIdx === 0);
    setDisabled('buy-bet-up', this.betIdx === this.betLevels.length - 1);
  }

  private async paintPrice(id: string, str: string): Promise<void> {
    const el = document.getElementById(id);
    if (!el) return;
    // split into LOOT-renderable part + webfont remainder (SC/GC/CA$… suffixes)
    const lootChars = /^[0-9.,×x+$\s]+$/;
    let lootPart = str;
    let rest = '';
    if (!lootChars.test(str)) {
      const m = str.match(/^([0-9.,×x+$\s]*)(.*)$/);
      lootPart = m?.[1] ?? '';
      rest = m?.[2] ?? str;
    }
    const img = el.querySelector('img') ?? el.appendChild(document.createElement('img'));
    const span = el.querySelector('span') ?? el.appendChild(document.createElement('span'));
    if (lootPart.trim()) {
      (img as HTMLImageElement).src = await lootDataURL(lootPart.trim(), 26);
      (img as HTMLImageElement).style.display = '';
    } else {
      (img as HTMLImageElement).style.display = 'none';
    }
    span.textContent = rest.trim();
  }

  private async onBuyAccept(): Promise<void> {
    if (!this.selectedBuy || this.locked) return;
    const mode = this.selectedBuy;
    const meta = MODES[mode]; // copy derived from the MODE, never event-embedded (#3)
    const cost = this.bet * meta.cost;
    closeModal();
    const desc: Record<string, string> = {
      VAULT_BONUS: `Vault Direct — go straight to the Vault Respin with a rich 9–12 starting coins. Cost: ${moneyBal(cost)}. Max win ${meta.maxWinX.toLocaleString()}×.`,
    };
    const ok = await askConfirm({
      title: 'Get Bonus',
      message: sw(`${desc[mode]} Confirm?`),
      confirmLabel: 'Get Bonus',
    });
    if (!ok || this.locked) return;
    if (this.balance < cost) {
      this.hud.flashMessage('Balance too low for this bonus.');
      return;
    }
    this.buyPending = true;
    this.refresh();
    const started = await this.spin(mode);
    if (!started) {
      this.buyPending = false;
      this.hud.flashMessage('This bonus could not start. Nothing was charged.');
      this.refresh();
    }
  }
}

// ---- tiny DOM helpers ----
const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
const setDisabled = (id: string, v: boolean) => {
  const el = document.getElementById(id) as HTMLButtonElement | null;
  if (el) el.disabled = v;
};
