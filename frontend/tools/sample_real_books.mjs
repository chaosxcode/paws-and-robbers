/**
 * Sample a small, playable set of REAL published books per mode into the frontend
 * bundle the demo/replay loader plays (the full books_*.jsonl.zst are ~340MB and
 * never ship). Includes ALL 20 forced-seed scenarios plus a random spread.
 *
 * Output (game/public/books/real/):
 *   base.json          [ raw math-sdk book, ... ]
 *   vault_bonus.json   [ raw math-sdk book, ... ]
 *   manifest.json      { forced: { <scenario>: {mode, id} }, counts, generatedAt }
 *
 * The books are stored RAW (math-sdk vocabulary); src/adapter/realbook.ts adapts
 * them in the browser — one adapter, shared with the live RGS path.
 *
 * usage: node tools/sample_real_books.mjs [randomBase=40] [randomVault=25]
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUB = join(HERE, '..', 'math', 'publish_files');
const PUBLISH = '/home/x/Desktop/heist/math/publish_files';
const OUT = join(HERE, '..', 'public', 'books', 'real');
const RAND_BASE = Number(process.argv[2] ?? 40);
const RAND_VAULT = Number(process.argv[3] ?? 25);

const forced = JSON.parse(readFileSync(join(PUBLISH, 'qa_forced_seeds.json'), 'utf8'));
void PUB;

// forced-seed → mode: buy scenarios play the vault_bonus (buy) book; all others base.
const modeOf = (name) => (name.startsWith('11') ? 'vault_bonus' : 'base');

// mulberry32 seeded RNG for a reproducible spread
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const modes = {
  base: { file: 'books_base.jsonl.zst', total: 300000, forcedIds: new Set(), rand: RAND_BASE },
  vault_bonus: { file: 'books_vault_bonus.jsonl.zst', total: 200000, forcedIds: new Set(), rand: RAND_VAULT },
};

// collect forced ids per mode + a manifest of scenario → {mode,id}
const manifestForced = {};
for (const [name, spec] of Object.entries(forced)) {
  const mode = modeOf(name);
  modes[mode].forcedIds.add(spec.book_id);
  manifestForced[name] = { mode, id: spec.book_id, payout_x: spec.payout_x };
}

// wanted line indices per mode (forced ∪ random)
for (const [mode, m] of Object.entries(modes)) {
  const r = rng(mode === 'base' ? 1337 : 4242);
  const want = new Set(m.forcedIds);
  while (want.size < m.forcedIds.size + m.rand) want.add(Math.floor(r() * m.total));
  m.want = want;
}

function extract(mode) {
  const m = modes[mode];
  return new Promise((resolve, reject) => {
    const proc = spawn('zstd', ['-dc', join(PUBLISH, m.file)], { stdio: ['ignore', 'pipe', 'ignore'] });
    const rl = createInterface({ input: proc.stdout, crlfDelay: Infinity });
    const got = new Map();
    const maxId = Math.max(...m.want);
    let id = 0;
    rl.on('line', (line) => {
      if (m.want.has(id)) {
        try {
          got.set(id, JSON.parse(line));
        } catch {
          /* skip a malformed line */
        }
        if (got.size >= m.want.size || id >= maxId) rl.close();
      }
      id++;
    });
    rl.on('close', () => {
      proc.kill('SIGKILL');
      // order: forced first (stable), then the rest by id
      const forcedIds = [...m.forcedIds].filter((x) => got.has(x));
      const rest = [...got.keys()].filter((x) => !m.forcedIds.has(x)).sort((a, b) => a - b);
      const books = [...forcedIds, ...rest].map((x) => got.get(x));
      resolve(books);
    });
    proc.on('error', reject);
  });
}

mkdirSync(OUT, { recursive: true });
const counts = {};
for (const mode of Object.keys(modes)) {
  process.stderr.write(`extracting ${mode} (${modes[mode].want.size} books)...\n`);
  const books = await extract(mode);
  writeFileSync(join(OUT, `${mode}.json`), JSON.stringify(books));
  counts[mode] = books.length;
  process.stderr.write(`  wrote ${books.length} ${mode} books\n`);
}
writeFileSync(
  join(OUT, 'manifest.json'),
  JSON.stringify({ forced: manifestForced, counts, generatedAt: new Date().toISOString() }, null, 2),
);
process.stderr.write(`manifest: ${JSON.stringify(counts)}\n`);
