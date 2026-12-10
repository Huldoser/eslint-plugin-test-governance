import assert from 'node:assert/strict';
import { it } from 'node:test';
import tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import plugin from '../../src/index.ts';
import limitRetries from '../../src/rules/limit-retries.ts';
import markerMatchesState from '../../src/rules/marker-matches-state.ts';
import noOrphanedMarker from '../../src/rules/no-orphaned-marker.ts';
import requireTicketInComments from '../../src/rules/require-ticket-in-comments.ts';
import requireTicket from '../../src/rules/require-ticket.ts';
import { runRule, settings, withOptions } from '../helpers.ts';

it('rejects inherited state overrides and sparse option arrays with ConfigError', () => {
  const inheritedStates = Object.create({ skip: { ticket: { preset: 'bogus' } } }) as Record<string, unknown>;
  const resolved = plugin.configure({ framework: 'playwright', states: inheritedStates });
  assert.ok(resolved.settings);
  assert.throws(() => plugin.configure({ framework: 'playwright', ticket: [,] as never }), /invalid options/);
});

runRule('moveToAnnotation handles .bind() without crashing or corrupting adjacent code', requireTicket, {
  valid: [],
  invalid: withOptions({ framework: 'playwright', annotations: { only: true } }, [
    {
      code: "import { test } from '@playwright/test';\n// SKIP: PROJ-1\ntest.skip.bind(null, 'a')(() => {});",
      errors: [{ messageId: 'useAnnotation', line: 2, suggestions: [] }],
    },
    {
      code: "import { test } from '@playwright/test';\n// SKIP: PROJ-1\ntest.skip.bind(null, 'a')((a, b) => {});",
      errors: [{ messageId: 'useAnnotation', line: 2, suggestions: [] }],
    },
    {
      code: "import { test } from '@playwright/test';\n// SKIP: PROJ-1\ntest.skip.bind(null, 'a')(() => {});\ntest('b', () => {});",
      errors: [{ messageId: 'useAnnotation', line: 2, suggestions: [] }],
    },
  ]),
});

runRule('removeMarkerComment preserves spacing before decimal dots and Unicode identifiers', noOrphanedMarker, {
  valid: [],
  invalid: [
    {
      code: "import { test } from '@playwright/test';\nconst x = 1/* SKIP: PROJ-1 */.toString();\ntest('a', async () => {});",
      errors: [
        {
          messageId: 'detached',
          suggestions: [
            {
              messageId: 'removeMarker',
              output: "import { test } from '@playwright/test';\nconst x = 1 .toString();\ntest('a', async () => {});",
            },
          ],
        },
      ],
    },
    {
      code: "import { test } from '@playwright/test';\nconst α = 1;\nfunction f() { return/* SKIP: PROJ-1 */α; }\ntest('a', async () => {});",
      errors: [
        {
          messageId: 'detached',
          suggestions: [
            {
              messageId: 'removeMarker',
              output:
                "import { test } from '@playwright/test';\nconst α = 1;\nfunction f() { return α; }\ntest('a', async () => {});",
            },
          ],
        },
      ],
    },
  ],
});

runRule('comments.keywords: [] still enforces ticketedDisables', requireTicketInComments, {
  valid: withOptions({ comments: { keywords: [], ticketedDisables: ['no-console'] } }, [
    "import { test } from '@playwright/test';\n// TODO: free text is allowed when keywords is empty\ntest('a', async () => {});",
    "import { test } from '@playwright/test';\n// eslint-disable-next-line no-console -- SKIP: PROJ-1\ntest.skip('a', async () => {});",
  ]),
  invalid: withOptions({ comments: { keywords: [], ticketedDisables: ['no-console'] } }, [
    {
      code: "import { test } from '@playwright/test';\n// eslint-disable-next-line no-console\ntest('a', async () => {});",
      errors: [{ messageId: 'missingDirectiveTicket', data: { keyword: 'TODO', example: 'PROJ-123' }, line: 2 }],
    },
  ]),
});

const twoTags = {
  framework: 'vitest' as const,
  customStates: {
    a: { when: '@a', marker: 'A' },
    b: { when: '@b', marker: 'B' },
  },
};

runRule('consecutive file-tag comments merge cleanly (no-orphaned-marker)', noOrphanedMarker, {
  valid: withOptions(twoTags, [
    "// A: PROJ-1\n// B: PROJ-2\n// @module-tag a\n// @module-tag b\nimport { test } from 'vitest';\ntest('x', () => {});",
  ]),
  invalid: [],
});

