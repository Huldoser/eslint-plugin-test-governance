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
    "import { test } from '@playwright/test';\n// eslint-disable-next-line no-console -- TODO: PROJ-1\ntest('a', async () => {});",
    "import { test } from '@playwright/test';\n// eslint-disable-next-line no-console -- SKIP: PROJ-1\ntest.skip('a', async () => {});",
  ]),
  invalid: withOptions({ comments: { keywords: [], ticketedDisables: ['no-console'] } }, [
    {
      code: "import { test } from '@playwright/test';\n// eslint-disable-next-line no-console\ntest('a', async () => {});",
      errors: [{ messageId: 'missingDirectiveTicket', data: { keyword: 'TODO', example: 'PROJ-123' }, line: 2 }],
    },
    {
      code: "import { test } from '@playwright/test';\n// eslint-disable-next-line no-console -- TODO: TBD\ntest('a', async () => {});",
      errors: [{ messageId: 'placeholderTicket', line: 2 }],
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

runRule('indirect cycle-cut mutation, shadowed undefined reason, and .call() comment boundaries', requireTicket, {
  valid: [
    // Shadowed local `undefined` is a dynamic runtime value, not the global `undefined`.
    {
      code: "const undefined = getReason();\ntest('a', () => { test.skip(isMobile, undefined); });",
      settings: settings({ requireReasonForConditional: true }),
    },
    // Indirect cycle-cut during mutation check must not permanently cache an inner mutated object as immutable.
    {
      code: [
        "const a = { tag: '@new' };",
        "const b = cond ? a : { tag: '@smoke' };",
        'const c = b || a;',
        "c.tag = '@other';",
        "test('a', a, () => {});",
        "test('b', b, () => {});",
      ].join('\n'),
      settings: settings({ customStates: { new: { when: '@new', marker: 'NEW' } } }),
    },
  ],
  invalid: [
    // A comment above an enclosing describe must not satisfy `requireReasonForConditional` for a skip inside `test.call(...)`.
    {
      code: "// unrelated describe note\ntest.describe('suite', () => {\n  test.call(null, 'a', () => {\n    if (isMobile) test.skip();\n  });\n});",
      settings: settings({ requireReasonForConditional: true }),
      errors: [{ messageId: 'missingReason', line: 4 }],
    },
  ],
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

// Adversarial edge-case regression tests
runRule('removeMarkerComment preserves ASI line breaks and avoids token fusion', noOrphanedMarker, {
  valid: [],
  invalid: [
    {
      name: 'preserves line break when removing inline multiline block comment',
      code: "test('a', () => {\n  return /* SKIP: PROJ-1\n  */ 1;\n});",
      errors: [
        {
          messageId: 'detached',
          suggestions: [{ messageId: 'removeMarker', output: "test('a', () => {\n  return \n 1;\n});" }],
        },
      ],
    },
    {
      name: 'separates non-BMP Unicode identifier from following keyword',
      code: "test('a', () => {\n  const 𝑎 = {};\n  const x = 𝑎/* SKIP: PROJ-1 */in globalThis;\n});",
      errors: [
        {
          messageId: 'detached',
          suggestions: [
            {
              messageId: 'removeMarker',
              output: "test('a', () => {\n  const 𝑎 = {};\n  const x = 𝑎 in globalThis;\n});",
            },
          ],
        },
      ],
    },
    {
      name: 'separates keyword from Unicode-escaped identifier',
      code: "test('a', () => {\n  function/* SKIP: PROJ-1 */\\u0061() {}\n});",
      errors: [
        {
          messageId: 'detached',
          suggestions: [{ messageId: 'removeMarker', output: "test('a', () => {\n  function \\u0061() {}\n});" }],
        },
      ],
    },
    {
      name: 'prevents < and ! from fusing into HTML comment start',
      code: "test('a', () => {\n  let b = 2;\n  const x = (1 </* SKIP: PROJ-1 */!--b);\n});",
      errors: [
        {
          messageId: 'detached',
          suggestions: [
            { messageId: 'removeMarker', output: "test('a', () => {\n  let b = 2;\n  const x = (1 < !--b);\n});" },
          ],
        },
      ],
    },
  ],
});

tsTester.run('removeMarkerComment avoids TS non-null ! + = fusion', noOrphanedMarker as never, {
  valid: [],
  invalid: [
    {
      code: "test('a', () => {\n  let a: any;\n  a!/* SKIP: PROJ-1 */= 1;\n});",
      errors: [
        {
          messageId: 'detached',
          line: 3,
          column: 5,
          endLine: 3,
          endColumn: 23,
          suggestions: [{ messageId: 'removeMarker', output: "test('a', () => {\n  let a: any;\n  a! = 1;\n});" }],
        },
      ],
      name: 'prevents a!/* ... */= 1 from becoming a!= 1',
      settings: settings({ framework: 'playwright' }),
    },
  ],
});

runRule('lowercase todo(TICKET): note preserves colon when removing extraText', requireTicketInComments, {
  valid: [
    // Commented-out test markers owned by require-ticket-for-commented-out-tests are not rejected by require-ticket-in-comments.
    {
      code: "// TODO: #123\n// test('old', () => {});\ntest('live', () => {});",
      settings: settings({
        framework: 'playwright',
        ticket: { preset: 'jira', projects: ['PROJ'] },
        states: { skip: { marker: 'TODO', ticket: { preset: 'github' } } },
      }),
    },
  ],
  invalid: [
    {
      code: "// FIXME: note\n// test('old', () => {});\ntest('live', () => {});",
      errors: [{ messageId: 'missingTicket', line: 1 }],
    },
    {
      code: "// eslint-disable-next-line no-console -- todo(PROJ-1): fix later\ntest('active', () => { console.log(1); });",
      settings: settings({ comments: { ticketedDisables: ['no-console'] } }),
      errors: [
        {
          messageId: 'extraText',
          suggestions: [
            {
              messageId: 'removeExtraText',
              output:
                "// eslint-disable-next-line no-console -- todo(PROJ-1):\ntest('active', () => { console.log(1); });",
            },
          ],
        },
      ],
    },
  ],
});

runRule('marker-matches-state handles annotations.only, prose, and same-line disable-next-line', markerMatchesState, {
  valid: [
    {
      code: "// FIXME: PROJ-1\ntest.skip('flaky', async () => {});",
      settings: settings({ framework: 'playwright', annotations: { only: true } }),
    },
    {
      code: "// SKIP: PROJ-1\ntest.skip('flaky @quarantined', async () => {});",
      settings: settings({
        framework: 'playwright',
        annotations: { only: true },
        customStates: { quarantined: { when: '@quarantined', marker: 'QUARANTINED' } },
      }),
    },
    "// SKIP: flaky on CI, see TRADE-1\ntest.fixme('streams price updates', async () => {});",
  ],
  invalid: [
    {
      code: "test('a', () => {\n  // FIXME: PROJ-1\n  test.skip();\n});",
      settings: settings({ framework: 'playwright', annotations: { only: true } }),
      errors: [
        {
          messageId: 'wrongMarker',
          suggestions: [
            { messageId: 'renameMarker', output: "test('a', () => {\n  // SKIP: PROJ-1\n  test.skip();\n});" },
          ],
        },
      ],
    },
    {
      code: "/* eslint-disable-next-line no-console */ // SKIP: PROJ-1\ntest.skip('broken @flaky', () => { console.log(1); });",
      settings: settings({
        framework: 'playwright',
        customStates: { flaky: { when: '@flaky', marker: 'FLAKY' } },
      }),
      errors: [
        {
          messageId: 'sharedMarker',
          suggestions: [
            {
              messageId: 'addMarker',
              output:
                "// FLAKY: PROJ-1\n/* eslint-disable-next-line no-console */ // SKIP: PROJ-1\ntest.skip('broken @flaky', () => { console.log(1); });",
            },
          ],
        },
      ],
    },
  ],
});

runRule('no-orphaned-marker handles arrow bodies, annotations.only, and opt-in markers', noOrphanedMarker, {
  valid: [
    {
      code: "test('a', () => {\n  // FIXME: PROJ-1\n  test.skip();\n});",
      settings: settings({ framework: 'playwright', annotations: { only: true } }),
    },
    {
      code: "// SERIAL: PROJ-1\ntest.describe.serial('suite', () => { test('a', () => {}); });",
      settings: settings({
        framework: 'playwright',
        customStates: { serial: { when: '@serial', marker: 'SERIAL' } },
      }),
    },
    {
      code: "import { defineConfig } from '@playwright/test';\nexport default defineConfig({\n  // SUPPRESS: PROJ-1\n  ignoreSnapshots: true,\n  testIgnore: [\n    // EXCLUDE: PROJ-2\n    'checkout.spec.ts',\n  ],\n});",
      settings: settings({
        framework: 'playwright',
        customStates: {
          suppress: { when: '@suppress', marker: 'SUPPRESS' },
          exclude: { when: '@exclude', marker: 'EXCLUDE' },
        },
      }),
    },
    {
      code: "import { test } from 'node:test';\n// SKIP: PROJ-1\ntest('outer', async function () {\n  await this.test('inner', () => {\n    this.skip();\n  });\n});",
      settings: settings({ framework: 'node-test' }),
    },
    {
      code: "import { test } from 'node:test';\nif (isCI)\n  // SKIP: PROJ-1\n  await test.skip('runs', () => {});",
      settings: settings({ framework: 'node-test' }),
    },
  ],
  invalid: [
    {
      code: "// FIXME: PROJ-1\ntest.describe.skip('outer', () =>\n  // QUARANTINED: PROJ-2\n  test('inner', async () => {}),\n);",
      settings: settings({
        framework: 'playwright',
        customStates: { quarantined: { when: '@quarantined', marker: 'QUARANTINED' } },
      }),
      errors: [
        {
          messageId: 'orphaned',
          data: { marker: 'QUARANTINED', state: 'quarantined', subject: 'this test' },
          suggestions: [
            {
              messageId: 'removeMarker',
              output: "// FIXME: PROJ-1\ntest.describe.skip('outer', () =>\n  test('inner', async () => {}),\n);",
            },
          ],
        },
      ],
    },
    {
      code: "// FIXME: PROJ-1\ntest.skip('flaky', async () => {});",
      settings: settings({ framework: 'playwright', annotations: { only: true } }),
      errors: [
        {
          messageId: 'orphaned',
          data: { marker: 'FIXME', state: 'fixme', subject: 'this test' },
          suggestions: [{ messageId: 'removeMarker', output: "test.skip('flaky', async () => {});" }],
        },
      ],
    },
  ],
});

runRule(
  'commented-out tests do not swallow code/directives or lowercase object properties',
  plugin.rules['require-ticket-for-commented-out-tests'],
  {
    valid: [
      {
        code: "// SKIP: PROJ-1\n// test('places an order', {\n//   skip: true,\n// }, () => {});\ntest('live', () => {});",
        settings: settings({ framework: 'vitest' }),
      },
    ],
    invalid: [
      {
        code: "// test('places an order', {\n//   skip: true,\n// }, () => {});\ntest('live', () => {});",
        settings: settings({ framework: 'vitest' }),
        errors: [{ messageId: 'missingMarker', line: 1 }],
      },
      {
        code: "/* SKIP: PROJ-1 */ test.skip('real test', () => {});\n// test('commented out', () => {});",
        errors: [{ messageId: 'missingMarker', line: 2 }],
      },
    ],
  },
);

runRule(
  'checkCommentTickets deduplicates diagnostics on shared anchors',
  plugin.rules['require-ticket-for-serial-groups'],
  {
    valid: [],
    invalid: [
      {
        code: "// SERIAL: BAD\ncond ? test.describe.serial('a', () => {}) : test.describe.serial('b', () => {});",
        settings: settings({ framework: 'playwright', ticket: { preset: 'jira', projects: ['PROJ'] } }),
        errors: [{ messageId: 'invalidTicket', line: 1 }],
      },
    ],
  },
);

runRule('analyze.ts regressions (directives, call/bind, mutations, loops, annotations, URLs)', requireTicket, {
  valid: [
    // Commented-out tests never steal markers across code or break eslint-disable regions.
    "/* SKIP: PROJ-1 */ test.skip('real test', () => {});\n// test('commented out', () => {});",
    "/* eslint-disable no-console -- SKIP: PROJ-1 */\n// test('commented out', () => {});\ntest.skip('real test', () => {});",
    // `.call.call(...)` and `.call(...args)` / `.bind(...args)` do not misfire.
    "import { test } from '@playwright/test';\ntest.skip.call.call(console.log, null, 'title', () => {});\ntest.skip.apply.call(console.log, null, ['title', () => {}]);\ntest.skip.call.apply(console.log, [null, 'title', () => {}]);",
    "import { test } from '@playwright/test';\nconst args = [null, false, 'reason'];\ntest('runs', ({}, testInfo) => {\n  test.skip.call(...args);\n  test.skip.bind(...args)();\n  const s = testInfo.skip.bind(...args);\n  s();\n});",
    // URLs containing commas stay intact in parseTickets.
    {
      code: "// SKIP: https://www.notion.so/Fix-a,b-1429989fe8ac4effbc8f57f56486db54\ntest.skip('a', () => {});",
      settings: settings({ ticket: { preset: 'notion' } }),
    },
    // Destructuring RestElement mutation & nested sequence wrapper mutation.
    {
      code: "import { test } from 'vitest';\nconst opts = { tags: ['flaky'] };\n[...opts.tags] = [];\ntest('runs', opts, () => {});",
      settings: settings({ framework: 'vitest', customStates: { flaky: { when: '@flaky', marker: 'FLAKY' } } }),
    },
    {
      code: "import { test } from 'vitest';\nconst opts = { skip: true };\n(0, (0, opts)).skip = false;\ntest('runs', opts, () => {});",
      settings: settings({ framework: 'vitest' }),
    },
    // Spread getter overwritten by setter clears the property.
    {
      code: "import { test } from 'vitest';\nconst src = { get skip() { return true; } };\nconst opts = { ...src, set skip(v) {} };\ntest('runs', opts, () => {});",
      settings: settings({ framework: 'vitest', requireTicketForConditional: true }),
    },
    // Loops with return/throw and labeled statements guard later skips (both top-level and nested inside `if`).
    "import { test } from '@playwright/test';\ntest('runs', () => {\n  for (const item of items) { if (item.ready) return; }\n  test.skip();\n});\ntest('runs2', () => {\n  check: if (ready) return;\n  test.skip();\n});\ntest('runs3', () => {\n  if (cond) { outer: for (const item of items) return; }\n  test.skip();\n});",
    // `new.target.vitest` is not `import.meta.vitest`.
    {
      code: "function Foo() { new.target.vitest.test.skip('not vitest', () => {}); }",
      settings: settings({ framework: 'vitest' }),
    },
    // File-tag blocks do not merge across eslint-enable boundaries.
    {
      code: "/* eslint-disable no-console -- A: PROJ-1 */\n// @module-tag a\n/* eslint-enable no-console */\n// B: PROJ-2\n// @module-tag b\nimport { test } from 'vitest';\ntest('x', () => {});",
      settings: settings({
        framework: 'vitest',
        customStates: { a: { when: '@a', marker: 'A' }, b: { when: '@b', marker: 'B' } },
      }),
    },
    // `await` inside `if` attaches marker comment cleanly.
    {
      code: "import { test } from 'node:test';\nif (isCI)\n  // SKIP: PROJ-1\n  await test.skip('runs', () => {});",
      settings: settings({ framework: 'node-test' }),
    },
  ],
  invalid: [
    // `eslint-enable` before a commented-out test still ends the disable region.
    {
      code: "/* eslint-disable no-console -- SKIP: PROJ-1 */\ntest.skip('real test 1', () => {});\n/* eslint-enable no-console */\n// test('commented out', () => {});\ntest.skip('real test 2', () => {});",
      errors: [{ messageId: 'missingMarker', line: 5 }],
    },
    // Redeclared `var` does not corrupt bindingMutationDepth for an unrelated declaration.
    {
      code: "import { test } from 'vitest';\nconst opts = { skip: true };\nvar [x] = [];\nvar x = { inner: opts };\nx.unrelated = 1;\ntest('runs', opts, () => {});",
      settings: settings({ framework: 'vitest' }),
      errors: [{ messageId: 'missingMarker', line: 6 }],
    },
    // `const ann = getAnnotation()` reports `unreadAnnotation` when `reportUnreadableTags` is on.
    {
      code: "import { test } from '@playwright/test';\nconst ann = getAnnotation();\ntest.skip('a', { annotation: ann }, () => {});",
      settings: settings({ framework: 'playwright', reportUnreadableTags: true }),
      errors: [{ messageId: 'missingMarker' }, { messageId: 'unreadAnnotation' }],
    },
    // `annotations.only` does not emit duplicate `extraText` for required states (already reported via `useAnnotation`).
    {
      code: "// SKIP: PROJ-1 note\ntest.skip('a', () => {});",
      settings: settings({ framework: 'playwright', annotations: { only: true } }),
      errors: [{ messageId: 'useAnnotation', suggestions: [] }],
    },
    // `annotations.only` reports both markers in one multiline block comment.
    {
      code: "/*\n * SKIP: PROJ-1\n * FLAKY: PROJ-2\n */\ntest.skip('example @flaky', () => {});",
      settings: settings({
        framework: 'playwright',
        annotations: { only: true },
        customStates: { flaky: { when: '@flaky', marker: 'FLAKY' } },
      }),
      errors: [{ messageId: 'useAnnotation' }, { messageId: 'useAnnotation' }],
    },
    // `annotations.only` still enforces `extraText` on conditional states.
    {
      code: "// TODO: PROJ-1 waiting for API\ntest('a', { todo: isCI }, () => {});",
      settings: settings({ framework: 'vitest', annotations: { only: true } }),
      errors: [
        {
          messageId: 'extraText',
          suggestions: [
            { messageId: 'removeExtraText', output: "// TODO: PROJ-1\ntest('a', { todo: isCI }, () => {});" },
          ],
        },
      ],
    },
    // `aliasValue` unwraps sequence calls like `(0, b)(...)`.
    {
      code: "import { test } from '@playwright/test';\nconst b = test.skip.bind(null, 'b');\n(0, b)(() => {});",
      errors: [{ messageId: 'missingMarker', line: 3 }],
    },
    // Playwright 1-arg `test.slow('why')` does not count as a reason.
    {
      code: "import { test } from '@playwright/test';\ntest('a', () => { if (isMobile) test.slow('why'); });",
      settings: settings({ framework: 'playwright', states: { slow: true }, requireReasonForConditional: true }),
      errors: [{ messageId: 'missingReason', line: 2 }],
    },
  ],
});

runRule('limit-retries handles Infinity and Cypress top-level conditional spreads', limitRetries, {
  valid: [],
  invalid: [
    {
      code: 'export default { retries: Infinity };',
      settings: settings({ framework: 'playwright', checkConfigRetries: true }),
      errors: [{ messageId: 'excessiveRetries', data: { count: 'Infinity', max: 2 } }],
    },
    {
      code: 'export default { retries: { ...(flag && { runMode: 5 }) } };',
      settings: settings({ framework: 'cypress', checkConfigRetries: true, reportUnreadableRetries: true }),
      errors: [{ messageId: 'unreadableRetries' }],
    },
  ],
});

tsTester.run(
  'TypeScript aliasValue, isMutated nested assertions, and Cypress.on unwrapped event',
  plugin.rules['require-ticket'],
  {
    valid: [
      {
        code: "import { test } from 'vitest';\nconst opts = { skip: true };\n(opts as unknown as { skip: boolean }).skip = false;\ntest('runs', opts, () => {});",
        name: 'nested TS assertion mutation clears opts.skip',
        settings: settings({ framework: 'vitest' }),
      },
    ],
    invalid: [
      {
        code: "import { test } from '@playwright/test';\nconst t = isCI ? test.skip : test;\n(t as typeof test)('a', () => {});\nconst b = test.skip.bind(null, 'b');\nb!(() => {});",
        errors: [
          { messageId: 'missingMarker', line: 3, column: 2, endLine: 3, endColumn: 23 },
          { messageId: 'missingMarker', line: 5, column: 1, endLine: 5, endColumn: 3 },
        ],
        name: 'unwraps TS type assertion and non-null assertion on aliased calls',
        settings: settings({ framework: 'playwright', requireTicketForConditional: true }),
      },
    ],
  },
);

tsTester.run('Cypress.on unwraps TS assertions on event name', plugin.rules['require-ticket-for-error-suppression'], {
  valid: [],
  invalid: [
    {
      code: "Cypress.on('uncaught:exception' as const, () => false);",
      errors: [{ messageId: 'missingTicket', line: 1, column: 1, endLine: 1, endColumn: 55 }],
      name: 'unwraps as const on Cypress.on event name',
      settings: settings({ framework: 'cypress' }),
    },
  ],
});

// Multi-rule and exotic syntax regression tests
runRule('removeMarkerComment 2-line inline ASI preservation', noOrphanedMarker, {
  valid: [],
  invalid: [
    {
      name: 'preserves line break in 2-line inline block comment with note',
      code: "import { test } from '@playwright/test';\ntest('a', () => {\n  const a = 1 /* note\n  SKIP: PROJ-1 */ const b = 2;\n});",
      errors: [
        {
          messageId: 'detached',
          suggestions: [
            {
              messageId: 'removeMarker',
              output:
                "import { test } from '@playwright/test';\ntest('a', () => {\n  const a = 1 /* note\n */ const b = 2;\n});",
            },
          ],
        },
      ],
    },
    {
      name: 'preserves line break in 2-line inline eslint-disable directive',
      code: "import { test } from '@playwright/test';\ntest('a', () => {\n  const a = 1 /* eslint-disable no-console --\n  SKIP: PROJ-1 */ const b = 2;\n});",
      errors: [
        {
          messageId: 'detached',
          suggestions: [
            {
              messageId: 'removeMarker',
              output:
                "import { test } from '@playwright/test';\ntest('a', () => {\n  const a = 1 /* eslint-disable no-console\n */ const b = 2;\n});",
            },
          ],
        },
      ],
    },
  ],
});

tsTester.run('removeMarkerComment TS > + = fusion and arrow-body TS/Chain comments', noOrphanedMarker as never, {
  valid: [
    {
      code: "test.describe('d', () =>\n  // SKIP: PROJ-1\n  test?.skip('a', () => {})\n);",
      name: 'optional-chain call in arrow body owns marker above',
      settings: settings({ framework: 'playwright' }),
    },
    {
      code: "test.describe('d', () =>\n  // SKIP: PROJ-1\n  ((test.skip('a', () => {}) as any))\n);",
      name: 'double-parenthesized TS assertion in arrow body owns marker above',
      settings: settings({ framework: 'playwright' }),
    },
    {
      code: "test('a', async () =>\n  // SKIP: PROJ-1\n  await test?.step.skip('s', async () => {})\n);",
      name: 'awaited optional-chain step in arrow body owns marker above',
      settings: settings({ framework: 'playwright' }),
    },
    {
      code: "import { test } from '@playwright/test';\n// SKIP: PROJ-1\ntest.extend<{ x: number }>({ x: 1 }).skip('a', () => {});",
      name: 'inline test.extend<T>().skip() owns marker above',
      settings: settings({ framework: 'playwright' }),
    },
    {
      code: "import { test, mergeTests } from '@playwright/test';\n// SKIP: PROJ-1\nmergeTests(test, test).skip('a', () => {});",
      name: 'inline mergeTests().skip() owns marker above',
      settings: settings({ framework: 'playwright' }),
    },
    {
      code: "import * as pw from '@playwright/test';\n// SKIP: PROJ-1\npw.mergeTests(pw.test, pw.test).skip('a', () => {});",
      name: 'namespace pw.mergeTests().skip() owns marker above',
      settings: settings({ framework: 'playwright' }),
    },
    {
      code: "import { test } from '@playwright/test';\ntest.describe('s', () => {\n  const t = test.extend({});\n  // SKIP: PROJ-1\n  t.skip('a', () => {});\n});",
      name: 'local test.extend() alias owns marker above',
      settings: settings({ framework: 'playwright' }),
    },
    {
      code: "// RETRY: PROJ-1\ndescribe('outer', function () {\n  it('inner', () => {\n    this.retries(2);\n  });\n});",
      name: 'arrow callback inherits enclosing Mocha describe this.retries',
      settings: settings({ framework: 'mocha', states: { retry: true } }),
    },
  ],
  invalid: [
    {
      code: "import { test, mergeTests } from '@playwright/test';\nfunction helper(mergeTests: any) {\n  // SKIP: PROJ-1\n  mergeTests(test, test).skip('a', () => {});\n}",
      errors: [
        {
          messageId: 'detached',
          line: 3,
          column: 3,
          endLine: 3,
          endColumn: 18,
          suggestions: [
            {
              messageId: 'removeMarker',
              output:
                "import { test, mergeTests } from '@playwright/test';\nfunction helper(mergeTests: any) {\n  mergeTests(test, test).skip('a', () => {});\n}",
            },
          ],
        },
      ],
      name: 'shadowed mergeTests parameter is not treated as Playwright mergeTests',
      settings: settings({ framework: 'playwright' }),
    },
    {
      code: "import { test } from '@playwright/test';\ntest('a', () => {\n  const r = fn<number>/* SKIP: PROJ-1 */== b;\n});",
      errors: [
        {
          messageId: 'detached',
          line: 3,
          column: 23,
          endLine: 3,
          endColumn: 41,
          suggestions: [
            {
              messageId: 'removeMarker',
              output: "import { test } from '@playwright/test';\ntest('a', () => {\n  const r = fn<number> == b;\n});",
            },
          ],
        },
      ],
      name: 'prevents fn<number>/* ... */== b from fusing > and =',
      settings: settings({ framework: 'playwright' }),
    },
  ],
});

runRule(
  'parseTickets comma-URL validation, exits/isEarlyExit, .bind/.apply, Infinity/NaN, annotations.only, fixtureImports',
  requireTicket,
  {
    valid: [
      // Multiple comma-separated Notion URLs containing commas (including multiple commas in one URL)
      {
        code: "// SKIP: https://www.notion.so/Fix-a,b,c-1429989fe8ac4effbc8f57f56486db54,https://www.notion.so/Fix-c,d-1429989fe8ac4effbc8f57f56486db54\ntest.skip('a', () => {});",
        settings: settings({ ticket: { preset: 'notion' } }),
      },
      {
        code: "// SKIP: https://www.notion.so/Fix-a,b-1429989fe8ac4effbc8f57f56486db54,PROJ-1\ntest.skip('a', () => {});",
        settings: settings({ ticket: [{ preset: 'notion' }, { preset: 'jira' }] }),
      },
      // Labeled continue to an outer loop guards later skips inside the outer loop
      "import { test } from '@playwright/test';\ntest('a', () => {\n  outer: do {\n    for (const y of ys) { if (y) continue outer; }\n    test.skip();\n  } while (false);\n});",
      // `.call.bind`, `.apply.bind`, `.apply(...args)` do not false-positive
      {
        code: "import { it } from 'vitest';\nit.skip.call.bind(otherFn)(null, 'title', () => {});\nit.skip.apply.bind(otherFn)(null, ['title', () => {}]);\nit.skip.apply(...args);",
        settings: settings({ framework: 'vitest' }),
      },
      // `-Infinity` and `NaN` are not active retries
      {
        code: "import { test } from 'vitest';\ntest('a', { retry: -Infinity }, () => {});\ntest('b', { retry: NaN }, () => {});",
        settings: settings({ framework: 'vitest', states: { retry: true } }),
      },
      // Re-aliased fixture import does not match local function parameter
      {
        code: "import { checkoutTest as check } from './fixtures';\nconst alias = check;\nconst ext = check.extend({});\nfunction log(alias, ext) { alias.skip('refund', () => {}); ext.skip('x', () => {}); }",
        settings: settings({ fixtureImports: { './fixtures': ['checkoutTest'] } }),
      },
    ],
    invalid: [
      // Comma-URL placeholder/invalid bypasses under `any` and `url`
      {
        code: "// SKIP: https://example.com/1,TODO\ntest.skip('a', () => {});",
        errors: [{ messageId: 'placeholderTicket', data: { ticket: 'TODO' } }],
      },
      {
        code: "// SKIP: https://example.com/issues/0,1\ntest.skip('a', () => {});",
        errors: [{ messageId: 'placeholderTicket', data: { ticket: 'https://example.com/issues/0' } }],
      },
      {
        code: "// SKIP: https://example.com/1,PROJ-2\ntest.skip('a', () => {});",
        settings: settings({ ticket: { preset: 'url', hosts: ['example.com'] } }),
        errors: [{ messageId: 'invalidTicket' }],
      },
      {
        code: "// SKIP: https://example.com/bad,https://github.com/acme/repo/issues/1\ntest.skip('a', () => {});",
        settings: settings({ ticket: { preset: 'github' } }),
        errors: [{ messageId: 'invalidTicket' }],
      },
      {
        code: "// SKIP: https://www.notion.so/Fix-a,b-00000000000000000000000000000000\ntest.skip('a', () => {});",
        settings: settings({ ticket: { preset: 'notion' } }),
        errors: [
          {
            messageId: 'placeholderTicket',
            data: { ticket: 'https://www.notion.so/Fix-a,b-00000000000000000000000000000000' },
          },
        ],
      },
      // Inner labeled break and caught throw do NOT make a later skip conditional
      {
        code: "import { test } from '@playwright/test';\ntest('a', () => {\n  outer: for (const x of xs) { for (const y of x) { if (y) break outer; } }\n  test.skip();\n});",
        errors: [{ messageId: 'missingMarker', line: 4 }],
      },
      {
        code: "import { test } from '@playwright/test';\ntest('a', () => {\n  try { if (cond) throw new Error('x'); } catch {}\n  test.skip();\n});",
        errors: [{ messageId: 'missingMarker', line: 4 }],
      },
      // Lowercase comment marker under `annotations: { only: true }` still reports `useAnnotation`
      {
        code: "// skip: PROJ-1\ntest.skip('a', { annotation: { type: 'issue', description: 'PROJ-1' } }, () => {});",
        settings: settings({ framework: 'playwright', annotations: { only: true } }),
        errors: [{ messageId: 'useAnnotation', suggestions: [] }],
      },
      // Optional chaining in callee/alias/tag positions
      {
        code: "(test?.skip)('a', () => {});\nconst s = test?.skip; s('b', () => {});",
        errors: [
          { messageId: 'missingMarker', line: 1 },
          { messageId: 'missingMarker', line: 2 },
        ],
      },
      {
        code: "const TAGS = { NEW: '@new' };\ntest('a', { tag: TAGS?.NEW }, () => {});",
        settings: settings({ customStates: { new: { when: '@new', marker: 'NEW' } } }),
        errors: [{ messageId: 'missingMarker', line: 2 }],
      },
      // CommonJS fixture member and direct `require(...)` calls + inline `.extend()` on fixture
      {
        code: "const check = require('./fixtures').checkoutTest;\ncheck.skip('a', () => {});\nrequire('./fixtures').checkoutTest.skip('b', () => {});",
        settings: settings({ fixtureImports: { './fixtures': ['checkoutTest'] } }),
        errors: [
          { messageId: 'missingMarker', line: 2 },
          { messageId: 'missingMarker', line: 3 },
        ],
      },
      {
        code: "require('./fixtures').skip('a', () => {});",
        settings: settings({ fixtureImports: { './fixtures': ['default'] } }),
        errors: [{ messageId: 'missingMarker', line: 1 }],
      },
      {
        code: "import { checkoutTest as base } from './fixtures';\nbase.extend({ a: 1 }).skip('a', () => {});",
        settings: settings({ fixtureImports: { './fixtures': ['checkoutTest'] } }),
        errors: [{ messageId: 'missingMarker', line: 2 }],
      },
      // `+Infinity` counts as active retry
      {
        code: "import { test } from 'vitest';\ntest('a', { retry: +Infinity }, () => {});",
        settings: settings({ framework: 'vitest', states: { retry: true } }),
        errors: [{ messageId: 'missingMarker', line: 2 }],
      },
    ],
  },
);

runRule('marker-matches-state multiline disable-next-line before marker', markerMatchesState, {
  valid: [],
  invalid: [
    {
      code: "import { test } from '@playwright/test';\n/* eslint-disable-next-line\n   no-console */ // SKIP: PROJ-1\ntest.skip('a @needs-data', () => console.log(1));",
      settings: settings({
        framework: 'playwright',
        customStates: { 'needs-data': { when: '@needs-data', marker: 'NEEDS-DATA' } },
      }),
      errors: [
        {
          messageId: 'sharedMarker',
          suggestions: [
            {
              messageId: 'addMarker',
              output:
                "import { test } from '@playwright/test';\n// NEEDS-DATA: PROJ-1\n/* eslint-disable-next-line\n   no-console */ // SKIP: PROJ-1\ntest.skip('a @needs-data', () => console.log(1));",
            },
          ],
        },
      ],
    },
  ],
});

runRule('require-ticket-in-comments accepts SERIAL and SUPPRESS disable directives', requireTicketInComments, {
  valid: [
    {
      code: "// eslint-disable-next-line no-console -- SERIAL: PROJ-1\ntest.describe.serial('s', () => { console.log(1); });",
      settings: settings({ framework: 'playwright', comments: { ticketedDisables: ['no-console'] } }),
    },
    {
      code: "it('a', () => {});\n// eslint-disable-next-line no-console -- SUPPRESS: PROJ-1\nCypress.on('uncaught:exception', () => false);",
      settings: settings({ framework: 'cypress', comments: { ticketedDisables: ['no-console'] } }),
    },
  ],
  invalid: [],
});

runRule(
  'commented-out tagged-template .each and TS generic test calls',
  plugin.rules['require-ticket-for-commented-out-tests'],
  {
    valid: [
      // Prose backticks after a bare test name must not be mistaken for a commented-out test.
      {
        code: "it('live', () => {});\n// it`s a known issue\n// test`note`",
        settings: settings({ framework: 'vitest' }),
      },
    ],
    invalid: [
      {
        code: "test('live', () => {});\n// test.skip.each`a | b`\n// ('dead', () => {});",
        settings: settings({ framework: 'vitest' }),
        errors: [{ messageId: 'missingMarker', line: 2 }],
      },
      {
        code: "test('live', () => {});\n// test.skip<MyType>('dead', () => {});",
        settings: settings({ framework: 'playwright' }),
        errors: [{ messageId: 'missingMarker', line: 2 }],
      },
    ],
  },
);

runRule('config rules (WDIO exports, +Infinity/-Infinity, constants/spreads/templates)', limitRetries, {
  valid: [
    {
      code: "import { test } from 'vitest';\ntest('a', { retry: -Infinity }, () => {});",
      settings: settings({ framework: 'vitest', reportUnreadableRetries: true }),
    },
    {
      code: 'export const config = { mochaOpts: { retries: 5 } };\nconfig.mochaOpts.retries = 0;',
      settings: settings({ framework: 'webdriverio', checkConfigRetries: true }),
    },
  ],
  invalid: [
    {
      code: "import { test } from 'vitest';\ntest('a', { retry: +Infinity }, () => {});",
      settings: settings({ framework: 'vitest' }),
      errors: [{ messageId: 'excessiveRetries', data: { count: 'Infinity', max: 2 } }],
    },
    {
      code: 'module.exports = { config: { specFileRetries: 5 } };',
      settings: settings({ framework: 'webdriverio', checkConfigRetries: true }),
      errors: [{ messageId: 'excessiveSpecFileRetries', data: { count: 5, max: 2 } }],
    },
    {
      code: 'export let config = { specFileRetries: 5 };',
      settings: settings({ framework: 'webdriverio', checkConfigRetries: true }),
      errors: [{ messageId: 'excessiveSpecFileRetries', data: { count: 5, max: 2 } }],
    },
  ],
});

tsTester.run('TS export = and defineConfig?.() in config rules', limitRetries as never, {
  valid: [],
  invalid: [
    {
      code: "import { defineConfig } from '@playwright/test';\nexport = defineConfig({ retries: 5 });",
      errors: [
        { messageId: 'excessiveRetries', data: { count: 5, max: 2 }, line: 2, column: 34, endLine: 2, endColumn: 35 },
      ],
      name: 'reports excessive retries in TS export = defineConfig(...)',
      settings: settings({ framework: 'playwright', checkConfigRetries: true }),
    },
    {
      code: "import { defineConfig } from '@playwright/test';\nexport default defineConfig?.({ retries: 5 });",
      errors: [
        { messageId: 'excessiveRetries', data: { count: 5, max: 2 }, line: 2, column: 42, endLine: 2, endColumn: 43 },
      ],
      name: 'reports excessive retries in optional-chained defineConfig?.(...)',
      settings: settings({ framework: 'playwright', checkConfigRetries: true }),
    },
  ],
});

runRule(
  'snapshotSuppressions resolves local boolean constants',
  plugin.rules['require-ticket-for-snapshot-suppression'],
  {
    valid: ['const IGNORE = false;\nexport default { ignoreSnapshots: IGNORE };'],
    invalid: [
      {
        code: 'const IGNORE = true;\nexport default { ignoreSnapshots: IGNORE };',
        errors: [{ messageId: 'missingTicket', line: 2 }],
      },
    ],
  },
);

runRule(
  'specExclusions resolves constants, spreads, and template literals',
  plugin.rules['require-ticket-for-spec-exclusion'],
  {
    valid: [],
    invalid: [
      {
        code: "const IGNORED = ['orders.spec.ts'];\nexport default { testIgnore: IGNORED };",
        errors: [{ messageId: 'missingTicket', line: 2 }],
      },
      {
        code: 'export default { testIgnore: `orders.spec.ts` };',
        errors: [{ messageId: 'missingTicket', line: 1 }],
      },
      {
        code: "const EXTRA = ['orders.spec.ts'];\nexport default { testIgnore: [...EXTRA] };",
        errors: [{ messageId: 'missingTicket', line: 2 }],
      },
    ],
  },
);
