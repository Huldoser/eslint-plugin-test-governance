import {
  BUILTIN_STATE_NAMES,
  DEFAULT_COMMENT_KEYWORDS,
  HOST_ENTRY_RE,
  type BuiltinStateName,
  type FrameworkName,
} from './constants.ts';
import { ConfigError } from './errors.ts';
import { FRAMEWORKS, type Framework, type Modifier } from './frameworks.ts';
import { optionsSchema, PROJECT_PATTERN } from './schema.ts';
import {
  compileTicketSpec,
  DEFAULT_PLACEHOLDERS,
  NUMERIC_MAX_LENGTH,
  ticketPattern,
  type TicketMatcher,
  type TicketSpec,
} from './tickets.ts';
import { validate } from './validate.ts';

export const SETTINGS_KEY = 'test-governance';

/** A state override in `states`. `false` turns a state off, `true` turns it on. */
export interface StateOverride {
  enabled?: boolean;
  marker?: string;
  ticket?: TicketSpec | TicketSpec[];
}

export interface CustomState {
  /** The tag that puts a test in this state, e.g. `@needs-data`. */
  when: string;
  /** The comment keyword, e.g. `NEEDS-DATA`. */
  marker: string;
  ticket?: TicketSpec | TicketSpec[];
}

/** Options shared by every rule. Set them once in `settings['test-governance']`. */
export interface GovernanceOptions {
  /**
   * The test framework of the files the config applies to: `'playwright'`, `'jest'`, `'vitest'`, `'mocha'`,
   * `'cypress'`, `'webdriverio'`, `'node-test'`, `'jasmine'` or `'bun'`. Required; each framework's config, such as `configs.mocha`, sets it.
   */
  framework: FrameworkName;
  /**
   * Names that are treated as the framework's `test` function. Defaults to `['test']` for Playwright,
   * `['test', 'it']` for Jest, Vitest, node:test and Bun, `['it', 'specify', 'test']` for Mocha, Cypress and
   * WebdriverIO, and `['it']` for Jasmine. Your list replaces the default one, so include those names if you
   * still need them.
   */
  testFunctions?: string[];
  /**
   * Fixture exports keyed by the exact module specifier in an ES import (named, default or namespace)
   * or CommonJS `require`. Use `'default'` to match a default import or `const test = require('...')`.
   */
  fixtureImports?: Record<string, string[]>;
  /** Accepted ticket formats. Defaults to `{ preset: 'any' }`. */
  ticket?: TicketSpec | TicketSpec[];
  /**
   * Tickets that are rejected as placeholders. `*` matches any characters. Case-insensitive, and a leading `#`
   * on the ticket or the placeholder is ignored. Your list replaces the default one (`TODO`, `TBD`, `XXX-*`,
   * ...); tickets numbered 0 are always rejected.
   */
  placeholders?: string[];
  /**
   * Turns native runner states on or off, renames their marker, or gives them their own ticket format.
   * `skip`, `fixme` and `todo` are on by default, `fail`, `slow` and `retry` off. `fixme` and `slow` exist only in Playwright,
   * `todo` in every framework but Playwright, `fail` in Playwright, Jest, Vitest, node:test and Bun, and `retry` in every
   * framework but node:test and Jasmine.
   */
  states?: Partial<Record<BuiltinStateName, boolean | StateOverride>>;
  /** Adds a state for a tag, e.g. `{ 'needs-data': { when: '@needs-data', marker: 'NEEDS-DATA' } }`. */
  customStates?: Record<string, CustomState>;
  /**
   * Your team's other tags, such as `['@smoke', '@regression']`, which get the case and typo checks state tags
   * get: `@Smoke` and `@smok` are reported. Write them with the `@`, also for Vitest's `tags: ['smoke']`.
   */
  knownTags?: string[];
  /** Maximum retry count checked by the opt-in `limit-retries` rule. Defaults to `2`; `0` forbids retries. */
  maxRetries?: number;
  /** Include supported runner config exports in `limit-retries`. Defaults to `false`. */
  checkConfigRetries?: boolean;
  /** Report explicit retry counts that the ceiling rule cannot evaluate. Defaults to `false`. */
  reportUnreadableRetries?: boolean;
  /** Exact spec exclusion entries reserved for permanent suite routing. Defaults to `[]`. */
  allowedSpecExclusions?: string[];
  /** Require a ticket for conditional skips such as `test.skip(browserName === 'webkit')`. */
  requireTicketForConditional?: boolean;
  /** Accept a ticket prefix in readable Playwright, Vitest, node:test or Jasmine runtime skip/state reasons when no marker or annotation supplies one. */
  ticketsFromReasons?: boolean;
  /**
   * Require a reason for conditional skips, without a ticket: a comment above the skip, or the reason the
   * call takes, as `test.skip(browserName === 'webkit', 'No clipboard API')`.
   */
  requireReasonForConditional?: boolean;
  /** Let blank lines separate a marker from the test it belongs to. */
  allowBlankLine?: boolean;
  /**
   * Comment keywords that must start with a ticket anywhere in a test file, e.g. `// TODO: TRADE-123`.
   * Defaults to `{ keywords: ['FIXME', 'TODO'] }`, and your keywords replace those; `false` allows free-form
   * comments.
   */
  comments?:
    | false
    | {
        keywords?: string[];
        /** Exact rule IDs whose ESLint disable descriptions must contain a ticketed comment or applicable state marker. */
        ticketedDisables?: string[];
      };
  /**
   * Accept the ticket from a test annotation as well: Playwright's `annotation` of the given type or
   * Vitest's `meta` key of that name, as in
   * `test.skip('title', { annotation: { type: 'issue', description: 'TRADE-123' } }, fn)`. One valid
   * annotation covers every state the test is in, and a describe's covers its tests. Defaults to
   * `{ type: 'issue' }`; `false` turns it off. Comments stay the form that works everywhere. With `only`,
   * a test or describe in Playwright or Vitest must carry its ticket in the annotation, which reaches the
   * test report; runtime skips and steps, which can't carry one, keep their comments.
   */
  annotations?: false | { type?: string; only?: boolean };
  /** Allow free text after the tickets, e.g. `// SKIP: TRADE-1 flaky on CI`. Off by default: details belong in the ticket. */
  allowNotes?: boolean;
  /**
   * When a tag state is on, report tags that can't be read: titles that aren't static text, and tags or
   * details objects imported from another module.
   */
  reportUnreadableTags?: boolean;
}