runRule('consecutive file-tag comments share markers cleanly (marker-matches-state)', markerMatchesState, {
  valid: withOptions(twoTags, [
    "// A: PROJ-1\n// B: PROJ-2\n// @module-tag a\n// @module-tag b\nimport { test } from 'vitest';\ntest('x', () => {});",
  ]),
  invalid: withOptions(twoTags, [
    {
      code: "// A: PROJ-1\n// @module-tag a\n// @module-tag b\nimport { test } from 'vitest';\ntest('x', () => {});",
      errors: [
        {
          messageId: 'sharedMarker',
          line: 1,
          suggestions: [
            {
              messageId: 'addMarker',
              output:
                "// A: PROJ-1\n// B: PROJ-1\n// @module-tag a\n// @module-tag b\nimport { test } from 'vitest';\ntest('x', () => {});",
            },
          ],
        },
      ],
    },
  ]),
});

runRule(
  'Vitest describe.each/describe.for, local module/shadowed aliases, and other-runner destructuring',
  requireTicket,
  {
    valid: [
      ...withOptions({ framework: 'vitest' }, [
        "import { describe, expect, test } from 'vitest';\ndescribe.each([(x) => x.trim()])('fn %#', (fn) => { test('trims', () => { expect(fn('hi')).toBe('hi'); }); });",
        "import { describe, expect, test } from 'vitest';\ndescribe.for([(x) => x.trim()])('fn %#', (fn) => { test('trims', () => { expect(fn('hi')).toBe('hi'); }); });",
        "import { describe, expect, test } from 'vitest';\n(cond ? describe.each([(x) => x.trim()]) : describe.for([(x) => x.trim()]))('fn %#', (fn) => { test('trims', () => { expect(fn('hi')).toBe('hi'); }); });",
        // Cyclic mutation aliases: must not poison the cache for `b`.
        "import { test } from 'vitest';\nconst a = { skip: true };\nconst b = { skip: true };\nlet p = a;\nlet q = b;\nif (false) q = p;\np = q;\np.skip = false;\ntest('first', a, () => {});\ntest('second', b, () => {});",
      ]),
      ...withOptions({ framework: 'playwright' }, [
        "import * as vitest from 'vitest';\nconst { test } = vitest;\ntest.skip('vitest test', () => {});",
        "const nodeTest = require('node:test');\nconst { test } = nodeTest;\ntest.skip('node test', () => {});",
        // `isGuarded` / `isEarlyExit`: catch return and try/finally early exit guard later skip.
        "test('t', () => { try { check(); } catch { return; } test.skip(); });",
        "test('t', () => { try { if (ready) return; } finally { cleanup(); } test.skip(); });",
        "test('t', () => { try { check(); } finally { if (ready) return; } test.skip(); });",
        "test('t', () => { if (false) { test.skip(); } });",
      ]),
      ...withOptions({ framework: 'playwright', requireReasonForConditional: true }, [
        "test('t', () => { test.skip(!1); });",
        "test('clipboard', ({ browserName }) => { const reason = `${browserName} has no clipboard`; if (isMobile) test.skip(reason); });",
      ]),
      ...withOptions({ framework: 'node-test', requireReasonForConditional: true }, [
        "import { test } from 'node:test';\ntest('t', { skip: !1 }, () => {});",
        "import { test } from 'node:test';\nconst reason = `${os} has no symlinks`;\ntest('symlinks', { skip: isWindows && reason }, () => {});",
      ]),
      ...withOptions(
        {
          framework: 'playwright',
          customStates: { quarantined: { when: '@quarantined', marker: 'QUARANTINED' } },
          reportUnreadableTags: true,
        },
        ["test('order', { tag: '@smoke', get label() { return 'x'; } }, () => {});"],
      ),
      ...withOptions({ framework: 'cypress', states: { retry: true } }, [
        "it('order', { retries: { runMode: 0, get label() { return 'x'; } } }, () => {});",
      ]),
      ...withOptions({ framework: 'playwright', states: { retry: true } }, [
        'test.describe.configure({ retries: void 0 });',
      ]),
      ...withOptions({ framework: 'vitest', states: { retry: true } }, [
        "import { test } from 'vitest';\ntest('t', { retry: { delay: 100 } }, () => {});",
      ]),
      ...withOptions({ framework: 'mocha', states: { retry: true } }, ["it('t', function () { this.retries(-1); });"]),
    ],
    invalid: [
      ...withOptions({ framework: 'vitest' }, [
        {
          code: "if (import.meta.vitest) { const vitest = import.meta.vitest; vitest.it.skip('a', () => {}); }",
          errors: [{ messageId: 'missingMarker' }],
        },
      ]),
      ...withOptions({ framework: 'playwright' }, [
        {
          code: "function setup() { const pw = require('@playwright/test'); pw.test.skip('a', () => {}); }",
          errors: [{ messageId: 'missingMarker' }],
        },
        {
          code: "import { test as base } from '@playwright/test';\nfunction register() { const test = true ? base.skip : base; test('broken', async () => {}); }",
          errors: [{ messageId: 'missingMarker' }],
        },
        {
          code: "import { test as base } from '@playwright/test';\nfunction register() { const test = base.skip.bind(null, 'broken'); test(async () => {}); }",
          errors: [{ messageId: 'missingMarker' }],
        },
        {
          code: "test('clipboard', ({ browserName }) => { test.skip(`${browserName} has no clipboard`); });",
          errors: [{ messageId: 'missingMarker' }],
        },
        {
          code: "test('t', () => { test.skip(!0); });",
          errors: [{ messageId: 'missingMarker' }],
        },
        {
          code: "test('t', () => { while (1) { test.skip(); break; } });",
          errors: [{ messageId: 'missingMarker' }],
        },
        {
          code: "test('t', () => { if (false) {} else { test.skip(); } });",
          errors: [{ messageId: 'missingMarker' }],
        },
      ]),
      ...withOptions({ framework: 'playwright', requireReasonForConditional: true }, [
        {
          code: "test('clipboard', () => { const r = null; test.skip(isMobile, r); test.skip(isMobile, void 0); });",
          errors: [{ messageId: 'missingReason' }, { messageId: 'missingReason' }],
        },
      ]),
      ...withOptions({ framework: 'playwright', states: { retry: true } }, [
        {
          code: 'const x = -y; test.describe.configure({ retries: x });',
          errors: [{ messageId: 'missingMarker' }],
        },
        {
          code: 'test.describe.configure({ retries: +2 });',
          errors: [{ messageId: 'missingMarker' }],
        },
      ]),
      ...withOptions(
        {
          framework: 'playwright',
          customStates: { quarantined: { when: '@quarantined', marker: 'QUARANTINED' } },
          reportUnreadableTags: true,
        },
        [
          {
            code: "test('order', { get tag() { return '@quarantined'; } }, () => {});",
            errors: [{ messageId: 'dynamicTags' }],
          },
          {
            code: "test('order', { get tag() { return '@quarantined'; }, set tag(v) {} }, () => {});",
            errors: [{ messageId: 'dynamicTags' }],
          },
        ],
      ),
    ],
  },
);

