import noOrphanedMarker from '../../src/rules/no-orphaned-marker.ts';
import requireTicket from '../../src/rules/require-ticket.ts';
import requireTicketInComments from '../../src/rules/require-ticket-in-comments.ts';
import { runRule, withOptions } from '../helpers.ts';

const GIVEN = "import { Given, Before } from './fixtures';\n";

const missing = (state = 'skip', marker = 'SKIP', subject = `This ${state} call`) => ({
  messageId: 'missingMarker' as const,
  data: { subject, state, marker, example: 'PROJ-123' },
});

runRule('playwright-bdd fixtures', requireTicket, {
  valid: [
    `${GIVEN}Given('a charge', async ({ $step }) => {\n  // SKIP: TRADE-1\n  $step.skip();\n});`,
    `${GIVEN}Given('a charge', async ({ $test }) => {\n  // FIXME: TRADE-1\n  $test.fixme();\n});`,
    // Conditional calls need no ticket by default, and a false condition never skips.
    `${GIVEN}Given('a charge', async ({ $step }) => { $step.skip(process.env.TARGET !== 'local', 'Local only'); });`,
    `${GIVEN}Given('a charge', async ({ $step }) => { $step.skip(false, 'never'); });`,
    `${GIVEN}Given('a charge', async ({ browserName, $test }) => { if (browserName === 'firefox') $test.skip(); });`,
    // Only `skip` exists on `$step`, and the other fixtures can't skip.
    `${GIVEN}Given('a charge', async ({ $step, $tags, ...rest }) => { $step.fixme(); $tags.skip(); rest.skip(); });`,
    // The names count only as fixtures: not as whole parameters, shadowed names or names from elsewhere.
    `${GIVEN}Given('a charge', async ($step) => { $step.skip(); });`,
    `${GIVEN}Given('a charge', async ({ $step }) => { { const $step = { skip() {} }; $step.skip(); } });`,
    `${GIVEN}Given('a charge', async ({ $test }) => {});\n$test.skip();`,
    'class Page { open() { this.$tags.skip(); page.$test.skip(); } }',
    ...withOptions({ framework: 'jest' }, [
      "Given('a charge', async ({ $step }) => { $step.skip(); });",
      'class Page { open() { this.$test.skip(); } }',
    ]),
    ...withOptions({ requireReasonForConditional: true }, [
      `${GIVEN}Given('a charge', async ({ $step }) => { $step.skip(isRemote, 'The mock only runs locally'); });`,
      `${GIVEN}// The mock only runs locally.\nGiven('a charge', async ({ $step }) => { if (isRemote) $step.skip(); });`,
    ]),
    ...withOptions({ ticketsFromReasons: true }, [
      `${GIVEN}Given('a charge', async ({ $step }) => { $step.skip(true, 'TRADE-123'); });`,
    ]),
  ],
  invalid: [
    { code: `${GIVEN}Given('a charge', async ({ $step }) => { $step.skip(); });`, errors: [missing()] },
    { code: `${GIVEN}Given('a charge', async ({ $step }) => { $step.skip(true, 'Down'); });`, errors: [missing()] },
    {
      code: `${GIVEN}Given('a charge', { tags: '@pay' }, async ({ $test }) => { $test.skip(); $test.fixme(); });`,
      errors: [missing(), missing('fixme', 'FIXME')],
    },
    { code: `${GIVEN}Before(async ({ $testInfo }) => { $testInfo.skip(); });`, errors: [missing()] },
    // `$test` is the whole `test` function.
    {
      code: `${GIVEN}Given('a charge', async ({ $test }) => { $test.info().skip(); await $test.step.skip('pays', async () => {}); });`,
      errors: [missing(), missing('skip', 'SKIP', 'This step')],
    },
    // Renamed, with defaults, nested and aliased.
    {
      code: `${GIVEN}Given('a charge', async ({ $step: step = fallback, $test: { skip } } = {}) => { step.skip(); skip(); });`,
      errors: [missing(), missing()],
    },
    {
      code: `${GIVEN}Given('a charge', async ({ $test }) => { const { skip } = $test; skip(); });`,
      errors: [missing()],
    },
    // Step functions declared apart from `Given`.
    { code: 'export async function charge({ $testInfo }) { $testInfo.skip(); }', errors: [missing()] },
    { code: 'export const charge = async ({ $step }) => { $step.skip(); };', errors: [missing()] },
    // Decorator steps reach fixtures through their page object.
    {
      code: 'class Page { open() { this.$test.skip(); this.$testInfo.fixme(); this.$step.skip(); } }',
      errors: [missing(), missing('fixme', 'FIXME'), missing()],
    },
    // A step definition is not a test, so its own comment block covers nothing.
    {
      code: `${GIVEN}// SKIP: TRADE-1\nGiven('a charge', async ({ $step }) => { $step.skip(); });`,
      errors: [missing()],
    },
    ...withOptions({ requireReasonForConditional: true }, [
      {
        code: `${GIVEN}Given('a charge', async ({ $step }) => { if (isRemote) $step.skip(); });`,
        errors: [{ messageId: 'missingReason' }],
      },
    ]),
    ...withOptions({ states: { fail: true, slow: true } }, [
      {
        code: `${GIVEN}Given('a charge', async ({ $test, $testInfo }) => { $test.slow(); $testInfo.fail(); });`,
        errors: [missing('slow', 'SLOW'), missing('fail', 'FAIL')],
      },
    ]),
    // The earlier workaround reports each call once.
    ...withOptions({ testFunctions: ['test', '$test'] }, [
      { code: `${GIVEN}Given('a charge', async ({ $test }) => { $test.skip(); });`, errors: [missing()] },
    ]),
  ],
});

runRule('playwright-bdd markers', noOrphanedMarker, {
  valid: [`${GIVEN}Given('a charge', async ({ $step }) => {\n  // SKIP: TRADE-1\n  $step.skip();\n});`],
  invalid: [
    {
      code: `${GIVEN}// SKIP: TRADE-1\nGiven('a charge', async ({ $step }) => { $step.skip(); });`,
      errors: [
        {
          messageId: 'detached',
          data: { marker: 'SKIP', subject: '', state: 'skip' },
          suggestions: [
            {
              messageId: 'removeMarker',
              output: `${GIVEN}Given('a charge', async ({ $step }) => { $step.skip(); });`,
            },
          ],
        },
      ],
    },
  ],
});

// A step file that skips counts as a test file even when it imports neither the runner nor `test`.
runRule('playwright-bdd step files', requireTicketInComments, {
  valid: [`${GIVEN}// TODO: check the mock\nGiven('a charge', async ({ $step }) => {});`],
  invalid: [
    {
      code: `${GIVEN}// TODO: check the mock\nGiven('a charge', async ({ $step }) => { $step.skip(isRemote); });`,
      errors: 1,
    },
  ],
});