interface StateBase {
  name: string;
  marker: string;
  ticket: TicketMatcher;
}

/** A state is entered either through a modifier (`test.skip`) or through a configured tag, never both. */
export type StateDef = StateBase & ({ modifier: Modifier; tag?: undefined } | { tag: string; modifier?: undefined });

export type TagStateDef = Extract<StateDef, { tag: string }>;

export function isTagState(state: StateDef): state is TagStateDef {
  return state.tag !== undefined;
}

export interface ResolvedOptions {
  framework: Framework;
  testFunctions: Set<string>;
  fixtureImports: ReadonlyMap<string, string[]>;
  states: StateDef[];
  /** Tags besides the state tags whose case and spelling `consistent-tag-names` checks. */
  knownTags: string[];
  maxRetries: number;
  checkConfigRetries: boolean;
  reportUnreadableRetries: boolean;
  allowedSpecExclusions: ReadonlySet<string>;
  requireTicketForConditional: boolean;
  ticketsFromReasons: boolean;
  requireReasonForConditional: boolean;
  allowBlankLine: boolean;
  allowNotes: boolean;
  reportUnreadableTags: boolean;
  /**
   * How annotation tickets are accepted, for frameworks that have annotations: the type Playwright's
   * `annotation` must have and the Vitest `meta` key that holds the ticket.
   */
  annotations?: { type: string; only: boolean };
  /** Keywords checked by `require-ticket-in-comments`; empty when `comments: false`. */
  commentKeywords: string[];
  ticketedDisables: Set<string>;
  /**
   * Keywords that are ordinary work comments as well as markers (`FIXME`, `TODO` and any configured
   * comment keywords). A `// FIXME: refactor` with no ticket is a work comment, never a stray marker.
   */
  workCommentKeywords: Set<string>;
  /** Ticket format for comments: the shared default format. */
  commentTicket: TicketMatcher;
}

interface BuiltinDef {
  marker: string;
  enabled: boolean;
  modifier: Modifier;
}

const BUILTIN_STATES: Record<BuiltinStateName, BuiltinDef> = {
  skip: { marker: 'SKIP', modifier: 'skip', enabled: true },
  fixme: { marker: 'FIXME', modifier: 'fixme', enabled: true },
  fail: { marker: 'FAIL', modifier: 'fail', enabled: false },
  slow: { marker: 'SLOW', modifier: 'slow', enabled: false },
  todo: { marker: 'TODO', modifier: 'todo', enabled: true },
  retry: { marker: 'RETRY', modifier: 'retry', enabled: false },
};

