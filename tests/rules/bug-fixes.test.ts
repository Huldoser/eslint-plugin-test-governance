import assert from 'node:assert/strict';
import { it } from 'node:test';
import tsParser from '@typescript-eslint/parser';
import { Linter } from 'eslint';
import plugin from '../../src/index.ts';
import consistentTagNames from '../../src/rules/consistent-tag-names.ts';
import limitRetries from '../../src/rules/limit-retries.ts';
import markerMatchesState from '../../src/rules/marker-matches-state.ts';
import noOrphanedMarker from '../../src/rules/no-orphaned-marker.ts';
import requireTicketForCommentedOutTests from '../../src/rules/require-ticket-for-commented-out-tests.ts';
import requireTicketForErrorSuppression from '../../src/rules/require-ticket-for-error-suppression.ts';
import requireTicketForSerialGroups from '../../src/rules/require-ticket-for-serial-groups.ts';
import requireTicketInComments from '../../src/rules/require-ticket-in-comments.ts';
import requireTicket from '../../src/rules/require-ticket.ts';
import { compileTicketSpec } from '../../src/utils/tickets.ts';
import { runRule, withOptions } from '../helpers.ts';

const NEW_STATE = { customStates: { new: { when: '@new', marker: 'NEW' } } };

it('handles undefined customStates entries, BigInt/circular validation values, and pattern preset errors safely', () => {
  const cfg = plugin.configure({
    framework: 'playwright',
    customStates: { quarantined: undefined as never },
  });
  assert.deepEqual(new Linter().verify("test('ok', () => {});", cfg), []);

  assert.throws(
    () => plugin.configure({ framework: 'playwright', maxRetries: 1n as never }),
    /maxRetries must be an integer \(got 1\)/,
  );

  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.throws(
    () => plugin.configure({ framework: 'playwright', maxRetries: circular as never }),
    /maxRetries must be an integer \(got \[object Object\]\)/,
  );

  assert.throws(
    () => plugin.configure({ framework: 'playwright', ticket: { preset: 'pattern', pattern: 'A-\\d+', flags: 'gg' } }),
    /not a valid regex/,
  );

  assert.throws(() => compileTicketSpec([{ preset: 'pattern' } as never], []), /needs a `pattern` regex string/);
});

it('validates Linear underscore team URLs, Notion trailing slashes, and wildcard leading-dot hostnames', () => {
  const linear = compileTicketSpec([{ preset: 'linear', teams: ['FE_WEB'] }], []);
  assert.equal(linear.check('https://linear.app/acme/issue/FE_WEB-123/fix'), 'ok');
  const linearAny = compileTicketSpec([{ preset: 'linear' }], []);
  assert.equal(linearAny.check('https://linear.app/acme/issue/Q-123'), 'format');

  const notion = compileTicketSpec([{ preset: 'notion' }], []);
  assert.equal(notion.check('https://www.notion.so/TASK-123/'), 'ok');
  assert.equal(notion.check('https://www.notion.so/acme/Fix-1429989fe8ac4effbc8f57f56486db54/'), 'ok');

  const jiraWildcard = compileTicketSpec([{ preset: 'jira', host: '*.example.com' }], []);
  assert.equal(jiraWildcard.check('https://.example.com/browse/WEB-1'), 'format');
  assert.equal(jiraWildcard.check('https://issues.example.com/browse/WEB-1'), 'ok');
});

