import rule from '../../src/rules/require-ticket.ts';
import { runRule, withOptions } from '../helpers.ts';

const fixture = { fixtureImports: { './fixtures': ['checkoutTest'] } };
const defaultFixture = { fixtureImports: { './fixtures': ['default'] } };
runRule('source-qualified named fixture imports', rule, {
  valid: [
    "import {checkoutTest as check} from './fixtures'; check.skip('refund', () => {});",
    "const {checkoutTest: check} = require('./fixtures'); check.skip('refund', () => {});",
    ...withOptions(fixture, [
      "import check from './fixtures'; check.skip('refund', () => {});",
      "const check = require('./fixtures'); check.skip('refund', () => {});",
      "import * as fixtures from './fixtures'; fixtures.checkoutTest.skip('refund', () => {});",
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
  ],
});
