/**
 * Scene manager + the four scenes (GAME-SPEC §9 F1: Boot / Base / VaultRespin /
 * FreeSpins) and the §1 theme-lighting FSM. Each scene owns its background swap,
 * music bed, lighting state, and mascot behaviour on enter. The presenter drives
 * transitions (base → vault → freespins) as the book plays; the LightingLayer
 * renders the actual color overlays (gold-per-coin, alarm red, FS neon warmth).
 */
import { Sprite, Texture } from 'pixi.js';
import { audio } from '../audio';
import { MascotActor } from '../mascot/MascotActor';
import { LightingLayer } from '../lighting';

export type SceneName = 'boot' | 'base' | 'vault' | 'freespins';

export interface SceneContext {
  bg: Sprite;
  bgTex: Partial<Record<string, Texture>>;
  mascot: MascotActor;
  lighting: LightingLayer;
  onBgSwap?: () => void; // main re-fits the bg sprite to the viewport
}

interface Scene {
  name: SceneName;
  enter(ctx: SceneContext): void;
  exit?(ctx: SceneContext): void;
}

function swapBg(ctx: SceneContext, key: string): void {
  const t = ctx.bgTex[key];
  if (t) {
    ctx.bg.texture = t;
    ctx.bg.tint = 0xffffff;
    ctx.onBgSwap?.();
  }
}

const BootScene: Scene = {
  name: 'boot',
  enter(ctx) {
    swapBg(ctx, 'bg_menu');
    document.body.dataset.scene = 'boot';
  },
};

const BaseScene: Scene = {
  name: 'base',
  enter(ctx) {
    swapBg(ctx, 'bg_base');
    document.body.dataset.scene = 'base';
    ctx.lighting.set('base');
    audio.setMusic('bgm_base');
    ctx.mascot.undock();
    ctx.mascot.play('idle_neutral');
  },
};

const VaultRespinScene: Scene = {
  name: 'vault',
  enter(ctx) {
    swapBg(ctx, 'bg_vault');
    document.body.dataset.scene = 'vault';
    ctx.lighting.set('vault');
    audio.setMusic('bgm_vault');
    ctx.mascot.play('bonus_active');
  },
};

const FreeSpinsScene: Scene = {
  name: 'freespins',
  enter(ctx) {
    swapBg(ctx, 'bg_fs');
    document.body.dataset.scene = 'freespins';
    ctx.lighting.set('freespins');
    audio.play('fs_start');
    audio.setMusic('bgm_fs');
    ctx.mascot.play('bonus_active');
  },
};

const SCENES: Record<SceneName, Scene> = {
  boot: BootScene,
  base: BaseScene,
  vault: VaultRespinScene,
  freespins: FreeSpinsScene,
};

export class SceneManager {
  private current: SceneName = 'boot';

  constructor(private ctx: SceneContext) {}

  get scene(): SceneName {
    return this.current;
  }
  get lighting(): LightingLayer {
    return this.ctx.lighting;
  }

  goto(name: SceneName): void {
    if (name === this.current) return;
    SCENES[this.current].exit?.(this.ctx);
    this.current = name;
    SCENES[name].enter(this.ctx);
  }

  /** Anticipation cool-shift without a scene change (§1). */
  setLighting(l: 'base' | 'anticipation'): void {
    if (this.current !== 'base') return;
    this.ctx.lighting.set(l);
    audio.setMusic(l === 'anticipation' ? 'bgm_tension' : 'bgm_base');
  }
}