runRule('cyclic template key, aliased fail states, fixtureImports, mergeTests, and reassigned aliases', requireTicket, {
  valid: [
    "import { test } from '@playwright/test';\nlet a = test; a = helper; const b = a;\nb.skip('fills', () => {});",
    "test('fills', () => { const opts = { get skip() { return false; } }; });",
    ...withOptions({ framework: 'node-test' }, [
      "import { test } from 'node:test';\ntest('fills', { get skip() { return false; } }, () => {});",
      "import { test } from 'node:test';\ntest('fills', { set skip(v) {} }, () => {});",
    ]),
    ...withOptions({ framework: 'vitest', states: { retry: true } }, [
      "import { test } from 'vitest';\ntest('fills', { set retry(v) {} }, () => {});",
    ]),
    ...withOptions(NEW_STATE, [
      "const TAGS = { tag: '@new' };\ndelete TAGS?.tag;\ntest('fills', { tag: TAGS.tag }, () => {});",
      "const TAGS = { nested: { tag: '@new' } };\nconst n = TAGS?.nested;\nn.tag = '@smoke';\ntest('fills', { tag: TAGS.nested.tag }, () => {});",
      "const TAGS = { tag: '@new' };\nlet alias;\nalias = TAGS;\nalias.tag = '@smoke';\ntest('fills', { tag: TAGS.tag }, () => {});",
      "const TAGS = { tag: '@new' };\nconst alias = fallback || TAGS;\nalias.tag = '@smoke';\ntest('fills', { tag: TAGS.tag }, () => {});",
      "const TAGS = { tag: '@new' };\nlet snap; snap = TAGS.tag; snap.x = 1;\n// NEW: TRADE-1\ntest('fills', { tag: TAGS.tag }, () => {});",
      "const TAGS = { tag: '@new' };\nconst snap = fallback || TAGS.tag; snap.x = 1;\n// NEW: TRADE-1\ntest('fills', { tag: TAGS.tag }, () => {});",
      "test('fills', { tag: '@new', get [unknown]() { return 1; } }, () => {});",
      'test(`${+1}@new`, () => {});',
      'const n = 1; test(`${-n}@new`, () => {});',
    ]),
    ...withOptions({ framework: 'jest' }, [
      "test('x', () => { test.info().skip(); });",
      'jest = custom; jest.retryTimes(5);',
    ]),
    ...withOptions({ framework: 'bun', requireTicketForConditional: true }, [
      "test.skipIf(undefined)('active', () => {});",
      "test.skipIf(NaN)('active', () => {});",
      "test.skipIf(void 0)('active', () => {});",
      "test.skipIf(``)('active', () => {});",
    ]),
    ...withOptions({ framework: 'playwright' }, [
      'for (const s of symbols)\n  // SKIP: TRADE-1\n  test.skip(s, () => {});',
      "if (ok) test('a', () => {});\nelse\n  // SKIP: TRADE-1\n  test.skip('b', () => {});",
      'symbols.forEach((s) =>\n  // SKIP: TRADE-1\n  test.skip.call(null, s, () => {}),\n);',
      "test('a', async ({ isMobile }) => {\n  if (isMobile) {\n    await test.step('mobile', async (step) => { step.skip(); });\n  }\n});",
      "test('b', ({ browserName }) => {\n  switch (browserName) { case 'chromium': return; }\n  test.skip();\n});",
      "test('c', async () => {\n  try { await ping(); return; } catch {}\n  test.skip();\n});",
      "test('c2', async () => {\n  if (flag) { switch (x) { case 1: return; } }\n  test.skip();\n});",
      "test('c3', async () => {\n  if (flag) { try { return; } catch {} }\n  test.skip();\n});",
      "test('c4', async () => {\n  if (flag) { try {} catch { return; } }\n  test.skip();\n});",
      "test('c5', async () => {\n  if (flag) { try {} finally { return; } }\n  test.skip();\n});",
      "const a = cond ? b : test;\nconst b = cond ? a : test;\na('cyclic', () => {});",
    ]),
    ...withOptions({ framework: 'bun' }, ['test.skipIf(`${x}`)("dynamic template", () => {});']),
    ...withOptions({ framework: 'playwright', ticketsFromReasons: true }, [
      "test('hovers', async ({}, testInfo) => {\n  const skip = testInfo.skip.bind(testInfo, true);\n  skip('TRADE-123');\n});",
    ]),
    ...withOptions(
      {
        framework: 'playwright',
        ticket: { preset: 'jira', projects: ['WEB'] },
        customStates: { 'needs-data': { when: '@needs-data', marker: 'NEEDS-DATA', ticket: { preset: 'github' } } },
      },
      [
        "test.skip('checkout @needs-data', { annotation: [{ type: 'issue', description: 'WEB-123' }, { type: 'issue', description: '#456' }] }, () => {});",
        "test.describe.skip('suite', { annotation: { type: 'issue', description: 'WEB-123' } }, () => {\n  // NEEDS-DATA: #456\n  test('checkout @needs-data', () => {});\n});",
      ],
    ),
    ...withOptions({ framework: 'node-test' }, [
      "import test, { getTestContext } from 'node:test';\ntest('outer', async () => {\n  // SKIP: TRADE-1\n  await test.apply(null, ['inner', () => {\n    getTestContext().skip();\n  }]);\n});",
    ]),
    ...withOptions({ framework: 'playwright', requireReasonForConditional: true }, [
      "test('x', () => {\n  if (isMobile /* eslint-disable-line no-console */) { // no hover\n    test.skip();\n  }\n});",
    ]),
  ],
  invalid: [
    {
      code: "const A = { [`${A.x}`]: 'y' };\ntest.skip('fills', A, () => {});",
      errors: [{ messageId: 'missingMarker' }],
    },
    ...withOptions({ framework: 'vitest', states: { fail: true } }, [
      {
        code: "import { test } from 'vitest';\nconst f = test.fails;\nf('breaks', () => {});",
        errors: [{ messageId: 'missingMarker' }],
      },
    ]),
    ...withOptions({ framework: 'jest', states: { fail: true } }, [
      { code: "const { failing } = test;\nfailing('breaks', () => {});", errors: [{ messageId: 'missingMarker' }] },
    ]),
    ...withOptions({ framework: 'node-test', states: { fail: true } }, [
      {
        code: "import { describe } from 'node:test';\nconst f = describe.expectFailure;\nf('breaks', () => {});",
        errors: [{ messageId: 'missingMarker' }],
      },
    ]),
    {
      code: "const { mergeTests } = require('@playwright/test');\nconst merged = mergeTests(a, b);\nmerged.skip('fills', () => {});",
      errors: [{ messageId: 'missingMarker' }],
    },
    {
      code: "const pw = require('@playwright/test');\nconst { mergeTests } = pw;\nconst merged = mergeTests(a, b);\nmerged.skip('fills', () => {});",
      errors: [{ messageId: 'missingMarker' }],
    },
    {
      code: "import * as pw from '@playwright/test';\nconst { mergeTests } = pw;\nconst merged = mergeTests(a, b);\nmerged.skip('fills', () => {});",
      errors: [{ messageId: 'missingMarker' }],
    },
    {
      code: "import { test } from '@playwright/test';\nconst d = test.extend({}).describe;\nd.skip('suite', () => {});",
      errors: [{ messageId: 'missingMarker' }],
    },
    ...withOptions({ framework: 'bun' }, [
      { code: "test.todoIf(true)('later');", errors: [{ messageId: 'missingMarker' }] },
      { code: "test.skipIf(true)('skip');", errors: [{ messageId: 'missingMarker' }] },
      { code: "test.if(false)('skip');", errors: [{ messageId: 'missingMarker' }] },
      { code: "test.if(undefined)('skip', () => {});", errors: [{ messageId: 'missingMarker' }] },
      { code: "test.if(NaN)('skip', () => {});", errors: [{ messageId: 'missingMarker' }] },
      { code: "test.skipIf(Infinity)('skip', () => {});", errors: [{ messageId: 'missingMarker' }] },
      { code: "test.skipIf(`yes`)('skip', () => {});", errors: [{ messageId: 'missingMarker' }] },
      { code: "const x = 1; test.skipIf(-x)('skip', () => {});", errors: [{ messageId: 'missingMarker' }] },
    ]),
    ...withOptions({ framework: 'vitest' }, [
      { code: "describe.skipIf(true)('skip suite');", errors: [{ messageId: 'missingMarker' }] },
      {
        code: "import { test } from 'vitest';\ntest.skipIf(isMobile)('not written yet');",
        errors: [{ messageId: 'missingMarker' }],
      },
      {
        code: "import { test } from 'vitest';\ntest('not written yet', { skip: isMobile });",
        errors: [{ messageId: 'missingMarker' }],
      },
    ]),
    ...withOptions({ framework: 'vitest', fixtureImports: { './fixtures': ['checkoutTest'] } }, [
      {
        code: "import { checkoutTest } from './fixtures';\ncheckoutTest('pending refund');",
        errors: [{ messageId: 'missingMarker' }],
      },
    ]),
    ...withOptions(NEW_STATE, [
      { code: 'test.describe.skip(suiteName, defineSuite);', errors: [{ messageId: 'missingMarker' }] },
      { code: "test(title, { tag: '@new' }, runOrder);", errors: [{ messageId: 'missingMarker' }] },
      {
        code: "test.skip(title, { tag: '@new' }, runOrder);",
        errors: [{ messageId: 'missingMarker' }, { messageId: 'missingMarker' }],
      },
      { code: "test('fills', { tag: '@new', [0]: 'x' }, () => {});", errors: [{ messageId: 'missingMarker' }] },
    ]),
    {
      code: "test('x', () => { const info = test.info(); info.skip(); });",
      errors: [{ messageId: 'missingMarker' }],
    },
    {
      code: "test('c6', async () => {\n  if (flag) { try {} catch {} }\n  test.skip();\n});",
      errors: [{ messageId: 'missingMarker' }],
    },
    {
      code: "test('d', () => { if (true) test.skip(); });\ntest('e', () => { true && test.skip(); });\ntest('f', () => { false || test.skip(); });\ntest('g', () => { true ? test.skip() : undefined; });\ntest('h', () => { false ? undefined : test.skip(); });",
      errors: [
        { messageId: 'missingMarker' },
        { messageId: 'missingMarker' },
        { messageId: 'missingMarker' },
        { messageId: 'missingMarker' },
        { messageId: 'missingMarker' },
      ],
    },
    {
      code: "const a = true ? test.skip : test;\nconst b = true ? a : test;\nb('places an order', () => {});",
      errors: [{ messageId: 'missingMarker' }],
    },
    {
      code: "// skip: TRADE-1\ntest('orders', () => { test.skip(); });",
      errors: [
        {
          messageId: 'markerCase',
          line: 1,
          suggestions: [
            {
              messageId: 'uppercaseMarker',
              data: { marker: 'SKIP' },
              output: "// SKIP: TRADE-1\ntest('orders', () => { test.skip(); });",
            },
          ],
        },
      ],
    },
    ...withOptions({ framework: 'mocha' }, [
      { code: "it('b', function () { const self = this; self.skip(); });", errors: [{ messageId: 'missingMarker' }] },
      { code: "it('c', function () { const { skip } = this; skip(); });", errors: [{ messageId: 'missingMarker' }] },
    ]),
    ...withOptions({ framework: 'node-test' }, [
      {
        code: "import test, { getTestContext } from 'node:test';\ntest('outer', async (t) => {\n  await getTestContext().test('inner', { skip: true }, () => {});\n  const sub = t.test.bind(t, 'bound');\n  await sub({ skip: true }, () => {});\n});",
        errors: [{ messageId: 'missingMarker' }, { messageId: 'missingMarker' }],
      },
      {
        code: "import test from 'node:test';\ntest('outer', async function () { await this.test('inner', { skip: true }, () => {}); });",
        errors: [{ messageId: 'missingMarker' }],
      },
      {
        code: "require('node:test')('fills', { skip: true }, () => {});",
        errors: [{ messageId: 'missingMarker' }],
      },
    ]),
    ...withOptions({ framework: 'playwright', requireReasonForConditional: true }, [
      {
        code: "test('hovers', async ({ isMobile }, testInfo) => {\n  const skip = testInfo.skip.bind(testInfo, isMobile);\n  skip();\n});",
        errors: [{ messageId: 'missingReason' }],
      },
      {
        code: "test('x', () => {\n  if (isMobile) { /* eslint-disable no-console -- debug */\n    test.skip();\n  }\n});",
        errors: [{ messageId: 'missingReason' }],
      },
    ]),
    ...withOptions({ framework: 'playwright', annotations: { only: true } }, [
      {
        code: "// SKIP: TRADE-1\ntest.skip(('places an order'), async () => {});",
        errors: [
          {
            messageId: 'useAnnotation',
            suggestions: [
              {
                messageId: 'moveToAnnotation',
                output:
                  "test.skip(('places an order'), { annotation: { type: 'issue', description: 'TRADE-1' } }, async () => {});",
              },
            ],
          },
        ],
      },
      {
        code: "const skipped = test.skip.bind(null, 'places an order');\n// SKIP: TRADE-1\nskipped(async () => {});",
        errors: [{ messageId: 'useAnnotation', suggestions: [] }],
      },
      {
        code: "// SKIP: TBD\ntest.skip('places an order', async () => {});",
        errors: [{ messageId: 'useAnnotation', suggestions: [] }],
      },
    ]),
  ],
});

