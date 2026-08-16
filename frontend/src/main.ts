/**
 * Boot (GAME-SPEC §9 F1 Boot scene). Pixi Application, painted-HUD construction,
 * fail-closed auth, and the mandatory replay-URL mode as its own boot path.
 *
 * Studio-tier pass: the entire HUD is in-canvas painted art (PixiHud), amounts are
 * the LOOT bitmap font, win banners are painted art (BannerView), and the §1 theme
 * lighting renders through LightingLayer. Load order: webfont + LOOT + UI art first
 * (small), hide the loader, then the heavier symbol/bg textures stream in.
 *
 * Layer order guarantees the mascot never covers the grid (§5):
 *   bg(0) → mascot(1) → reels(2) → fx(3) → lighting(4) → hud(5) → banner(6).
 */
import { Application, Assets, Container, Sprite, Texture } from 'pixi.js';
import { SymbolId, Book, MODES, ModeId } from './books';
import { ReelEngine } from './engine/reels';
import { Fx } from './engine/fx';
import { PixiHud, HudTextures } from './ui/pixihud';
import { LootFont } from './ui/lootfont';
import { BannerView, BannerTextures } from './ui/banner';
import { LightingLayer } from './lighting';
import { WinFSM } from './present/winfsm';
import { Presenter } from './present/presenter';
import { SceneManager } from './scenes/scenes';
import { BanditActor, MascotActor } from './mascot/MascotActor';
import { SpineRoccoActor } from './mascot/SpineActor';
import { Controller } from './controller';
import { adaptBook, RawBook } from './adapter/realbook';
import { audio, registerAudio } from './audio';
import { getBridgeAlways, eventsOf, fromMicros } from './rgs';
import { detectSocial, setSocial, sweepDom } from './social';
import { setCurrency, moneyBal, moneyWin } from './currency';
import { timing } from './anim';
import { assertPaytableComplete } from './info';

const SYMBOL_IDS: SymbolId[] = ['W', 'H1', 'H2', 'H3', 'H4', 'H5', 'L1', 'L2', 'L3', 'L4', 'SC', 'CN', 'MD'];
const BG_KEYS = ['bg_base', 'bg_vault', 'bg_fs', 'bg_menu'];

function fatal(msg: string): void {
  const l = document.getElementById('loader');
  if (l) l.style.display = 'none';
  const f = document.getElementById('fatal')!;
  f.querySelector('#fatal-msg')!.textContent = msg;
  f.classList.add('show');
}

async function loadTexture(url: string): Promise<Texture | undefined> {
  try {
    return await Assets.load(url);
  } catch {
    return undefined;
  }
}

/** Self-hosted webfont should be ready before Pixi Text rasterizes — but never
 *  block boot on it (timeout race; fonts.ready relayout catches the swap). */
async function loadWebfont(): Promise<void> {
  try {
    const face = new FontFace('Baloo 2', "url('assets/fonts/baloo2.woff2') format('woff2')", {
      weight: '400 800',
      display: 'swap',
    });
    const loaded = await Promise.race([
      face.load(),
      new Promise<null>((r) => setTimeout(() => r(null), 2500)),
    ]);
    if (loaded) document.fonts.add(loaded as FontFace);
  } catch {
    /* fallback stack still renders */
  }
}