export { ConfigError } from './errors.ts';

function toSpecs(spec: TicketSpec | TicketSpec[]): TicketSpec[] {
  return Array.isArray(spec) ? spec : [spec];
}

const cache = new WeakMap<object, ResolvedOptions>();
const EMPTY = {};

/**
 * Compiles `settings['test-governance']`. Every rule reads the same settings, so they always agree,
 * and the result is cached per settings object, so the rules share one compile.
 */
export function resolveOptions(settings: unknown): ResolvedOptions {
  const raw = (settings as Record<string, unknown> | undefined)?.[SETTINGS_KEY];
  if (raw === undefined) return compileOptions(EMPTY as GovernanceOptions);
  if (raw === null || typeof raw !== 'object') return compileOptions(raw as GovernanceOptions);
  const shared = raw as GovernanceOptions;
  let resolved = cache.get(shared);
  if (!resolved) {
    resolved = compileOptions(shared);
    cache.set(shared, resolved);
  }
  return resolved;
}

/** The options each ticket preset takes besides `preset`. */
const PRESET_OPTIONS: Record<TicketSpec['preset'], string[]> = {
  any: [],
  jira: ['projects', 'host'],
  github: ['host'],
  gitlab: ['host'],
  linear: ['teams'],
  'azure-devops': ['host'],
  trello: [],
  notion: ['prefixes', 'host'],
  asana: [],
  clickup: ['prefixes'],
  redmine: ['host'],
  monday: ['prefixes'],
  youtrack: ['projects', 'host'],
  basecamp: [],
  shortcut: [],
  openproject: ['host'],
  bugzilla: ['host'],
  phabricator: ['host'],
  rally: [],
  servicenow: ['prefixes'],
  plane: ['projects', 'host'],
  url: ['hosts'],
  numeric: ['minLength', 'maxLength'],
  pattern: ['pattern', 'flags'],
};

/**
 * Every preset that takes `host` requires a plain host name: a value with a scheme, port or path can never
 * match a URL hostname, so before 0.11.0 it silently rejected every link.
 */
const STRICT_HOST_PRESETS = new Set<TicketSpec['preset']>([
  'jira',
  'github',
  'gitlab',
  'azure-devops',
  'notion',
  'redmine',
  'youtrack',
  'openproject',
  'bugzilla',
  'phabricator',
  'plane',
]);

const PROJECT_RE = new RegExp(PROJECT_PATTERN);

/** Option values the schema allows for every preset but this one can't use. */
function ownOptionProblems(spec: TicketSpec, at: string): string[] {
  const problems: string[] = [];
  // The schema lets YouTrack's `4DM` through; Jira and Plane keys start with a letter and match nothing else.
  // A key the schema rejects, such as a lowercase one, is reported there.
  if ((spec.preset === 'jira' || spec.preset === 'plane') && Array.isArray(spec.projects)) {
    const tracker = spec.preset === 'jira' ? 'Jira' : 'Plane';
    for (const [i, key] of spec.projects.entries()) {
      if (typeof key === 'string' && PROJECT_RE.test(key) && !/^[A-Z][A-Z0-9_]+$/.test(key)) {
        problems.push(
          `${at}.projects[${i}] must start with a letter and have at least two characters, as ${tracker} keys do (got "${key}")`,
        );
      }
    }
  }
  const { host } = spec as { host?: unknown };
  if (STRICT_HOST_PRESETS.has(spec.preset) && typeof host === 'string' && !HOST_ENTRY_RE.test(host)) {
    problems.push(
      `${at}.host must be a host name such as tracker.example.com or *.example.com, with no scheme, port or path (got "${host}")`,
    );
  }
  if (spec.preset === 'url' && (spec as { hosts?: unknown }).hosts === undefined) {
    problems.push(`${at}.hosts is required by the "url" preset: the hosts its links may point to`);
  }
  if (spec.preset === 'servicenow' && (spec as { prefixes?: unknown }).prefixes === undefined) {
    problems.push(
      `${at}.prefixes is required by the "servicenow" preset: the record-number prefixes it accepts, such as STRY`,
    );
  }
  if (spec.preset === 'numeric') {
    const { minLength, maxLength = NUMERIC_MAX_LENGTH } = spec as { minLength?: unknown; maxLength?: unknown };
    if (typeof minLength === 'number' && typeof maxLength === 'number' && minLength > maxLength) {
      problems.push(
        spec.maxLength === undefined
          ? `${at}.minLength (${minLength}) is greater than the default maxLength (${maxLength}); set maxLength as well`
          : `${at}.minLength (${minLength}) is greater than maxLength (${maxLength})`,
      );
    }
  }
  if (spec.preset === 'pattern') {
    const { pattern, flags } = spec as { pattern?: unknown; flags?: unknown };
    if (pattern === undefined) {
      problems.push(`${at}.pattern is required: the "pattern" ticket preset needs a \`pattern\` regex string`);
    } else if (typeof pattern === 'string' && (flags === undefined || typeof flags === 'string')) {
      try {
        ticketPattern(pattern, flags);
      } catch (error) {
        problems.push(`${at}.pattern is not a valid regex: ${(error as Error).message}`);
      }
    }
  }
  return problems;
}