runRule('fixtureImports enables commented-out test checks even without live calls', requireTicketForCommentedOutTests, {
  valid: [],
  invalid: withOptions({ framework: 'playwright', fixtureImports: { './fixtures': ['checkoutTest'] } }, [
    {
      code: "import { checkoutTest } from './fixtures';\n// checkoutTest('places an order', async () => {});",
      errors: [{ messageId: 'missingMarker' }],
    },
  ]),
});

runRule(
  'require-ticket-in-comments on conditional, inherited, annotations.only, and parenthesized TODOs',
  requireTicketInComments,
  {
    valid: [
      ...withOptions({ annotations: { only: true } }, [
        "test('checkout', () => {\n  // FIXME: PROJ-123\n  test.fixme();\n});",
      ]),
    ],
    invalid: [
      {
        code: "test('checkout', ({ browserName }) => {\n  // FIXME: broken on webkit\n  test.fixme(browserName === 'webkit');\n});",
        errors: [{ messageId: 'missingTicket' }],
      },
      {
        code: "// FIXME: broken on webkit\ntest('checkout', ({ browserName }) => {\n  test.fixme(browserName === 'webkit');\n});",
        errors: [{ messageId: 'missingTicket' }],
      },
      {
        code: "// FIXME: PROJ-123\ntest.describe.fixme('suite', () => {\n  // FIXME: broken locator\n  test('checkout', () => {});\n});",
        errors: [{ messageId: 'missingTicket' }],
      },
      ...withOptions({ comments: { ticketedDisables: ['no-console'] } }, [
        {
          code: "// SKIP: PROJ-123\ntest.describe.skip('suite', () => {\n  // eslint-disable-next-line no-console -- SKIP:\n  test('checkout', () => { console.log('x'); });\n});",
          errors: [{ messageId: 'missingDirectiveTicket' }],
        },
      ]),
      ...withOptions({ annotations: { only: true } }, [
        {
          code: "// fixme: broken locator\ntest.fixme('checkout', { annotation: { type: 'issue', description: 'PROJ-123' } }, () => {});",
          errors: [{ messageId: 'missingTicket' }],
        },
      ]),
      {
        code: "// TODO(alice), fix later\n// TODO(TRADE-0), fix later\n// TODO(alice)- fix later\n// TODO(fix (nested))\ntest('a', () => {});",
        errors: [
          { messageId: 'missingTicket', line: 1 },
          { messageId: 'placeholderTicket', line: 2 },
          { messageId: 'missingTicket', line: 3 },
          { messageId: 'missingTicket', line: 4 },
        ],
      },
    ],
  },
);

