// Generates src/messages.generated.ts (the `Messages` interface) from locales/en.json.
//
// Why: letting tsup/rollup-dts infer the type from the JSON import renames keys that collide with
// other identifiers (`persons` -> `persons_1`), which silently breaks typed access in consumers.
// An explicit interface is stable. `tet`, `pt` and `id` are still compiler-checked against it.
//
//   node scripts/gen-types.mjs          write the file
//   node scripts/gen-types.mjs --check  exit 1 when the committed file is stale (used by tests)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = JSON.parse(readFileSync(join(root, 'locales/en.json'), 'utf8'));
const target = join(root, 'src/messages.generated.ts');

const isIdentifier = (key) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key);

function render(node, indent) {
  const pad = '  '.repeat(indent);
  const lines = Object.entries(node).map(([key, value]) => {
    const name = isIdentifier(key) ? key : JSON.stringify(key);
    return typeof value === 'string'
      ? `${pad}  readonly ${name}: string;`
      : `${pad}  readonly ${name}: ${render(value, indent + 1)};`;
  });
  return `{\n${lines.join('\n')}\n${pad}}`;
}

const content = `// AUTO-GENERATED from locales/en.json by scripts/gen-types.mjs — do not edit by hand.
// Regenerate with \`pnpm --filter @670pass/i18n gen:types\`.

export interface Messages ${render(source, 0)}
`;

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    /* missing counts as stale */
  }
  if (current !== content) {
    console.error(
      'src/messages.generated.ts is out of date — run `pnpm --filter @670pass/i18n gen:types`',
    );
    process.exit(1);
  }
} else {
  writeFileSync(target, content);
  console.log('wrote src/messages.generated.ts');
}