/** A spec the cross-field checks can read: an object whose `preset` names one of the presets. */
function isTicketSpec(spec: unknown): spec is TicketSpec {
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) return false;
  const { preset } = spec as { preset?: unknown };
  return typeof preset === 'string' && Object.hasOwn(PRESET_OPTIONS, preset);
}

/** Options set on a ticket spec that its preset ignores, such as `host` on the `any` preset. */
function presetProblems(ticket: TicketSpec | TicketSpec[] | undefined, path: string): string[] {
  if (!ticket) return [];
  const specs = Array.isArray(ticket) ? ticket : [ticket];
  return specs.flatMap((spec, index) => {
    if (!isTicketSpec(spec)) return [];
    const at = Array.isArray(ticket) ? `${path}[${index}]` : path;
    const allowed = PRESET_OPTIONS[spec.preset];
    const misplaced = Object.keys(spec)
      .filter(
        (key) => key !== 'preset' && (spec as Record<string, unknown>)[key] !== undefined && !allowed.includes(key),
      )
      .flatMap((key) => {
        const presets = Object.entries(PRESET_OPTIONS).filter(([, keys]) => keys.includes(key));
        // An option no preset defines is a typo, which the schema already reports with a suggestion.
        if (presets.length === 0) return [];
        return [
          `${at}.${key} is not an option of the "${spec.preset}" preset (it applies to ${presets.map(([name]) => `"${name}"`).join(', ')})`,
        ];
      });
    return [...misplaced, ...ownOptionProblems(spec, at)];
  });
}

/** Problems the schema can't express: options that belong to another preset, and reused state names. */
function crossFieldProblems(options: GovernanceOptions): string[] {
  // `options` comes from user settings, so at runtime it can be anything; the schema reports a non-object.
  const raw: unknown = options;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return [];
  const problems = presetProblems(options.ticket, 'ticket');
  const rawStates: unknown = options.states;
  if (typeof rawStates === 'object' && rawStates !== null && !Array.isArray(rawStates)) {
    for (const [name, override] of Object.entries(rawStates)) {
      if (!Object.hasOwn(BUILTIN_STATES, name)) continue;
      if (typeof override === 'object' && override !== null) {
        problems.push(...presetProblems((override as StateOverride).ticket, `states.${name}.ticket`));
      }
    }
  }
  // An unknown framework is the schema's to report.
  const name: unknown = options.framework;
  const framework =
    typeof name === 'string' && Object.hasOwn(FRAMEWORKS, name) ? FRAMEWORKS[name as FrameworkName] : undefined;
  if (framework && framework.annotations === undefined && options.annotations && options.annotations.only === true) {
    problems.push(
      `annotations.only needs a framework with annotations, "playwright" or "vitest" (got "${framework.name}")`,
    );
  }
  const rawCustomStates: unknown = options.customStates;
  if (typeof rawCustomStates === 'object' && rawCustomStates !== null && !Array.isArray(rawCustomStates)) {
    for (const [stateName, custom] of Object.entries(rawCustomStates)) {
      if ((custom as CustomState | undefined) === undefined) continue;
      if (stateName.trim() === '') {
        problems.push('customStates keys must be non-empty state names');
        continue;
      }
      if ((BUILTIN_STATE_NAMES as readonly string[]).includes(stateName)) {
        problems.push(
          `customStates.${stateName} reuses the name of the built-in "${stateName}" state; give it another name, or use states.${stateName} to change the built-in`,
        );
      }
      problems.push(...presetProblems((custom as CustomState | null)?.ticket, `customStates.${stateName}.ticket`));
    }
  }
  const rawFixtureImports: unknown = options.fixtureImports;
  if (typeof rawFixtureImports === 'object' && rawFixtureImports !== null && !Array.isArray(rawFixtureImports)) {
    for (const [source, names] of Object.entries(rawFixtureImports)) {
      if (names !== undefined && source.trim() === '') {
        problems.push('fixtureImports keys must be non-empty module specifiers');
      }
    }
  }
  return problems;
}

