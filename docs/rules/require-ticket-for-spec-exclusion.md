# Require a ticket for excluded spec files in runner configs (`test-governance/require-ticket-for-spec-exclusion`)

Disabled in every [framework config](../../README.md#frameworks); enable it explicitly.

Offers editor suggestions; these do not run with `--fix`.

<!-- end auto-generated rule header -->

Playwright's `testIgnore` can remove a test file from a browser project while all its tests still look active.
Enable this rule on the configs whose exclusions your team reviews. Add an exact entry to
`allowedSpecExclusions` for permanent routing, such as a setup spec that runs in its own project.

<!-- config: spec-exclusions -->

```js
import testGovernance from 'eslint-plugin-test-governance';

const policy = testGovernance.configure({
  framework: 'playwright',
  allowedSpecExclusions: ['global-setup.spec.js'],
});
export default [
  {
    files: ['playwright.config.{js,mjs,cjs}'],
    plugins: policy.plugins,
    settings: policy.settings,
    rules: { 'test-governance/require-ticket-for-spec-exclusion': 'error' },
  },
];
```

For TypeScript configs, select their extensions and configure a [parser](../configuration.md#typescript).
The rule checks string literals at the root and in recognized projects. It accepts a named
`.spec`, `.test`, `.cy` or `.e2e` file with a JavaScript or TypeScript extension and an optional leading `**/`.
Directory filters, wildcard filenames, regular expressions and dynamic entries are outside the rule.
Allowlist values match the entire written string, including any leading `**/` or `!`.

<!-- example: invalid -->

```js
export default { projects: [{ name: 'firefox', testIgnore: ['**/orders.spec.ts'] }] };
```

Each array entry needs its own marker immediately above it. For a single string, put the marker above
the property. The marker uses the shared ticket format, placeholder and note settings.

<!-- example: valid -->

```js
export default {
  projects: [
    {
      name: 'firefox',
      testIgnore: [
        // EXCLUDE: EXAMPLE-123
        '**/orders.spec.ts',
        'fixtures/**',
      ],
    },
  ],
};
```

## Options

Set these in [`configure()`](../configuration.md#options):

- `allowedSpecExclusions`: exact entries used for permanent routing, default `[]`.
- `ticket` and `placeholders`: which issue references are accepted.
- `allowBlankLine` and `allowNotes`: how markers can be written.

## Vitest

Use the same rule on `vitest.config.{js,mjs,cjs}` with `framework: 'vitest'` in the config above.
It reads literal entries in `test.exclude` arrays, including those in `mergeConfig` and inline `test.projects`.
An exact allowlist entry can identify a spec routed to a separate job. Coverage filters live under
`test.coverage.exclude` and have no effect on this rule.

<!-- example: invalid settings={"framework":"vitest"} -->

```js
export default { test: { exclude: ['integration/refund.test.ts'] } };
```

<!-- example: valid settings={"framework":"vitest"} -->

```js
export default {
  test: {
    exclude: [
      ...defaults,
      // EXCLUDE: EXAMPLE-123
      'integration/refund.test.ts',
    ],
  },
};
```

## Other runners

Enable the same rule on the selected config file for each runner with the matching `framework`:

| Framework   | Configuration paths checked                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------- |
| Playwright  | Root `testIgnore` and inline `projects` `testIgnore` (string or array), including component-testing configs           |
| Vitest      | `test.exclude` and inline `test.projects` `test.exclude` arrays                                                       |
| Jest        | Root `testPathIgnorePatterns` and inline `projects` `testPathIgnorePatterns` arrays (including sync config functions) |
| Cypress     | Root, `e2e` and `component` `excludeSpecPattern` (string or array), including `cypress.config.{mts,cts}`              |
| WebdriverIO | Root `exclude` and inline `capabilities` `exclude` / `wdio:exclude` arrays (including `alwaysMatch`)                  |
| Mocha       | Root `ignore` and `exclude` (string or array) in `.mocharc.{js,cjs,mjs}`                                              |
| Jasmine     | Negated `!` entries in `spec_files` arrays in `spec/support/jasmine.{mjs,js}`                                         |

WebdriverIO 10 ignores `exclude` without its prefix inside `capabilities`, so a spec listed there runs again after
the upgrade. Rename it to `wdio:exclude`. The rule checks both names because it does not know your WebdriverIO
version. The root `exclude` is unchanged.

For example, in a Cypress config, an excluded spec needs a ticket directly above it:

<!-- example: invalid settings={"framework":"cypress"} -->

```js
export default { e2e: { excludeSpecPattern: ['orders/fill.cy.ts'] } };
```

<!-- example: valid settings={"framework":"cypress"} -->

```js
export default {
  e2e: {
    excludeSpecPattern: [
      // EXCLUDE: EXAMPLE-123
      'orders/fill.cy.ts',
    ],
  },
};
```