runRule(
  'mutation targets, getters/setters, conditional spreads, and runner config exports (limit-retries)',
  limitRetries,
  {
    valid: [
      ...withOptions({ framework: 'playwright', checkConfigRetries: true }, [
        'const opts = { retries: 5 }; [opts.retries] = [0]; export default opts;',
        'const opts = { retries: 5 }; ({ x: opts.retries } = { x: 0 }); export default opts;',
        'const opts = { retries: 5 }; [opts.retries = 0] = []; export default opts;',
        'const opts = { retries: 5 }; for (opts.retries of [0]) {} export default opts;',
        'const opts = { retries: 5 }; for (opts.retries in obj) {} export default opts;',
        'const opts = { retries: 5 }; const { alias = opts } = {}; alias.retries = 0; export default opts;',
        'const opts = { retries: 5 }; let alias; ({ alias } = { alias: opts }); alias.retries = 0; export default opts;',
        'const opts = { retries: 5 }; let alias; [, alias] = [0, opts]; alias.retries = 0; export default opts;',
        'const opts = { retries: 5 }; let rest; ({ ...rest } = { nested: opts }); rest.nested.retries = 0; export default opts;',
        'const opts = { retries: 5 }; let alias; ({ alias = opts } = {}); alias.retries = 0; export default opts;',
        'const opts = { retries: 5 }; let alias; ({ alias = null } = { alias: opts }); alias.retries = 0; export default opts;',
        'const s = { set retries(v) {} }; export default { retries: 5, ...s };',
        'const s = { set [unknown](v) {} }; export default { retries: 5, ...s };',
        'export default { retries: !1 ? 5 : 0 };',
        'export default { retries: 0 ? 5 : 0 };',
        'export default { retries: 5, ...(process.env.CI ? { set retries(v) {} } : {}) };',
      ]),
      ...withOptions({ framework: 'playwright', reportUnreadableRetries: true }, [
        'test.describe.configure({ retries: void 0 });',
      ]),
    ],
    invalid: [
      ...withOptions({ framework: 'playwright', checkConfigRetries: true }, [
        {
          code: "const helpers = { get baseURL() { return 'http://localhost'; } }; export default { retries: 5, ...helpers };",
          errors: [{ messageId: 'excessiveRetries', data: { count: 5, max: 2 } }],
        },
        {
          code: 'export default { retries: 5, ...(process.env.CI ? { timeout: 10 } : undefined) };',
          errors: [{ messageId: 'excessiveRetries', data: { count: 5, max: 2 } }],
        },
        {
          code: 'export default { retries: 5, ...(process.env.CI ? { timeout: 10 } : void 0) };',
          errors: [{ messageId: 'excessiveRetries', data: { count: 5, max: 2 } }],
        },
        {
          code: 'const opts = { retries: 5 }; const sink = {}; sink.ref = opts; export default opts;',
          errors: [{ messageId: 'excessiveRetries', data: { count: 5, max: 2 } }],
        },
        {
          code: "const baseProjects = [{ name: 'chromium', retries: 5 }]; export default { projects: [...baseProjects] };",
          errors: [{ messageId: 'excessiveRetries', data: { count: 5, max: 2 } }],
        },
        {
          code: 'const config = { retries: 5 }; export { config as default };',
          errors: [{ messageId: 'excessiveRetries', data: { count: 5, max: 2 } }],
        },
        {
          code: "const config = { retries: 5 }; export { config as 'default' };",
          errors: [{ messageId: 'excessiveRetries', data: { count: 5, max: 2 } }],
        },
        {
          code: 'const s = { set retries(v) {} }; export default { ...s, retries: 5 };',
          errors: [{ messageId: 'excessiveRetries', data: { count: 5, max: 2 } }],
        },
      ]),
      ...withOptions({ framework: 'vitest', checkConfigRetries: true }, [
        {
          code: 'export default function () { return { test: { retry: 5 } }; }',
          errors: [{ messageId: 'excessiveRetries', data: { count: 5, max: 2 } }],
        },
      ]),
      ...withOptions({ framework: 'webdriverio', checkConfigRetries: true }, [
        {
          code: 'const config = { specFileRetries: 5 }; export { config };',
          errors: [{ messageId: 'excessiveSpecFileRetries', data: { count: 5, max: 2 } }],
        },
        {
          code: 'module.exports.config = { specFileRetries: 5 };',
          errors: [{ messageId: 'excessiveSpecFileRetries', data: { count: 5, max: 2 } }],
        },
      ]),
    ],
  },
);

