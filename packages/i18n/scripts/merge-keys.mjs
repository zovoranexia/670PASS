// Merges a batch of new messages into every dictionary and regenerates the Messages type.
//
//   node scripts/merge-keys.mjs path/to/batch.json
//
// batch.json: { "en": { "ns": { "key": "text" } }, "tet": {...}, "pt": {...}, "id": {...} }
// The script refuses to write anything unless all four languages define exactly the same new keys
// with the same {placeholders}, so a half-translated batch can never land.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LANGS = ['en', 'tet', 'pt', 'id'];
const batchPath = process.argv[2];
if (!batchPath) {
  console.error('usage: node scripts/merge-keys.mjs <batch.json>');
  process.exit(1);
}
const batch = JSON.parse(readFileSync(resolve(batchPath), 'utf8'));

const flatten = (obj, prefix = '') =>
  Object.entries(obj).flatMap(([k, v]) =>
    typeof v === 'string' ? [[`${prefix}${k}`, v]] : flatten(v, `${prefix}${k}.`),
  );
const placeholders = (text) =>
  [...text.matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1])
    .sort()
    .join(',');

const flat = Object.fromEntries(LANGS.map((l) => [l, new Map(flatten(batch[l] ?? {}))]));
const problems = [];
for (const key of new Set(LANGS.flatMap((l) => [...flat[l].keys()]))) {
  for (const l of LANGS) {
    if (!flat[l].has(key)) problems.push(`${l} is missing ${key}`);
    else if (placeholders(flat[l].get(key)) !== placeholders(flat.en.get(key) ?? ''))
      problems.push(`${l}:${key} placeholders differ from en`);
    else if (/'[{}]/.test(flat[l].get(key)))
      problems.push(`${l}:${key} has an apostrophe before a brace`);
    // ICU MessageFormat (next-intl) reads <tag> as a rich-text tag and fails on unknown ones
    else if (/[<>]/.test(flat[l].get(key)))
      problems.push(`${l}:${key} contains < or > (ICU treats it as a tag)`);
  }
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

const deepMerge = (target, source) => {
  for (const [k, v] of Object.entries(source)) {
    if (typeof v === 'string') target[k] = v;
    else deepMerge((target[k] ??= {}), v);
  }
  return target;
};

let added = 0;
for (const l of LANGS) {
  const file = join(root, 'locales', `${l}.json`);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const before = flatten(data).length;
  deepMerge(data, batch[l]);
  added = flatten(data).length - before;
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}
execFileSync(process.execPath, [join(root, 'scripts/gen-types.mjs')], { stdio: 'inherit' });
console.log(`merged batch: ${flat.en.size} keys (${added} new per language)`);
