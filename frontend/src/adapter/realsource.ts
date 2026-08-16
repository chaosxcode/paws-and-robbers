/**
 * RealBookSource — the demo/replay loader's supply of REAL published books.
 *
 * Loads the sampled raw bundles (public/books/real/*.json, produced by
 * tools/sample_real_books.mjs from math/publish_files/books_*.jsonl.zst) and adapts
 * each on demand through the shared src/adapter/realbook.ts. This is the DEMO switch:
 * with no bundle (or on Stake) the game uses the live RGS / mock generator; when the
 * bundle is present and requested (?real=1 / ?book=<scenario>) the offline demo plays
 * genuine math-sdk books instead of the lively mock generator.
 */
import { Book, ModeId } from '../books';
import { adaptBook, RawBook } from './realbook';

interface ForcedEntry {
  mode: 'base' | 'vault_bonus';
  id: number;
  payout_x: number;
}
interface Manifest {
  forced: Record<string, ForcedEntry>;
  counts: Record<string, number>;
}

const modeKey = (mode: ModeId): 'base' | 'vault_bonus' =>
  mode === 'VAULT_BONUS' ? 'vault_bonus' : 'base';
const idMode = (k: 'base' | 'vault_bonus'): ModeId => (k === 'vault_bonus' ? 'VAULT_BONUS' : 'BASE');

export class RealBookSource {
  private bundles: Record<'base' | 'vault_bonus', RawBook[]> = { base: [], vault_bonus: [] };
  private manifest: Manifest | null = null;
  private cursor: Record<'base' | 'vault_bonus', number> = { base: 0, vault_bonus: 0 };
  loaded = false;

  async load(base = 'books/real/'): Promise<boolean> {
    try {
      const [b, v, m] = await Promise.all([
        fetch(base + 'base.json').then((r) => (r.ok ? r.json() : [])),
        fetch(base + 'vault_bonus.json').then((r) => (r.ok ? r.json() : [])),
        fetch(base + 'manifest.json').then((r) => (r.ok ? r.json() : null)),
      ]);
      this.bundles.base = Array.isArray(b) ? b : [];
      this.bundles.vault_bonus = Array.isArray(v) ? v : [];
      this.manifest = m;
      this.loaded = this.bundles.base.length > 0 || this.bundles.vault_bonus.length > 0;
    } catch {
      this.loaded = false;
    }
    return this.loaded;
  }

  /** Next real book for a mode, cycling the sample. Null when the bundle is empty. */
  next(mode: ModeId): Book | null {
    const k = modeKey(mode);
    const arr = this.bundles[k];
    if (!arr.length) return null;
    const raw = arr[this.cursor[k]++ % arr.length];
    return adaptBook(raw, mode);
  }

  /** A specific forced-seed scenario by name (from qa_forced_seeds.json). */
  forced(name: string): Book | null {
    const f = this.manifest?.forced?.[name];
    if (!f) return null;
    const raw = this.bundles[f.mode]?.find((x) => x.id === f.id);
    if (!raw) return null;
    return adaptBook(raw, idMode(f.mode));
  }

  scenarios(): string[] {
    return Object.keys(this.manifest?.forced ?? {});
  }
  forcedEntry(name: string): ForcedEntry | undefined {
    return this.manifest?.forced?.[name];
  }
}
