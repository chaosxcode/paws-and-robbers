/**
 * Emit the hand-tuned seed book JSONs to public/books/ (GAME-SPEC §9 deliverable:
 * "seeded books incl. one base win, one vault trigger w/ crew modifiers, one FS
 * trigger, one near-miss"). Deterministic — searches seeds for the exact scenario
 * shape, then writes it. Run: npx tsx tools/emit_seed_books.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { generateBook } from '../src/mock/bookgen';
import type { Book, BookEvent } from '../src/books';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, '..', 'public', 'books');
mkdirSync(OUT, { recursive: true });

type Pred = (b: Book) => boolean;
const has = (b: Book, t: BookEvent['type']) => b.events.some((e) => e.type === t);

function find(forced: Parameters<typeof generateBook>[2], pred: Pred, mode: 'BASE' | 'VAULT_BONUS' = 'BASE'): Book {
  for (let s = 1; s < 5000; s++) {
    const b = generateBook(mode, s, forced);
    if (pred(b)) return b;
  }
  return generateBook(mode, 1, forced);
}

const hasCrew: Pred = (b) => b.events.some((e) => e.type === 'vaultRespin' && (e as { crewFires: unknown[] }).crewFires.length > 0);
const isGrand: Pred = (b) => has(b, 'vaultGrand');

const books: Record<string, Book> = {
  base_win: find('big', (b) => has(b, 'winInfo') && b.payoutMultiplier >= 500),
  vault_crew: find('vault', (b) => hasCrew(b) && b.payoutMultiplier > 0),
  vault_grand: find('vault', (b) => isGrand(b)),
  fs_trigger: find('freespins', (b) => has(b, 'fsTrigger') && has(b, 'fsMultUp')),
  near_miss: find('nearmiss', (b) => has(b, 'reveal')),
  buy_vault: find(undefined, (b) => hasCrew(b), 'VAULT_BONUS'),
};

for (const [name, book] of Object.entries(books)) {
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(book, null, 2));
  const x = (book.payoutMultiplier / 100).toFixed(2);
  console.log(`${name}.json  →  ${book.criteria}, ${book.events.length} events, payout ${x}×`);
}
console.log('seed books written to public/books/');
