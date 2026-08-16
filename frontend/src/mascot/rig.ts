/**
 * FK rig data types + sampling math — ported verbatim from the BanditActor rig
 * (raccoon/preview/game_test.html). Pure functions; no Pixi dependency so the
 * math stays unit-testable and art-swappable.
 *
 * A "pose" is per-bone { rot, tx, ty } plus __slots attachment overrides. Tracks
 * are keyframe lists [time, [values], bezier|null]; slot tracks are step lists
 * [time, attachmentName|null].
 */

export type Keyframe = [number, number[], number[] | null];
export type SlotKey = [number, string | null];

export interface BoneDef {
  parent: string | null;
  x: number;
  y: number;
}
export interface AttachmentDef {
  slot: string;
  x: number;
  y: number;
  width: number;
  height: number;
  file: string;
}
export interface SlotDef {
  name: string;
  bone: string;
  attachment: string | null;
}
export interface AnimTrack {
  rotate?: Keyframe[];
  translate?: Keyframe[];
}
export interface AnimDef {
  duration: number;
  bones: Record<string, AnimTrack>;
  slots: Record<string, SlotKey[]>;
}
export interface RigData {
  origin: [number, number];
  canvas: [number, number];
  bones: Record<string, BoneDef>;
  boneOrder: string[];
  slots: SlotDef[];
  attachments: Record<string, AttachmentDef>;
  loops: Record<string, boolean>;
  anims: Record<string, AnimDef>;
}

export interface Pose {
  [bone: string]: { rot: number; tx: number; ty: number } | Record<string, string | null | undefined> | undefined;
  __slots?: Record<string, string | null | undefined>;
}

/** Cubic-bezier easing solve (Newton iteration), matching the source rig. */
export function bez(e: number[] | null, u: number): number {
  if (!e) return u;
  const [x1, y1, x2, y2] = e;
  let s = u;
  for (let i = 0; i < 5; i++) {
    const s1 = 1 - s;
    const x = 3 * s1 * s1 * s * x1 + 3 * s1 * s * s * x2 + s * s * s;
    const dx = 3 * s1 * s1 * x1 + 6 * s1 * s * (x2 - x1) + 3 * s * s * (1 - x2);
    if (Math.abs(dx) < 1e-6) break;
    s -= (x - u) / dx;
    s = Math.max(0, Math.min(1, s));
  }
  const s1 = 1 - s;
  return 3 * s1 * s1 * s * y1 + 3 * s1 * s * s * y2 + s * s * s;
}

export function sample(tr: Keyframe[] | undefined, t: number): number[] | null {
  if (!tr) return null;
  const last = tr[tr.length - 1];
  if (t <= tr[0][0]) return tr[0][1].slice();
  if (t >= last[0]) return last[1].slice();
  for (let i = 0; i < tr.length - 1; i++) {
    const a = tr[i];
    const b = tr[i + 1];
    if (t <= b[0]) {
      const u = (t - a[0]) / (b[0] - a[0] || 1e-9);
      const w = bez(a[2], u);
      return a[1].map((v, k) => v + (b[1][k] - v) * w);
    }
  }
  return last[1].slice();
}

export function sampleSlot(sl: SlotKey[] | undefined, t: number): string | null | undefined {
  if (!sl) return undefined;
  let n: string | null = null;
  for (const [kt, kn] of sl) {
    if (t >= kt) n = kn;
    else break;
  }
  return n;
}

export function computePose(rig: RigData, anim: AnimDef | undefined, t: number): Pose {
  const P: Pose = {};
  for (const bn of rig.boneOrder) {
    if (bn === 'root') {
      P[bn] = { rot: 0, tx: 0, ty: 0 };
      continue;
    }
    let rot = 0;
    let tx = 0;
    let ty = 0;
    if (anim) {
      const tr = anim.bones[bn];
      if (tr) {
        const r = sample(tr.rotate, t);
        if (r) rot = r[0];
        const tt = sample(tr.translate, t);
        if (tt) {
          tx = tt[0];
          ty = tt[1];
        }
      }
    }
    P[bn] = { rot, tx, ty };
  }
  const slots: Record<string, string | null | undefined> = {};
  if (anim) for (const s in anim.slots) slots[s] = sampleSlot(anim.slots[s], t);
  P.__slots = slots;
  return P;
}

export function blendPose(rig: RigData, A: Pose, B: Pose, w: number): Pose {
  const P: Pose = {};
  for (const bn of rig.boneOrder) {
    const a = A[bn] as { rot: number; tx: number; ty: number };
    const b = B[bn] as { rot: number; tx: number; ty: number };
    P[bn] = {
      rot: a.rot + (b.rot - a.rot) * w,
      tx: a.tx + (b.tx - a.tx) * w,
      ty: a.ty + (b.ty - a.ty) * w,
    };
  }
  P.__slots = w < 0.5 ? A.__slots ?? {} : B.__slots ?? {};
  return P;
}
