import { createRequire } from 'node:module';
import type { ESLint, Rule } from 'eslint';
import markerMatchesState from './rules/marker-matches-state.ts';
import consistentTagNames from './rules/consistent-tag-names.ts';
import noOrphanedMarker from './rules/no-orphaned-marker.ts';
import requireTicketForCommentedOutTests from './rules/require-ticket-for-commented-out-tests.ts';
import requireTicketInComments from './rules/require-ticket-in-comments.ts';
import requireTicket from './rules/require-ticket.ts';
import limitRetries from './rules/limit-retries.ts';
import requireTicketForSnapshotSuppression from './rules/require-ticket-for-snapshot-suppression.ts';
import requireTicketForSpecExclusion from './rules/require-ticket-for-spec-exclusion.ts';
import requireTicketForSerialGroups from './rules/require-ticket-for-serial-groups.ts';
import requireTicketForErrorSuppression from './rules/require-ticket-for-error-suppression.ts';
import { FRAMEWORK_NAMES, type FrameworkName } from './utils/constants.ts';
import { ConfigError } from './utils/errors.ts';
import { compileOptions, SETTINGS_KEY, type CustomState, type GovernanceOptions } from './utils/options.ts';

export type { FrameworkName } from './utils/constants.ts';
export type { CustomState, GovernanceOptions, StateOverride } from './utils/options.ts';
export type { TicketSpec } from './utils/tickets.ts';

const PLUGIN_NAME = 'test-governance';
// Read at load time so the reported version always matches the published package.
const { version: VERSION } = createRequire(import.meta.url)('../package.json') as { version: string };

export type RuleName =
  | 'require-ticket'
  | 'marker-matches-state'
  | 'no-orphaned-marker'
  | 'consistent-tag-names'
  | 'require-ticket-in-comments'
  | 'require-ticket-for-commented-out-tests'
  | 'require-ticket-for-snapshot-suppression'
  | 'require-ticket-for-spec-exclusion'
  | 'require-ticket-for-serial-groups'
  | 'limit-retries'
  | 'require-ticket-for-error-suppression';

const ruleModules: Record<RuleName, { meta: { docs: { recommended: 'error' | 'warn' | 'off' } } }> = {
  'require-ticket': requireTicket,
  'marker-matches-state': markerMatchesState,
  'no-orphaned-marker': noOrphanedMarker,
  'consistent-tag-names': consistentTagNames,
  'require-ticket-in-comments': requireTicketInComments,
  'require-ticket-for-commented-out-tests': requireTicketForCommentedOutTests,
  'require-ticket-for-snapshot-suppression': requireTicketForSnapshotSuppression,
  'require-ticket-for-spec-exclusion': requireTicketForSpecExclusion,
  'require-ticket-for-serial-groups': requireTicketForSerialGroups,
  'limit-retries': limitRetries,
  'require-ticket-for-error-suppression': requireTicketForErrorSuppression,
};

// Public types come from `eslint` itself, so users don't need typescript-eslint installed.
export const rules = ruleModules as unknown as Record<RuleName, Rule.RuleModule>;

// Every framework config uses the default severity in each rule's `meta.docs.recommended`.
const configRules = Object.fromEntries(
  (Object.keys(ruleModules) as RuleName[]).map((name) => [
    `${PLUGIN_NAME}/${name}`,
    ruleModules[name].meta.docs.recommended,
  ]),
) as Record<`${typeof PLUGIN_NAME}/${RuleName}`, 'error' | 'warn' | 'off'>;

export interface FlatConfig {
  name: string;
  plugins: Record<string, ESLint.Plugin>;
  rules: Record<string, 'error' | 'warn' | 'off'>;
  settings?: Record<string, unknown>;
}

/**
 * One config per framework. Each sets the same rule defaults for that framework's tests; point each one at its
 * test files with `files`.
 */
export type ConfigName = FrameworkName;

