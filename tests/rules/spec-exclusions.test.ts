import rule from '../../src/rules/require-ticket-for-spec-exclusion.ts';
import { runRule, settings } from '../helpers.ts';

const missing = { messageId: 'missingTicket' as const };

runRule('Playwright named spec exclusions', rule, {
  valid: [
    "export default {testIgnore:['service-worker/**','**/*.spec.ts','test-?.test.js',/order.spec.ts/,dynamic,,...others], use:{testIgnore:'order.spec.ts'}};",
    "export default {\n// EXCLUDE: EXAMPLE-12\ntestIgnore:'order.spec.ts'};",
    "export default {testIgnore:[\n// EXCLUDE: EXAMPLE-12\n'**/ui/order.spec.ts']};",
    {
      code: "export default {testIgnore:['setup.test.mjs']};",
      settings: settings({ allowedSpecExclusions: ['setup.test.mjs'] }),
    },
    { code: "export default {testIgnore:'order.spec.ts'};", settings: settings({ framework: 'jest' }) },
    "export default {testIgnore:['order.spec.ts'], ...unknown};",
  ],
  invalid: [
    { code: "module.exports = {testIgnore:'order.spec.ts'};", errors: [missing] },
    {
      code: "const firefox={testIgnore:['inline/order.spec.ts','other.test.jsx']}; export default {projects:[firefox,firefox]};",
      errors: [missing, missing],
    },
    {
      code: "export default {\n// EXCLUDE: EXAMPLE-12\ntestIgnore: [\n'order.spec.ts',\n// EXCLUDE: EXAMPLE-12\n'other.spec.ts']};",
      errors: [missing],
    },
    {
      code: "export default {testIgnore:[\n// EXCLUDE: TBD\n'**/order.spec.ts']};",
      errors: [{ messageId: 'placeholderTicket' }],
    },
    {
      code: "export default {testIgnore:['**/order.spec.ts']};",
      settings: settings({ allowedSpecExclusions: ['order.spec.ts'] }),
      errors: [missing],
    },
  ],
});

const vitest = settings({ framework: 'vitest', allowedSpecExclusions: ['routed.test.ts'] });

runRule('Vitest named spec exclusions', rule, {
  valid: [
    {
      code: "export default {exclude:['outside.test.ts'], test:{exclude:[...defaults, 'routed.test.ts', 'dist/**', '**/*.test.ts'], coverage:{exclude:['covered.test.ts']}}};",
      settings: vitest,
    },
    { code: "export default {test:{exclude:'string.test.ts'}};", settings: vitest },
    { code: "export default {test:{tags:[{name:'flaky',exclude:['orders.test.ts']}]}};", settings: vitest },
    { code: "export default {test:{exclude:[\n// EXCLUDE: EXAMPLE-12\n'one.test.ts']}};", settings: vitest },
  ],
  invalid: [
    {
      code: "import {defineConfig} from 'vitest/config'; export default defineConfig({test:{exclude:[...defaults, '**/refund.test.ts']}});",
      settings: vitest,
      errors: [missing],
    },
    {
      code: "const project={test:{exclude:['one.spec.ts',\n// EXCLUDE: EXAMPLE-12\n 'two.spec.ts']}}; export default {test:{projects:[project,project]}};",
      settings: vitest,
      errors: [missing],
    },
    {
      code: "import {defineConfig, mergeConfig} from 'vitest/config'; export default mergeConfig({test:{exclude:['orders.test.ts']}}, defineConfig({test:{exclude:['refund.test.ts']}}));",
      settings: vitest,
      errors: [missing, missing],
    },
  ],
});

runRule('Playwright component-testing config spec exclusions', rule, {
  valid: [
    "import { defineConfig } from '@playwright/experimental-ct-react'; export default defineConfig({ testIgnore: [\n// EXCLUDE: EXAMPLE-12\n'order.spec.tsx'] });",
  ],
  invalid: [
    {
      code: "import { defineConfig } from '@playwright/experimental-ct-react'; export default defineConfig({ testIgnore: ['order.spec.tsx'] });",
      errors: [missing],
    },
  ],
});