async function boot(): Promise<void> {
  const qs = new URLSearchParams(location.search);
  const bridge = getBridgeAlways();

  // ---- fail-closed auth (§8): a Stake launch with a bad rgs_url/auth blocks entry ----
  if (bridge?.isStake && qs.get('replay')?.toLowerCase() !== 'true') {
    try {
      await bridge.ready;
    } catch (e) {
      fatal('Failed to connect to the game server. Please relaunch the game.');
      void e;
      return;
    }
  }

  // ---- currency + social from auth ----
  const currency = bridge?.auth?.balance?.currency ?? qs.get('currency') ?? 'USD';
  setCurrency(currency);
  const social = detectSocial(qs, currency, bridge?.auth?.config?.jurisdiction?.socialCasino);
  setSocial(social);
  document.body.classList.toggle('social', social);

  // ---- Pixi app ----
  const RES = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
  const app = new Application();
  await app.init({ resizeTo: window, background: 0x241a2e, antialias: true, resolution: RES, autoDensity: true, preference: 'webgl' });
  document.getElementById('game-container')!.appendChild(app.canvas);
  // main-thread texture decode: worker-based decode can deadlock under headless
  // virtual time, and ~30 small webps decode fine inline (must run before any load)
  await Assets.init({ preferences: { preferWorkers: false } }).catch(() => {});

  // ---- fonts + core UI art (small; loads before the loader hides) ----
  registerAudio();
  const [, loot] = await Promise.all([loadWebfont(), LootFont.load()]);
  const ui = async (n: string) => (await loadTexture(`assets/ui/${n}.webp`)) ?? Texture.WHITE;
  const ban = async (n: string) => (await loadTexture(`assets/banners/${n}.webp`)) ?? Texture.WHITE;
  const [
    logoT, chromeT, spinIdleT, spinPressT, spinDisabledT,
    turboT, autoT, betMinusT, betPlusT, soundT, menuT, infoT,
    pMiniT, pMinorT, pMajorT, pGrandT,
    bNiceT, bBigT, bMegaT, bEpicT, bLegendT, bVaultT,
    coinT, bgBaseT,
  ] = await Promise.all([
    ui('logo'), ui('chrome_sheet'), ui('spin_idle'), ui('spin_press'), ui('spin_disabled'),
    ui('btn_turbo'), ui('btn_auto'), ui('btn_bet_minus'), ui('btn_bet_plus'),
    ui('btn_sound'), ui('btn_menu'), ui('btn_info'),
    ban('plaque_mini'), ban('plaque_minor'), ban('plaque_major'), ban('plaque_grand'),
    ban('banner_nice'), ban('banner_big'), ban('banner_mega'), ban('banner_epic'),
    ban('banner_legendary'), ban('banner_vault_cracked'),
    loadTexture('assets/symbols/CN.webp').then((t) => t ?? Texture.WHITE),
    loadTexture('assets/bg/bg_base.webp'),
  ]);

  // QA assert: every symbol id resolves to an info image (complaint #5)
  const missing = assertPaytableComplete();
  if (missing.length) console.warn('paytable missing symbols:', missing);

  // ---- stage layers ----
  const bgTex: Partial<Record<string, Texture>> = { bg_base: bgBaseT };
  const bg = new Sprite(bgBaseT ?? Texture.WHITE);
  if (!bgBaseT) bg.tint = 0x241a2e;
  const mascotLayer = new Container();
  const reels = new ReelEngine(loot); // LOOT digits paint the sticky vault coin values
  reels.setChrome(chromeT);
  const fx = new Fx();
  fx.setCoinTexture(coinT);
  const lighting = new LightingLayer();
  const hudTex: HudTextures = {
    logo: logoT, chrome: chromeT,
    spinIdle: spinIdleT, spinPress: spinPressT, spinDisabled: spinDisabledT,
    btnTurbo: turboT, btnAuto: autoT, btnBetMinus: betMinusT, btnBetPlus: betPlusT,
    btnSound: soundT, btnMenu: menuT, btnInfo: infoT,
    plaqueMini: pMiniT, plaqueMinor: pMinorT, plaqueMajor: pMajorT, plaqueGrand: pGrandT,
    coin: coinT,
  };
  const hud = new PixiHud(hudTex, loot);
  const bannerTex: BannerTextures = {
    nice: bNiceT, big: bBigT, mega: bMegaT, epic: bEpicT,
    legendary: bLegendT, vaultCracked: bVaultT,
  };
  const banner = new BannerView(bannerTex, loot);
  app.stage.addChild(bg, mascotLayer, reels.view, fx.view, lighting.view, hud.view, banner.view);

  // The Face: official-runtime Spine actor (mesh tail + 4.2 physics + IK, plus
  // heist_entrance / vault_celebration). Falls back to the FK BanditActor if the
  // runtime or skeleton fails — the mascot being VISIBLE is the gate (§2 swap contract).
  let mascot: MascotActor;
  try {
    const spineActor = new SpineRoccoActor('assets/raccoon/spine/');
    await Promise.race([
      spineActor.ready,
      new Promise((_, rej) => setTimeout(() => rej(new Error('spine load timeout')), 8000)),
    ]);
    mascot = spineActor;
  } catch (e) {
    console.warn('Spine mascot unavailable, using FK BanditActor:', e);
    const fk = new BanditActor('assets/raccoon/');
    mascot = fk;
    void fk.ready.then(() => fk.play('idle_neutral'));
  }
  mascotLayer.addChild(mascot.view);

  // ---- layout: HUD first, board clamped between its measured clusters ----
  const fitBg = (): void => {
    if (!bg.texture) return;
    const s = Math.max(window.innerWidth / bg.texture.width, window.innerHeight / bg.texture.height);
    bg.scale.set(s);
    bg.position.set(
      (window.innerWidth - bg.texture.width * s) / 2,
      (window.innerHeight - bg.texture.height * s) / 2,
    );
  };
  const scenes = new SceneManager({ bg, bgTex, mascot, lighting, onBgSwap: fitBg });
  const winfsm = new WinFSM(hud, fx, reels.view, banner);
  const presenter = new Presenter(reels, hud, fx, mascot, winfsm, scenes, banner);

  const layout = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    hud.layout(w, h);
    const board = hud.computeBoard();
    reels.layout(board.x, board.y, board.cell, board.gap);
    banner.layout(w, h);
    lighting.layout(w, h);
    fitBg();
    const dock = hud.mascotDock(board);
    mascot.view.position.set(dock.x, dock.y);
    mascot.view.scale.set(dock.scale);
    mascot.dock(document.body.classList.contains('popout'));
  };
  layout();
  // the HUD re-runs the whole layout when a cluster appears mid-round (vault panel)
  hud.onRelayout(() => layout());
  let rl: number | null = null;
  const onResize = () => {
    if (rl) return;
    rl = requestAnimationFrame(() => {
      rl = null;
      layout();
    });
  };
  window.addEventListener('resize', onResize);
  window.visualViewport?.addEventListener('resize', onResize);
  // webfont metrics can shift after load — re-run the layout pass once ready
  document.fonts?.ready.then(() => layout()).catch(() => {});

  // ---- mascot ticker ----
  app.ticker.add(() => mascot.update(performance.now()));
  timing.reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  scenes.goto('base');

  // symbols + mascot complete BEFORE the loader drops (each load already races a
  // timeout, so a stalled file can never hang boot — it just falls back). Only the
  // three non-base backgrounds keep streaming behind the game.
  const symTex = new Map<SymbolId, Texture>();
  await Promise.all([
    ...SYMBOL_IDS.map(async (id) => {
      const t = await loadTexture(`assets/symbols/${id}.webp`);
      if (t) symTex.set(id, t);
    }),
    Promise.race([mascot.ready, new Promise<void>((r) => setTimeout(r, 8000))]),
  ]);
  reels.setSymbolTextures(symTex);
  void (async () => {
    await Promise.all(
      BG_KEYS.filter((k) => k !== 'bg_base').map(async (k) => (bgTex[k] = await loadTexture(`assets/bg/${k}.webp`))),
    );
  })();

  // ---- REPLAY-URL mode (mandatory gate) — its own boot path, no session calls ----
  if (qs.get('replay')?.toLowerCase() === 'true') {
    await runReplay(qs, bridge, presenter, hud);
    finishLoad();
    return;
  }

  // ---- live controller ----
  const controller = new Controller(presenter, winfsm, hud);
  await controller.init();
  sweepDom(document.body); // sweep restricted words after the modals are populated
  finishLoad();
  await controller.maybeOfferResume();

  // demo QA bar (local-preview only) — OFF by default; the chip bar overlaps the top
  // reel row, so it must be opt-in via ?qa=1. The ?demo= auto-run capture hook below
  // stays independent of the visible bar.
  if (!bridge?.isStake) {
    if (qs.get('qa') === '1') wireDemoBar();
    // ?demo=<criteria|BONUS_*|buymenu|info> or ?book=<forced-seed> auto-runs (QA hook)
    const demo = qs.get('demo');
    const bookName = qs.get('book');
    const paws = (window as unknown as {
      __paws?: { spin: (c?: string, m?: string) => void; book: (n: string) => void; buyMenu: () => void; info: () => void };
    }).__paws;
    if (bookName) {
      setTimeout(() => paws?.book(bookName), 700);
    } else if (demo) {
      setTimeout(() => {
        if (demo === 'buymenu') paws?.buyMenu();
        else if (demo === 'info') paws?.info();
        else if (demo === 'VAULT_BONUS') paws?.spin(undefined, demo);
        else paws?.spin(demo);
      }, 700);
    }
  }
}