const tsTester = new RuleTester({ languageOptions: { parser: tsParser } });

tsTester.run(
  'TypeScript computed key assertions in memberName/memberKey/propertyName',
  plugin.rules['require-ticket'],
  {
    valid: [],
    invalid: [
      {
        code: "test['skip' as const]('t', () => {});",
        errors: [{ messageId: 'missingMarker', line: 1, column: 1, endLine: 1, endColumn: 26 }],
        name: 'unwraps as const on computed skip member',
        settings: settings({ framework: 'playwright' }),
      },
      {
        code: "const { ['test' as const]: spec } = require('@playwright/test'); spec.skip('t', () => {});",
        errors: [{ messageId: 'missingMarker', line: 1, column: 66, endLine: 1, endColumn: 79 }],
        name: 'unwraps as const on computed destructured property key',
        settings: settings({ framework: 'playwright' }),
      },
    ],
  },
);

tsTester.run('TypeScript computed key assertions in array/object mutators', plugin.rules['limit-retries'], {
  valid: [
    {
      code: "const arr = [5]; arr['pop' as const](); export default { retries: arr[0 as const] };",
      name: 'detects array pop mutator with as const computed key',
      settings: settings({ framework: 'playwright', checkConfigRetries: true }),
    },
    {
      code: "const opts = { retries: 5 }; Object['assign' as const](opts, { retries: 0 }); export default opts;",
      name: 'detects Object.assign mutator with as const computed key',
      settings: settings({ framework: 'playwright', checkConfigRetries: true }),
    },
  ],
  invalid: [],
});