runRule('no-orphaned-marker deduplication, shared anchors, serial groups, and token separation', noOrphanedMarker, {
  valid: [
    "// skip: PROJ-123\ntest.describe('suite', () => test.skip('a', () => {}));",
    "// FIXME: PROJ-123\ntest.describe('suite', () => test.skip('a', () => {}));",
    ...withOptions({ framework: 'vitest' }, [
      "import { describe, test } from 'vitest';\nimport { opts } from './opts';\n// SKIP: TRADE-1\ndescribe('d', () => test('t', opts, () => {}));",
    ]),
    ...withOptions({ customStates: { serial: { when: '@serial', marker: 'SERIAL' } } }, [
      "// SERIAL: PROJ-123\ntest.describe.configure({ mode: 'serial' });\ntest('a', () => {});",
    ]),
  ],
  invalid: [
    {
      code: "// SKIP: PROJ-123\ntest.describe('suite', () => test('a', () => {}));",
      errors: [
        {
          messageId: 'orphaned',
          line: 1,
          suggestions: [{ messageId: 'removeMarker', output: "test.describe('suite', () => test('a', () => {}));" }],
        },
      ],
    },
    {
      code: "test('a', () => { return/* SKIP: PROJ-1 */1; });",
      errors: [
        {
          messageId: 'detached',
          suggestions: [{ messageId: 'removeMarker', output: "test('a', () => { return 1; });" }],
        },
      ],
    },
    {
      code: "test('a', () => { const x = a+/* SKIP: PROJ-1 */+b; });",
      errors: [
        {
          messageId: 'detached',
          suggestions: [{ messageId: 'removeMarker', output: "test('a', () => { const x = a+ +b; });" }],
        },
      ],
    },
  ],
});

