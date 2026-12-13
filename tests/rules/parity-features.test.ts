import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Linter } from 'eslint';
import plugin from '../../src/index.ts';
import consistentTagNames from '../../src/rules/consistent-tag-names.ts';
import limitRetries from '../../src/rules/limit-retries.ts';
import markerMatchesState from '../../src/rules/marker-matches-state.ts';
import noOrphanedMarker from '../../src/rules/no-orphaned-marker.ts';
import requireTicket from '../../src/rules/require-ticket.ts';
import { runRule, settings, withOptions } from '../helpers.ts';

const missing = (state = 'skip', marker = 'SKIP', subject = 'This test') => ({
  messageId: 'missingMarker' as const,
  data: { subject, state, marker, example: 'PROJ-123' },
});

runRule('Playwright 1.65+ single-string runtime skips & playwright-bdd', requireTicket, {
  valid: [
    "test('fills an order', async () => { test.skip(''); });",
    "test('fills an order', async () => {\n  // SKIP: TRADE-1\n  test.skip('Broker sandbox is down');\n});",
    "test('fills an order', async ({}, testInfo) => {\n  // FIXME: TRADE-2\n  testInfo.fixme('Pending exchange rollout');\n});",
    "import { test as bdd } from 'playwright-bdd';\n// SKIP: TRADE-1\nbdd.skip('places an order', async () => {});",
    ...withOptions({ requireReasonForConditional: true }, [
      "test('hovers', async ({ isMobile }) => { if (isMobile) test.skip('No hover on mobile'); });",
    ]),
    ...withOptions({ ticketsFromReasons: true }, [
      "test('fills', async () => { test.skip('TRADE-123'); });",
      "test('fills', async () => { test.fixme('TRADE-456'); });",
    ]),
  ],
  invalid: [
    {
      code: "test('fills an order', async () => { test.skip('Broker sandbox is down'); });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('fills an order', async () => { test.fixme('Pending exchange rollout'); });",
      errors: [missing('fixme', 'FIXME', 'This fixme call')],
    },
    {
      code: "import { test as bdd } from 'playwright-bdd';\nbdd.skip('places an order', async () => {});",
      errors: [missing()],
    },
    ...withOptions({ ticketsFromReasons: true }, [
      {
        code: "test('fills', async () => { test.skip('TBD'); });",
        errors: [{ messageId: 'placeholderTicket', data: { ticket: 'TBD' } }],
      },
    ]),
    ...withOptions({ requireReasonForConditional: true }, [
      {
        code: "test('hovers', async ({ isMobile }) => { if (isMobile) test.skip('   '); });",
        errors: [{ messageId: 'missingReason' }],
      },
    ]),
  ],
});

runRule('Playwright runtime annotations.push', requireTicket, {
  valid: [
    "test.skip('fills an order', async () => {\n  test.info().annotations.push({ type: 'issue', description: 'TRADE-123' });\n});",
    "test('fills an order', async ({}, testInfo) => {\n  testInfo.annotations.push({ type: 'issue', description: 'TRADE-123' });\n  test.skip();\n});",
    "const issues = [{ type: 'issue', description: 'TRADE-123' }];\ntest.skip('fills an order', async ({}, testInfo) => {\n  testInfo.annotations.push(...issues);\n});",
    "test.describe('orders', () => {\n  test.beforeEach(() => {\n    test.info().annotations.push({ type: 'issue', description: 'TRADE-123' });\n  });\n  test.skip('fills an order', async () => {});\n});",
    ...withOptions({ annotations: { only: true } }, [
      "test.skip('fills an order', async () => {\n  test.info().annotations.push({ type: 'issue', description: 'TRADE-123' });\n});",
    ]),
  ],
  invalid: [
    {
      code: "test.skip('fills an order', async () => {\n  test.info().annotations.push({ type: 'issue', description: 'TBD' });\n});",
      errors: [missing(), { messageId: 'placeholderTicket', data: { ticket: 'TBD' } }],
    },
    ...withOptions({ reportUnreadableTags: true }, [
      {
        code: "test.skip('fills an order', async () => {\n  test.info().annotations.push({ type: 'issue', description: dynamicTicket });\n});",
        errors: [missing(), { messageId: 'unreadAnnotation' }],
      },
    ]),
  ],
});

