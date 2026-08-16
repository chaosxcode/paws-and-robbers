/**
 * Self-hosted audio manager — HTMLAudio, no external requests (ported from
 * hoardsweeper/audio.ts). Music layer with state-swap loops + ducking under
 * stingers/rollups; SFX layer with cloned overlap playback. Starts muted until a
 * user gesture. registerAudio() wires the full GAME-SPEC §6 manifest by filename
 * so the audio drop is a pure file-replacement.
 */

interface SfxDef {
  src: string;
  vol: number;
}

const MUTE_KEY = 'paws.muted';

/** HTMLMediaElement.volume throws outside [0,1] — rate/vol boosts must clamp. */
const clampVol = (v: number): number => Math.min(1, Math.max(0, v));

class AudioManager {
  private sfx = new Map<string, HTMLAudioElement>();
  private sfxDefs = new Map<string, SfxDef>();
  private music = new Map<string, HTMLAudioElement>();
  private currentMusic: string | null = null;
  private _muted = true;
  private unlocked = false;
  private musicVol = 0.55;
  private duckLevel = 1;

  constructor() {
    const saved = localStorage.getItem(MUTE_KEY);
    this._muted = saved == null ? false : saved === '1';
  }

  defineSfx(name: string, src: string, vol = 0.6): void {
    this.sfxDefs.set(name, { src, vol });
  }
  defineMusic(name: string, src: string, loop = true): void {
    const el = new Audio();
    el.loop = loop;
    el.preload = 'none';
    el.src = src;
    this.music.set(name, el);
  }

  unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    for (const [name, def] of this.sfxDefs) {
      const el = new Audio(def.src);
      el.preload = 'auto';
      el.volume = clampVol(def.vol);
      this.sfx.set(name, el);
    }
    if (this.currentMusic) this.startMusic(this.currentMusic);
  }

  get muted(): boolean {
    return this._muted;
  }
  setMuted(m: boolean): void {
    this._muted = m;
    localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    this.applyMusicVol();
    if (m) for (const el of this.music.values()) el.pause();
    else if (this.currentMusic && this.unlocked) this.startMusic(this.currentMusic);
  }

  play(name: string, opts?: { overlap?: boolean; vol?: number; rate?: number }): void {
    if (this._muted || !this.unlocked) return;
    const base = this.sfx.get(name);
    const def = this.sfxDefs.get(name);
    if (!base || !def) return;
    let el = base;
    if (opts?.overlap) {
      el = base.cloneNode(true) as HTMLAudioElement;
      el.volume = clampVol(opts?.vol ?? def.vol);
    } else {
      el.currentTime = 0;
      el.volume = clampVol(opts?.vol ?? def.vol);
    }
    if (opts?.rate) el.playbackRate = opts.rate;
    void el.play().catch(() => {});
  }

  /** Start a looping SFX bed (reel churn, vault heartbeat). Idempotent. */
  playLoop(name: string, vol?: number): void {
    if (this._muted || !this.unlocked) return;
    const el = this.sfx.get(name);
    const def = this.sfxDefs.get(name);
    if (!el || !def) return;
    el.loop = true;
    el.volume = clampVol(vol ?? def.vol);
    if (el.paused) {
      el.currentTime = 0;
      void el.play().catch(() => {});
    }
  }

  stopLoop(name: string): void {
    const el = this.sfx.get(name);
    if (!el) return;
    el.loop = false;
    el.pause();
    el.currentTime = 0;
  }

  setMusic(name: string | null): void {
    if (this.currentMusic === name) return;
    if (this.currentMusic) this.music.get(this.currentMusic)?.pause();
    this.currentMusic = name;
    if (name && this.unlocked && !this._muted) this.startMusic(name);
  }
  private startMusic(name: string): void {
    const el = this.music.get(name);
    if (!el) return;
    this.applyMusicVol();
    void el.play().catch(() => {});
  }

  duck(level: number, ms = 250): void {
    this.duckLevel = level;
    const target = this.effectiveMusicVol();
    const el = this.currentMusic ? this.music.get(this.currentMusic) : null;
    if (!el) return;
    const from = el.volume;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      el.volume = clampVol(from + (target - from) * k);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  private effectiveMusicVol(): number {
    return this._muted ? 0 : this.musicVol * this.duckLevel;
  }
  private applyMusicVol(): void {
    const el = this.currentMusic ? this.music.get(this.currentMusic) : null;
    if (el) el.volume = clampVol(this.effectiveMusicVol());
  }
}

export const audio = new AudioManager();

// GAME-SPEC §6 manifest — filenames = code constants (art/audio drop = file swap).
// Delivered package ships .ogg (q6) + .mp3 (128k) siblings; prefer OGG where decodable.
const SFX = [
  'ui_tap', 'ui_spin_press', 'ui_toggle', 'reel_churn_loop', 'reel_stop', 'reel_stop_final',
  'reel_stop_col1', 'reel_stop_col2', 'reel_stop_col3', 'reel_stop_col4', 'reel_stop_col5',
  'antic_riser', 'antic_stop_gold', 'scatter_land', 'scatter_trigger', 'coin_land', 'coin_lock',
  'medal_land', 'vault_trigger_burst', 'vault_reveal', 'vault_reset_relief', 'vault_tension_last',
  'vault_heartbeat_loop', 'crew_doubler', 'crew_payer', 'crew_collector', 'jackpot_mini',
  'jackpot_minor', 'jackpot_major', 'jackpot_grand', 'win_tease', 'win_nice', 'win_big', 'win_mega',
  'win_epic', 'win_legend_loop', 'countup_tick', 'countup_lock', 'fs_start', 'fs_mult_up',
  'fs_retrigger', 'fs_end', 'near_miss_deflate', 'getaway_tick', 'getaway_full',
];
const MUSIC = ['bgm_base', 'bgm_base_hot', 'bgm_tension', 'bgm_vault', 'bgm_fs', 'bgm_choir_riser', 'bgm_celebration'];

/** 110 BPM music grid (§3: quantize reel stops to the BPM grid). */
export const MUSIC_BPM = 110;
export const BEAT_MS = 60000 / MUSIC_BPM; // ≈545.45ms

export function registerAudio(): void {
  const ogg = new Audio().canPlayType('audio/ogg; codecs="vorbis"') !== '';
  const ext = ogg ? 'ogg' : 'mp3';
  for (const s of SFX) {
    const quiet = s === 'countup_tick' ? 0.35 : s.endsWith('_loop') ? 0.4 : 0.6;
    audio.defineSfx(s, `assets/sfx/${s}.${ext}`, quiet);
  }
  for (const m of MUSIC) audio.defineMusic(m, `assets/music/${m}.${ext}`, true);
}