runRule('marker-matches-state deduplication on shared anchors', markerMatchesState, {
  valid: [],
  invalid: [
    {
      code: "// FIXME: PROJ-123\ntest.describe.skip('suite', () => test.skip('a', () => {}));",
      errors: [
        {
          messageId: 'wrongMarker',
          line: 1,
          suggestions: [
            {
              messageId: 'renameMarker',
              output: "// SKIP: PROJ-123\ntest.describe.skip('suite', () => test.skip('a', () => {}));",
            },
          ],
        },
      ],
    },
    ...withOptions(NEW_STATE, [
      {
        code: "// SKIP: PROJ-123\ntest.describe.skip('suite @new', () => test.skip('a @new', () => {}));",
        errors: [
          {
            messageId: 'sharedMarker',
            line: 1,
            suggestions: [
              {
                messageId: 'addMarker',
                output:
                  "// SKIP: PROJ-123\n// NEW: PROJ-123\ntest.describe.skip('suite @new', () => test.skip('a @new', () => {}));",
              },
            ],
          },
        ],
      },
    ]),
  ],
});

runRule('serial groups and cypress error suppressions edge cases', requireTicketForSerialGroups, {
  valid: ["items.forEach(() =>\n  // SERIAL: TRADE-1\n  test.describe.serial('orders', () => {}),\n);"],
  invalid: [
    {
      code: "// SERIAL: TBD\n// SERIAL: PROJ-123\ntest.describe.serial('suite', () => {});",
      errors: [{ messageId: 'placeholderTicket', line: 1 }],
    },
    {
      code: "(true ? test.describe.serial : test.describe)('orders', () => {});",
      errors: [{ messageId: 'missingTicket' }],
    },
    {
      code: "(true ? test.describe.serial.only : test.describe)('orders', () => {});",
      errors: [{ messageId: 'missingTicket' }],
    },
  ],
});

