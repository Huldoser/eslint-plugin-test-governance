// Rewrites relative `.ts` specifiers in emitted `.d.ts` files to `.js`.
// TypeScript's `rewriteRelativeImportExtensions` rewrites `.js` emit, not type-only specifiers in `.d.ts`.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(import.meta.dirname, '..', 'dist');
const RELATIVE_TS_RE = /(\b(?:from\s+|import\s*\(\s*)['"]\.\.?\/[^'"]+)\.ts(['"])/g;

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (entry.name.endsWith('.d.ts')) {
      const before = readFileSync(full, 'utf8');
      const after = before.replace(RELATIVE_TS_RE, '$1.js$2');
      if (after !== before) writeFileSync(full, after);
    }
  }
}

walk(distDir);
