import rule from '../../src/rules/require-ticket.ts';
import type { TicketSpec } from '../../src/utils/tickets.ts';
import { runRule, settings } from '../helpers.ts';

const ANY = 'a ticket key like PROJ-123, an issue like #4821 or owner/repo#4821, or a URL';
const lifecycle = settings({
  customStates: { new: { when: '@new', marker: 'NEW' }, quarantined: { when: '@quarantined', marker: 'QUARANTINED' } },
});
const dynamic = settings({
  reportUnreadableTags: true,
  customStates: { new: { when: '@new', marker: 'NEW' }, quarantined: { when: '@quarantined', marker: 'QUARANTINED' } },
});
const flaky = settings({
  customStates: { new: { when: '@new', marker: 'NEW' }, quarantined: { when: '@flaky', marker: 'FLAKY' } },
});

const missing = (state: string, marker: string, subject = 'This test', example = 'PROJ-123') => ({
  messageId: 'missingMarker' as const,
  data: { subject, state, marker, example },
});

const invalidAnnotation = (ticket: string, state = 'skip', expected = ANY) => ({
  messageId: 'invalidAnnotation' as const,
  data: { ticket, state, expected },
});

runRule('require-ticket', rule, {
  valid: [
    // A test in an arrow function's expression body takes its marker above the call or the statement.
    "['AAPL', 'MSFT'].forEach((symbol) =>\n  // SKIP: TRADE-1\n  test.skip(symbol, async () => {}),\n);",
    "// SKIP: TRADE-1\n['AAPL', 'MSFT'].forEach((symbol) => test.skip(symbol, async () => {}));",
    // In a class static block or a switch case, the marker sits above the statement.
    "class OrderSuite {\n  static {\n    // SKIP: TRADE-1\n    test.skip('places an order', async () => {});\n  }\n}",
    "switch (process.env.BROKER) {\n  case 'sandbox':\n    // SKIP: TRADE-1\n    test.skip('places an order', async () => {});\n}",
    "test('shows live prices', async () => {});",
    "test.describe('order entry', () => { test('places an order', async () => {}); });",
    "// SKIP: TRADE-123\ntest.skip('places a limit order', async () => {});",
    // A body defined elsewhere.
    "// SKIP: TRADE-123\ntest.skip('buys shares', placeLimitOrder);",
    "test.skip(isMobile, 'Not on mobile');",
    // A title held in a constant, and a constant condition, which is not a title.
    "const title = 'buys shares';\n// SKIP: TRADE-123\ntest.skip(title, placeLimitOrder);",
    "const onMobile = process.env.PLATFORM === 'mobile';\ntest.skip(onMobile, reason);",
    // `describe` taken out of `test`.
    "const { beforeEach, describe } = test;\n// SKIP: TRADE-123\ndescribe.skip('order entry', () => {});",
    // Shapes the analyzer reads without acting on them: a rest element and a computed key when test
    // functions are taken out of `test`, a template as a computed details key, an unreadable details
    // object with no body after it, a `this` member that is no skip method, and a global runtime
    // function shadowed by a local name. They keep the single-process coverage run at 100%.
    "const { ...rest } = test;\nconst { [key]: helper } = test;\ntest('places an order', async () => {});",
    "test('places an order', { [`tag`]: '@smoke' }, async () => {});",
    {
      code: "import { options } from './options.js';\n// SKIP: TRADE-1\ntest.skip('places an order', options);",
      settings: settings({ framework: 'jest' }),
    },
    {
      code: "it('settles at T+1', function () {\n  const settle = this.timeout;\n  settle(1000);\n});",
      settings: settings({ framework: 'mocha' }),
    },
    {
      code: "it('places an order', () => {\n  const pending = onHold;\n  const hold = pending;\n  hold();\n});",
      settings: settings({ framework: 'jasmine' }),
    },
    "/* SKIP: TRADE-123 */\ntest.skip('places a market order', async () => {});",
    "//SKIP: TRADE-123\ntest.skip('places a market order', async () => {});",
    // Only code before a comment on the same line takes it out of the block, not another comment.
    "/* Waiting on the broker sandbox. */ // SKIP: TRADE-123\ntest.skip('places a market order', async () => {});",
    "/**\n * Waiting on the new order routing API.\n * SKIP: TRADE-123\n */\ntest.skip('cancels an open order', async () => {});",
    "// SKIP: TRADE-1\n// eslint-disable-next-line no-empty-function\ntest.skip('shows prices', async () => {});",
    "// SKIP: TRADE-1, TRADE-2\ntest.skip('places an order', async () => {});",
    "// SKIP: TRADE-1\n// SKIP: TRADE-2\ntest.skip('places an order', async () => {});",
    "// SKIP: TRADE-1,TRADE-2\ntest.skip('places an order', async () => {});",
    "// SKIP:   TRADE-1  ,  TRADE-2   \ntest.skip('places an order', async () => {});",
    "// SKIP: https://acme.atlassian.net/browse/TRADE-1?focusedCommentId=5#comment-5\ntest.skip('fills a partial order', async () => {});",
    // A full stop or colon after the last ticket is punctuation, not a note.
    "// SKIP: TRADE-1.\ntest.skip('cancels an order', async () => {});",
    "// SKIP: TRADE-1, TRADE-2.\ntest.skip('cancels an order', async () => {});",
    "// SKIP: TRADE-1:\ntest.skip('cancels an order', async () => {});",
    "// SKIP: TRADE-1...\ntest.skip('cancels an order', async () => {});",
    "// SKIP: TRADE-1 .\ntest.skip('cancels an order', async () => {});",
    "/*\r\n * Waiting on the broker sandbox.\r\n * SKIP: TRADE-1\r\n */\r\ntest.skip('places an order', async () => {});",
    // A lone CR, a line separator and a paragraph separator also end a line.
    "/*\r * Waiting on the broker sandbox.\r * SKIP: TRADE-1\r */\rtest.skip('places an order', async () => {});",
    "/*\u2028 * Waiting on the broker sandbox.\u2029 * SKIP: TRADE-1\u2028 */\ntest.skip('places an order', async () => {});",
    // Notes after the ticket are allowed with allowNotes.
    ...[
      "// SKIP: TRADE-123 flaky on CI\ntest.skip('streams price updates', async () => {});",
      "// SKIP: TRADE-1, TRADE-2 both needed\ntest.skip('streams price updates', async () => {});",
      "// SKIP: TRADE-1: flaky\ntest.skip('streams price updates', async () => {});",
    ].map((code) => ({ code, settings: settings({ allowNotes: true }) })),
    // A skip declared through `call`, `apply` or `bind` is read like the plain call.
    "// SKIP: TRADE-1\ntest.skip.call(null, 'places an order', async () => {});",
    "// SKIP: TRADE-1\ntest.skip.apply(null, ['places an order', async () => {}]);",
    "// SKIP: TRADE-1\ntest.skip.bind(null)('places an order', async () => {});",
    "// SKIP: TRADE-1\ntest.skip.bind(null, 'places an order', async () => {})();",
    "test.call(null, 'places an order', async () => {});",
    'test.skip.apply(null, [title, fn]);',
    // An `apply` whose list isn't an array written here can't be read, so it declares nothing to check.
    'test.skip.apply(null, args);',
    'test.skip.apply(null);',
    // A note on a marker that doesn't belong here is no-orphaned-marker's job.
    "// SKIP: TRADE-1 left over\ntest('shows prices', async () => {});",
    "// FIXME: TRADE-1\ntest.fixme('places an order', async ({ isMobile }) => {\n  // FIXME: TRADE-2 left over\n  test.skip(isMobile);\n});",
    "// SKIP: https://jira.example.com/browse/TRADE-1\ntest.skip('rebalances the portfolio', async () => {});",
    "// SKIP: #4821\ntest.skip('rebalances the portfolio', async () => {});",
    // Small issue numbers are real issues, not placeholders.
    "// SKIP: #123\ntest.skip('rebalances the portfolio', async () => {});",
    "// SKIP: #12345\ntest.skip('rebalances the portfolio', async () => {});",
    "// SKIP: acme/trading-engine#4821\ntest.skip('rebalances the portfolio', async () => {});",
    "// FIXME: TRADE-9\ntest.fixme('shows the order book', async () => {});",
    "// FIXME: TRADE-9\ntest.fixme('shows the order book', { tag: '@smoke' }, async () => {});",
    "/* SKIP: TRADE-1 */ test.skip('places an order', async () => {});",
    // A marker on a skipped describe covers its tests, even ones skipped again.
    "// SKIP: TRADE-1\ntest.describe.skip('order entry', () => {\n  test('places an order', async () => {});\n  test.skip('cancels an order', async () => {});\n});",
    "// FIXME: TRADE-1\ntest.describe.fixme(() => { test('places an order', async () => {}); });",
    "// SKIP: TRADE-1\ntest.describe.skip('order entry', () => {\n  ['AAPL', 'MSFT'].forEach((symbol) => {\n    test.skip(symbol, async () => {});\n  });\n});",
    // Conditional skips are platform limits and need no ticket by default.
    "test('shows the order book', async ({ browserName }) => { test.skip(browserName === 'webkit', 'No order book on WebKit'); });",
    "test.describe('market data', () => { test.skip(({ browserName }) => browserName === 'webkit', 'n/a'); });",
    "test.describe('market data', () => { test.skip(({ browserName }) => browserName === 'webkit'); });",
    "test('places an order', async () => { test.skip(false, 'Order routing is back'); });",
    // In Playwright 1.65+, an empty string reason applies nothing, while a non-empty string always skips.
    "test('places an order', async () => { test.skip(''); });",
    "test('places an order', async () => {\n  // SKIP: TRADE-1\n  test.skip('Broker sandbox is down');\n});",
    "test('exports the trade history', async ({ page }, testInfo) => { testInfo.skip(process.env.CI === undefined); });",
    // A runtime skip under an `if`, `switch`, ternary or `&&` is conditional too.
    "test('buys shares with margin', async ({ features }) => { if (!features.marginTrading) test.skip(); });",
    "test('shows live prices', async ({ page }, testInfo) => { if (process.env.CI) { testInfo.fixme(); } });",
    "test('shows live prices', async () => { if (process.env.CI) {} else test.skip(); });",
    "test('shows live prices', async () => { process.env.CI ? test.skip() : undefined; });",
    "test('shows live prices', async () => { process.env.CI && test.skip(); });",
    "test('shows the order book', async () => { switch (process.env.BROWSER) { case 'webkit': test.skip(); } });",
    // So is a skip in a `catch` block, or after an early `return` or `throw`.
    'export async function needsBrokerSandbox() {\n  try { await pingBroker(); } catch (error) { test.skip(true, `Broker sandbox is down: ${error}`); }\n}',
    "test('places an order', async () => { try { await connectBroker(); } catch { test.skip(); } finally { disconnectBroker(); } });",
    "test('places an order', async ({ page }, testInfo) => { try { await connectBroker(); } catch { if (retry) {} testInfo.fixme(); } });",
    "test('places a market order', async () => { if (marketOpen) return; test.skip(); });",
    // So is a skip after other code in a `try` with a `catch`: an error before it jumps past it.
    "test('copies a file', async () => {\n  try {\n    await stat(target);\n    test.skip();\n  } catch {}\n});",
    "test('copies a file', async ({ page }, testInfo) => {\n  try {\n    const exists = await stat(target);\n    testInfo.skip(true, 'target exists');\n  } catch (error) {\n    assertNotFound(error);\n  } finally {\n    cleanUp();\n  }\n});",
    // A test or describe whose function a condition picks is skipped only sometimes.
    "(isMobile ? test.skip : test)('places an order', async () => {});",
    "(isMobile ? test.describe : test.describe.skip)('order entry', () => {\n  test('places an order', async () => {});\n});",
    {
      code: "// SKIP: TRADE-1\n(isMobile ? test.skip : test)('places an order', async () => {});",
      settings: settings({ requireTicketForConditional: true }),
    },
    "test('places a market order', async () => { if (!marketOpen) { log('market closed'); return; }\n  await step();\n  test.skip(); });",
    "test('cancels an order', async () => { if (supported) {} else throw new Error('x'); { test.skip(); } });",
    "test('cancels an order', async () => { if (!tradingEnabled) { throw new Error('off'); } for (;;) { test.skip(); break; } });",
    // Runtime skips: marker above the call or above the enclosing test.
    "test('fills a partial order', async () => {\n  // SKIP: TRADE-1\n  test.skip();\n});",
    "// SKIP: TRADE-1\ntest('fills a partial order', async () => {\n  test.skip();\n});",
    "// SKIP: TRADE-1\ntest.describe('order entry', () => {\n  test('fills a partial order', async () => {\n    test.skip();\n  });\n});",
    "// SKIP: TRADE-1\ntest('fills a partial order', async ({ page }, testInfo) => {\n  testInfo.skip();\n});",
    "test('calculates profit and loss', async () => {\n  // FIXME: TRADE-1\n  await test.info().fixme();\n});",
    "test('calculates profit and loss', async () => {\n  // FIXME: TRADE-1\n  const run = () => test.fixme();\n});",
    // The test info parameter only counts inside its own test.
    "test('exports the trade history', async ({ page }, info) => {});\nsteps.forEach((info) => info.skip());",
    // Only Playwright's test.info() returns the test info.
    "test('shows prices', async () => { broker.info().skip(); });",
    // Tags need tickets only when configured in customStates.
    "test('places an order @new', async () => {});",
    "test('places an order', { tag: '@quarantined' }, async () => {});",
    { code: "// NEW: TRADE-1\ntest('places an order @new', async () => {});", settings: lifecycle },
    {
      code: "// NEW: TRADE-1\ntest('places an order', { tag: ['@new', '@smoke'] }, async () => {});",
      settings: lifecycle,
    },
    { code: "// NEW: TRADE-1\ntest('places an order', { 'tag': `@new` }, async () => {});", settings: lifecycle },
    { code: "// NEW: TRADE-1\ntest(`buys ${'AAPL'} @new`, async () => {});", settings: lifecycle },
    { code: "test('emails the fill report to desk@new.com', async () => {});", settings: lifecycle },
    { code: "test('places an order @newer', async () => {});", settings: lifecycle },
    // A renamed tag takes the place of the default one.
    { code: "// FLAKY: TRADE-1\ntest('places an order @flaky', async () => {});", settings: flaky },
    { code: "test('places an order @quarantined', async () => {});", settings: flaky },
    { code: "test('places an order', { tag: [someTag, ...more] }, async () => {});", settings: lifecycle },
    // A local alias counts only when it keeps a context method; anything else is not a skip.
    "test('places an order', async ({ page }, testInfo) => {\n  const s = other.skip;\n  s();\n});",
    "test('places an order', async ({ page }, testInfo) => {\n  const { nope } = testInfo;\n  nope();\n});",
    "test('places an order', async ({ page }, testInfo) => {\n  const { skip } = getInfo();\n  skip();\n});",
    "test('places an order', async () => {\n  const x = 1;\n  x();\n});",
    "import { skip } from './helpers';\ntest('places an order', async () => {\n  skip();\n});",
    "test('places an order', async ({ page }, testInfo) => {\n  const s = testInfo.unknown;\n  s();\n});",
    "test('places an order', async () => {\n  const s = unknownName;\n  s();\n});",
    "test('places an order', async ({ page }, testInfo) => {\n  const s = obj.nested.skip;\n  s();\n});",
    "test('places an order', async ({ page }, testInfo) => {\n  const { info: { skip } } = testInfo;\n  skip();\n});",
    "test('places an order', async ({ page }, testInfo) => {\n  const { [key]: skip } = testInfo;\n  skip();\n});",
    "let s;\ntest('places an order', async () => {\n  s();\n});",
    "const [first] = [1];\ntest('places an order', async () => {\n  first();\n});",
    "const TAGS = ['@new'];\ntest('places an order', { tag: TAGS.unknown }, async () => {});",
    "const TAGS = [...others];\ntest('places an order', { tag: TAGS[0] }, async () => {});",
    "const TAGS = [, '@new'];\ntest('places an order', { tag: TAGS[0] }, async () => {});",
    "test('places an order', { tag: `\u0024{symbol}` }, async () => {});",
    "test('places an order', { tag: `\u0024{count + 1}` }, async () => {});",
    "test('places an order', async ({ page }, testInfo) => {\n  const s = testInfo[0];\n  s();\n});",
    { code: "test('places an order', { [key]: '@new', ...rest }, async () => {});", settings: lifecycle },
    // Playwright tags start with `@`, so a bare name isn't one.
    { code: "test('places an order', { tag: ['new', 'quarantined'] }, async () => {});", settings: lifecycle },
    // Tags kept in constants declared in this file count like tags written in the call.
    {
      code: "const tag = '@new';\n// NEW: TRADE-1\ntest('places an order', { tag }, async () => {});",
      settings: lifecycle,
    },
    {
      code: "const TAGS = { SMOKE: '@smoke', 'NEW': '@new' };\n// NEW: TRADE-1\ntest('places an order', { tag: [TAGS.SMOKE, TAGS['NEW']] }, async () => {});",
      settings: lifecycle,
    },
    {
      code: "const TAGS = { lifecycle: { NEW: '@new' } };\nconst LIFECYCLE = [, TAGS.lifecycle.NEW];\ntest.describe('order entry', () => {\n  // NEW: TRADE-1\n  test('places an order', { tag: [...LIFECYCLE, '@smoke'] }, async () => {});\n});",
      settings: lifecycle,
    },
    {
      code: "const NEW = '@new';\nconst details = { tag: NEW };\n// NEW: TRADE-1\ntest('places an order', details, async () => {});",
      settings: lifecycle,
    },
    {
      code: "const base = { tag: '@new' };\n// NEW: TRADE-1\ntest('places an order', { ...base }, async () => {});",
      settings: lifecycle,
    },
    {
      code: "// NEW: TRADE-1\ntest('places an order', { ['tag']: '@new' }, async () => {});",
      settings: lifecycle,
    },
    {
      code: "// NEW: TRADE-1\ntest('places an order', { [`tag`]: '@new' }, async () => {});",
      settings: lifecycle,
    },
    // An array element by index, and a template that holds a constant, read like the constant.
    {
      code: "const TAGS = ['@smoke', '@new'];\n// NEW: TRADE-1\ntest('places an order', { tag: TAGS[1] }, async () => {});",
      settings: lifecycle,
    },
    {
      code: "const TAG = '@new';\n// NEW: TRADE-1\ntest('places an order', { tag: `${TAG}` }, async () => {});",
      settings: lifecycle,
    },
    {
      code: "const TITLE = 'places an order @new';\n// NEW: TRADE-1\ntest(TITLE, async () => {});",
      settings: dynamic,
    },
    // A body kept in a constant is not a details object.
    {
      code: "const placeOrder = async () => {};\n// SKIP: TRADE-1\ntest.skip('places an order', placeOrder);",
      settings: dynamic,
    },
    // Tags that can't be read are reported only with reportUnreadableTags, and only while a tag state is on.
    { code: "test('places an order', { tag: TAGS.NEW }, async () => {});", settings: lifecycle },
    {
      code: "test('places an order', { tag: TAGS.NEW }, async () => {});",
      settings: settings({ reportUnreadableTags: true }),
    },
    // Only the tag detail holds tags, and details from another file can't be read.
    {
      code: "test('places an order', { description: 'Covers the @new order form' }, async () => {});",
      settings: lifecycle,
    },
    { code: "test('places an order', orderDetails, async () => {});", settings: lifecycle },
    {
      code: "// NEW: TRADE-1\ntest('places an order', { annotation: { type: 'x' }, tag: '@new' }, async () => {});",
      settings: lifecycle,
    },
    "const quotes = [, 1];\ntest('shows prices', async () => { const [, ask] = quotes; });",
    { code: 'test(title, async () => {});', settings: lifecycle },
    {
      code: "// QUARANTINED: TRADE-1\ntest.describe('market data @quarantined', () => {\n  test('streams price updates @quarantined', async () => {});\n  test('shows live prices', async () => {});\n});",
      settings: lifecycle,
    },
    // Other test runners: `test` from these modules is not Playwright's.
    "import { test } from 'vitest';\ntest.skip('calculates profit', () => {});",
    "import { test, it } from '@jest/globals';\ntest.skip('calculates profit', () => {});\nit.skip('calculates loss', () => {});",
    "import test from 'node:test';\ntest.skip('calculates profit', () => {});",
    "const { test } = require('bun:test');\ntest.skip('calculates profit', () => {});",
    "import { test } from 'uvu';\ntest.skip('calculates profit', () => {});",
    // The same runners bound to a variable, as CommonJS and AVA code usually does.
    "const test = require('node:test');\ntest.skip('calculates profit', () => {});",
    "const test = require('ava').serial;\ntest.skip('calculates profit', (t) => {});",
    "import ava from 'ava';\nconst test = ava;\ntest.skip('calculates profit', (t) => {});",
    "const tap = require('tap');\nconst test = tap.test;\ntest.skip('calculates profit', () => {});",
    "const { test: base } = require('mocha');\nconst test = base;\ntest.skip('calculates profit', () => {});",
    "const { 'test': test } = require('node:test');\ntest.skip('calculates profit', () => {});",
    // Only a key that spells out `test` takes Playwright's test.
    {
      code: "const { [test]: byName, 0: first } = require('@playwright/test');\nbyName.skip('places an order', async () => {});\nfirst.skip('cancels an order', async () => {});",
      settings: settings({ testFunctions: [] }),
    },
    // Only `test` itself is taken from a Playwright require.
    "const { expect: e } = require('@playwright/test');\ne.skip('places an order', async () => {});",
    // Only `test` itself is taken from the whole Playwright module.
    {
      code: "import * as pw from '@playwright/test';\nconst config = pw.defineConfig({}), check = pw.expect, deep = market.data.test, other = broker.test;\npw.skip('places an order', async () => {});\npw.expect.skip('cancels an order', async () => {});\ncheck.skip('amends an order', async () => {});\ndeep.skip('fills an order', async () => {});\nother.skip('closes a position', async () => {});",
      settings: settings({ testFunctions: [] }),
    },
    {
      code: "const helpers = require('./helpers'), broker = connectBroker();\nhelpers.test.skip('places an order', async () => {});\nbroker.test.skip('cancels an order', async () => {});",
      settings: settings({ testFunctions: [] }),
    },
    "const config = require('./playwright.config');\ntest('places an order', async () => {});",
    // A local variable that happens to be called `test` is not Playwright's.
    "function validateOrder() {\n  const test = { skip(name, fn) { fn(); } };\n  test.skip('checks the order size', () => {});\n}",
    "{\n  let test = orderHelpers;\n  test.skip('checks the order size', () => {});\n}",
    "function validateOrder() {\n  function test(name, fn) { fn(); }\n  test.skip('checks the order size', () => {});\n}",
    {
      code: "function validateOrder() {\n  const test = orderHelpers;\n  test.skip('checks the order size', () => {});\n}",
      languageOptions: { sourceType: 'commonjs' },
    },
    "function validateOrder(test) {\n  var test = orderHelpers;\n  test.skip('checks the order size', () => {});\n}",
    // A private method called #skip is not Playwright's skip.
    "class OrderForm {\n  #skip() {}\n  submit(test) {\n    test.#skip('places an order', async () => {});\n  }\n}",
    // mergeTests() of something that isn't a test, and calls that aren't mergeTests().
    "import { test as base } from '@playwright/test';\nconst t = combine(base), u = factory()(), { a } = config, { b } = load('x');\nt.skip('places an order', async () => {});\nu.skip('cancels an order', async () => {});",
    "import * as playwright from '@playwright/test';\nimport { mergeExpects } from '@playwright/test';\nconst check = mergeExpects(priceExpect, orderExpect);\ncheck.skip('places an order', async () => {});",
    // Only extend() of a test makes a new test function.
    "const broker = fixtures.base.extend({});\nbroker.skip('places an order', async () => {});",
    "const mobile = test.use({ isMobile: true });\nmobile.skip('shows the order book', async () => {});",
    // Tickets are never read from titles, even when they look like one.
    "test('TRADE-52: closes all positions at market close', async () => {});",
    // fail and slow are off by default.
    "test.fail('rejects an order over the position limit', async () => {});",
    "test('backtests a moving-average strategy', async () => { test.slow(); });",
    // Playwright has no `test.slow(title, body)`: a string first is the condition of a runtime call.
    {
      code: "test.slow('backtests a moving-average strategy', async () => {});",
      settings: settings({ states: { slow: true } }),
    },
    // Only Playwright's test function counts.
    "broker.skip('places an order', async () => {});",
    "describe.skip('order entry', () => {});",
    "it.skip('places an order', async () => {});",
    "test[method]('places an order', async () => {});",
    // Nor is the test info of a call through a computed name.
    "test[method]('places an order', async ({ page }, testInfo) => { testInfo.skip(); });\ntest[0]('cancels an order', async ({ page }, testInfo) => { testInfo.skip(); });",
    "account.test.skip('places an order', async () => {});",
    "test.describe.configure({ mode: 'serial' });",
    "test.step('submits the order', async () => { other.skip(); });",
    "test.skip.each('places an order', async () => {});",
    'test.skip.each();',
    'fn()();',
    'fn()().skip();',
    { code: "test('places an order', async ({ page }, testInfo) => { testInfo[action](); });", settings: lifecycle },
    "test.info().annotations.push({ type: 'x' });",
    'orderHelper().skip();',
    "test('places an order', async (fixtures, info) => { other.skip(); });",
    {
      code: "// SKIP: TRADE-1\n\ntest.skip('places an order', async () => {});",
      settings: settings({ allowBlankLine: true }),
    },
    {
      code: "import { test as it } from '@playwright/test';\n// SKIP: TRADE-1\nit.skip('places an order', async () => {});",
      settings: settings({ testFunctions: [] }),
    },
    {
      code: "// SKIP: #4821\ntest.skip('shows the order book', async () => {});",
      settings: settings({ ticket: { preset: 'github' } }),
    },
    {
      code: "// FIXME: #4821\ntest.fixme('shows the order book', async () => {});\n// SKIP: TRADE-1\ntest.skip('shows prices', async () => {});",
      settings: settings({ states: { fixme: { ticket: { preset: 'github' } } } }),
    },
    {
      code: "// QUARANTINE: TRADE-1\ntest.skip('streams price updates', async () => {});",
      settings: settings({ states: { skip: { marker: 'QUARANTINE' } } }),
    },
    { code: "test.skip('places an order', async () => {});", settings: settings({ states: { skip: false } }) },
    {
      code: "// NEEDS-DATA: TRADE-1\ntest('backtests a moving-average strategy @needs-data', async () => {});",
      settings: settings({ customStates: { 'needs-data': { when: '@needs-data', marker: 'NEEDS-DATA' } } }),
    },
    {
      code: "// SKIP: 4821\ntest.skip('exports the trade history', async () => {});",
      settings: settings({ ticket: { preset: 'numeric' }, placeholders: [] }),
    },
    {
      code: "test('places an order', async () => { test.skip(); });",
      settings: settings({ states: { skip: false } }),
    },
    { code: 'test(title, async () => {});', settings: settings({ reportUnreadableTags: true }) },
    // A describe without a title and a runtime call have no title to check.
    ...[
      "test.describe(() => { test('places an order', async () => {}); });",
      "test('shows prices', async ({ browserName }) => { test.skip(browserName === 'webkit'); });",
    ].map((code) => ({
      code,
      settings: settings({
        reportUnreadableTags: true,
        customStates: {
          new: { when: '@new', marker: 'NEW' },
          quarantined: { when: '@quarantined', marker: 'QUARANTINED' },
        },
      }),
    })),
    // Steps: `test.step.skip` and `step.skip()` in a step's body.
    "test('places an order', async () => {\n  // SKIP: TRADE-1\n  await test.step.skip('confirms the fill', async () => {});\n});",
    "// SKIP: TRADE-1\ntest.skip('places an order', async () => {\n  await test.step.skip('confirms the fill', async () => {});\n});",
    "test('places an order', async () => {\n  // SKIP: TRADE-1\n  await test.step.skip('confirms the fill', confirmFill, { box: true });\n});",
    "test('places an order', async () => {\n  await test.step('fills the order', async () => {});\n});",
    "test('places an order', async () => {\n  await test.step('fills the order', async (step) => {\n    // SKIP: TRADE-1\n    step.skip();\n  });\n});",
    "test('places an order', async () => {\n  // SKIP: TRADE-1\n  await test.step('fills the order', async (step) => {\n    step.skip();\n  });\n});",
    "// SKIP: TRADE-1\ntest('places an order', async () => {\n  await test.step('fills the order', async (step) => {\n    step.skip();\n  });\n});",
    "test('places an order', async ({ isMobile }) => {\n  await test.step('fills the order', async (step) => {\n    step.skip(isMobile, 'No order ticket on mobile');\n  });\n});",
    // A step's info can only skip, and its parameter hides a `testInfo` of the same name.
    "test('places an order', async () => {\n  await test.step('fills the order', async (step) => {\n    step.fixme();\n  });\n});",
    "test('places an order', async ({ page }, info) => {\n  await test.step('fills the order', async (info) => {\n    info.fixme();\n  });\n});",
    "test('places an order', async () => {\n  await test.step('fills the order', async ({ attach }) => {});\n});",
    // `test.skip()` and `testInfo.skip()` inside a step skip the whole test, so the test's marker covers them.
    "// SKIP: TRADE-1\ntest('places an order', async () => {\n  await test.step('fills the order', async () => {\n    test.skip();\n  });\n});",
    "// FIXME: TRADE-1\ntest('places an order', async ({ page }, testInfo) => {\n  await test.step('fills the order', async (step) => {\n    testInfo.fixme();\n  });\n});",
    // A step needs a title and a body.
    "test('places an order', async () => {\n  await test.step.skip('confirms the fill');\n});",
    // Ticket forms of the presets for other trackers, as they appear above skipped tests.
    ...(
      [
        [{ preset: 'asana' }, 'https://app.asana.com/0/1202805690238892/1203106234191599/f'],
        [{ preset: 'trello' }, 'https://trello.com/c/p5Fv7jne/106-bug-fix-gif-encoding-strips-transparency'],
        [{ preset: 'clickup' }, 'CU-86bbkcz29'],
        [{ preset: 'youtrack' }, 'https://youtrack.jetbrains.com/issue/KTOR-9561'],
        [{ preset: 'shortcut' }, '[sc-27971]'],
        [{ preset: 'azure-devops' }, '#4821'],
        [{ preset: 'url', hosts: ['www.wrike.com'] }, 'https://www.wrike.com/open.htm?id=4821'],
        [
          { preset: 'openproject', host: 'community.openproject.org' },
          'https://community.openproject.org/projects/AGILE/work_packages/AGILE-1',
        ],
        [{ preset: 'bugzilla', host: 'bugzilla.acme.io' }, 'https://bugzilla.acme.io/show_bug.cgi?id=4821'],
        [{ preset: 'phabricator', host: 'phabricator.wikimedia.org' }, 'https://phabricator.wikimedia.org/T4821'],
        [{ preset: 'rally' }, 'US4821'],
        [{ preset: 'servicenow', prefixes: ['STRY'] }, 'STRY0010001'],
        [{ preset: 'plane' }, 'WEB-142'],
      ] satisfies [TicketSpec, string][]
    ).map(([ticket, marker]) => ({
      code: `// SKIP: ${marker}\ntest.skip('places an order', async () => {});`,
      settings: settings({ ticket }),
    })),
    // The ticket can come from an annotation instead of a comment.
    "test.skip('places a limit order', { annotation: { type: 'issue', description: 'TRADE-123' } }, async () => {});",
    "test.skip('places a limit order', { annotation: [{ type: 'docs', description: 'docs' }, { type: 'issue', description: 'TRADE-123' }] }, async () => {});",
    "test('shows prices', { annotation: { type: 'issue', description: 'not a ticket' } }, async () => {});",
    "test.describe.skip('order entry', { annotation: { type: 'issue', description: 'TRADE-123' } }, () => {\n  test('places an order', async () => {});\n  test.skip('cancels an order', async () => {});\n});",
    "// SKIP: TRADE-1\ntest.skip('places a limit order', { annotation: { type: 'issue', description: 'TRADE-2' } }, async () => {});",
    "const ticket = 'TRADE-1';\ntest.skip('places a limit order', { annotation: { type: 'issue', description: ticket } }, async () => {});",
    "const kind = 'issue';\ntest.skip('places a limit order', { annotation: { type: kind, description: 'TRADE-1' } }, async () => {});",
    "const note = { type: 'issue', description: 'TRADE-1' };\ntest.skip('places a limit order', { annotation: note }, async () => {});",
    "const notes = [{ type: 'issue', description: 'TRADE-1' }];\ntest.skip('places a limit order', { annotation: notes }, async () => {});",
    "test.skip('places a limit order', { annotation: { type: 'issue', description: `TRADE-1` } }, async () => {});",
    "test.skip('places a limit order', { annotation: [...notes, importedNote, 'plain', , { type: 'issue', description: 'TRADE-1' }] }, async () => {});",
    "test('places an order', { annotation: { type: 'issue', description: 'TRADE-1' } }, async () => { test.skip(); });",
    {
      code: "test.skip('places a limit order', { annotation: { type: 'defect', description: 'TRADE-123' } }, async () => {});",
      settings: settings({ annotations: { type: 'defect' } }),
    },
    // An ESLint directive's description, after ` -- `, can hold the marker: above the test, on its line, or
    // opening an `eslint-disable` region that the test is in.
    "// eslint-disable-next-line no-console -- SKIP: TRADE-1\ntest.skip('places an order', async () => {});",
    "/* eslint-disable-next-line no-console -- SKIP: TRADE-1 */\ntest.skip('places an order', async () => {});",
    "// SKIP: TRADE-1\n// eslint-disable-next-line no-console\ntest.skip('places an order', async () => {});",
    "test.skip('places an order', async () => {}); // eslint-disable-line no-console -- SKIP: TRADE-1",
    "/* eslint-disable no-console -- SKIP: TRADE-1 */\ntest.skip('places an order', async () => {});\n\ntest.describe('limits', () => {\n  test.skip('rejects an order', async () => {});\n});\n/* eslint-enable no-console */",
    // Enabling another rule doesn't end the region.
    "/* eslint-disable no-console -- SKIP: TRADE-1 */\n/* eslint-enable no-alert */\n\ntest.skip('places an order', async () => {});",
    "/* eslint-disable\n  no-console,\n  no-alert\n  -- SKIP: TRADE-1 */\ntest.skip('places an order', async () => {});",
  ],
  invalid: [
    { code: "test.skip('places an order', async () => {});", errors: [missing('skip', 'SKIP')] },
    // Through `call`, `apply` and `bind`, with the arguments in each position.
    { code: "test.skip.call(null, 'places an order', async () => {});", errors: [missing('skip', 'SKIP')] },
    { code: "test.skip.apply(null, ['places an order', async () => {}]);", errors: [missing('skip', 'SKIP')] },
    { code: "test.skip.bind(null)('places an order', async () => {});", errors: [missing('skip', 'SKIP')] },
    { code: "test.skip.bind(null, 'places an order', async () => {})();", errors: [missing('skip', 'SKIP')] },
    { code: "test.fixme.call(null, 'places an order', async () => {});", errors: [missing('fixme', 'FIXME')] },
    // An annotation of the configured type is checked like the tickets in a marker.
    {
      code: "test.skip('places a limit order', { annotation: { type: 'issue', description: 'not-a-ticket' } }, async () => {});",
      errors: [missing('skip', 'SKIP'), invalidAnnotation('not-a-ticket')],
    },
    {
      code: "// SKIP: TRADE-1\ntest.skip('places a limit order', { annotation: { type: 'issue', description: 'nope' } }, async () => {});",
      errors: [invalidAnnotation('nope')],
    },
    {
      code: "test.skip('places a limit order', { annotation: { type: 'docs', description: 'docs' } }, async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    // Values that can't be an annotation are left alone.
    {
      code: "test.skip('places a limit order', { annotation: 'docs' }, async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "const note = 'docs';\ntest.skip('places a limit order', { annotation: note }, async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    // An annotation without a type names no state, so it holds no ticket.
    {
      code: "test.skip('places a limit order', { annotation: { description: 'TRADE-1' } }, async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "test.skip('places a limit order', { annotation: { type: 'issue', description: `TRADE-${id}` } }, async () => {});",
      settings: settings({ reportUnreadableTags: true }),
      errors: [missing('skip', 'SKIP'), { messageId: 'unreadAnnotation' }],
    },
    {
      code: "test.skip('places a limit order', { annotation: { type: 'issue', description: 42 } }, async () => {});",
      settings: settings({ reportUnreadableTags: true }),
      errors: [missing('skip', 'SKIP'), { messageId: 'unreadAnnotation' }],
    },
    {
      code: "test.skip('places a limit order', { annotation: { type: 'issue' } }, async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "test.skip('places a limit order', { annotation: { type: 'issue', description: ticket() } }, async () => {});",
      settings: settings({ reportUnreadableTags: true }),
      errors: [missing('skip', 'SKIP'), { messageId: 'unreadAnnotation' }],
    },
    {
      code: "test.skip('places a limit order', { annotation: { type: 'issue', description: ticket() } }, async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "test.skip('places a limit order', { annotation: issueAnnotation }, async () => {});",
      settings: settings({ reportUnreadableTags: true }),
      errors: [missing('skip', 'SKIP'), { messageId: 'unreadAnnotation' }],
    },
    // A type that can't be read may be the configured one, so the whole annotation is unread.
    {
      code: "test.skip('places a limit order', { annotation: { type: type(), description: 'TRADE-1' } }, async () => {});",
      settings: settings({ reportUnreadableTags: true }),
      errors: [missing('skip', 'SKIP'), { messageId: 'unreadAnnotation' }],
    },
    // A describe's unread annotation may hold the ticket of a test inside it.
    {
      code: "test.describe('order entry', { annotation: { type: 'issue', description: ticket() } }, () => {\n  test.skip('places an order', async () => {});\n});",
      settings: settings({ reportUnreadableTags: true }),
      errors: [{ messageId: 'unreadAnnotation' }, missing('skip', 'SKIP')],
    },
    {
      code: "test.skip('places a limit order', { annotation: { type: 'issue', description: 'TRADE-1' } }, async () => {});",
      settings: settings({ annotations: false }),
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "test.describe('order entry', { annotation: { type: 'issue', description: 'zzz' } }, () => {\n  test.skip('places an order', async () => {});\n});",
      errors: [invalidAnnotation('zzz'), missing('skip', 'SKIP')],
    },
    // A variable called `test` that isn't bound to another test runner is still Playwright's.
    {
      code: "const test = require('@playwright/test').test;\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "const test = brokerFixtures;\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "const test = makeTest();\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "const test = loadPlugin('mocha');\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    // In a script, top-level variables are globals.
    {
      code: "const { test } = require('@playwright/test');\ntest.skip('places an order', async () => {});",
      languageOptions: { sourceType: 'script' },
      errors: [missing('skip', 'SKIP')],
    },
    // In CommonJS, top-level variables belong to the function that wraps the module.
    {
      code: "const { test } = require('@playwright/test');\ntest.skip('places an order', async () => {});",
      languageOptions: { sourceType: 'commonjs' },
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "import { test as t } from 'playwright/test';\nt.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
      settings: settings({ testFunctions: [] }),
    },
    // A body defined elsewhere, or wrapped in a helper.
    { code: "test.skip('buys shares', placeLimitOrder);", errors: [missing('skip', 'SKIP')] },
    {
      code: "const Titles = { BUY: 'buys shares' };\ntest.skip(Titles.BUY, placeLimitOrder);",
      errors: [{ ...missing('skip', 'SKIP'), line: 2 }],
    },
    // `describe` taken out of `test`, as in `const { describe } = test`.
    {
      code: "import { test } from '@playwright/test';\nconst { beforeEach, describe: group } = test;\ngroup('order entry', () => {\n  group.skip('a11y', () => {});\n});",
      errors: [{ ...missing('skip', 'SKIP', 'This describe block'), line: 4 }],
    },
    {
      code: "test.skip(`buys ${symbol}`, { tag: '@slow' }, buyShares(symbol));",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "test.describe.fixme('order entry', defineOrderEntryTests);",
      errors: [missing('fixme', 'FIXME', 'This describe block')],
    },
    {
      code: "test('buys shares @new', withAccount(async () => {}));",
      errors: [missing('new', 'NEW')],
      settings: lifecycle,
    },
    // Only the head of the declaration is reported, not the whole body.
    {
      code: "test.skip('buys shares with margin', async ({ page }) => {\n  await page.goto('/orders');\n  await page.click('#buy');\n});",
      errors: [{ ...missing('skip', 'SKIP'), line: 1, column: 1, endLine: 1, endColumn: 36 }],
    },
    {
      code: "test.describe.fixme(() => {\n  test('places an order', async () => {});\n});",
      errors: [{ ...missing('fixme', 'FIXME', 'This describe block'), line: 1, column: 1, endLine: 1, endColumn: 20 }],
    },
    {
      code: "test('places an order', async () => {\n  test.skip(true, 'broker sandbox is down');\n});",
      errors: [{ ...missing('skip', 'SKIP', 'This skip call'), line: 2, column: 3, endLine: 2, endColumn: 44 }],
    },
    { code: "test.fixme('cancels an order', async () => {});", errors: [missing('fixme', 'FIXME')] },
    {
      code: "test.describe.skip('order entry', () => { test('places an order', async () => {}); });",
      errors: [missing('skip', 'SKIP', 'This describe block')],
    },
    {
      code: "test.describe.serial.fixme('order entry', () => {});",
      errors: [missing('fixme', 'FIXME', 'This describe block')],
    },
    // A marker above a plain describe does not cover a test skipped inside it.
    {
      code: "// SKIP: TRADE-1\ntest.describe('order entry', () => {\n  test.skip('places an order', async () => {});\n});",
      errors: [missing('skip', 'SKIP')],
    },
    // A ticket key in the title is not a marker.
    {
      code: "test.skip('TRADE-52: cancels all open orders at market close', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    { code: "// SKIP:\ntest.skip('places an order', async () => {});", errors: [{ messageId: 'missingTicket' }] },
    { code: "/* SKIP: */\ntest.skip('places an order', async () => {});", errors: [{ messageId: 'missingTicket' }] },
    ...['// SKIP: .', '// SKIP: ...', '/* SKIP: ; */'].map((marker) => ({
      code: `${marker}\ntest.skip('places an order', async () => {});`,
      errors: [{ messageId: 'missingTicket' as const }],
    })),
    {
      code: "// FIXME:\ntest.fixme('cancels an order', async () => {});",
      errors: [{ message: '`FIXME:` needs a ticket right after the colon, e.g. `// FIXME: PROJ-123`.' }],
    },
    {
      code: "// SKIP: , TRADE-1\ntest.skip('places an order', async () => {});",
      errors: [{ messageId: 'missingTicket' }],
    },
    {
      code: "// SKIP: flaky on CI\ntest.skip('streams price updates', async () => {});",
      errors: [{ messageId: 'invalidTicket', data: { ticket: 'flaky', state: 'skip', expected: ANY } }],
    },
    {
      code: "// SKIP: TRADE-1, nope\ntest.skip('streams price updates', async () => {});",
      errors: [{ messageId: 'invalidTicket', data: { ticket: 'nope', state: 'skip', expected: ANY } }],
    },
    // A broken marker is reported even when another marker for the same state is valid.
    {
      code: "// SKIP: TRADE-1\n// SKIP: nope\ntest.skip('streams price updates', async () => {});",
      errors: [{ messageId: 'invalidTicket', data: { ticket: 'nope', state: 'skip', expected: ANY }, line: 2 }],
    },
    {
      code: "// SKIP: TRADE-1\ntest.describe.skip('order entry', () => {\n  // SKIP: TBD\n  test.skip('places an order', async () => {});\n});",
      errors: [{ messageId: 'placeholderTicket', data: { ticket: 'TBD' }, line: 3 }],
    },
    // A valid marker on the test is enough; the describe's broken marker is reported once, for the describe.
    {
      code: "// SKIP: TODO\ntest.describe.skip('order entry', () => {\n  // SKIP: TRADE-1\n  test.skip('places an order', async () => {});\n});",
      errors: [{ messageId: 'placeholderTicket', data: { ticket: 'TODO' }, line: 1 }],
    },
    ...['TODO', 'tbd', 'XXX-1', '0', '#0', 'TRADE-0'].map((ticket) => ({
      code: `// SKIP: ${ticket}\ntest.skip('places an order', async () => {});`,
      errors: [{ messageId: 'placeholderTicket' as const, data: { ticket } }],
    })),
    {
      code: "// SKIP: EXAMPLE-*1\ntest.skip('pending', () => {});",
      settings: settings({ ticket: { preset: 'pattern', pattern: '.+' }, placeholders: ['EXAMPLE-*'] }),
      errors: [{ messageId: 'placeholderTicket', data: { ticket: 'EXAMPLE-*1' } }],
    },
    // Ticket-only markers: anything after the tickets is reported, with a suggestion to remove it.
    ...[
      ['// SKIP: TRADE-123 flaky on CI', 'flaky on CI', '// SKIP: TRADE-123'],
      ['// SKIP: TRADE-1: flaky', ': flaky', '// SKIP: TRADE-1'],
      ['// SKIP: TRADE-1,', ',', '// SKIP: TRADE-1'],
      ['// SKIP: TRADE-1, .', ', .', '// SKIP: TRADE-1'],
      ['// SKIP: TRADE-1, TRADE-2 ,', ',', '// SKIP: TRADE-1, TRADE-2'],
      ['// SKIP: TRADE-1 and TRADE-2', 'and TRADE-2', '// SKIP: TRADE-1'],
      ['// SKIP: TRADE-1 flaky, see thread', 'flaky, see thread', '// SKIP: TRADE-1'],
      ['/* SKIP: TRADE-1 flaky */', 'flaky', '/* SKIP: TRADE-1 */'],
      ['/**\r\n * SKIP: TRADE-1 see thread\r\n */', 'see thread', '/**\r\n * SKIP: TRADE-1\r\n */'],
      [
        '/**\r * Waiting on the broker.\r * SKIP: TRADE-1 see thread\r */',
        'see thread',
        '/**\r * Waiting on the broker.\r * SKIP: TRADE-1\r */',
      ],
    ].map(([marker, text, fixed]) => ({
      code: `${marker}\ntest.skip('streams price updates', async () => {});`,
      errors: [
        {
          messageId: 'extraText' as const,
          data: { marker: 'SKIP', text },
          suggestions: [
            {
              messageId: 'removeExtraText' as const,
              data: { text },
              output: `${fixed}\ntest.skip('streams price updates', async () => {});`,
            },
          ],
        },
      ],
    })),
    {
      code: "// SKIP: TRADE-123 flaky\ntest.skip('shows live prices', async () => {});",
      errors: [
        {
          messageId: 'extraText',
          line: 1,
          column: 19,
          endLine: 1,
          endColumn: 25,
          suggestions: [
            {
              messageId: 'removeExtraText',
              output: "// SKIP: TRADE-123\ntest.skip('shows live prices', async () => {});",
            },
          ],
        },
      ],
    },
    // Other separators make the ticket itself invalid.
    ...['TRADE-1;TRADE-2', 'TRADE-1/TRADE-2'].map((ticket) => ({
      code: `// SKIP: ${ticket}\ntest.skip('places an order', async () => {});`,
      errors: [{ messageId: 'invalidTicket' as const, data: { ticket, state: 'skip', expected: ANY } }],
    })),
    // A broken ticket is reported first; its note waits until the ticket is fixed.
    {
      code: "// SKIP: TODO later\ntest.skip('places an order', async () => {});",
      errors: [{ messageId: 'placeholderTicket' }],
    },
    {
      code: "// SKIP: TRADE-1, flaky on CI\ntest.skip('places an order', async () => {});",
      errors: [{ messageId: 'invalidTicket', data: { ticket: 'flaky', state: 'skip', expected: ANY } }],
    },
    // Notes on a marker that isn't required (conditional skip) are still reported.
    {
      code: "test('shows the order book', async ({ browserName }) => {\n  // SKIP: TRADE-1 webkit only\n  test.skip(browserName === 'webkit');\n});",
      errors: [
        {
          messageId: 'extraText',
          suggestions: [
            {
              messageId: 'removeExtraText',
              output:
                "test('shows the order book', async ({ browserName }) => {\n  // SKIP: TRADE-1\n  test.skip(browserName === 'webkit');\n});",
            },
          ],
        },
      ],
    },
    // A note on a describe marker shared by several tests is reported once.
    {
      code: "// SKIP: TRADE-1 whole suite\ntest.describe.skip('order entry', () => {\n  test.skip('places an order', async () => {});\n  test.skip('cancels an order', async () => {});\n});",
      errors: [
        {
          messageId: 'extraText',
          suggestions: [
            {
              messageId: 'removeExtraText',
              output:
                "// SKIP: TRADE-1\ntest.describe.skip('order entry', () => {\n  test.skip('places an order', async () => {});\n  test.skip('cancels an order', async () => {});\n});",
            },
          ],
        },
      ],
    },
    // Notes on two separate markers are both reported.
    {
      code: "// SKIP: TRADE-1 flaky\ntest.skip('places an order', async () => {});\n// SKIP: TRADE-2 flaky\ntest.skip('cancels an order', async () => {});",
      errors: [
        {
          messageId: 'extraText',
          line: 1,
          suggestions: [
            {
              messageId: 'removeExtraText',
              output:
                "// SKIP: TRADE-1\ntest.skip('places an order', async () => {});\n// SKIP: TRADE-2 flaky\ntest.skip('cancels an order', async () => {});",
            },
          ],
        },
        {
          messageId: 'extraText',
          line: 3,
          suggestions: [
            {
              messageId: 'removeExtraText',
              output:
                "// SKIP: TRADE-1 flaky\ntest.skip('places an order', async () => {});\n// SKIP: TRADE-2\ntest.skip('cancels an order', async () => {});",
            },
          ],
        },
      ],
    },
    {
      code: "// skip: TRADE-1\ntest.skip('places an order', async () => {});",
      errors: [
        {
          messageId: 'markerCase',
          data: { marker: 'SKIP', found: 'skip' },
          line: 1,
          suggestions: [
            {
              messageId: 'uppercaseMarker',
              data: { marker: 'SKIP' },
              output: "// SKIP: TRADE-1\ntest.skip('places an order', async () => {});",
            },
          ],
        },
      ],
    },
    {
      code: "// Fixme: TRADE-1\ntest.fixme('places an order', async () => {});",
      errors: [
        {
          messageId: 'markerCase',
          data: { marker: 'FIXME', found: 'Fixme' },
          suggestions: [
            {
              messageId: 'uppercaseMarker',
              data: { marker: 'FIXME' },
              output: "// FIXME: TRADE-1\ntest.fixme('places an order', async () => {});",
            },
          ],
        },
      ],
    },
    // In an `eslint-disable` region, for every test it covers.
    {
      code: "/* eslint-disable no-console -- skip: TRADE-1 */\ntest.skip('places an order', async () => {});\ntest.skip('cancels an order', async () => {});",
      errors: [
        {
          messageId: 'markerCase',
          data: { marker: 'SKIP', found: 'skip' },
          line: 1,
          suggestions: [
            {
              messageId: 'uppercaseMarker',
              data: { marker: 'SKIP' },
              output:
                "/* eslint-disable no-console -- SKIP: TRADE-1 */\ntest.skip('places an order', async () => {});\ntest.skip('cancels an order', async () => {});",
            },
          ],
        },
      ],
    },
    // A blank line breaks the block.
    {
      code: "// SKIP: TRADE-1\n\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    // A trailing comment on the previous line belongs to that line.
    {
      code: "connectBroker(); // SKIP: TRADE-1\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    // A marker for another state doesn't count.
    {
      code: "// FIXME: TRADE-1\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "// FIXME: TRADE-1\ntest('places an order', async () => {\n  test.skip();\n});",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    // Unconditional runtime skips.
    {
      code: "test('cancels an order', async () => {\n  test.skip();\n});",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('cancels an order', async () => { test.skip(true, 'broker sandbox is down'); });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    { code: 'test.skip();', errors: [missing('skip', 'SKIP', 'This skip call')] },
    // Code before the call that doesn't always leave the function doesn't make it conditional.
    {
      code: "test('places a market order', async () => { if (marketOpen) { log('market open'); } test.skip(); });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('places a market order', async () => { if (marketOpen) log('market open'); else log('waiting for the open'); test.skip(); });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('places a market order', async () => { test.skip(); if (marketOpen) return; });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    // A skip that starts the `try` block always runs, and with only `finally`, an error fails the test.
    {
      code: "test('copies a file', async () => {\n  try {\n    test.skip();\n    await stat(target);\n  } catch {}\n});",
      errors: [{ ...missing('skip', 'SKIP', 'This skip call'), line: 3 }],
    },
    {
      code: "test('copies a file', async () => {\n  try {\n    await stat(target);\n    test.skip();\n  } finally {\n    cleanUp();\n  }\n});",
      errors: [{ ...missing('skip', 'SKIP', 'This skip call'), line: 4 }],
    },
    {
      code: "test('copies a file', async () => {\n  try {\n    await stat(target);\n    test.skip();\n  } catch {}\n});",
      settings: settings({ requireTicketForConditional: true }),
      errors: [{ ...missing('skip', 'SKIP', 'This skip call'), line: 4 }],
    },
    // A `catch` or early return in another function doesn't guard this call.
    {
      code: "test('places an order', async () => {\n  try { await connectBroker(); } catch { const retry = () => { if (x) return; }; }\n  test.skip();\n});",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('places an order', async () => { try { await connectBroker(); } catch { test.skip(); } });",
      settings: settings({ requireTicketForConditional: true }),
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "(isMobile ? test.describe.skip : test.describe)('order entry', () => {\n  test('places an order', async () => {});\n});",
      settings: settings({ requireTicketForConditional: true }),
      errors: [missing('skip', 'SKIP', 'This describe block')],
    },
    {
      code: "(isMobile ? test.skip : test)('places an order', { tag: '@new' }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    // A guard outside the enclosing function doesn't make the call conditional.
    {
      code: "if (process.env.CI) {\n  test('streams price updates', async () => { test.skip(); });\n}",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "if (process.env.CI) {\n  function skipOnCi() {\n    test.skip();\n  }\n  test('streams price updates', async function () {\n    test.skip();\n  });\n}",
      errors: [missing('skip', 'SKIP', 'This skip call'), missing('skip', 'SKIP', 'This skip call')],
    },
    // The call is the condition itself, so it always runs.
    {
      code: "test('shows prices', async () => { if (test.skip()) {} });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('shows prices', async () => { test.skip() ? 1 : 2; });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('shows prices', async () => { test.skip() || done(); });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('shows prices', async () => { switch (mode) { case test.skip(): break; } });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    // The right side of an assignment always runs, unlike the right side of `&&`.
    {
      code: "test('shows prices', async () => { let skipped; skipped = test.skip(); });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('buys shares with margin', async ({ features }) => { if (!features.marginTrading) test.skip(); });",
      settings: settings({ requireTicketForConditional: true }),
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('exports the trade history', async ({ page }, testInfo) => { testInfo.fixme(); });",
      errors: [missing('fixme', 'FIXME', 'This fixme call')],
    },
    {
      code: "test('exports the trade history', async function ({ page }, testInfo) {\n  testInfo.skip();\n});",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('fills a partial order', async ({ page }, testInfo) => {\n  const { skip } = testInfo;\n  skip();\n});",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('fills a partial order', async ({ page }, testInfo) => {\n  const s = testInfo.skip;\n  s();\n});",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('fills a partial order', async ({ page }, testInfo) => {\n  const info = testInfo;\n  info.skip();\n});",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "require('@playwright/test').test.skip('fills a partial order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "test('rejects an order over the position limit', async () => { test.fail(); });",
      settings: settings({ states: { fail: true } }),
      errors: [missing('fail', 'FAIL', 'This fail call')],
    },
    {
      code: 'test.beforeEach(async ({ page }, info) => { info.skip(); });',
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('exports the trade history', async () => { test.info().skip(); });",
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    {
      code: "test('shows the order book', async ({ browserName }) => { test.skip(browserName === 'webkit', 'n/a'); });",
      settings: settings({ requireTicketForConditional: true }),
      errors: [missing('skip', 'SKIP', 'This skip call')],
    },
    // Explicit custom tags need tickets.
    { code: "test('places an order @new', async () => {});", settings: lifecycle, errors: [missing('new', 'NEW')] },
    {
      code: "test('places an order', { tag: '@quarantined' }, async () => {});",
      settings: lifecycle,
      errors: [missing('quarantined', 'QUARANTINED')],
    },
    {
      code: "test('places an order', { tag: ['@smoke', '@new'] }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    // A details object spread into a literal keeps its tags, written out or in a constant.
    {
      code: "const base = { tag: '@new' };\ntest('places an order', { ...base }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    {
      code: "test('places an order', { ...{ tag: '@new' } }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    // A computed key written out, or held in a constant, is the option it spells.
    {
      code: "test('places an order', { ['tag']: '@new' }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    {
      code: "const key = 'tag';\ntest('places an order', { [key]: '@new' }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    {
      code: "const TAGS = ['@smoke', '@new'];\ntest('places an order', { tag: TAGS[1] }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    {
      code: "const TAG = '@new';\ntest('places an order', { tag: `${TAG}` }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    {
      code: "// QUARANTINED: TRADE-1\ntest('places an order', { tag: '@flaky' }, async () => {});",
      settings: flaky,
      errors: [missing('quarantined', 'FLAKY')],
    },
    {
      code: 'test(`buys ${symbol} @new`, async () => {});',
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    {
      code: "test.describe('market data @quarantined', () => { test('shows live prices', async () => {}); });",
      settings: lifecycle,
      errors: [missing('quarantined', 'QUARANTINED', 'This describe block')],
    },
    {
      code: "test.only('places an order @new', async () => {});\ntest.describe.only('market data @quarantined', () => {});\ntest.describe.parallel('order entry @quarantined', () => {});",
      settings: lifecycle,
      errors: [
        missing('new', 'NEW'),
        missing('quarantined', 'QUARANTINED', 'This describe block'),
        missing('quarantined', 'QUARANTINED', 'This describe block'),
      ],
    },
    {
      code: "test('places an order', { 'tag': '@new' }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    {
      code: "const TAGS = { NEW: '@new', SMOKE: '@smoke' };\ntest('places an order', { tag: TAGS.NEW }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    // Both states need a marker.
    {
      code: "// SKIP: TRADE-1\ntest.skip('places an order', { tag: '@new' }, async () => {});",
      settings: lifecycle,
      errors: [missing('new', 'NEW')],
    },
    // A broken marker on a describe is reported once, not once per test.
    {
      code: "// QUARANTINED: TODO\ntest.describe('market data @quarantined', () => {\n  test('shows live prices @quarantined', async () => {});\n  test('streams price updates @quarantined', async () => {});\n});",
      settings: lifecycle,
      errors: [{ messageId: 'placeholderTicket', data: { ticket: 'TODO' } }],
    },
    {
      code: "import { test as it } from '@playwright/test';\nit.skip('places an order', async () => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP')],
    },
    // Playwright component testing.
    {
      code: "import { test as ct } from '@playwright/experimental-ct-react';\nct.skip('renders the price chart', async ({ mount }) => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP')],
    },
    // A plain alias of a test.
    {
      code: "import { test as base } from '@playwright/test';\nconst orderTest = base;\norderTest.skip('places an order', async () => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP')],
    },
    // Fixtures combined with mergeTests().
    {
      code: "import { mergeTests, test as base } from '@playwright/test';\nconst broker = base.extend({});\nexport const test2 = mergeTests(broker, marketData);\ntest2.skip('places an order', async () => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP')],
    },
    // A parameter named `test` is usually Playwright's test passed to a helper, so it still counts.
    {
      code: "export function defineOrderTests(test) {\n  test.skip('buys shares', async () => {});\n}",
      errors: [missing('skip', 'SKIP')],
    },
    // A require() that can't be resolved leaves the configured name alone.
    {
      code: "const { test } = require(fixturesPath);\nconst { other } = require(`x`);\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "const { test } = require(4821);\nconst config = require();\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "import { 'test' as named } from '@playwright/test';\nnamed.skip('places an order', async () => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "import pwTest from '@playwright/test';\npwTest.skip('places an order', async () => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP')],
    },
    // The whole module, imported or required, with its test used as `pw.test`.
    {
      code: "import * as pw from '@playwright/test';\npw.test.skip('places an order', async () => {});\npw.test.describe.fixme('order entry', () => {});\npw.test('fills an order', async () => {\n  pw.test.skip();\n  pw.test.info().fixme();\n});",
      settings: settings({ testFunctions: [] }),
      errors: [
        missing('skip', 'SKIP'),
        missing('fixme', 'FIXME', 'This describe block'),
        missing('skip', 'SKIP', 'This skip call'),
        missing('fixme', 'FIXME', 'This fixme call'),
      ],
    },
    {
      code: "const pw = require('@playwright/test');\nconst orderTest = pw.test.extend({});\nconst both = pw.mergeTests(orderTest, marketData);\norderTest.skip('places an order', async () => {});\nboth.skip('cancels an order', async () => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP'), missing('skip', 'SKIP')],
    },
    // The module and its default export are `test` itself, with the other exports as members.
    {
      code: "const pw = require('@playwright/test');\npw.skip('places an order', async () => {});\npw.describe.fixme('order entry', () => {});\npw('fills an order', async () => {\n  pw.skip();\n});",
      settings: settings({ testFunctions: [] }),
      errors: [
        missing('skip', 'SKIP'),
        missing('fixme', 'FIXME', 'This describe block'),
        missing('skip', 'SKIP', 'This skip call'),
      ],
    },
    {
      code: "import pw from '@playwright/test';\npw.test.skip('places an order', async () => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "import { test as base, expect } from '@playwright/test';\nimport other from 'other';\nexport const myTest = base.extend({}).extend({});\nconst made = make(), deep = obj.a.extend({});\nconst x = 1, y = other.extend({});\nlet z;\nexport {};\nmyTest.skip('places an order', async () => {});\ny.skip('cancels an order', async () => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "const { 'test': quoted, ['test']: computed } = require('@playwright/test');\nquoted.skip('places an order', async () => {});\ncomputed.skip('cancels an order', async () => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP'), missing('skip', 'SKIP')],
    },
    {
      code: "const { test: pwTest, expect } = require('@playwright/test');\nconst { other } = require('other');\nconst { ...rest } = require('@playwright/test');\nconst { test: { nested } } = require('@playwright/test');\npwTest.skip('places an order', async () => {});",
      settings: settings({ testFunctions: [] }),
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "test['skip']('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    ...(
      [
        [
          { preset: 'trello' },
          'https://trello.com/b/nqPiDKmw/trading',
          'a Trello card link like https://trello.com/c/nqPiDKmw',
        ],
        [
          { preset: 'redmine' },
          'https://redmine.acme.io/issues/4821',
          'a Redmine issue like #4821 (set host to accept issue links)',
        ],
        [{ preset: 'shortcut' }, 'sc-new-story', 'a Shortcut story like sc-123, or a story link'],
      ] satisfies [TicketSpec, string, string][]
    ).map(([ticket, marker, expected]) => ({
      code: `// SKIP: ${marker}\ntest.skip('places an order', async () => {});`,
      settings: settings({ ticket }),
      errors: [{ messageId: 'invalidTicket' as const, data: { ticket: marker, state: 'skip', expected } }],
    })),
    {
      code: "// SKIP: OPS-1\ntest.skip('closes all positions at market close', async () => {});",
      settings: settings({ ticket: { preset: 'jira', projects: ['TRADE'] } }),
      errors: [
        {
          messageId: 'invalidTicket',
          data: {
            ticket: 'OPS-1',
            state: 'skip',
            expected: 'a Jira key like TRADE-123 in project TRADE, or a Jira URL',
          },
        },
      ],
    },
    {
      code: "// FIXME: TRADE-1\ntest.fixme('closes all positions at market close', async () => {});",
      settings: settings({ states: { fixme: { ticket: { preset: 'github' } } } }),
      errors: [
        {
          messageId: 'invalidTicket',
          data: {
            ticket: 'TRADE-1',
            state: 'fixme',
            expected: 'a GitHub issue like #4821 or owner/repo#4821, or an issue URL on github.com',
          },
        },
      ],
    },
    {
      code: "test('backtests a moving-average strategy @needs-data', async () => {});",
      settings: settings({ customStates: { 'needs-data': { when: '@needs-data', marker: 'NEEDS-DATA' } } }),
      errors: [missing('needs-data', 'NEEDS-DATA')],
    },
    {
      code: "test.fail('rejects an order over the position limit', async () => {});\ntest('backtests a moving-average strategy', async () => { test.slow(); });",
      settings: settings({ states: { fail: true, slow: { enabled: true } } }),
      errors: [missing('fail', 'FAIL'), missing('slow', 'SLOW', 'This slow call')],
    },
    {
      code: "test.skip('stops trading at the daily loss limit', async () => {});",
      settings: settings({ ticket: { preset: 'linear', teams: ['ENG'] } }),
      errors: [missing('skip', 'SKIP', 'This test', 'ENG-123')],
    },
    {
      code: 'test(title, async () => {});\ntest.describe(symbol, () => {});',
      settings: settings({
        reportUnreadableTags: true,
        customStates: {
          new: { when: '@new', marker: 'NEW' },
          quarantined: { when: '@quarantined', marker: 'QUARANTINED' },
        },
      }),
      errors: [
        { messageId: 'dynamicTitle', column: 6 },
        { messageId: 'dynamicTitle', column: 15 },
      ],
    },
    {
      code: 'test(title, async () => {});',
      settings: settings({
        reportUnreadableTags: true,
        customStates: {
          new: { when: '@new', marker: 'NEW' },
          quarantined: { when: '@quarantined', marker: 'QUARANTINED' },
        },
      }),
      errors: [
        { message: "This title isn't static text, so its tags can't be checked. Use a string or template literal." },
      ],
    },
    // Tags from constants declared in this file count, so a missing marker is reported.
    {
      code: "const TAGS = { NEW: '@new' };\ntest('places an order', { tag: TAGS.NEW }, async () => {});",
      settings: lifecycle,
      errors: [{ ...missing('new', 'NEW'), line: 2 }],
    },
    {
      code: "const QUARANTINED = ['@quarantined'];\nconst details = { tag: [...QUARANTINED] };\ntest.describe('market data', details, () => {});",
      settings: lifecycle,
      errors: [{ ...missing('quarantined', 'QUARANTINED', 'This describe block'), line: 3 }],
    },
    {
      code: "import { orderDetails } from './details';\ntest('places an order', orderDetails, async () => {});",
      settings: dynamic,
      errors: [
        {
          message:
            "These tags can't be read in this file, so they can't be checked. Use strings, or constants declared in this file.",
          line: 2,
          column: 25,
          endColumn: 37,
        },
      ],
    },
    {
      code: "const details = detailsFor('AAPL');\ntest.describe('order entry', details, () => {});",
      settings: dynamic,
      errors: [{ messageId: 'dynamicTags', line: 2, column: 30 }],
    },
    // A details object spread from another file can't be read either.
    {
      code: "import { base } from './tags';\ntest('places an order', { ...base }, async () => {});",
      settings: dynamic,
      errors: [{ messageId: 'dynamicTags', line: 2 }],
    },
    {
      code: "function f(key) {\n  test('places an order', { [key]: '@new' }, async () => {});\n}",
      settings: dynamic,
      errors: [{ messageId: 'dynamicTags', line: 2 }],
    },
    {
      code: [
        "import { TAGS } from './tags';",
        "let SMOKE = '@smoke';",
        "var REGION = '@us'; var REGION = '@eu';",
        'const { NEW } = TAGS;',
        "const SYMBOL = 'AAPL';",
        'const BOOK = { ...TAGS, depth: 10 };',
        'const DEPTH = { levels: 10 };',
        'const MIXED = [TAGS.NEW, TAGS.QUARANTINED];',
        'const a = b;',
        'const b = a;',
        "for (const tag of ['@new']) {",
        "  test('places an order', {",
        '    tag: [',
        '      TAGS.NEW,',
        '      SMOKE,',
        '      REGION,',
        '      NEW,',
        '      SYMBOL.length,',
        '      BOOK.NEW,',
        '      DEPTH.NEW,',
        '      BOOK[key],',
        '      MIXED,',
        '      undefined,',
        '      globalTags,',
        "      tagFor('new'),",
        '      tag,',
        '      a,',
        "      '@smoke',",
        '    ],',
        '  }, async () => {});',
        '}',
      ].join('\n'),
      settings: dynamic,
      errors: Array.from({ length: 14 }, (_, i) => ({ messageId: 'dynamicTags' as const, line: 14 + i })),
    },
    // A skipped step needs its own marker, unless a marker for the same state covers the test around it.
    {
      code: "test('places an order', async () => {\n  await test.step.skip('confirms the fill', async () => {});\n});",
      errors: [{ ...missing('skip', 'SKIP', 'This step'), line: 2, column: 9, endLine: 2, endColumn: 43 }],
    },
    {
      code: "// FIXME: TRADE-1\ntest.fixme('places an order', async () => {\n  await test.step.skip('confirms the fill', async () => {});\n});",
      errors: [{ ...missing('skip', 'SKIP', 'This step'), line: 3 }],
    },
    {
      code: "test('places an order', async () => {\n  await test.step('fills the order', async (step) => {\n    step.skip();\n  });\n});",
      errors: [{ ...missing('skip', 'SKIP', 'This skip call'), line: 3 }],
    },
    // `test.skip()` inside a step skips the whole test, so a marker above the step doesn't cover it.
    {
      code: "test('places an order', async () => {\n  // SKIP: TRADE-1\n  await test.step('fills the order', async () => {\n    test.skip();\n  });\n});",
      errors: [{ ...missing('skip', 'SKIP', 'This skip call'), line: 4 }],
    },
    // A region ends at the `eslint-enable` of its rule, or of every rule.
    {
      code: "/* eslint-disable no-console -- SKIP: TRADE-1 */\ntest.skip('places an order', async () => {});\n/* eslint-enable no-console */\ntest.skip('cancels an order', async () => {});",
      errors: [{ ...missing('skip', 'SKIP'), line: 4 }],
    },
    {
      code: "/* eslint-disable no-console -- SKIP: TRADE-1 */\nconst broker = connectBroker();\n/* eslint-enable */\n\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    // ESLint reads `eslint-disable` only from a block comment, so a line comment opens no region.
    {
      code: "// eslint-disable no-console -- SKIP: TRADE-1\n\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    // A description that isn't a marker, and an `eslint-disable-line` on another line.
    {
      code: "// eslint-disable-next-line no-console -- flaky on CI\ntest.skip('places an order', async () => {});",
      errors: [missing('skip', 'SKIP')],
    },
    {
      code: "test.skip(\n  'places an order', // eslint-disable-line no-console -- SKIP: TRADE-1\n  async () => {},\n);",
      errors: [missing('skip', 'SKIP')],
    },
    // A directive's marker is checked like any other, and a broken one in a region is reported once.
    {
      code: "// eslint-disable-next-line no-console -- SKIP: nope\ntest.skip('places an order', async () => {});",
      errors: [{ messageId: 'invalidTicket', data: { ticket: 'nope', state: 'skip', expected: ANY }, line: 1 }],
    },
    {
      code: "/* eslint-disable no-console -- SKIP: TBD */\ntest.skip('places an order', async () => {});\ntest.skip('cancels an order', async () => {});",
      errors: [{ messageId: 'placeholderTicket', line: 1 }],
    },
    {
      code: "/* eslint-disable no-console -- SKIP: TRADE-1 flaky */\ntest.skip('places an order', async () => {});\ntest.skip('cancels an order', async () => {});",
      errors: [
        {
          messageId: 'extraText',
          suggestions: [
            {
              messageId: 'removeExtraText',
              output:
                "/* eslint-disable no-console -- SKIP: TRADE-1 */\ntest.skip('places an order', async () => {});\ntest.skip('cancels an order', async () => {});",
            },
          ],
        },
      ],
    },
  ],
});