runRule(
  'cypress error suppression ignores commented-out tests and reads arrow-body comments',
  requireTicketForErrorSuppression,
  {
    valid: withOptions({ framework: 'cypress' }, [
      "beforeEach(() =>\n  // SUPPRESS: TRADE-1\n  Cypress.on('uncaught:exception', () => false),\n);",
    ]),
    invalid: withOptions({ framework: 'cypress' }, [
      {
        code: "// SUPPRESS: TRADE-1\n// it('old test', () => {});\nCypress.on('uncaught:exception', () => false);",
        errors: [{ messageId: 'missingTicket', line: 3 }],
      },
    ]),
  },
);

runRule('limit-retries unread spreads, Bun object retry, and Mocha fluent chains', limitRetries, {
  valid: [...withOptions({ framework: 'mocha' }, ["it('orders', () => {})[key]().retries(5);"])],
  invalid: [
    ...withOptions({ framework: 'vitest', reportUnreadableRetries: true }, [
      {
        code: "import { test } from 'vitest';\nimport { shared } from './shared';\ntest('flaky', { retry: { ...shared } }, () => {});",
        errors: [{ messageId: 'unreadableRetries' }],
      },
    ]),
    ...withOptions({ framework: 'bun', reportUnreadableRetries: true }, [
      {
        code: "import { test } from 'bun:test';\ntest('flaky', () => {}, { retry: { count: 5 } });",
        errors: [{ messageId: 'unreadableRetries' }],
      },
    ]),
    ...withOptions({ framework: 'mocha' }, [
      {
        code: "it('orders', () => {}).timeout(5000).retries(5);",
        errors: [{ messageId: 'excessiveRetries', data: { count: 5, max: 2 } }],
      },
    ]),
    ...withOptions({ framework: 'playwright', checkConfigRetries: true }, [
      {
        code: 'export default { retries: 3, ...(undefined && { retries: 0 }) };',
        errors: [{ messageId: 'excessiveRetries', data: { count: 3, max: 2 } }],
      },
    ]),
  ],
});