function finishLoad(): void {
  const l = document.getElementById('loader');
  if (l) l.style.display = 'none';
  const unlock = () => {
    audio.unlock();
    window.removeEventListener('pointerdown', unlock);
  };
  window.addEventListener('pointerdown', unlock);
}

// ---- replay ----
async function runReplay(
  qs: URLSearchParams,
  bridge: ReturnType<typeof getBridgeAlways>,
  presenter: Presenter,
  hud: PixiHud,
): Promise<void> {
  const game = qs.get('game') ?? '';
  const version = qs.get('version') ?? '';
  // The replay URL carries the PUBLISHED math mode name (lowercase `base` /
  // `vault_bonus`), while MODES is keyed by the engine's UPPERCASE ids — the raw
  // cast crashed boot with "The game failed to start" on every real replay
  // (Stake round 1). Normalize case-insensitively; unknown → BASE.
  const modeRaw = (qs.get('mode') ?? 'BASE').toUpperCase();
  const mode = (MODES[modeRaw as ModeId] ? modeRaw : 'BASE') as ModeId;
  const event = qs.get('event') ?? '';
  const amount = qs.get('amount') ? fromMicros(Number(qs.get('amount'))) : 1; // replay amount is micro-units
  // qs `lang` rides every replay launch (checklist) — replay makes no session calls,
  // so it needs no forwarding; the game's copy is English-only in social mode.
  document.body.classList.add('replay');

  let book: Book | null = null;
  let payoutX = 0;
  try {
    const r = await bridge!.fetchReplay(game, version, qs.get('mode') ?? 'base', event);
    const events = eventsOf(r as never);
    payoutX = r.payoutMultiplier ?? 0;
    // replay returns the published math-sdk book → adapt to engine vocabulary
    book = adaptBook(
      {
        id: 0,
        payoutMultiplier: Math.round(payoutX * 100),
        events: events as unknown as RawBook['events'],
        criteria: (r as { criteria?: string }).criteria,
      },
      mode,
    );
  } catch {
    fatal('Replay could not be loaded.');
    return;
  }

  // Upfront card (checklist Replay Support): mode in IN-GAME terminology, the play
  // cost, the worth multiplier, and the final amount — visible BEFORE playback.
  // Labels carry the mandated social renames via the sweep (Base Bet→Base Play,
  // Cost Multiplier→Feature Multiplier, Payout Multiplier→Final Multiplier).
  const meta = MODES[mode];
  const set = (id: string, text: string): void => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  set('rv-mode', meta.label);
  set('rv-bet', moneyBal(amount));
  set('rv-cost-mult', `${meta.cost}×`);
  set('rv-total-cost', moneyBal(amount * meta.cost));
  set('rv-pm', `${Math.round(payoutX * 100) / 100}×`);
  set('rv-win', moneyWin(payoutX * amount, amount));
  const panel = document.getElementById('replay-panel')!;
  sweepDom(panel);
  panel.classList.add('show');
  const play = document.getElementById('replay-play') as HTMLButtonElement | null;
  const again = document.getElementById('replay-again') as HTMLButtonElement | null;

  const run = async () => {
    panel.classList.remove('show'); // clean grid during playback (no persistent bar)
    await presenter.present(book!, { bet: amount }); // balance writes are never made in replay
    panel.classList.add('show');
    again?.classList.add('show'); // replay-the-event button at the end of the sequence
  };
  if (play) play.onclick = () => void run();
  if (again) again.onclick = () => void run();
  void hud;
}

function wireDemoBar(): void {
  const bar = document.getElementById('demo-bar');
  if (!bar) return;
  bar.style.display = 'flex';
  const paws = (window as unknown as { __paws?: { spin: (c?: string, m?: string) => void } }).__paws;
  bar.querySelectorAll<HTMLElement>('[data-demo]').forEach((b) => {
    b.addEventListener('click', () => {
      const d = b.dataset.demo!;
      if (d === 'VAULT_BONUS') paws?.spin(undefined, d);
      else paws?.spin(d);
    });
  });
}

boot().catch((e) => {
  console.error(e);
  fatal('The game failed to start. Please reload.');
});
