import commentedOutRule from '../../src/rules/require-ticket-for-commented-out-tests.ts';
import rule from '../../src/rules/require-ticket.ts';
import { runRule, withOptions } from '../helpers.ts';

const fixture = { fixtureImports: { './fixtures': ['checkoutTest'] } };
const defaultFixture = { fixtureImports: { './fixtures': ['default'] } };
const dualFixture = { fixtureImports: { './fixtures': ['default', 'checkoutTest'] } };

runRule('source-qualified named fixture imports', rule, {
  valid: [
    "import {checkoutTest as check} from './fixtures'; check.skip('refund', () => {});",
    "const {checkoutTest: check} = require('./fixtures'); check.skip('refund', () => {});",
    ...withOptions(fixture, [
      "import check from './fixtures'; check.skip('refund', () => {});",
      "const check = require('./fixtures'); check.skip('refund', () => {});",
      "import * as fixtures from './fixtures'; fixtures.other.skip('refund', () => {});",
      "import * as fixtures from './scheduler'; fixtures.checkoutTest.skip('refund', () => {});",
      "import * as fixtures from './fixtures'; function f(fixtures) { fixtures.checkoutTest.skip('refund', () => {}); }",
      "import * as fixtures from './fixtures'; const alias = fixtures.checkoutTest; function f(alias) { alias.skip('refund', () => {}); }",
      "let fixtures = require('./fixtures'); fixtures = other; fixtures.checkoutTest.skip('refund', () => {});",
      "const fixtures = require('./fixtures'); fixtures.other.skip('refund', () => {});",
      "const fixtures = require('./fixtures'); const { other } = fixtures; other.skip('refund', () => {});",
      "const fixtures = require('./fixtures'); const alias = fixtures; alias.other.skip('refund', () => {});",
      "import * as fixtures from './fixtures';\n// SKIP: EXAMPLE-123\nfixtures.checkoutTest.skip('refund', () => {});",
      "import {checkoutTest as check} from './scheduler'; check.skip('refund', () => {});",
      "const {checkoutTest: check} = require('./scheduler'); check.skip('refund', () => {});",
      "import {other as check} from './fixtures'; check.skip('refund', () => {});",
      "const {other: check} = require('./fixtures'); check.skip('refund', () => {});",
      "const {[key]: check} = require('./fixtures'); check.skip('refund', () => {});",
      "import {checkoutTest as check} from './fixtures'; function log(check) { check.skip('refund', () => {}); }",
      "import {checkoutTest as check} from './fixtures';\n// SKIP: EXAMPLE-123\ncheck.skip('refund', () => {});",
      "const {checkoutTest: check} = require('./fixtures');\n// SKIP: EXAMPLE-123\ncheck.skip('refund', () => {});",
    ]),
    ...withOptions(defaultFixture, [
      "import check from './fixtures';\n// SKIP: EXAMPLE-123\ncheck.skip('refund', () => {});",
      "const check = require('./fixtures');\n// SKIP: EXAMPLE-123\ncheck.skip('refund', () => {});",
      "import {checkoutTest as check} from './fixtures'; check.skip('refund', () => {});",
    ]),
  ],
  invalid: [
    ...withOptions(fixture, [
      {
        code: "import {checkoutTest as base} from './fixtures'; const check = base.extend({}); check.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "import {checkoutTest as check} from './fixtures'; check.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "const {checkoutTest: check} = require('./fixtures'); check.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "import * as fixtures from './fixtures'; fixtures.checkoutTest.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "import * as fixtures from './fixtures'; fixtures.checkoutTest.describe.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "import * as fixtures from './fixtures'; const check = fixtures.checkoutTest; check.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "import * as fixtures from './fixtures'; const check = fixtures.checkoutTest.extend({}); check.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "import * as fixtures from './fixtures'; const { describe } = fixtures.checkoutTest.extend({}); describe.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "import * as fixtures from './fixtures'; const ns = fixtures; ns.checkoutTest.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "import * as fixtures from './fixtures'; const { checkoutTest: check } = fixtures; check.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "import * as fixtures from './fixtures'; function run() { const ns = fixtures; ns.checkoutTest.skip('refund', () => {}); }",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "const fixtures = require('./fixtures'); fixtures.checkoutTest.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "const fixtures = require('./fixtures'); const { checkoutTest: check } = fixtures; check.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "function run() { const fixtures = require('./fixtures'); fixtures.checkoutTest.skip('refund', () => {}); }",
        errors: [{ messageId: 'missingMarker' as const }],
      },
    ]),
    ...withOptions(defaultFixture, [
      {
        code: "import check from './fixtures'; check.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
      {
        code: "const check = require('./fixtures'); check.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
    ]),
    ...withOptions(dualFixture, [
      {
        code: "const fixtures = require('./fixtures'); fixtures.skip('a', () => {}); fixtures.checkoutTest.skip('b', () => {});",
        errors: [{ messageId: 'missingMarker' as const }, { messageId: 'missingMarker' as const }],
      },
      {
        code: "const fixtures = require('./fixtures'); const { checkoutTest: check } = fixtures; check.skip('refund', () => {});",
        errors: [{ messageId: 'missingMarker' as const }],
      },
    ]),
  ],
});

runRule('commented-out fixture namespace calls', commentedOutRule, {
  valid: withOptions(fixture, [
    "import * as fixtures from './fixtures';\n// SKIP: EXAMPLE-123\n// fixtures.checkoutTest.skip('refund', () => {});",
  ]),
  invalid: withOptions(fixture, [
    {
      code: "import * as fixtures from './fixtures';\n// fixtures.checkoutTest.skip('refund', () => {});",
      errors: [{ messageId: 'missingMarker' as const }],
    },
  ]),
});