runRule('Vitest aroundEach, describe callback test param, and import.meta.vitest', requireTicket, {
  valid: withOptions({ framework: 'vitest' }, [
    "import { aroundEach } from 'vitest';\naroundEach(async (runTest, ctx) => {\n  // SKIP: TRADE-1\n  ctx.skip();\n  await runTest();\n});",
    "import { describe } from 'vitest';\ndescribe('orders', (t) => {\n  // SKIP: TRADE-1\n  t.skip('fills an order', () => {});\n});",
    "const { it: vitestIt, describe: d } = import.meta.vitest;\n// SKIP: TRADE-1\nvitestIt.skip('fills an order', () => {});\n// SKIP: TRADE-2\nd.skip('orders', () => {});",
    "const v = import.meta.vitest;\n// SKIP: TRADE-1\nv.test.skip('fills an order', () => {});",
    "// SKIP: TRADE-1\nimport.meta.vitest.test.skip('fills an order', () => {});",
    "import.meta.other.skip('not vitest', () => {});\nimport.meta.vitest.expect(1);",
    "function run() {\n  const v = import.meta.vitest;\n  // SKIP: TRADE-1\n  v.test.skip('fills an order', () => {});\n}",
  ]),
  invalid: withOptions({ framework: 'vitest' }, [
    {
      code: "import { aroundEach } from 'vitest';\naroundEach(async (runTest, ctx) => { ctx.skip(); await runTest(); });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "import { test } from 'vitest';\nconst myTest = test.extend({});\nmyTest.aroundEach(async (runTest, ctx) => { ctx.skip(); await runTest(); });\nmyTest.beforeEach((ctx) => { ctx.skip(); });",
      errors: [missing('skip', 'SKIP', 'This skip call'), missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "import { describe } from 'vitest';\ndescribe('orders', (t) => { t.skip('fills an order', () => {}); });",
      errors: [missing()],
    },
    {
      code: "import { describe } from 'vitest';\ndescribe('orders', (t = fallback) => { t('pending order'); });",
      errors: [missing('todo', 'TODO')],
    },
    {
      code: "import { describe } from 'vitest';\n(cond ? describe : describe.skip)('orders', (t) => { t.skip('fills', () => {}); });",
      errors: [missing()],
    },
    {
      code: "const { it: vitestIt } = import.meta.vitest;\nvitestIt.skip('fills an order', () => {});\nvitestIt('pending order');",
      errors: [missing(), missing('todo', 'TODO')],
    },
    {
      code: "const v = import.meta.vitest;\nv.test.skip('fills an order', () => {});",
      errors: [missing()],
    },
    {
      code: "import.meta.vitest.test.skip('fills an order', () => {});",
      errors: [missing()],
    },
  ]),
});

const quarantined = { customStates: { quarantined: { when: '@quarantined', marker: 'QUARANTINED' } } };

runRule('Vitest @module-tag & Jest @group file tags (require-ticket)', requireTicket, {
  valid: [
    ...withOptions({ framework: 'vitest', ...quarantined }, [
      "// QUARANTINED: TRADE-1\n// @module-tag quarantined\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
      "/**\n * QUARANTINED: TRADE-1\n * @module-tag quarantined\n */\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
      "// @module-tag smoke\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
      '// @module-tag quarantined\nexport const helper = 1;',
      "/* eslint-disable no-console -- QUARANTINED: TRADE-1 */\n// @module-tag quarantined\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
    ]),
    ...withOptions({ framework: 'jest', ...quarantined }, [
      "// QUARANTINED: TRADE-1\n// @group quarantined\nit('fills an order', () => {});",
      '// @group quarantined\nexport const helper = 1;',
    ]),
  ],
  invalid: [
    ...withOptions({ framework: 'vitest', ...quarantined }, [
      {
        code: "// @module-tag quarantined\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
        errors: [missing('quarantined', 'QUARANTINED', 'This file tag')],
      },
      {
        code: "// QUARANTINED: TRADE-1\n\n// @module-tag quarantined\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
        errors: [missing('quarantined', 'QUARANTINED', 'This file tag')],
      },
      {
        code: "const x = 1; // QUARANTINED: TRADE-1\n// @module-tag quarantined\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
        errors: [missing('quarantined', 'QUARANTINED', 'This file tag')],
      },
    ]),
    ...withOptions({ framework: 'jest', ...quarantined }, [
      {
        code: "/**\n * @group quarantined\n */\nit('fills an order', () => {});",
        errors: [missing('quarantined', 'QUARANTINED', 'This file tag')],
      },
    ]),
  ],
});

runRule('Vitest @module-tag & Jest @group spelling (consistent-tag-names)', consistentTagNames, {
  valid: withOptions({ framework: 'vitest', ...quarantined }, [
    "// QUARANTINED: TRADE-1\n// @module-tag quarantined\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
  ]),
  invalid: [
    ...withOptions({ framework: 'vitest', ...quarantined }, [
      {
        code: "// @module-tag Quarantined\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
        output: "// @module-tag quarantined\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
        errors: [{ messageId: 'tagCase', data: { found: 'Quarantined', expected: 'quarantined' } }],
      },
      {
        code: "// @module-tag quarantind\nimport { test } from 'vitest';\ntest('fills an order', () => {});",
        errors: [{ messageId: 'tagTypo', data: { found: 'quarantind', expected: 'quarantined' } }],
      },
    ]),
    ...withOptions({ framework: 'jest', ...quarantined }, [
      {
        code: "// @group Quarantined\nit('fills an order', () => {});",
        output: "// @group quarantined\nit('fills an order', () => {});",
        errors: [{ messageId: 'tagCase', data: { found: 'Quarantined', expected: 'quarantined' } }],
      },
    ]),
  ],
});

runRule('file tags interact cleanly with marker-matches-state & no-orphaned-marker', markerMatchesState, {
  valid: withOptions({ framework: 'vitest', ...quarantined }, [
    "// QUARANTINED: TRADE-1\n// @module-tag quarantined\ntest.skip('fills an order', () => {});",
  ]),
  invalid: withOptions({ framework: 'vitest', ...quarantined }, [
    {
      code: "// SKIP: TRADE-1\n// @module-tag quarantined\ntest('fills an order', () => {});",
      errors: [
        {
          messageId: 'wrongMarker',
          data: { found: 'SKIP', expected: 'QUARANTINED', state: 'quarantined', subject: 'this file tag' },
          suggestions: [
            {
              messageId: 'renameMarker',
              output: "// QUARANTINED: TRADE-1\n// @module-tag quarantined\ntest('fills an order', () => {});",
            },
          ],
        },
      ],
    },
  ]),
});

runRule('file tag markers are not flagged as orphaned on adjacent tests', noOrphanedMarker, {
  valid: withOptions({ framework: 'vitest', ...quarantined }, [
    "// QUARANTINED: TRADE-1\n// @module-tag quarantined\ntest('fills an order', () => {});",
    {
      code: "// QUARANTINED: TRADE-1\n\n// @module-tag quarantined\ntest('fills an order', () => {});",
      settings: settings({ framework: 'vitest', allowBlankLine: true, ...quarantined }),
    },
  ]),
  invalid: withOptions({ framework: 'vitest', ...quarantined }, [
    {
      code: "// QUARANTINED: TRADE-1\n// @module-tag smoke\ntest('fills an order', () => {});",
      errors: [
        {
          messageId: 'orphaned',
          suggestions: [
            { messageId: 'removeMarker', output: "// @module-tag smoke\ntest('fills an order', () => {});" },
          ],
        },
      ],
    },
    {
      name: 'does not jump across code tokens to attach a marker to a later file tag',
      code: "// QUARANTINED: TRADE-1\nimport { test } from 'vitest';\n// @module-tag quarantined\ntest('fills an order', () => {});",
      settings: settings({ framework: 'vitest', allowBlankLine: true, ...quarantined }),
      errors: [
        {
          messageId: 'detached',
          line: 1,
          suggestions: [
            {
              messageId: 'removeMarker',
              output: "import { test } from 'vitest';\n// @module-tag quarantined\ntest('fills an order', () => {});",
            },
          ],
        },
      ],
    },
    {
      name: 'does not silence orphaned markers on a second file tag when an earlier file tag misses a ticket',
      code: "// @module-tag quarantined\nimport { test } from 'vitest';\n// SKIP: TRADE-1\n// QUARANTINED: TRADE-2\n// @module-tag quarantined\ntest('fills an order', () => {});",
      errors: [
        {
          messageId: 'orphaned',
          line: 3,
          suggestions: [
            {
              messageId: 'removeMarker',
              output:
                "// @module-tag quarantined\nimport { test } from 'vitest';\n// QUARANTINED: TRADE-2\n// @module-tag quarantined\ntest('fills an order', () => {});",
            },
          ],
        },
      ],
    },
  ]),
});

runRule('file-tag comment blocks stop at code tokens (require-ticket)', requireTicket, {
  valid: withOptions({ framework: 'vitest', allowBlankLine: true, ...quarantined }, [
    "// QUARANTINED: TRADE-1\n\n// @module-tag quarantined\ntest('fills an order', () => {});",
  ]),
  invalid: withOptions({ framework: 'vitest', allowBlankLine: true, ...quarantined }, [
    {
      code: "// QUARANTINED: TRADE-1\nimport { test } from 'vitest';\n// @module-tag quarantined\ntest('fills an order', () => {});",
      errors: [{ messageId: 'missingMarker', line: 3 }],
    },
    {
      code: "// QUARANTINED: TRADE-1\nconst x = 1; // @module-tag quarantined\ntest('fills an order', () => {});",
      errors: [{ messageId: 'missingMarker', line: 2 }],
    },
  ]),
});

runRule('WebdriverIO per-test retries (require-ticket)', requireTicket, {
  valid: withOptions({ framework: 'webdriverio', states: { retry: true } }, [
    "it('fills an order', () => {}, 0);",
    "// RETRY: TRADE-1\nit('fills an order', () => {}, 2);",
    "// SKIP: TRADE-1\nit.skip('fills an order', () => {}, 3);",
    "it.only('fills an order', () => {}, 3);",
  ]),
  invalid: withOptions({ framework: 'webdriverio', states: { retry: true } }, [
    { code: "it('fills an order', () => {}, 2);", errors: [missing('retry', 'RETRY')] },
    { code: "(cond ? it : it)('fills an order', () => {}, 2);", errors: [missing('retry', 'RETRY')] },
  ]),
});

runRule('WebdriverIO per-test retries & Mocha/WDIO config retries (limit-retries)', limitRetries, {
  valid: [
    ...withOptions({ framework: 'webdriverio' }, [
      "it('fills an order', () => {}, 2);",
      "it.skip('fills an order', () => {}, 5);",
    ]),
    ...withOptions({ framework: 'webdriverio', checkConfigRetries: true }, [
      'export const config = { specFileRetries: 2, mochaOpts: { retries: 2 } };',
      'export const config = { retries: 9 };',
    ]),
    ...withOptions({ framework: 'mocha', checkConfigRetries: true }, [
      'module.exports = { retries: 2 };',
      'export default { retries: 2 };',
    ]),
  ],
  invalid: [
    ...withOptions({ framework: 'webdriverio' }, [
      {
        code: "it('fills an order', () => {}, 3);",
        errors: [{ messageId: 'excessiveRetries', data: { count: 3, max: 2 } }],
      },
      {
        code: "(cond ? it : it.skip)('fills an order', () => {}, 3);",
        errors: [{ messageId: 'excessiveRetries', data: { count: 3, max: 2 } }],
      },
    ]),
    ...withOptions({ framework: 'webdriverio', checkConfigRetries: true }, [
      {
        code: 'export const config = { specFileRetries: 3, mochaOpts: { retries: 4 } };',
        errors: [
          { messageId: 'excessiveSpecFileRetries', data: { count: 3, max: 2 } },
          { messageId: 'excessiveRetries', data: { count: 4, max: 2 } },
        ],
      },
    ]),
    ...withOptions({ framework: 'mocha', checkConfigRetries: true }, [
      {
        code: 'module.exports = { retries: 3 };',
        errors: [{ messageId: 'excessiveRetries', data: { count: 3, max: 2 } }],
      },
      {
        code: 'export default { retries: 4 };',
        errors: [{ messageId: 'excessiveRetries', data: { count: 4, max: 2 } }],
      },
    ]),
  ],
});

it('file tag with ticket and skip test below produces only the skip diagnostic', () => {
  const config = plugin.configure({ framework: 'vitest', ...quarantined });
  const reports = new Linter().verify(
    "// QUARANTINED: TRADE-1\n// @module-tag quarantined\ntest.skip('fills an order', () => {});",
    config,
  );
  assert.deepEqual(
    reports.map((r) => [r.ruleId, r.messageId, r.line]),
    [['test-governance/require-ticket', 'missingMarker', 3]],
  );
});
