/**
 * SpineRoccoActor — "The Face" on the OFFICIAL @esotericsoftware/spine-pixi-v8
 * runtime (licensed). Renders bandit_mesh.json: weighted mesh tail (3-bone chain),
 * Spine 4.2 physics on tail/satchel/beanie (automatic follow-through on every
 * animation), 2-bone arm IK, plus two upgrade anims — heist_entrance (rappel drop,
 * mapped to bonus_trigger) and vault_celebration (backflip + tail helicopter,
 * mapped to bonus_end).
 *
 * Same MascotActor contract as BanditActor — the star stays swappable (§2). Boot
 * tries this actor first and falls back to the FK BanditActor if the runtime or
 * assets fail, so "mascot visible" is never gated on the upgrade.
 */
import { Spine } from '@esotericsoftware/spine-pixi-v8';
import { Assets, Container } from 'pixi.js';
import { MascotActor, MascotState } from './MascotActor';

// 8 codex state-keys → skeleton animation names (per export/bandit_loops.json)
const STATE_MAP: Record<MascotState, string> = {
  idle_neutral: 'idle',
  idle_excited: 'tail_wag',
  win_small: 'win_jump',
  win_big: 'big_win',
  near_miss: 'shock',
  bonus_trigger: 'heist_entrance',
  bonus_active: 'sneak',
  bonus_end: 'vault_celebration',
};

const LOOP: Record<string, boolean> = {
  idle: true, tail_wag: true, walk: true, run: true, sneak: true,
  win_jump: false, sad: false, big_win: false, wave: false, shock: false,
  heist_entrance: false, vault_celebration: false,
};

export class SpineRoccoActor extends Container implements MascotActor {
  readonly view: Container = this;
  readonly ready: Promise<void>;
  private spine: Spine | null = null;
  private compact = false;
  private cur = 'idle';

  constructor(base = 'assets/raccoon/spine/') {
    super();
    this.ready = this.load(base);
  }

  private async load(base: string): Promise<void> {
    Assets.add({ alias: 'rocco-skel', src: base + 'bandit_mesh.json' });
    Assets.add({ alias: 'rocco-atlas', src: base + 'bandit.atlas' });
    await Assets.load(['rocco-skel', 'rocco-atlas']);
    const spine = Spine.from({ skeleton: 'rocco-skel', atlas: 'rocco-atlas' });
    this.spine = spine;
    spine.state.setAnimation(0, 'idle', true);
    // small default mix so state hops blend instead of snapping
    spine.state.data.defaultMix = 0.18;
    this.addChild(spine);
  }

  play(state: MascotState): void {
    const sp = this.spine;
    if (!sp) return;
    const name = STATE_MAP[state] ?? 'idle';
    if (!sp.skeleton.data.findAnimation(name)) return;
    const loop = LOOP[name] ?? true;
    if (this.cur === name && loop) return; // don't restart a running loop
    this.cur = name;
    sp.state.setAnimation(0, name, loop);
    if (!loop) {
      sp.state.addAnimation(0, 'idle', true, 0);
      this.cur = 'idle'; // queued return
    }
  }

  dock(compact: boolean): void {
    this.compact = compact;
    // Popout-S: the whole actor scales down via mascotDock(); nothing to hide —
    // the mesh version stays readable small.
    this.visible = true;
    void this.compact;
  }

  undock(): void {
    this.compact = false;
  }

  update(_now: number): void {
    /* no-op: spine-pixi autoUpdate drives AnimationState + physics on the ticker */
  }
}