export function compileOptions(options: GovernanceOptions): ResolvedOptions {
  const schemaProblems = validate(options, optionsSchema);
  // The cross-field problems come first: a misplaced option is worth knowing even when a value next to it is
  // malformed, and both are about the same setting.
  const problems = [...crossFieldProblems(options), ...schemaProblems];
  if (problems.length > 0) {
    throw new ConfigError(`invalid options:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  }
  const framework = FRAMEWORKS[options.framework];
  const placeholders = options.placeholders ?? DEFAULT_PLACEHOLDERS;
  const defaultTicket = toSpecs(options.ticket ?? { preset: 'any' });
  const compile = (spec: TicketSpec | TicketSpec[] | undefined): TicketMatcher =>
    compileTicketSpec(spec === undefined ? defaultTicket : toSpecs(spec), placeholders);
  const defaultMatcher = compile(undefined);

  const states: StateDef[] = [];
  const overrides = options.states ?? {};
  for (const [name, def] of Object.entries(BUILTIN_STATES) as [BuiltinStateName, BuiltinDef][]) {
    const raw = Object.hasOwn(overrides, name) ? overrides[name] : undefined;
    const override: StateOverride = typeof raw === 'boolean' ? { enabled: raw } : (raw ?? {});
    const enabled = override.enabled ?? def.enabled;
    // Compiled even for a state that is off, so a mistake in its ticket format shows before it is turned on.
    const ticket = override.ticket === undefined ? defaultMatcher : compile(override.ticket);
    // A state the framework has no way to enter, such as `fixme` in Jest, stays off.
    if (!enabled || !framework.states.has(name)) continue;
    const base = { name, marker: override.marker ?? def.marker, ticket };
    states.push({ ...base, modifier: def.modifier });
  }

  for (const [name, custom] of Object.entries(options.customStates ?? {})) {
    if ((custom as CustomState | undefined) === undefined) continue;
    states.push({
      name,
      marker: custom.marker,
      tag: custom.when,
      ticket: custom.ticket === undefined ? defaultMatcher : compile(custom.ticket),
    });
  }

  const markers = new Set<string>();
  const tags = new Set<string>();
  for (const state of states) {
    if (markers.has(state.marker)) throw new ConfigError(`two states use the marker "${state.marker}".`);
    markers.add(state.marker);
    if (state.tag !== undefined) {
      const normalized = state.tag.toLowerCase();
      if (tags.has(normalized)) throw new ConfigError(`two states use the tag "${state.tag}".`);
      tags.add(normalized);
    }
  }

  const commentKeywords = options.comments === false ? [] : (options.comments?.keywords ?? DEFAULT_COMMENT_KEYWORDS);

  return {
    framework,
    testFunctions: new Set(options.testFunctions ?? framework.testFunctions),
    fixtureImports: new Map(
      (Object.entries(options.fixtureImports ?? {}) as [string, string[] | undefined][]).filter(
        (entry): entry is [string, string[]] => entry[1] !== undefined,
      ),
    ),
    states,
    knownTags: options.knownTags ?? [],
    maxRetries: options.maxRetries ?? 2,
    checkConfigRetries: options.checkConfigRetries ?? false,
    reportUnreadableRetries: options.reportUnreadableRetries ?? false,
    allowedSpecExclusions: new Set(options.allowedSpecExclusions),
    requireTicketForConditional: options.requireTicketForConditional ?? false,
    ticketsFromReasons: options.ticketsFromReasons ?? false,
    requireReasonForConditional: options.requireReasonForConditional ?? false,
    allowBlankLine: options.allowBlankLine ?? false,
    allowNotes: options.allowNotes ?? false,
    reportUnreadableTags: options.reportUnreadableTags ?? false,
    annotations:
      options.annotations === false
        ? undefined
        : { type: options.annotations?.type ?? 'issue', only: options.annotations?.only ?? false },
    commentKeywords,
    ticketedDisables: new Set(options.comments === false ? [] : options.comments?.ticketedDisables),
    workCommentKeywords: new Set([...DEFAULT_COMMENT_KEYWORDS, ...commentKeywords]),
    commentTicket: defaultMatcher,
  };
}