const jestSettings = settings({ framework: 'jest', allowedSpecExclusions: ['setup.test.ts'] });
runRule('Jest named spec exclusions', rule, {
  valid: [
    {
      code: "export default { testPathIgnorePatterns: ['/node_modules/', 'setup.test.ts', '**/*.test.ts'] };",
      settings: jestSettings,
    },
    { code: "export default { testPathIgnorePatterns: 'order.test.ts' };", settings: jestSettings },
    { code: 'export default buildConfig();', settings: jestSettings },
    {
      code: "export default { testPathIgnorePatterns: [\n// EXCLUDE: EXAMPLE-12\n'orders/fill.test.ts'] };",
      settings: jestSettings,
    },
  ],
  invalid: [
    {
      code: "module.exports = { testPathIgnorePatterns: ['orders/fill.test.ts'] };",
      settings: jestSettings,
      errors: [missing],
    },
    {
      code: "export default { projects: [{ testPathIgnorePatterns: ['risk/margin.spec.ts'] }] };",
      settings: jestSettings,
      errors: [missing],
    },
    {
      code: "export default () => ({ testPathIgnorePatterns: ['orders/fill.test.ts'] });",
      settings: jestSettings,
      errors: [missing],
    },
  ],
});

const cypressSettings = settings({ framework: 'cypress', allowedSpecExclusions: ['setup.cy.ts'] });
runRule('Cypress named spec exclusions', rule, {
  valid: [
    {
      code: "import { defineConfig } from 'cypress'; export default defineConfig({ e2e: { excludeSpecPattern: ['setup.cy.ts', '**/*.hot-update.js'] } });",
      settings: cypressSettings,
    },
    {
      code: "export default { component: {\n// EXCLUDE: EXAMPLE-12\nexcludeSpecPattern: 'orders/ticket.cy.tsx' } };",
      settings: cypressSettings,
    },
  ],
  invalid: [
    {
      code: "export default { e2e: { excludeSpecPattern: 'orders/fill.cy.ts' } };",
      settings: cypressSettings,
      errors: [missing],
    },
    {
      code: "export default { component: { excludeSpecPattern: ['**/book.cy.tsx'] } };",
      settings: cypressSettings,
      errors: [missing],
    },
  ],
});

const wdioSettings = settings({ framework: 'webdriverio', allowedSpecExclusions: ['./test/specs/setup.e2e.ts'] });
runRule('WebdriverIO named spec exclusions', rule, {
  valid: [
    {
      code: "export const config = { exclude: ['./test/specs/setup.e2e.ts', 'smoke'], capabilities: [{ 'wdio:exclude': ['legacy/**'] }] };",
      settings: wdioSettings,
    },
    {
      code: "export const config = { exclude: [\n// EXCLUDE: EXAMPLE-12\n'./test/specs/orders.e2e.ts'], capabilities: [{ alwaysMatch: { 'wdio:exclude': [\n// EXCLUDE: EXAMPLE-12\n'./test/specs/margin.spec.ts'] } }] };",
      settings: wdioSettings,
    },
  ],
  invalid: [
    {
      code: "export const config = { exclude: ['./test/specs/orders.e2e.ts'] };",
      settings: wdioSettings,
      errors: [missing],
    },
    {
      code: "exports.config = { capabilities: [{ exclude: ['orders.e2e.js'] }, { alwaysMatch: { 'wdio:exclude': ['margin.spec.ts'] } }] };",
      settings: wdioSettings,
      errors: [missing, missing],
    },
  ],
});

const mochaSettings = settings({ framework: 'mocha', allowedSpecExclusions: ['test/setup.spec.js'] });
runRule('Mocha named spec exclusions', rule, {
  valid: [
    {
      code: "module.exports = { ignore: ['test/setup.spec.js', 'test/legacy/**'] };",
      settings: mochaSettings,
    },
    {
      code: "export default {\n// EXCLUDE: EXAMPLE-12\nexclude: 'test/orders.spec.mjs' };",
      settings: mochaSettings,
    },
  ],
  invalid: [
    {
      code: "module.exports = { ignore: 'test/orders.spec.js' };",
      settings: mochaSettings,
      errors: [missing],
    },
    {
      code: "export default { exclude: ['test/margin.test.js'] };",
      settings: mochaSettings,
      errors: [missing],
    },
  ],
});

const jasmineSettings = settings({ framework: 'jasmine', allowedSpecExclusions: ['!setup.spec.js'] });
runRule('Jasmine named spec exclusions', rule, {
  valid: [
    {
      code: "export default { spec_files: ['**/*[sS]pec.js', 'orders.spec.js', '!setup.spec.js', '!legacy/**'] };",
      settings: jasmineSettings,
    },
    {
      code: "export default { spec_files: ['**/*.spec.js',\n// EXCLUDE: EXAMPLE-12\n'!orders.spec.js'] };",
      settings: jasmineSettings,
    },
  ],
  invalid: [
    {
      code: "export default { spec_files: ['**/*.spec.js', '!orders.spec.js'] };",
      settings: jasmineSettings,
      errors: [missing],
    },
    {
      code: "module.exports = { spec_files: ['!**/margin.spec.mjs'] };",
      settings: jasmineSettings,
      errors: [missing],
    },
  ],
});
