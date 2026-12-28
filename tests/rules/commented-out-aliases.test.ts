import rule from '../../src/rules/require-ticket-for-commented-out-tests.ts';
import { runRule, settings } from '../helpers.ts';

const missing = {
  messageId: 'missingMarker' as const,
  data: { marker: 'SKIP', example: 'PROJ-123' },
};

runRule('require-ticket-for-commented-out-tests (module aliases)', rule, {
  valid: [
    {
      name: 'leaves ordinary destructured helpers alone in a test file',
      code: "import { test } from '@playwright/test';\nconst { test: helper } = helpers;\n// helper.skip('example', () => {});",
    },
    {
      name: 'leaves destructured names from another runner alone',
      code: "import { test } from '@playwright/test';\nimport * as runner from 'vitest';\nconst { test: spec } = runner;\n// spec.skip('example', () => {});",
    },
    {
      name: 'leaves namespace hook aliases out of commented-out tests',
      code: "import * as runner from 'node:test';\nconst { before: setup } = runner;\n// setup(() => {});",
      settings: settings({ framework: 'node-test' }),
    },
    {
      name: 'leaves destructured helpers from a reassigned namespace alias alone',
      code: "import * as pw from '@playwright/test';\nlet runner = pw;\nrunner = helpers;\nconst { test: spec } = runner;\n// spec.skip('example', () => {});",
    },
    "import * as pw from '@playwright/test';\nconst { test: spec } = pw;\n// SKIP: EXAMPLE-1\n// spec.skip('example', () => {});",
    "const { test: spec } = require('@playwright/test');\n// SKIP: EXAMPLE-1\n// spec.skip('example', () => {});",
    {
      name: 'ignores non-test namespace exports and bare namespace calls',
      code: "import * as pw from '@playwright/test';\n// pw.defineConfig({});\n// pw('not a test');",
    },
    {
      name: 'ignores hook calls and bare calls on a Vitest namespace import',
      code: "import * as v from 'vitest';\n// v.beforeEach(() => {});\n// v('not a test');",
      settings: settings({ framework: 'vitest' }),
    },
    {
      name: 'ignores bare calls on a fixture namespace without a default export',
      code: "import * as fixtures from './fixtures';\n// fixtures('not a test');",
      settings: settings({ fixtureImports: { './fixtures': ['checkoutTest'] } }),
    },
    {
      name: 'accepts a ticketed commented-out test called on a namespace import',
      code: "import * as pw from '@playwright/test';\n// SKIP: EXAMPLE-1\n// pw.test.skip('example', async () => {});",
    },
  ],
  invalid: [
    {
      name: 'finds a commented-out test called directly on a Playwright namespace import',
      code: "import * as pw from '@playwright/test';\n// pw.test('example', async () => {});",
      errors: [missing],
    },
    {
      name: 'finds a commented-out test called on a Playwright default import module member',
      code: "import pw from '@playwright/test';\n// pw.test.skip('example', async () => {});",
      errors: [missing],
    },
    {
      name: 'finds a commented-out test called on a Vitest namespace import',
      code: "import * as v from 'vitest';\n// v.it('example', () => {});",
      settings: settings({ framework: 'vitest' }),
      errors: [missing],
    },
    {
      name: 'finds a commented-out tagged-template .each test on a Vitest namespace import',
      code: "import * as v from 'vitest';\n// v.test.each`a`('example', () => {});",
      settings: settings({ framework: 'vitest' }),
      errors: [missing],
    },
    {
      name: 'finds a commented-out test on a fixture namespace import',
      code: "import * as fixtures from './fixtures';\n// fixtures.checkoutTest.skip('example', async () => {});",
      settings: settings({ fixtureImports: { './fixtures': ['checkoutTest'] } }),
      errors: [missing],
    },
    {
      name: 'finds a commented-out test destructured from a namespace import',
      code: "import * as pw from '@playwright/test';\nconst { test: spec } = pw;\n// spec.skip('example', () => {});",
      errors: [missing],
    },
    {
      name: 'follows a namespace module alias before destructuring',
      code: "import * as pw from '@playwright/test';\nconst runner = pw;\nconst { test: spec } = runner;\n// spec.skip('example', () => {});",
      errors: [missing],
    },
    ...(
      [
        ['playwright', '@playwright/test', 'test'],
        ['jest', '@jest/globals', 'test'],
        ['node-test', 'node:test', 'test'],
        ['jasmine', 'jasmine-core', 'it'],
      ] as const
    ).map(([framework, module, exported]) => ({
      name: `recognizes a ${framework} file with only a required alias and a commented-out test`,
      code: `const { ${exported}: spec } = require('${module}');\n// spec('example', () => {});`,
      settings: settings({ framework }),
      errors: [missing],
    })),
  ],
});