runRule('consistent-tag-names picks closest edit distance', consistentTagNames, {
  valid: [],
  invalid: withOptions({ knownTags: ['@checkout', '@checkouts'] }, [
    {
      code: "test('pays @chekouts', () => {});",
      errors: [{ messageId: 'tagTypo', data: { found: '@chekouts', expected: '@checkouts' } }],
    },
  ]),
});

it('handles TypeScript type-only imports, wrapped functions/factories/this, and hoisted bind headLoc', () => {
  const verifyTs = (code: string, opts: Parameters<typeof plugin.configure>[0]) =>
    new Linter().verify(code, { ...plugin.configure(opts), languageOptions: { parser: tsParser } });

  assert.deepEqual(
    verifyTs("import type { test } from 'vitest';\ntest.skip('fills', () => {});", { framework: 'playwright' }).map(
      (m) => m.messageId,
    ),
    ['missingMarker'],
  );
  assert.deepEqual(
    verifyTs("import type { test as check } from '@playwright/test';\ncheck.skip('fills', () => {});", {
      framework: 'playwright',
    }),
    [],
  );
  assert.deepEqual(
    verifyTs("import { type test as check } from '@playwright/test';\ncheck.skip('fills', () => {});", {
      framework: 'playwright',
    }),
    [],
  );
  assert.deepEqual(
    verifyTs(
      "test.skip(title, (async () => {}) as () => Promise<void>);\ntest.describe.skip((() => {}) as () => void);\ntest('fills', (async ({}, testInfo) => { testInfo.skip(); }) as TestFn);",
      { framework: 'playwright' },
    ).map((m) => m.messageId),
    ['missingMarker', 'missingMarker', 'missingMarker'],
  );
  assert.deepEqual(
    verifyTs("test.skip.each!([1])('case %s', () => {});", { framework: 'jest' }).map((m) => m.messageId),
    ['missingMarker'],
  );
  assert.deepEqual(
    verifyTs("it('a', function () { (this as any).skip(); });", { framework: 'mocha' }).map((m) => m.messageId),
    ['missingMarker'],
  );
  assert.deepEqual(
    verifyTs(
      "import test from 'node:test';\ntest('outer', async (t) => { await (t as any).test('inner', { skip: true }, () => {}); });",
      {
        framework: 'node-test',
      },
    ).map((m) => m.messageId),
    ['missingMarker'],
  );
  const hoisted = verifyTs("function run() {\n  check(() => {});\n}\nconst check = it.skip.bind(null, 'fills');", {
    framework: 'jest',
  });
  assert.equal(hoisted.length, 1);
  assert.equal(hoisted[0].line, 2);
  assert.equal(hoisted[0].endLine, 2);
});