export interface TestGovernancePlugin extends ESLint.Plugin {
  meta: { name: string; version: string; namespace: string };
  rules: Record<RuleName, Rule.RuleModule>;
  configs: Record<ConfigName, FlatConfig>;
  configure(options: GovernanceOptions): FlatConfig;
}

const plugin: TestGovernancePlugin = {
  meta: { name: 'eslint-plugin-test-governance', version: VERSION, namespace: PLUGIN_NAME },
  rules,
  configs: {} as Record<ConfigName, FlatConfig>,
  configure,
};

type WithTicket = Pick<GovernanceOptions, 'ticket'>;

/** `ticket` as a list, so ESLint replaces it whole when it merges two configs' settings. */
function ticketAsList<T extends WithTicket>(options: T): T {
  const { ticket } = options;
  return ticket === undefined || Array.isArray(ticket) ? options : { ...options, ticket: [ticket] };
}

/**
 * ESLint merges the settings of configs that apply to the same file key by key and replaces arrays. Merged
 * key by key, a later config's `{ preset: 'github' }` would keep an earlier `projects` that github doesn't take,
 * so every ticket format goes in a list.
 */
function ticketsAsLists(options: GovernanceOptions): GovernanceOptions {
  const { states, customStates } = options;
  return {
    ...ticketAsList(options),
    ...(states && {
      states: Object.fromEntries(
        Object.entries(states).map(([name, state]) => [name, typeof state === 'object' ? ticketAsList(state) : state]),
      ),
    }),
    ...(customStates && {
      customStates: Object.fromEntries(
        (Object.entries(customStates) as [string, CustomState | undefined][]).flatMap(([name, state]) =>
          state === undefined ? [] : [[name, ticketAsList(state)]],
        ),
      ),
    }),
  };
}

/**
 * Returns the config of `options.framework` with shared options in `settings['test-governance']`,
 * so all rules read the same ticket formats and states.
 */
export function configure(options: GovernanceOptions): FlatConfig {
  compileOptions(options); // fail on a bad config at load time, not on the first lint
  return {
    name: `${PLUGIN_NAME}/${options.framework}`,
    plugins: { [PLUGIN_NAME]: plugin },
    rules: { ...configRules },
    settings: { [SETTINGS_KEY]: ticketsAsLists(options) },
  };
}

// Each sets its framework, so it wins over a `configure()` that applies to all files when listed after it.
for (const framework of FRAMEWORK_NAMES) {
  plugin.configs[framework] = configure({ framework });
}

// `configs.recommended` was removed in 0.5.0. Reading it throws, so `...configs.recommended` fails with this
// message instead of spreading nothing and turning the rules off without a word. It isn't enumerable, so
// tools that list the configs don't see it.
Object.defineProperty(plugin.configs, 'recommended', {
  get(): never {
    throw new ConfigError(
      "configs.recommended was removed in 0.5.0. Use the config for your framework: configs.playwright, configs.jest, configs.vitest, configs.mocha, configs.cypress, configs.webdriverio, configs['node-test'], configs.jasmine or configs.bun. See https://github.com/Huldoser/eslint-plugin-test-governance/blob/main/docs/upgrading.md",
    );
  },
});

// Keep old rule configurations from silently losing their checks during migration.
Object.defineProperty(rules, 'no-conflicting-states', {
  get(): never {
    throw new ConfigError(
      'no-conflicting-states was renamed to consistent-tag-names. Stage-specific conflict checks were removed. See https://github.com/Huldoser/eslint-plugin-test-governance/blob/main/docs/upgrading.md',
    );
  },
});

export const configs = plugin.configs;
export default plugin;
/**
 * Makes `require('eslint-plugin-test-governance')` return the plugin itself rather than the module
 * namespace. With the namespace, a CommonJS config that registers the plugin next to
 * `configs.playwright` fails with "Cannot redefine plugin".
 *
 * @internal Left out of the type declarations: TypeScript before 5.6 can't parse a string export
 * name, so it would reject the whole file.
 */
export { plugin as 'module.exports' };
