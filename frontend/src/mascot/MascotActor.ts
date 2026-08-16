/**
 * MascotActor — "The Face" swap contract (GAME-SPEC §2).
 *
 * Day-1 actor = BanditActor (Rocco the raccoon), a PIXI.Container FK rig ported
 * from raccoon/preview/game_test.html. Swapping the star means supplying a new
 * MascotActor with the same 8 state-keys + a dock face — math is never touched.
 *
 * Event→state mapping (§3/§5): spin→idle_excited, small win→win_small,
 * big win→win_big, near-miss→near_miss, vault trigger→bonus_trigger,
 * vault/FS active→bonus_active(loop), feature end→bonus_end.
 */
import { Assets, Container, Graphics, Sprite, Texture } from 'pixi.js';
import { AnimDef, Pose, RigData, blendPose, computePose } from './rig';

export type MascotState =
  | 'idle_neutral'
  | 'idle_excited'
  | 'win_small'
  | 'win_big'
  | 'near_miss'
  | 'bonus_trigger'
  | 'bonus_active'
  | 'bonus_end';

export interface MascotActor {
  readonly view: Container;
  readonly ready: Promise<void>;
  play(state: MascotState): void;
  /** Dock left/behind reels (§5). compact=true → Popout-S micro/dock face. */
  dock(compact: boolean): void;
  undock(): void;
  update(now: number): void;
}

// The 8 codex states → this rig's authored animations. Placeholder mapping until
// the art drop supplies the 3 new frames (bonus_trigger/active/end + dock face).
const STATE_MAP: Record<MascotState, string> = {
  idle_neutral: 'idle',
  idle_excited: 'tail_wag',
  win_small: 'win_jump',
  win_big: 'big_win',
  near_miss: 'shock',
  bonus_trigger: 'wave',
  bonus_active: 'sneak', // thematic looping "working the vault" crouch
  bonus_end: 'big_win',
};

export class BanditActor extends Container implements MascotActor {
  readonly view: Container = this;
  ready: Promise<void>;

  private rig!: RigData;
  private tex: Record<string, Texture> = {};
  private sprites: Record<string, Sprite> = {};
  private shadow = new Graphics();
  private cur = 'idle';
  private t0 = performance.now();
  private mixFrom: Pose | null = null;
  private mixStart = 0;
  private lastPose: Pose | null = null;
  private compact = false;
  private loaded = false;

  constructor(private baseUrl = 'assets/raccoon/') {
    super();
    this.addChild(this.shadow);
    this.ready = this.load();
  }

  private async load(): Promise<void> {
    const rig = (await fetch(this.baseUrl + 'rig_data.json').then((r) => r.json())) as RigData;
    this.rig = rig;
    // load every unique attachment texture, keyed by attachment name
    const entries = Object.entries(rig.attachments);
    await Promise.all(
      entries.map(async ([name, att]) => {
        try {
          this.tex[name] = await Assets.load(this.baseUrl + 'parts_rig/' + att.file);
        } catch {
          /* placeholder art may be missing a part — skip; rig still animates */
        }
      }),
    );
    for (const slot of rig.slots) {
      const sp = new Sprite();
      sp.anchor.set(0.5);
      sp.visible = false;
      this.sprites[slot.name] = sp;
      this.addChild(sp);
    }
    this.loaded = true;
  }

  play(state: MascotState): void {
    const name = STATE_MAP[state] ?? 'idle';
    if (!this.loaded || !this.rig.anims[name]) return;
    if (name === this.cur && this.rig.loops[name]) return; // don't restart a running loop
    this.mixFrom = this.lastPose;
    this.mixStart = performance.now();
    this.cur = name;
    this.t0 = performance.now();
  }

  dock(compact: boolean): void {
    this.compact = compact;
    // Popout-S: collapse to the micro/dock face — hide limbs/props, keep head+beanie.
    if (compact && this.loaded) {
      for (const slot of this.rig.slots) {
        const keep = slot.name === 'head' || slot.name === 'beanie';
        if (!keep && this.sprites[slot.name]) this.sprites[slot.name].visible = false;
      }
    }
    this.visible = true;
  }

  undock(): void {
    this.compact = false;
  }

  update(now: number): void {
    if (!this.loaded) return;
    const A = this.rig.anims[this.cur];
    if (!A) return;
    const el = (now - this.t0) / 1000;
    let t: number;
    if (this.rig.loops[this.cur]) {
      t = el % A.duration;
    } else if (el >= A.duration + 0.55) {
      // one-shot → return to idle with a fresh mix
      this.mixFrom = this.lastPose;
      this.mixStart = now;
      this.cur = 'idle';
      this.t0 = now;
      t = 0;
    } else {
      t = Math.min(el, A.duration);
    }
    const anim: AnimDef = this.rig.anims[this.cur];
    let P = computePose(this.rig, anim, Math.min(t, anim.duration));
    if (this.mixFrom) {
      const mw = Math.min(1, (now - this.mixStart) / 1000 / 0.2);
      P = blendPose(this.rig, this.mixFrom, P, mw);
      if (mw >= 1) this.mixFrom = null;
    }
    this.lastPose = P;
    this.apply(P);
  }

  private apply(P: Pose): void {
    const W: Record<string, { x: number; y: number; a: number }> = { root: { x: 0, y: 0, a: 0 } };
    for (const bn of this.rig.boneOrder) {
      if (bn === 'root') continue;
      const b = this.rig.bones[bn];
      const p = P[bn] as { rot: number; tx: number; ty: number };
      const par = W[b.parent as string];
      const pa = (par.a * Math.PI) / 180;
      const ca = Math.cos(pa);
      const sa = Math.sin(pa);
      const lx = b.x + p.tx;
      const ly = b.y + p.ty;
      W[bn] = { x: par.x + lx * ca - ly * sa, y: par.y + lx * sa + ly * ca, a: par.a + p.rot };
    }
    for (const slot of this.rig.slots) {
      let att = slot.attachment;
      const over = P.__slots ? P.__slots[slot.name] : undefined;
      if (over !== undefined) att = over ?? null;
      const sp = this.sprites[slot.name];
      if (!att || !this.tex[att]) {
        sp.visible = false;
        continue;
      }
      if (this.compact && slot.name !== 'head' && slot.name !== 'beanie') {
        sp.visible = false;
        continue;
      }
      const a = this.rig.attachments[att];
      const b = W[slot.bone];
      const ar = (b.a * Math.PI) / 180;
      const ca = Math.cos(ar);
      const sa = Math.sin(ar);
      sp.visible = true;
      if (sp.texture !== this.tex[att]) sp.texture = this.tex[att];
      // rig Y is up; Pixi Y is down → negate the world Y and rotation
      sp.position.set(b.x + a.x * ca - a.y * sa, -(b.y + a.x * sa + a.y * ca));
      sp.rotation = -ar;
    }
    const hy = (P.hip as { ty: number } | undefined)?.ty ?? 0;
    const sq = Math.max(0.55, 1 - hy / 150);
    this.shadow
      .clear()
      .ellipse(0, 6, 150 * sq, 26 * sq)
      .fill({ color: 0x000000, alpha: 0.32 });
  }
}
