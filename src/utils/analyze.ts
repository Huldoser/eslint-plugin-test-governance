import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import { isOtherRunner, RUNTIME_MODIFIERS, type Framework, type Modifier, type Root } from './frameworks.ts';
import type { ResolvedOptions, StateDef } from './options.ts';
import type { TicketCheck, TicketMatcher } from './tickets.ts';

type Node = TSESTree.Node;
type Comment = TSESTree.Comment;
type SourceCode = Readonly<TSESLint.SourceCode>;

const TEST: Root = { kind: 'test', modifiers: [] };
const DESCRIBE: Root = { kind: 'describe', modifiers: [] };
/** What a step's `TestStepInfo` can do at runtime: `step.skip()`. */
const STEP_INFO_METHODS = new Set(['skip']);
const MARKER_LINE_RE = /^\s*(?:\*\s*)?([A-Za-z][\w-]*)\s*:(.*)$/;
const DIRECTIVE_RE = /^\s*(eslint-disable-next-line|eslint-disable-line|eslint-disable|eslint-enable)(?=\s|$)/;
// ESLint splits a directive's description off at the first run of two or more dashes between spaces.
const DESCRIPTION_SEPARATOR_RE = /\s-{2,}\s/;
const TAG_RE = /(?<![\w@])@[\w-]+/g;

interface MarkerTicket {
  text: string;
  result: TicketCheck;
}

export interface Marker {
  comment: Comment;
  /** The keyword as written, e.g. `SKIP` or `skip`. */
  keyword: string;
  /** Set when the keyword is exactly a state's marker. */
  state?: StateDef;
  /** Set when the keyword matches a state's marker only when case is ignored. */
  caseOf?: StateDef;
  tickets: MarkerTicket[];
  /** Text after the last ticket, such as a note or a stray separator, with its source range. */
  extra?: { text: string; range: TSESTree.Range };
  /** The index of the marker's line in `commentLines(comment)`. */
  line: number;
  /** Where the keyword starts in the source. */
  keywordStart: number;
}

/** A marker whose keyword is exactly a state's marker. */
export type StateMarker = Marker & { state: StateDef };

export function isStateMarker(marker: Marker): marker is StateMarker {
  return marker.state !== undefined;
}

export interface Directive {
  kind: 'eslint-disable-next-line' | 'eslint-disable-line' | 'eslint-disable' | 'eslint-enable';
  /** The rules it names; none means every rule. */
  rules: string[];
  /** Where ` -- ` starts in the comment's value and where the description after it starts. */
  description?: { separator: number; start: number };
}

/** The ESLint directive a comment holds, read the way ESLint reads it, or undefined for any other comment. */
export function directiveOf(comment: Comment): Directive | undefined {
  const kind = DIRECTIVE_RE.exec(comment.value)?.[1] as Directive['kind'] | undefined;
  // ESLint reads `eslint-disable` and `eslint-enable` only from block comments.
  if (kind === undefined || (comment.type === 'Line' && !kind.endsWith('-line'))) return undefined;
  const separator = DESCRIPTION_SEPARATOR_RE.exec(comment.value);
  const rules = comment.value
    .slice(0, separator?.index)
    .trim()
    .slice(kind.length)
    .split(',')
    .map((rule) => rule.trim())
    .filter(Boolean);
  if (!separator) return { kind, rules };
  return { kind, rules, description: { separator: separator.index, start: separator.index + separator[0].length } };
}

// A call at the start of a comment line, as `test('...'`, `test.describe.skip(` or `await test.step(`. Code has
// no space before a call's `(`, and a sentence such as `// it (see above) ...` has one. An empty call, as
// `test.skip()`, changes a test at runtime and declares none.
const COMMENTED_CALL_RE =
  /^(\s*(?:\*\s*)?)(?:await\s+)?([A-Za-z_$][\w$]*)((?:\.[A-Za-z_$][\w$]*)*)(?:<[^>\n]+>)?(\((?!\))|`)/;

/**
 * Blocks of comments that hold a test or describe written out as code: comments on consecutive lines with
 * no code before them, one of whose lines starts with a call of `names` whose members all declare tests,
 * as `test.describe.skip(`, unlike `test.use(`. A JSDoc comment is documentation, so a test in its example
 * doesn't count.
 */
function findCommentedOutTests(
  sourceCode: SourceCode,
  comments: Comment[],
  names: ReadonlySet<string>,
  members: ReadonlySet<string>,
  states: StateDef[],
): { found: CommentedOutTest[]; comments: Set<Comment> } {
  const blocks: Comment[][] = [];
  for (const comment of comments) {
    const directive = directiveOf(comment);
    if (directive?.kind === 'eslint-disable' || directive?.kind === 'eslint-enable') continue;
    if (sourceCode.getTokenBefore(comment)?.loc.end.line === comment.loc.start.line) continue;
    const block = blocks.at(-1);
    const last = block?.at(-1);
    if (
      block &&
      last &&
      comment.loc.start.line === last.loc.end.line + 1 &&
      sourceCode.getTokensBetween(last, comment, { includeComments: false }).length === 0
    ) {
      block.push(comment);
    } else {
      blocks.push([comment]);
    }
  }
  const found: CommentedOutTest[] = [];
  const claimed = new Set<Comment>();
  for (const block of blocks) {
    const range = block
      .filter((comment) => comment.type === 'Line' || !comment.value.startsWith('*'))
      .flatMap(commentLines)
      .flatMap(({ text, start }): TSESTree.Range[] => {
        const match = COMMENTED_CALL_RE.exec(text);
        const parts = match === null ? [] : match[3].split('.').slice(1);
        const declares =
          match !== null &&
          names.has(match[2]) &&
          parts.every((member) => members.has(member)) &&
          (match[4] !== '`' || parts.at(-1) === 'each');
        return declares ? [[start + match[1].length, start + text.trimEnd().length]] : [];
      })
      .at(0);
    if (range === undefined) continue;
    for (const comment of block) claimed.add(comment);
    const markers = block
      .flatMap((comment) => parseMarkers(comment, states))
      // Ignore lowercase matches inside the commented-out test body (such as `{ skip: true }`).
      .filter((marker) => marker.state !== undefined || marker.keywordStart < range[0]);
    found.push({ range, markers });
  }
  return { found, comments: claimed };
}

interface Region {
  start: number;
  end: number;
  comment: Comment;
  markers: Marker[];
}

/**
 * The `eslint-disable` block comments with a description, each with the part of the file it covers: up
 * to the `eslint-enable` of one of its rules or of every rule, or the end of the file.
 */
function disableRegions(comments: Comment[], states: StateDef[]): Region[] {
  const directives = comments.flatMap((comment) => {
    const directive = directiveOf(comment);
    return directive ? [{ comment, ...directive }] : [];
  });
  return directives.flatMap((open, i): Region[] => {
    if (open.kind !== 'eslint-disable' || open.description === undefined) return [];
    const close = directives
      .slice(i + 1)
      .find(
        (d) =>
          d.kind === 'eslint-enable' &&
          (d.rules.length === 0 || open.rules.length === 0 || d.rules.some((r) => open.rules.includes(r))),
      );
    const markers = parseMarkers(open.comment, states);
    return [{ start: open.comment.range[1], end: close?.comment.range[0] ?? Infinity, comment: open.comment, markers }];
  });
}

export interface TagOccurrence {
  tag: string;
  /** Where to report the tag: the text it is written in, or the name it comes from, as `Tags.NEW`. */
  node: Node;
  /** Location override for file-level tag comments such as Vitest's `// @module-tag`. */
  loc?: TSESTree.SourceLocation;
  /**
   * Where the tag is written in the source. Unset when it comes from a constant, or when an escape such
   * as `\u002D` comes before the tag or inside it, since the source then no longer lines up with the title.
   */
  range?: TSESTree.Range;
  /** Set for a Vitest tag name such as `'flaky'` in `tags`, which is written without its `@`. */
  plain?: true;
}

interface StateSource {
  state: StateDef;
  /** False for conditional skips unless `requireTicketForConditional` is set. */
  required: boolean;
  /**
   * Set for a conditional state: whether something says why, a comment above it or its test, the reason its
   * call takes, or one its option gives.
   */
  reasoned?: boolean;
  /** A readable native reason in a supported runtime call, available as an opt-in ticket fallback. */
  reasonTicket?: { node: Node; text: string };
}

export interface Subject {
  kind: 'test' | 'describe' | 'step' | 'runtime' | 'file-tag';
  node: TSESTree.CallExpression;
  /** Location override for subjects without a call expression, such as file-level tag comments. */
  loc?: TSESTree.SourceLocation;
  /** The node the marker comment block sits above. */
  anchor: Node;
  parent?: Subject;
  /** States that start on this node: its modifier, its own tags, or a runtime call. */
  states: StateSource[];
  /** Names of states this node gets from enclosing describes. */
  inherited: Set<string>;
  /** Names of states added by runtime calls directly inside this test or describe. */
  runtimeStates: Set<string>;
  /** Whether the comment block above this node holds any text, an `eslint-disable` description included. */
  commented: boolean;
  /** Every tag written on this node, known or not. */
  tags: TagOccurrence[];
  /** Tag values, or a whole details object, on this node that can't be read, as `{ tag: TAGS.NEW }` with `TAGS` imported. */
  unreadTags: Node[];
  /**
   * States this node may be in without the code showing it: tag states when tags can't be read, and
   * Vitest's option states when its options object can't. Includes those of enclosing describes.
   */
  unknownStates: Set<string>;
  /**
   * States of other subjects whose comment block is this one's, as a test that is the arrow body of a
   * describe, `describe('d', () => test.skip(...))`, so a marker for them isn't left over here.
   */
  sharedStates: Set<string>;
  markers: Marker[];
  /** Markers of the `eslint-disable` regions this node is in, other than those in its own block. */
  regionMarkers: Marker[];
  /** Tickets read from annotations of the configured type on this call, with the node to report at. */
  annotationTickets: { text: string; node: Node }[];
  /** Annotation values of the configured type on this call whose ticket can't be read. */
  unreadTickets: Node[];
  dynamicTitle: boolean;
  /** For a runtime function such as Jasmine's `pending()`, its name; messages call the others by their state. */
  functionName?: string;
}

/** A block of comments holding a test or describe written out as code, as `// test('places an order', ...)`. */
export interface CommentedOutTest {
  /** The first line that is a commented-out test or describe, without the comment's leading space or `*`. */
  range: TSESTree.Range;
  /** The markers anywhere in the block. */
  markers: Marker[];
}

export interface Analysis {
  subjects: Subject[];
  /** Direct Cypress handlers that unconditionally suppress uncaught application errors. */
  errorSuppressions: { node: TSESTree.CallExpression; comments: Comment[] }[];
  serialGroups: { node: TSESTree.CallExpression; comments: Comment[] }[];
  /** Statically readable native retry counts, collected even when retry ticketing is off. */
  retryCounts: { node: Node; count: number | undefined; wholeFile: boolean }[];
  /** Markers that are not in the comment block of any test, describe or runtime call. */
  detachedMarkers: StateMarker[];
  /** Markers of `eslint-disable` regions that cover tests, none of them in the marker's state. */
  idleRegionMarkers: StateMarker[];
  /** Commented-out tests; their comments are left out of the comment blocks of the tests around them. */
  commentedOutTests: CommentedOutTest[];
  /** Whether the file uses the test framework at all: an import from it or a call to a test function. */
  isTestFile: boolean;
}

export type Evaluation =
  | { kind: 'ok' }
  | { kind: 'missing' }
  | { kind: 'case'; marker: Marker }
  | { kind: 'no-ticket'; marker: Marker }
  | { kind: 'bad-ticket'; marker: Marker; ticket: MarkerTicket };

interface Chain {
  root: TSESTree.Identifier | TSESTree.CallExpression | TSESTree.MetaProperty;
  path: string[];
  /** The first argument of each member called to build the function: `isMobile` in `test.skipIf(isMobile)`. */
  args: [member: string, argument: Node | undefined][];
}

/**
 * A name for what can change a test's state at runtime: a parameter such as `testInfo`, a step's
 * `TestStepInfo` or Vitest's test context, with its methods, one of those methods taken out of it, as
 * `skip` in Vitest's `({ skip }) => ...`, or a runtime function such as Jasmine's `pending`.
 */
type InfoName = {
  name: string;
  /** The parameter binding, so a nested variable with the same name isn't a test context. */
  binding?: TSESTree.Identifier;
  /** Arguments supplied before the call by a bound runtime method. */
  boundArgs?: TSESTree.CallExpressionArgument[];
  /** The step a `TestStepInfo` belongs to. Unset for the others, which act on the whole test. */
  step?: Subject;
  /** The test whose context this binding represents, including inside nested subtests. */
  owner?: Subject;
  /** For a runtime function, its own name, as `pending` also when imported as `pend`, and how it is reached. */
  runtimeFunction?: { name: string; imported: boolean };
} & ({ methods: ReadonlySet<string>; method?: undefined } | { method: string; methods?: undefined });

/** The names a parameter gives to runtime info: `testInfo`, or `skip` in `({ skip }) => ...`. */
function infoNames(param: TSESTree.Parameter | undefined, methods: ReadonlySet<string>, step?: Subject): InfoName[] {
  const target = param?.type === 'AssignmentPattern' ? param.left : param;
  if (target?.type === 'Identifier') return [{ name: target.name, binding: target, methods, step }];
  if (target?.type !== 'ObjectPattern') return [];
  return target.properties.flatMap((prop): InfoName[] => {
    if (prop.type !== 'Property') return [];
    const value = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
    if (value.type !== 'Identifier') return [];
    const method = propertyName(prop);
    return method !== undefined && methods.has(method) ? [{ name: value.name, binding: value, method, step }] : [];
  });
}

function memberName(node: TSESTree.MemberExpression): string | undefined {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  const property = unwrap(node.property);
  if (property.type === 'Literal' && typeof property.value === 'string') return property.value;
  return undefined;
}

/** The key a member expression reads, including an array index as in `TAGS[1]`. */
function memberKey(node: TSESTree.MemberExpression): string | undefined {
  const property = unwrap(node.property);
  if (property.type === 'Literal' && typeof property.value === 'number') return String(property.value);
  return memberName(node);
}

/**
 * The name a callee starts from and the members after it: `['describe', 'skip']` for
 * `test.describe.skip`. A member called to build the function, as `each` in `test.each(table)` or
 * ``test.each`...` ``, is written with parentheses: `['skip', 'each()']` for `test.skip.each(table)`.
 */
function chainOf(node: Node, factories: ReadonlySet<string>): Chain | undefined {
  const path: string[] = [];
  const args: Chain['args'] = [];
  let current = unwrap(node);
  for (;;) {
    if (current.type === 'MemberExpression') {
      const name = memberName(current);
      if (name === undefined) return undefined;
      path.unshift(name);
      current = unwrap(current.object);
      continue;
    }
    const rawFactory =
      current.type === 'CallExpression'
        ? current.callee
        : current.type === 'TaggedTemplateExpression'
          ? current.tag
          : undefined;
    const factory = rawFactory && unwrap(rawFactory);
    if (factory?.type !== 'MemberExpression') break;
    const name = memberName(factory);
    if (name === undefined || !factories.has(name)) break;
    path.unshift(`${name}()`);
    if (current.type === 'CallExpression') args.push([`${name}()`, current.arguments.at(0)]);
    current = unwrap(factory.object);
  }
  return current.type === 'Identifier' || current.type === 'CallExpression' || current.type === 'MetaProperty'
    ? { root: current, path, args }
    : undefined;
}

/** Whether `node` is Vitest's in-source test handle `import.meta.vitest`. */
function isImportMetaVitest(node: Node): boolean {
  const value = unwrap(node);
  return (
    value.type === 'MemberExpression' &&
    value.object.type === 'MetaProperty' &&
    value.object.meta.name === 'import' &&
    value.object.property.name === 'meta' &&
    memberName(value) === 'vitest'
  );
}

function unwrap(node: Node): Node {
  let current = node;
  while (
    current.type === 'ChainExpression' ||
    current.type === 'TSAsExpression' ||
    current.type === 'TSNonNullExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSTypeAssertion' ||
    current.type === 'TSInstantiationExpression' ||
    current.type === 'SequenceExpression'
  ) {
    current =
      current.type === 'SequenceExpression' ? current.expressions[current.expressions.length - 1] : current.expression;
  }
  return current;
}

function asFunction(
  node: Node | undefined,
): TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression | undefined {
  const value = node && unwrap(node);
  return value?.type === 'ArrowFunctionExpression' || value?.type === 'FunctionExpression' ? value : undefined;
}

export function isFunction(node: Node | undefined): boolean {
  return asFunction(node) !== undefined;
}

interface RuntimeFunction {
  name: string;
  modifier: Modifier;
}

interface TestNames {
  usesModule: boolean;
  /** Names that refer to the framework's test functions, with what each one is. */
  roots: Map<string, Root>;
  rootOf: (id: TSESTree.Identifier) => Root | undefined;
  /** Names bound to a whole framework module, as in `import * as pw`, whose `test` is `pw.test`. */
  modules: Set<string>;
  /** Names imported as `mergeTests` (Playwright). */
  mergeTests: Set<string>;
  /** Root kind used for configured `fixtureImports`. */
  fixtureRoot: Root;
  /** Names imported for the framework's runtime functions, as `pend` in `import { pending as pend }`. */
  runtime: Map<string, RuntimeFunction>;
}

/** Collects the top-level names that refer to the framework's test functions or to its module. */
function collectTestNames(
  sourceCode: SourceCode,
  { framework, testFunctions, fixtureImports }: ResolvedOptions,
): TestNames {
  const program = sourceCode.ast;
  /** The framework's `test` function, which is also its module when `moduleIsDefault`. */
  const testRoot = framework.defaultExport ?? TEST;
  const roots = new Map(framework.globals);
  for (const name of testFunctions) roots.set(name, testRoot);
  const fixtureNames = new Set<string>();
  const rootOf = (id: TSESTree.Identifier): Root | undefined =>
    fixtureNames.has(id.name) && declaredWhere(sourceCode, id) !== 'top' ? undefined : roots.get(id.name);
  const runtime = new Map<string, RuntimeFunction>();
  const modules = new Set<string>();
  let usesModule = false;
  const mergeTests = new Set<string>();
  /** Names bound to another test runner, such as `ava` in `import ava from 'ava'`. */
  const others = new Set<string>();
  /** The member name of `pw.test` or `pw.mergeTests` on a framework module. */
  const moduleMember = (node: Node): string | undefined =>
    node.type === 'MemberExpression' && node.object.type === 'Identifier' && modules.has(node.object.name)
      ? memberName(node)
      : undefined;
  /**
   * What a member of a test function is: `it.skip` is `it` in the skip state, and node:test's
   * `test.describe` is the `describe` export, since its module is also its `test`.
   */
  const memberRoot = (object: Root, name: string): Root | undefined => {
    if (name === 'describe' && framework.playwright) return DESCRIBE;
    if (framework.defaultExport !== undefined && object === framework.defaultExport) {
      const exported = framework.exports.get(name);
      if (exported !== undefined) return exported;
    }
    const effect = framework.effects.get(name);
    if (effect !== undefined && effect.when === undefined) {
      return { ...object, modifiers: [...object.modifiers, name] };
    }
    return undefined;
  };
  /** The test function an expression is, such as `base.extend({...})`, `mergeTests(a, b)` or `it.skip`. */
  const resolve = (node: Node): Root | undefined => {
    const target = unwrap(node);
    if (target.type === 'Identifier') return isReassigned(sourceCode, target) ? undefined : rootOf(target);
    const member = moduleMember(target);
    if (member !== undefined) return framework.exports.get(member);
    if (target.type === 'MemberExpression') {
      const object = resolve(target.object);
      const name = memberName(target);
      return object === undefined || name === undefined ? undefined : memberRoot(object, name);
    }
    if (target.type !== 'CallExpression') return undefined;
    // mergeTests(dbTest, a11yTest) or pw.mergeTests(dbTest, a11yTest)
    if (target.callee.type === 'Identifier') return mergeTests.has(target.callee.name) ? testRoot : undefined;
    if (target.callee.type !== 'MemberExpression') return undefined;
    if (moduleMember(target.callee) === 'mergeTests') return testRoot;
    return memberName(target.callee) === 'extend' ? resolve(target.callee.object) : undefined;
  };
  // require('node:test'), ava, ava.serial or `ava as TestFn<Context>`
  const isOtherFramework = (node: Node): boolean => {
    const target = unwrap(node);
    const source = requireSource(target);
    if (source !== undefined) return isOtherRunner(framework, source);
    if (target.type === 'Identifier') return others.has(target.name);
    return target.type === 'MemberExpression' && isOtherFramework(target.object);
  };
  const setOther = (name: string): void => {
    roots.delete(name);
    others.add(name);
  };
  /** Takes `name` for the runtime function `imported`, as in `const { pending: pend } = require('jasmine-core')`. */
  const bindRuntime = (name: string, imported: string | undefined): void => {
    const modifier = imported === undefined ? undefined : framework.runtimeFunctions.get(imported);
    if (imported !== undefined && modifier !== undefined) runtime.set(name, { name: imported, modifier });
  };

  /** Whether `node` derives from an imported fixture, so local parameters shadowing an alias stay ignored. */
  const isFixtureExpr = (node: Node): boolean => {
    const target = unwrap(node);
    if (target.type === 'Identifier')
      return fixtureNames.has(target.name) && declaredWhere(sourceCode, target) === 'top';
    if (target.type === 'MemberExpression') return isFixtureExpr(target.object);
    return target.type === 'CallExpression' &&
      target.callee.type === 'MemberExpression' &&
      memberName(target.callee) === 'extend'
      ? isFixtureExpr(target.callee.object)
      : false;
  };
  const fixtureRoot = framework.exports.get('test') ?? testRoot;

  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration') {
      if (statement.importKind === 'type') continue;
      const source = statement.source.value;
      const valueSpecifiers = statement.specifiers.filter(
        (spec) => spec.type !== 'ImportSpecifier' || spec.importKind !== 'type',
      );
      if (isOtherRunner(framework, source)) {
        for (const spec of valueSpecifiers) setOther(spec.local.name);
      } else if (framework.ownsModule(source)) {
        if (valueSpecifiers.length > 0 || statement.specifiers.length === 0) usesModule = true;
        for (const spec of valueSpecifiers) {
          const local = spec.local.name;
          if (spec.type === 'ImportNamespaceSpecifier') modules.add(local);
          else if (spec.type === 'ImportDefaultSpecifier') {
            if (framework.defaultExport) roots.set(local, framework.defaultExport);
            // `import test from 'node:test'` also has `test.describe`, and `import mocha from 'mocha'` has `mocha.it`.
            if (framework.moduleIsDefault) modules.add(local);
          } else {
            const root = framework.exports.get(importedName(spec));
            bindRuntime(local, importedName(spec));
            if (root) roots.set(local, root);
            else if (importedName(spec) === 'mergeTests') mergeTests.add(local);
          }
        }
      } else {
        const exports = fixtureImports.get(source);
        if (exports) {
          for (const spec of valueSpecifiers) {
            const name =
              spec.type === 'ImportSpecifier'
                ? importedName(spec)
                : spec.type === 'ImportDefaultSpecifier'
                  ? 'default'
                  : undefined;
            if (name !== undefined && exports.includes(name)) {
              usesModule = true;
              fixtureNames.add(spec.local.name);
              roots.set(spec.local.name, fixtureRoot);
            }
          }
        }
      }
      continue;
    }
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const declarator of declaration.declarations) {
      const init = declarator.init && unwrap(declarator.init);
      if (!init) continue;
      if (declarator.id.type === 'Identifier') {
        const name = declarator.id.name;
        // `const t = base.extend({...})`, `const t = mergeTests(a, b)` or a plain alias, `const t = base`.
        const root = resolve(init);
        if (root) {
          roots.set(name, root);
          if (isFixtureExpr(init)) fixtureNames.add(name);
        }
        // `const test = require('node:test')` is another runner's `test`, like an import from it.
        else if (isOtherFramework(init)) setOther(name);
        else {
          // `const mocha = require('mocha')`, used as `mocha.it`, or `const pw = require('@playwright/test')`,
          // which is `test` itself, as `require('node:test')` is.
          const source = requireSource(init);
          const memberSource = init.type === 'MemberExpression' ? requireSource(unwrap(init.object)) : undefined;
          const memberExport = memberSource !== undefined ? memberName(init as TSESTree.MemberExpression) : undefined;
          if (source !== undefined && framework.ownsModule(source)) {
            usesModule = true;
            modules.add(name);
            if (framework.moduleIsDefault && framework.defaultExport) roots.set(name, framework.defaultExport);
          } else if (source !== undefined && fixtureImports.get(source)?.includes('default')) {
            usesModule = true;
            fixtureNames.add(name);
            roots.set(name, fixtureRoot);
          } else if (
            memberSource !== undefined &&
            memberExport !== undefined &&
            fixtureImports.get(memberSource)?.includes(memberExport)
          ) {
            usesModule = true;
            fixtureNames.add(name);
            roots.set(name, fixtureRoot);
          } else if (
            (framework.name === 'vitest' && isImportMetaVitest(init)) ||
            (init.type === 'Identifier' && modules.has(init.name) && !isReassigned(sourceCode, init))
          ) {
            if (framework.name === 'vitest' && isImportMetaVitest(init)) usesModule = true;
            modules.add(name);
          }
        }
      } else if (declarator.id.type === 'ObjectPattern') {
        // `const { describe } = test` and `const { skip } = it`, used as `describe.skip(...)`.
        const base = resolve(init);
        if (base !== undefined) {
          const fromModule = init.type === 'Identifier' && modules.has(init.name) && !isReassigned(sourceCode, init);
          for (const prop of declarator.id.properties) {
            if (prop.type !== 'Property' || prop.value.type !== 'Identifier') continue;
            const name = propertyName(prop);
            if (name === undefined) continue;
            const root = memberRoot(base, name);
            if (root) roots.set(prop.value.name, root);
            else if (fromModule && name === 'mergeTests') mergeTests.add(prop.value.name);
          }
          continue;
        }
        const source = requireSource(init);
        const other = (source !== undefined && isOtherRunner(framework, source)) || isOtherFramework(init);
        const fixtureExports = source !== undefined ? fixtureImports.get(source) : undefined;
        const ownModule =
          (source !== undefined && framework.ownsModule(source)) ||
          (framework.name === 'vitest' && isImportMetaVitest(init)) ||
          (init.type === 'Identifier' && modules.has(init.name) && !isReassigned(sourceCode, init));
        if (!other && source === undefined && !ownModule) continue;
        if (ownModule) usesModule = true;
        for (const prop of declarator.id.properties) {
          if (prop.type !== 'Property' || prop.value.type !== 'Identifier') continue;
          if (other) setOther(prop.value.name);
          else if (ownModule) {
            const name = propertyName(prop);
            const root = framework.exports.get(name ?? '');
            bindRuntime(prop.value.name, name);
            if (root) roots.set(prop.value.name, root);
            else if (name === 'mergeTests') mergeTests.add(prop.value.name);
          } else if (fixtureExports !== undefined) {
            const name = propertyName(prop);
            if (name !== undefined && fixtureExports.includes(name)) {
              usesModule = true;
              fixtureNames.add(prop.value.name);
              roots.set(prop.value.name, fixtureRoot);
            }
          }
        }
      }
    }
  }
  return { roots, rootOf, modules, mergeTests, fixtureRoot, runtime, usesModule };
}

/** The name a property key spells out: `test` in `{ test }`, `{ 'test': t }` or `{ ['test']: t }`. */
function propertyName(prop: TSESTree.Property): string | undefined {
  if (!prop.computed && prop.key.type === 'Identifier') return prop.key.name;
  const key = unwrap(prop.key);
  return key.type === 'Literal' && typeof key.value === 'string' ? key.value : undefined;
}

function importedName(spec: TSESTree.ImportSpecifier): string {
  return spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value;
}

/** The module name of `require('...')`, or undefined for anything else. */
function requireSource(node: Node): string | undefined {
  if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'require')
    return undefined;
  const first = node.arguments.at(0);
  return first?.type === 'Literal' && typeof first.value === 'string' ? first.value : undefined;
}

/**
 * Where the file declares what `id` refers to: `inside` a function or block, a parameter included, at the
 * `top` level, or nowhere, for a `global`.
 */
function declaredWhere(sourceCode: SourceCode, id: TSESTree.Identifier): 'inside' | 'top' | 'global' {
  for (let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name);
    if (!variable) continue;
    if (scope.block.type !== 'Program') return 'inside';
    return variable.defs.length > 0 ? 'top' : 'global';
  }
  return 'global';
}

/** The variable a name resolves to, walking out through the enclosing scopes. */
function declaredVariable(sourceCode: SourceCode, id: TSESTree.Identifier): TSESLint.Scope.Variable | undefined {
  for (let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name);
    if (variable) return variable;
  }
  return undefined;
}

const reassignedBindings = new WeakMap<TSESLint.Scope.Variable, boolean>();

/** Whether the binding has writes beyond its initial declaration. */
function isReassigned(sourceCode: SourceCode, id: TSESTree.Identifier): boolean {
  const variable = declaredVariable(sourceCode, id);
  if (variable === undefined) return false;
  const cached = reassignedBindings.get(variable);
  if (cached !== undefined) return cached;
  const written = variable.references.some((reference) => reference.isWrite() && !reference.init);
  reassignedBindings.set(variable, written);
  return written;
}

const mutatedBindings = new WeakMap<TSESLint.Scope.Variable, Map<number, boolean>>();
const checkingMutations = new Set<TSESLint.Scope.Variable>();
const ARRAY_MUTATORS = new Set(['copyWithin', 'fill', 'pop', 'push', 'reverse', 'shift', 'sort', 'splice', 'unshift']);
const OBJECT_MUTATORS = new Set(['assign', 'defineProperty', 'defineProperties']);
const REFLECT_MUTATORS = new Set(['set', 'deleteProperty', 'defineProperty']);

/** A primitive snapshot cannot carry a mutable reference back to its source object. */
function isPrimitiveValue(sourceCode: SourceCode, node: Node): boolean {
  const own = unwrap(node);
  const value = constantValue(sourceCode, own) ?? own;
  return (
    value.type === 'TemplateLiteral' ||
    (value.type === 'Literal' && (value.value === null || typeof value.value !== 'object'))
  );
}

/** Rest bindings copy their container; selected properties retain only references to their children. */
function bindingMutationDepth(
  sourceCode: SourceCode,
  binding: TSESTree.Identifier,
  pattern: Node,
  initial: number,
): number {
  if (binding === pattern) return initial;
  const ancestors = sourceCode.getAncestors(binding);
  const path = [...ancestors.slice(ancestors.indexOf(pattern) + 1), binding];
  let parent = pattern;
  let depth = initial;
  for (const node of path) {
    if (parent.type === 'RestElement') depth = Math.max(2, depth);
    if (
      (parent.type === 'Property' && parent.parent.type === 'ObjectPattern' && parent.value === node) ||
      (parent.type === 'ArrayPattern' && node.type !== 'RestElement')
    )
      depth = Math.max(1, depth - 1);
    parent = node;
  }
  return depth;
}

function patternIdentifiers(node: Node): TSESTree.Identifier[] {
  if (node.type === 'Identifier') return [node];
  if (node.type === 'AssignmentPattern') return patternIdentifiers(node.left);
  if (node.type === 'RestElement') return patternIdentifiers(node.argument);
  if (node.type === 'ArrayPattern')
    return node.elements.flatMap((element) => (element === null ? [] : patternIdentifiers(element)));
  if (node.type === 'ObjectPattern')
    return node.properties.flatMap((prop) => patternIdentifiers(prop.type === 'Property' ? prop.value : prop));
  return [];
}

/** Whether a binding's object is written through a property, an array mutator or a local alias. */
function isMutated(sourceCode: SourceCode, id: TSESTree.Identifier, minimumDepth = 1): boolean {
  const variable = declaredVariable(sourceCode, id);
  if (variable === undefined || checkingMutations.has(variable)) return false;
  const cached = mutatedBindings.get(variable)?.get(minimumDepth);
  if (cached !== undefined) return cached;
  checkingMutations.add(variable);
  let written: boolean;
  try {
    written = variable.references.some((reference) => {
      let value: Node = reference.identifier;
      let parent = value.parent;
      let depth = minimumDepth;
      while (parent.type !== 'Program') {
        if (parent.type === 'MemberExpression' && parent.object === value) {
          depth--;
          value = parent;
        } else if (unwrap(parent) === unwrap(value)) {
          value = parent;
        } else if (
          parent.type === 'ConditionalExpression' &&
          (parent.consequent === value || parent.alternate === value)
        ) {
          const selected = booleanOf(sourceCode, parent.test, [], true);
          if (selected !== undefined && (selected ? parent.alternate : parent.consequent) === value) return false;
          if (isPrimitiveValue(sourceCode, value)) return false;
          value = parent;
        } else if (parent.type === 'LogicalExpression' && (parent.left === value || parent.right === value)) {
          if (isPrimitiveValue(sourceCode, value)) return false;
          value = parent;
        } else if (
          parent.type === 'SpreadElement' &&
          (parent.parent.type === 'ObjectExpression' || parent.parent.type === 'ArrayExpression')
        ) {
          if (isPrimitiveValue(sourceCode, value)) return false;
          depth = Math.max(2, depth);
          value = parent.parent;
        } else if (
          (parent.type === 'Property' && parent.value === value && parent.parent.type === 'ObjectExpression') ||
          parent.type === 'ArrayExpression'
        ) {
          if (isPrimitiveValue(sourceCode, value)) return false;
          depth = Math.max(1, depth) + 1;
          value = parent.type === 'Property' ? parent.parent : parent;
        } else break;
        parent = value.parent;
      }
      if (parent.type === 'VariableDeclarator' && parent.init === value) {
        if (isPrimitiveValue(sourceCode, value)) return false;
        return patternIdentifiers(parent.id).some((binding) =>
          isMutated(sourceCode, binding, bindingMutationDepth(sourceCode, binding, parent.id, Math.max(1, depth))),
        );
      }
      if ((parent.type === 'AssignmentExpression' || parent.type === 'AssignmentPattern') && parent.right === value) {
        if (isPrimitiveValue(sourceCode, value)) return false;
        return patternIdentifiers(parent.left).some((binding) =>
          isMutated(sourceCode, binding, bindingMutationDepth(sourceCode, binding, parent.left, Math.max(1, depth))),
        );
      }
      if (parent.type === 'CallExpression' && parent.arguments[0] === value) {
        const callee = unwrap(parent.callee);
        if (
          callee.type === 'MemberExpression' &&
          callee.object.type === 'Identifier' &&
          declaredWhere(sourceCode, callee.object) === 'global'
        ) {
          const methods =
            callee.object.name === 'Object'
              ? OBJECT_MUTATORS
              : callee.object.name === 'Reflect'
                ? REFLECT_MUTATORS
                : undefined;
          if (depth <= 1 && methods?.has(memberName(callee) ?? '')) return true;
        }
      }
      const member = unwrap(value);
      if (member.type !== 'MemberExpression') return false;
      return (
        depth <= 0 &&
        ((parent.type === 'AssignmentExpression' && parent.left === value) ||
          (parent.type === 'AssignmentPattern' && parent.left === value) ||
          parent.type === 'ArrayPattern' ||
          parent.type === 'RestElement' ||
          (parent.type === 'Property' && parent.value === value && parent.parent.type === 'ObjectPattern') ||
          ((parent.type === 'ForOfStatement' || parent.type === 'ForInStatement') && parent.left === value) ||
          parent.type === 'UpdateExpression' ||
          (parent.type === 'UnaryExpression' && parent.operator === 'delete') ||
          (parent.type === 'CallExpression' && parent.callee === value && ARRAY_MUTATORS.has(memberName(member) ?? '')))
      );
    });
  } finally {
    checkingMutations.delete(variable);
  }
  // Only cache a negative result at the top level; nested cycle-cuts (direct or indirect) can hide a reachable mutation.
  if (written || checkingMutations.size === 0) {
    const depths = mutatedBindings.get(variable) ?? new Map<number, boolean>();
    depths.set(minimumDepth, written);
    mutatedBindings.set(variable, depths);
  }
  return written;
}

/**
 * Whether `id` refers to a variable or function declared inside a function or block, such as a local
 * helper that happens to be called `test`. Top-level variables, imports, parameters and globals still count.
 */
function isLocalVariable(sourceCode: SourceCode, id: TSESTree.Identifier): boolean {
  for (let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name);
    if (!variable) continue;
    // A top-level scope: the global scope, a module's scope, or in CommonJS the function scope that
    // wraps the module.
    if (scope.block.type === 'Program') return false;
    return variable.defs.some(
      (def) => def.type === 'Variable' || def.type === 'FunctionName' || def.type === 'CatchClause',
    );
  }
  return false;
}

/** Values a constant can hold a test function in: `it.skip`, `it.skipIf(...)`, `` it.each`...` `` or `a ? b : c`. */
const ALIAS_VALUES = new Set([
  'MemberExpression',
  'CallExpression',
  'TaggedTemplateExpression',
  'ConditionalExpression',
]);

const STATEMENT_CONTAINERS = new Set(['Program', 'BlockStatement', 'StaticBlock', 'SwitchCase', 'TSModuleBlock']);

/** The statement a call, or a value, belongs to; its marker block sits above that statement. */
const FUNCTION_METHODS = new Set(['call', 'apply', 'bind']);

/**
 * The declaration a call makes through `Function.prototype.call`, `apply` or `bind`, read as if it were
 * written plainly: `it.skip.call(null, 'title', fn)`, `it.skip.apply(null, ['title', fn])` and
 * `it.skip.bind(null)('title', fn)` all declare the test that `it.skip('title', fn)` declares. A call that
 * isn't read this way, such as an `apply` with a list this file can't see, comes back unchanged.
 */
function throughFunctionMethods(original: TSESTree.CallExpression): TSESTree.CallExpression {
  let call = original;
  // `it.skip.bind(null).call(null, 'title', fn)` unwraps twice; two more steps cost nothing and end the loop.
  for (let step = 0; step < 4; step += 1) {
    const callee = unwrap(call.callee);
    // `it.skip.call(null, ...)`: the first argument is the receiver the method is called on.
    // Never unwrap `.call` or `.apply` off `Function.prototype.{call,apply,bind}`, which invokes its first argument.
    if (callee.type === 'MemberExpression' && memberName(callee) === 'call') {
      const inner = unwrap(callee.object);
      const innerName = inner.type === 'MemberExpression' ? memberName(inner) : undefined;
      if (call.arguments[0]?.type === 'SpreadElement' || (innerName !== undefined && FUNCTION_METHODS.has(innerName))) {
        return call;
      }
      call = { ...call, callee: callee.object, arguments: call.arguments.slice(1) };
      continue;
    }
    // `it.skip.apply(null, ['title', fn])`: the arguments are the elements of an array written here.
    if (callee.type === 'MemberExpression' && memberName(callee) === 'apply') {
      const inner = unwrap(callee.object);
      const innerName = inner.type === 'MemberExpression' ? memberName(inner) : undefined;
      const list = call.arguments.at(1);
      const elements = list === undefined ? undefined : unwrap(list);
      if (
        call.arguments[0]?.type === 'SpreadElement' ||
        (innerName !== undefined && FUNCTION_METHODS.has(innerName)) ||
        elements?.type !== 'ArrayExpression' ||
        elements.elements.some((e) => e === null || e.type === 'SpreadElement')
      ) {
        return call;
      }
      call = { ...call, callee: callee.object, arguments: elements.elements.filter((e) => e !== null) };
      continue;
    }
    // `it.skip.bind(null, 'title', fn)()` and `it.skip.bind(null)('title', fn)`: `bind` returns the test
    // function with the arguments it was given already in place.
    if (callee.type === 'CallExpression') {
      const bind = unwrap(callee.callee);
      if (bind.type !== 'MemberExpression' || memberName(bind) !== 'bind') return call;
      const inner = unwrap(bind.object);
      const innerName = inner.type === 'MemberExpression' ? memberName(inner) : undefined;
      if (
        callee.arguments[0]?.type === 'SpreadElement' ||
        (innerName !== undefined && FUNCTION_METHODS.has(innerName))
      ) {
        return call;
      }
      call = { ...call, callee: bind.object, arguments: [...callee.arguments.slice(1), ...call.arguments] };
      continue;
    }
    return call;
  }
  return call;
}

function anchorOf(call: Node): Node {
  let node: Node = call;
  // A call always sits inside a statement container, so the walk stops before it runs out of parents.
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- see above
  while (!STATEMENT_CONTAINERS.has(node.parent!.type)) node = node.parent!;
  return node;
}

/** The contiguous comment block directly above `anchor`. */
function commentBlock(sourceCode: SourceCode, anchor: Node, allowBlankLine: boolean): Comment[] {
  // Step past leading `;` or `(` tokens on the same line (e.g. `;(isCI ? describe.skip : describe)(...)`
  // or `((test.skip('a', fn) as any))`), so comments above the line still attach to `anchor`.
  let target: Node | TSESTree.Token = anchor;
  let lead: Node | TSESTree.Token = anchor;
  for (;;) {
    const before: TSESTree.Token | null = sourceCode.getTokenBefore(lead);
    if ((before?.value === ';' || before?.value === '(') && before.loc.start.line === lead.loc.start.line) {
      lead = before;
      continue;
    }
    if (before?.loc.end.line !== lead.loc.start.line) target = lead;
    break;
  }
  const comments = sourceCode.getCommentsBefore(target);
  const block: Comment[] = [];
  let nextLine = anchor.loc.start.line;
  for (let i = comments.length - 1; i >= 0; i--) {
    const comment = comments[i];
    if (!allowBlankLine && nextLine - comment.loc.end.line > 1) break;
    const before = sourceCode.getTokenBefore(comment, { includeComments: false });
    if (before?.loc.end.line === comment.loc.start.line) break;
    block.unshift(comment);
    nextLine = comment.loc.start.line;
  }
  return block;
}

/**
 * Parses `TICKET[, TICKET...]` from the text after a marker's colon. `offset` is the source position
 * of `text[0]`. Anything after the last ticket, including a trailing comma, is returned as `extra`.
 */
export function parseTickets(text: string, offset: number, matcher: TicketMatcher): Pick<Marker, 'tickets' | 'extra'> {
  const tickets: MarkerTicket[] = [];
  let index = text.length - text.trimStart().length;
  let lastEnd = 0;
  for (;;) {
    let token = /^[^\s,]+/.exec(text.slice(index))?.[0];
    if (!token) break;
    // Keep commas embedded inside a single URL (e.g. Notion titles or Jira JQL) when splitting at `,` breaks it.
    if (/^https?:\/\//i.test(token) && matcher.check(token.replace(/[.:;]+$/, '')) === 'format') {
      const whole = text.slice(index).split(/\s/, 1)[0].replace(/,+$/, '');
      let pos = token.length;
      while (pos < whole.length) {
        const nextComma = whole.indexOf(',', pos + 1);
        const end = nextComma === -1 ? whole.length : nextComma;
        const candidate = whole.slice(0, end);
        if (/,https?:\/\//i.test(candidate)) break;
        if (matcher.check(candidate.replace(/[.:;]+$/, '')) !== 'format') {
          token = candidate;
          break;
        }
        pos = end;
      }
    }
    // Punctuation right after a ticket (`TRADE-1:` or `TRADE-1.`) is not part of it.
    const ticket = token.replace(/[.:;]+$/, '');
    // Punctuation alone, as in `// SKIP: .`, is no ticket at all.
    if (ticket === '') break;
    tickets.push({ text: ticket, result: matcher.check(ticket) });
    index += ticket.length;
    lastEnd = index;
    const separator = /^\s*,\s*/.exec(text.slice(index))?.[0];
    if (!separator) break;
    index += separator.length;
  }
  const rest = text.slice(lastEnd).trimEnd();
  // A sentence-ending `TRADE-1.` has nothing after the ticket; `TRADE-1: flaky` has a note.
  if (tickets.length === 0 || /^[.:;]*$/.test(rest.trim())) return { tickets };
  return { tickets, extra: { text: rest.trim(), range: [offset + lastEnd, offset + lastEnd + rest.length] } };
}

const LINE_BREAK_RE = /\r\n|[\r\n\u2028\u2029]/g;

/**
 * The lines of a comment and where each starts in the source, split at every line break JavaScript has.
 * In an ESLint directive, only the description after ` -- ` is comment text.
 */
export function commentLines(comment: Comment): { text: string; start: number }[] {
  const directive = directiveOf(comment);
  if (directive && directive.description === undefined) return [];
  const from = directive?.description?.start ?? 0;
  const value = comment.value.slice(from);
  const lines: { text: string; start: number }[] = [];
  // `//` and `/*` are both two characters, so the comment's value starts two characters in.
  const valueStart = comment.range[0] + 2 + from;
  let lineStart = 0;
  for (const lineBreak of value.matchAll(LINE_BREAK_RE)) {
    lines.push({ text: value.slice(lineStart, lineBreak.index), start: valueStart + lineStart });
    lineStart = lineBreak.index + lineBreak[0].length;
  }
  lines.push({ text: value.slice(lineStart), start: valueStart + lineStart });
  return lines;
}

function parseMarkers(comment: Comment, states: StateDef[]): Marker[] {
  const markers: Marker[] = [];
  for (const [line, { text, start }] of commentLines(comment).entries()) {
    const match = MARKER_LINE_RE.exec(text);
    if (!match) continue;
    const [, keyword, rest] = match;
    const restOffset = start + match[0].length - rest.length;
    const at = { comment, keyword, line, keywordStart: start + text.indexOf(keyword) };
    const state = states.find((s) => s.marker === keyword);
    if (state) {
      markers.push({ ...at, state, ...parseTickets(rest, restOffset, state.ticket) });
      continue;
    }
    const caseOf = states.find((s) => s.marker === keyword.toUpperCase());
    if (caseOf) markers.push({ ...at, caseOf, ...parseTickets(rest, restOffset, caseOf.ticket) });
  }
  return markers;
}

type Text = TSESTree.StringLiteral | TSESTree.TemplateLiteral;

/** A piece of text a title or tag is made of. */
interface FoundText {
  text: Text;
  /** The name the text was reached through, such as `Tags.NEW`. Unset when the call itself holds the text. */
  via?: Node;
  /** The rest of a template around this text, so tag boundaries use its rendered title. */
  before?: string;
  after?: string;
  /** Text inside an interpolation is part of its outer tag value, not a separate plain tag. */
  embedded?: true;
}

/** Rendered template text and the offsets of its alternating literal and expression parts. */
function templateText(
  sourceCode: SourceCode,
  node: TSESTree.TemplateLiteral,
): { parts: string[]; text: string; offsets: number[] } {
  const parts = node.quasis.flatMap((quasi, i) => [
    // `cooked` is null only in tagged templates, which are not read as title or tag text.
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- see above
    quasi.value.cooked!,
    ...(i < node.expressions.length ? [interpolationText(sourceCode, node.expressions[i]) ?? ' '] : []),
  ]);
  let offset = 0;
  const offsets = parts.map((part) => {
    const start = offset;
    offset += part.length;
    return start;
  });
  return { parts, text: parts.join(''), offsets };
}

function scanTags(sourceCode: SourceCode, found: FoundText, out: TagOccurrence[]): void {
  const { text: node, via, before = '', after = '' } = found;
  const source = sourceCode.text;
  // Each piece of text with where it starts in the source, after its opening quote, backtick or `}`.
  let parts: { text: string; start: number; before: string; after: string }[];
  if (node.type === 'Literal') parts = [{ text: node.value, start: node.range[0] + 1, before, after }];
  else {
    const rendered = templateText(sourceCode, node);
    parts = node.quasis.map((quasi, i) => ({
      // `cooked` is only null in tagged templates, which are never titles.
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- see above
      text: quasi.value.cooked!,
      start: quasi.range[0] + 1,
      before: rendered.offsets[i * 2] === 0 ? before : rendered.text.charAt(rendered.offsets[i * 2] - 1),
      after: rendered.text.slice(rendered.offsets[i * 2] + rendered.parts[i * 2].length) + after,
    }));
  }
  for (const { text, start, before, after } of parts) {
    const prefix = before.slice(-1);
    const tagStart = text.lastIndexOf('@');
    const continuation =
      tagStart >= 0 && /^[\w-]*$/.test(text.slice(tagStart + 1)) ? (/^[\w-]+/.exec(after)?.[0] ?? '') : '';
    for (const match of (prefix + text + continuation).matchAll(TAG_RE)) {
      const index = match.index - prefix.length;
      if (index < 0 || index >= text.length) continue;
      const end = index + match[0].length;
      const written =
        via === undefined && end <= text.length && source.slice(start, start + end) === text.slice(0, end);
      out.push({ tag: match[0], node: via ?? node, ...(written && { range: [start + index, start + end] }) });
    }
  }
}

const PLAIN_TAG_RE = /^[\w-]+$/;

/** A Vitest tag name such as `'flaky'` in `tags`, which stands for the `@flaky` tag. */
function plainTag(sourceCode: SourceCode, { text, via, embedded }: FoundText): TagOccurrence | undefined {
  if (embedded) return undefined;
  const value = staticText(sourceCode, text);
  if (value === undefined || !PLAIN_TAG_RE.test(value)) return undefined;
  const start = text.range[0] + 1;
  const end = start + value.length;
  const written = via === undefined && sourceCode.text.slice(start, end) === value;
  return { tag: `@${value}`, node: via ?? text, plain: true, ...(written && { range: [start, end] }) };
}

function isStaticText(node: Node): node is Text {
  return (node.type === 'Literal' && typeof node.value === 'string') || node.type === 'TemplateLiteral';
}

/**
 * The value a `const` or enum declared in this file gives a name: the `'@new'` of `const NEW = '@new'`,
 * or the enum itself. Undefined for any other name, such as an import, a parameter or a `let`.
 */
function declaredValue(sourceCode: SourceCode, id: TSESTree.Identifier, seen: readonly Node[] = []): Node | undefined {
  if (isMutated(sourceCode, id)) return undefined;
  for (let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name);
    if (!variable) continue;
    // A name declared more than once, as a merged enum, has no single value.
    if (variable.defs.length !== 1) return undefined;
    const [def] = variable.defs;
    if (def.type === 'TSEnumName') return def.node;
    const declarator = def.type === 'Variable' && def.parent.kind === 'const' ? def.node : undefined;
    if (declarator?.init === null || declarator === undefined) return undefined;
    return destructuredValue(sourceCode, declarator.id, declarator.init, id.name, seen);
  }
  return undefined;
}

/** The initializer selected by a const binding, without evaluating defaults, rest bindings or getters. */
function destructuredValue(
  sourceCode: SourceCode,
  pattern: Node,
  value: Node,
  name: string,
  seen: readonly Node[],
): Node | undefined {
  if (pattern.type === 'Identifier') return pattern.name === name ? value : undefined;
  const target = unwrap(value);
  const owner = constantValue(sourceCode, target, seen) ?? target;
  if (pattern.type === 'ObjectPattern' && owner.type === 'ObjectExpression') {
    for (const property of pattern.properties) {
      if (property.type !== 'Property') continue;
      const key = propertyName(property);
      const selected = key === undefined ? undefined : propertyValue(sourceCode, owner, key, seen);
      if (selected === undefined) continue;
      const found = destructuredValue(sourceCode, property.value, selected, name, seen);
      if (found !== undefined) return found;
    }
  }
  if (pattern.type === 'ArrayPattern' && owner.type === 'ArrayExpression') {
    for (const [index, binding] of pattern.elements.entries()) {
      const selected = owner.elements.at(index);
      if (selected?.type === 'SpreadElement') break;
      if (binding === null || selected === undefined || selected === null) continue;
      const found = destructuredValue(sourceCode, binding, selected, name, seen);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function isPrototypeSetter(prop: TSESTree.Property): boolean {
  return (
    !prop.computed && !prop.shorthand && !prop.method && prop.kind === 'init' && propertyName(prop) === '__proto__'
  );
}

/** The value of the last property called `key`, or undefined when a spread written after it may replace it. */
function propertyValue(
  sourceCode: SourceCode,
  object: TSESTree.ObjectExpression,
  key: string,
  seen: readonly Node[],
): Node | undefined {
  return objectDetails(sourceCode, object, [], seen).find(([name]) => name === key)?.[1];
}

/**
 * What a name or member stands for when it is a constant declared in this file: the `'@new'` of `NEW`
 * after `const NEW = '@new'`, or of `Tags.NEW` after `const Tags = { NEW: '@new' }` or
 * `enum Tags { NEW = '@new' }`.
 */
function constantValue(sourceCode: SourceCode, node: Node, seen: readonly Node[] = []): Node | undefined {
  if (seen.includes(node)) return undefined;
  const path = [...seen, node];
  const follow = (value: Node | undefined): Node | undefined => {
    if (value === undefined) return undefined;
    const target = unwrap(value);
    return target.type === 'Identifier' || target.type === 'MemberExpression'
      ? constantValue(sourceCode, target, path)
      : target;
  };
  if (node.type === 'Identifier') {
    if (['undefined', 'NaN', 'Infinity'].includes(node.name) && declaredWhere(sourceCode, node) === 'global')
      return node;
    return follow(declaredValue(sourceCode, node, path));
  }
  if (node.type !== 'MemberExpression') return undefined;
  const key = memberKey(node);
  const object = unwrap(node.object);
  const value =
    object.type === 'ObjectExpression' || object.type === 'ArrayExpression'
      ? object
      : constantValue(sourceCode, object, path);
  const owner = value && unwrap(value);
  if (key === undefined || owner === undefined) return undefined;
  if (owner.type === 'ObjectExpression') return follow(propertyValue(sourceCode, owner, key, path));
  if (owner.type === 'ArrayExpression') {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0 || String(index) !== key) return undefined;
    if (owner.elements.slice(0, index + 1).some((element) => element?.type === 'SpreadElement')) return undefined;
    const element = owner.elements.at(index);
    return element !== undefined && element !== null && element.type !== 'SpreadElement' ? follow(element) : undefined;
  }
  if (owner.type !== 'TSEnumDeclaration') return undefined;
  const member = owner.body.members.find((m) => (m.id.type === 'Identifier' ? m.id.name : m.id.value) === key);
  return follow(member?.initializer);
}

/**
 * Reads the text a title or tag value is made of: strings, template literals and arrays of them,
 * following constants declared in this file. What can't be read, such as a name imported from another
 * file, goes in `unread`: the name the call uses, or the value itself.
 */
function readTexts(
  sourceCode: SourceCode,
  node: Node,
  out: { texts: FoundText[]; unread: Set<Node> },
  via?: Node,
  path: readonly Node[] = [],
  context: Pick<FoundText, 'before' | 'after' | 'embedded'> = {},
): void {
  const target = unwrap(node);
  if (path.includes(target)) {
    out.unread.add(via ?? target);
    return;
  }
  if (isStaticText(target)) {
    out.texts.push({ text: target, via, ...context });
    // A template that holds a constant, as in `` `${TAG}` ``, reads the constant's text too.
    if (target.type === 'TemplateLiteral') {
      const rendered = templateText(sourceCode, target);
      for (const [i, expression] of target.expressions.entries()) {
        const own = unwrap(expression);
        const value = isStaticText(own) ? own : constantValue(sourceCode, own);
        const resolved = value && unwrap(value);
        if (resolved !== undefined && isStaticText(resolved)) {
          readTexts(sourceCode, resolved, out, via, [...path, target], {
            before:
              rendered.offsets[i * 2 + 1] === 0
                ? (context.before ?? '')
                : rendered.text.charAt(rendered.offsets[i * 2 + 1] - 1),
            after:
              rendered.text.slice(rendered.offsets[i * 2 + 1] + rendered.parts[i * 2 + 1].length) +
              (context.after ?? ''),
            embedded: true,
          });
        }
      }
    }
    return;
  }
  if (target.type === 'ArrayExpression') {
    for (const item of target.elements) {
      if (item)
        readTexts(
          sourceCode,
          item.type === 'SpreadElement' ? item.argument : item,
          out,
          via,
          [...path, target],
          context,
        );
    }
    return;
  }
  const value = constantValue(sourceCode, target);
  // `path` holds the constants already followed, so `const a = b; const b = a;` ends.
  if (value === undefined || path.includes(value)) out.unread.add(via ?? target);
  else readTexts(sourceCode, value, out, via ?? target, [...path, target], context);
}

interface Details {
  /** The plain-keyed properties, with spread objects that can be read folded in. */
  entries: [string, Node][];
  /** Values spread into the object that can't be read, such as an object imported from another file. */
  unread: Node[];
}

/**
 * The key of a details property, following a computed string key declared in this file. A computed key that
 * can't be read, as in `{ [key]: '@new' }`, goes in `unread`, since it may be the tag or an option.
 */
function detailKey(
  sourceCode: SourceCode,
  prop: TSESTree.Property,
  unread: Node[],
  seen: readonly Node[],
): string | undefined {
  const key = unwrap(prop.key);
  if (!prop.computed) {
    return key.type === 'Identifier' ? key.name : String((key as TSESTree.Literal).value);
  }
  if (key.type === 'Literal' && typeof key.value === 'number') return String(key.value);
  const value = staticText(sourceCode, key, seen);
  if (value !== undefined) return value;
  unread.push(prop.key);
  return undefined;
}

function isNoopSpread(sourceCode: SourceCode, node: Node): boolean {
  return (
    (node.type === 'Identifier' && node.name === 'undefined' && declaredWhere(sourceCode, node) === 'global') ||
    (node.type === 'UnaryExpression' && node.operator === 'void') ||
    (node.type === 'Literal' &&
      (node.value === null || node.value === '' || ['boolean', 'number', 'bigint'].includes(typeof node.value)))
  );
}

/**
 * The plain-keyed properties of a details object, following spread objects declared in this file and
 * collecting the ones that can't be read.
 */
function objectDetails(
  sourceCode: SourceCode,
  object: TSESTree.ObjectExpression,
  unread: Node[],
  path: readonly Node[] = [],
  readConditionalSpreads = false,
  cleared = new Set<string>(),
): [string, TSESTree.Property['value'] | TSESTree.Property][] {
  if (path.includes(object)) {
    unread.push(object);
    return [];
  }
  const entries = new Map<string, TSESTree.Property['value'] | TSESTree.Property>();
  for (const prop of object.properties) {
    if (prop.type === 'SpreadElement') {
      const resolve = (node: Node): Node => {
        const own = unwrap(node);
        return unwrap(constantValue(sourceCode, own, [...path, object]) ?? own);
      };
      let spread = resolve(prop.argument);
      if (readConditionalSpreads) {
        let branches: Node[] = [];
        if (spread.type === 'ConditionalExpression') {
          const condition = booleanOf(sourceCode, spread.test, [], true);
          if (condition !== undefined) spread = resolve(condition ? spread.consequent : spread.alternate);
          else branches = [resolve(spread.consequent), resolve(spread.alternate)];
        } else if (spread.type === 'LogicalExpression' && spread.operator === '&&') {
          const condition = booleanOf(sourceCode, spread.left, [], true);
          if (condition === false) continue;
          if (condition === true) spread = resolve(spread.right);
          else branches = [resolve(spread.right)];
        }
        if (
          branches.length > 0 &&
          branches.every((branch) => branch.type === 'ObjectExpression' || isNoopSpread(sourceCode, branch))
        ) {
          const before = unread.length;
          const branchCleared = new Set<string>();
          const branchEntries = branches.flatMap((branch) =>
            branch.type === 'ObjectExpression'
              ? objectDetails(sourceCode, branch, unread, [...path, object], readConditionalSpreads, branchCleared)
              : [],
          );
          if (unread.length > before) entries.clear();
          for (const key of branchCleared) {
            entries.delete(key);
            cleared.add(key);
          }
          for (const [key] of branchEntries) entries.delete(key);
          // A conditional retry config spread must still account for keys this object may supply.
          if (branchEntries.length > 0 || branchCleared.size > 0) unread.push(prop.argument);
          continue;
        }
      }
      if (isNoopSpread(sourceCode, spread)) continue;
      const before = unread.length;
      const spreadCleared = new Set<string>();
      const values =
        spread.type === 'ObjectExpression'
          ? objectDetails(sourceCode, spread, unread, [...path, object], readConditionalSpreads, spreadCleared)
          : [];
      if (spread.type !== 'ObjectExpression') unread.push(prop.argument);
      // An unread spread may replace any earlier property; later known properties still win.
      if (unread.length > before) entries.clear();
      for (const key of spreadCleared) {
        entries.delete(key);
        cleared.add(key);
      }
      for (const [key, value] of values) {
        cleared.delete(key);
        // Spreading invokes getters into plain data properties, which a later setter on the target object clears.
        entries.set(key, value.type === 'Property' ? value.value : value);
      }
      continue;
    }
    if (isPrototypeSetter(prop)) continue;
    const key = detailKey(sourceCode, prop, unread, [...path, object]);
    if (prop.kind === 'get') {
      if (key === undefined) entries.clear();
      else {
        cleared.delete(key);
        entries.set(key, prop);
      }
      continue;
    }
    if (prop.kind === 'set') {
      if (key === undefined) entries.clear();
      else if (entries.get(key)?.type !== 'Property') {
        entries.delete(key);
        cleared.add(key);
      }
      continue;
    }
    if (key === undefined) entries.clear();
    else {
      cleared.delete(key);
      entries.set(key, prop.value);
    }
  }
  return [...entries];
}

/**
 * The details or options object of a declaration, the second argument in
 * `test('title', { tag: '@smoke' }, fn)` or Vitest's `test('title', { skip: true }, fn)`, also when it
 * is a constant declared in this file. With `optionsFirst`, the first: node:test's `test({ skip: true }, fn)`.
 */
function detailsOf(sourceCode: SourceCode, call: TSESTree.CallExpression, detailsIndex: number): Details {
  const details = call.arguments.at(detailsIndex);
  if (details === undefined || isFunction(details)) return { entries: [], unread: [] };
  const target = unwrap(details);
  const value = target.type === 'ObjectExpression' ? target : constantValue(sourceCode, target);
  const object = value && unwrap(value);
  if (object?.type !== 'ObjectExpression') {
    // A name that can't be read is the details object only when a body comes after it:
    // `test.skip('places an order', placeOrder)` has a body defined elsewhere and no details. Options
    // come first only when they are an object that can be read, so a name read here is the second argument.
    return detailsIndex === 2 || call.arguments.slice(2).some(isFunction)
      ? { entries: [], unread: [details] }
      : { entries: [], unread: [] };
  }
  const unread: Node[] = [];
  return { entries: objectDetails(sourceCode, object, unread), unread };
}

/** Static string text, including templates whose expressions resolve to strings in this file. */
function staticText(sourceCode: SourceCode, node: Node, seen: readonly Node[] = []): string | undefined {
  if (seen.includes(node)) return undefined;
  const path = [...seen, node];
  const read = (value: Node): string | undefined => {
    if (value.type === 'Literal') return typeof value.value === 'string' ? value.value : undefined;
    if (value.type !== 'TemplateLiteral') return undefined;
    const expressions = value.expressions.map((expression) => interpolationText(sourceCode, expression, path));
    if (expressions.some((text) => text === undefined)) return undefined;
    // `cooked` is only null in tagged templates, which no annotation value is.
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- see above
    return value.quasis.map((quasi, i) => quasi.value.cooked! + (expressions[i] ?? '')).join('');
  };
  const target = unwrap(node);
  const own = read(target);
  if (own !== undefined) return own;
  const constant = constantValue(sourceCode, target, seen);
  return constant === undefined ? undefined : read(unwrap(constant));
}

/** Static primitive interpolation text, without evaluating object coercion or user code. */
function interpolationText(sourceCode: SourceCode, node: Node, seen: readonly Node[] = []): string | undefined {
  const text = staticText(sourceCode, node, seen);
  if (text !== undefined) return text;
  const target = unwrap(node);
  const value = constantValue(sourceCode, target, seen) ?? target;
  const path = [...seen, node];
  if (
    value.type === 'Identifier' &&
    declaredWhere(sourceCode, value) === 'global' &&
    ['undefined', 'NaN', 'Infinity'].includes(value.name)
  )
    return value.name;
  if (value.type === 'UnaryExpression') {
    if (value.operator === 'void') return 'undefined';
    if (value.operator === '-' || value.operator === '+') {
      const raw = unwrap(value.argument);
      const argument = constantValue(sourceCode, raw, path) ?? raw;
      if (argument.type === 'Literal') {
        if (typeof argument.value === 'number') {
          return String(value.operator === '-' ? -argument.value : argument.value);
        }
        if (value.operator === '-' && typeof argument.value === 'bigint') return String(-argument.value);
      }
    }
  }
  if (
    value.type !== 'Literal' ||
    (value.value !== null && !['number', 'boolean', 'bigint'].includes(typeof value.value))
  )
    return undefined;
  return String(value.value);
}

/**
 * The object or array a details value is, following a constant declared in this file: a carrier for
 * annotations. Undefined for a value that plainly can't hold one, `'unread'` for one that can't be read.
 */
function annotationCarrier(
  sourceCode: SourceCode,
  node: Node,
): TSESTree.ObjectExpression | TSESTree.ArrayExpression | 'unread' | undefined {
  const target = unwrap(node);
  if (target.type === 'ObjectExpression' || target.type === 'ArrayExpression') return target;
  const constant = constantValue(sourceCode, target);
  const resolved = constant === undefined ? undefined : unwrap(constant);
  if (resolved?.type === 'ObjectExpression' || resolved?.type === 'ArrayExpression') return resolved;
  // A scalar literal holds no annotation; any unreadable or dynamic expression might.
  return target.type === 'Literal' || resolved?.type === 'Literal' ? undefined : 'unread';
}

/**
 * Tickets from annotations of the configured type in a declaration's details: Playwright's `annotation`
 * option, whose value is one `{ type, description }` or an array of them, and Vitest's `meta` object,
 * with the ticket under the key named by the type. Only literal text is read; a value of the right
 * type whose ticket can't be read is returned as unread, since it may carry the ticket.
 */
function collectAnnotationValues(
  sourceCode: SourceCode,
  values: readonly Node[],
  source: { key: string; shape: 'annotation' | 'meta' },
  annotations: { type: string },
): Pick<TagInfo, 'annotations' | 'unreadAnnotations'> {
  const tickets: { text: string; node: Node }[] = [];
  const unread: Node[] = [];
  const readPlaywright = (object: TSESTree.ObjectExpression): void => {
    const unreadKeys: Node[] = [];
    const entries = objectDetails(sourceCode, object, unreadKeys);
    const type = entries.find(([key]) => key === 'type');
    if (type === undefined) {
      unread.push(...unreadKeys);
      return;
    }
    const written = staticText(sourceCode, type[1]);
    if (written === undefined) {
      // The type might be the configured one, so the whole annotation may carry the ticket.
      unread.push(type[1]);
      return;
    }
    if (written !== annotations.type) return;
    const description = entries.find(([key]) => key === 'description');
    if (description === undefined) {
      // A key that can't be read may be the description.
      unread.push(...unreadKeys);
      return;
    }
    const text = staticText(sourceCode, description[1]);
    if (text === undefined) {
      unread.push(description[1]);
      return;
    }
    tickets.push({ text, node: description[1] });
  };
  const readValue = (value: Node, path: readonly Node[] = []): void => {
    const carrier = annotationCarrier(sourceCode, value);
    if (carrier === 'unread') {
      unread.push(value);
      return;
    }
    if (carrier === undefined) return;
    if (path.includes(carrier)) {
      unread.push(value);
      return;
    }
    if (source.shape === 'meta') {
      if (carrier.type === 'ObjectExpression') {
        const unreadKeys: Node[] = [];
        const entries = objectDetails(sourceCode, carrier, unreadKeys);
        const entry = entries.find(([key]) => key === annotations.type);
        if (entry === undefined) unread.push(...unreadKeys);
        else {
          const text = staticText(sourceCode, entry[1]);
          if (text !== undefined) tickets.push({ text, node: entry[1] });
          else unread.push(entry[1]);
        }
      }
      return;
    }
    if (carrier.type === 'ObjectExpression') readPlaywright(carrier);
    else {
      for (const element of carrier.elements) {
        if (element === null) continue;
        if (element.type === 'SpreadElement') {
          readValue(element.argument, [...path, carrier]);
          continue;
        }
        const inner = annotationCarrier(sourceCode, element);
        if (inner === 'unread') unread.push(element);
        else if (inner?.type === 'ObjectExpression') readPlaywright(inner);
      }
    }
  };
  for (const value of values) readValue(value);
  return { annotations: tickets, unreadAnnotations: unread };
}

function collectAnnotations(
  sourceCode: SourceCode,
  details: Details,
  source: { key: string; shape: 'annotation' | 'meta' },
  annotations: { type: string },
): Pick<TagInfo, 'annotations' | 'unreadAnnotations'> {
  return collectAnnotationValues(
    sourceCode,
    details.entries.filter(([key]) => key === source.key).map(([, value]) => value),
    source,
    annotations,
  );
}

interface TagInfo {
  tags: TagOccurrence[];
  /** Whether the title isn't text, so its tags can't be read. */
  dynamic: boolean;
  /** Tag values, or a whole details object, that can't be read. */
  unread: Node[];
  /** Whether the details or options object can't be read, so it may hold Vitest's `{ skip: true }`. */
  opaqueDetails: boolean;
  /** Tickets read from annotations of the configured type, with the node to report at. */
  annotations: { text: string; node: Node }[];
  /** Annotation values of the configured type whose ticket can't be read. */
  unreadAnnotations: Node[];
  /** Modifiers whose option gives its own reason, as node:test's `{ skip: isWindows && 'no symlinks' }`. */
  reasonedOptions: ReadonlySet<string>;
}

const NO_TAGS: TagInfo = {
  tags: [],
  dynamic: false,
  unread: [],
  opaqueDetails: false,
  annotations: [],
  unreadAnnotations: [],
  reasonedOptions: new Set(),
};

function collectTags(
  sourceCode: SourceCode,
  call: TSESTree.CallExpression,
  hasTitle: boolean,
  framework: Framework,
  details: Details,
): Omit<TagInfo, 'reasonedOptions'> {
  const tags: TagOccurrence[] = [];
  const title = { texts: [] as FoundText[], unread: new Set<Node>() };
  // node:test's `test({ tags: ['db'] }, fn)` has no title, only options.
  if (hasTitle) readTexts(sourceCode, call.arguments[0], title);
  for (const found of title.texts) scanTags(sourceCode, found, tags);
  const values = { texts: [] as FoundText[], unread: new Set<Node>() };
  for (const [key, value] of details.entries) {
    if (key === framework.tagKey) readTexts(sourceCode, value, values);
  }
  for (const found of values.texts) {
    const plain = framework.plainTags ? plainTag(sourceCode, found) : undefined;
    if (plain) tags.push(plain);
    else scanTags(sourceCode, found, tags);
  }
  const unread = [...values.unread];
  if (details.unread.length > 0 && framework.tagKey !== undefined) unread.push(...details.unread);
  // headOf replaces these with the annotations it reads, since collectTags has no options.
  return {
    tags,
    dynamic: title.unread.size > 0,
    unread,
    opaqueDetails: details.unread.length > 0,
    annotations: [],
    unreadAnnotations: [],
  };
}

/** Whether `node` is an object written out or held in a constant declared in this file. */
function isObject(sourceCode: SourceCode, node: Node): boolean {
  const target = unwrap(node);
  const value = target.type === 'ObjectExpression' ? target : constantValue(sourceCode, target);
  return value !== undefined && unwrap(value).type === 'ObjectExpression';
}

/**
 * Whether a declaration leaves out its title: a describe with only a body, or in node:test any test or
 * describe that starts with its body or its options.
 */
function leavesOutTitle(
  sourceCode: SourceCode,
  framework: Framework,
  args: TSESTree.CallExpressionArgument[],
): boolean {
  const [first] = args;
  return (!framework.functionTitle && isFunction(first)) || (framework.optionalTitle && isObject(sourceCode, first));
}

/** Whether a title is text, written out or held in a constant declared in this file. */
function isTextTitle(sourceCode: SourceCode, node: Node): boolean {
  const title = unwrap(node);
  const value = constantValue(sourceCode, title);
  return isStaticText(title) || (value !== undefined && isStaticText(unwrap(value)));
}

/**
 * Whether a call declares a test or describe block: a title and a body, as in `test('title', fn)`,
 * `test('title', details, fn)` or `test.skip(title, payWithCard)` with the body defined elsewhere, a
 * describe with only a body, or a `todo` with only a title, in Vitest, Mocha and node:test a `skip` with
 * only a title, in Mocha a test with only a title written out, which it runs as pending, and in node:test
 * a test or describe with no title.
 * Only Playwright has a runtime `test.skip(isMobile, 'why')`; there a title, written out or held in a
 * constant, or a body written in place tells the two apart.
 */
function isDeclaration(
  sourceCode: SourceCode,
  framework: Framework,
  kind: Root['kind'],
  args: TSESTree.CallExpressionArgument[],
  members: string[],
  todoWithoutBody = framework.todoWithoutBody,
): boolean {
  const first = args.at(0);
  if (isFunction(first) && !framework.functionTitle) return kind === 'describe' || framework.optionalTitle;
  if (first === undefined) return false;
  // node:test's `test({ skip: true }, fn)`, or `test({ name, fn })` with everything in the options.
  if (framework.optionalTitle && isObject(sourceCode, first)) return true;
  if (args.length === 1) {
    if (
      members.includes('todo') ||
      members.includes('todoIf()') ||
      (framework.skipWithoutBody &&
        (members.includes('skip') ||
          members.includes('skipIf()') ||
          members.includes('runIf()') ||
          members.includes('if()')))
    )
      return true;
    return (
      todoWithoutBody &&
      kind === 'test' &&
      (isTextTitle(sourceCode, first) || (framework.functionTitle === true && isFunction(first)))
    );
  }
  if (!framework.playwright) return true;
  const mayBeRuntime =
    kind === 'test' && members.length === 1 && RUNTIME_MODIFIERS.has(members[0]) && args.length === 2;
  return !mayBeRuntime || isTextTitle(sourceCode, first) || isFunction(args[1]);
}

/** The function whose `this` a call sees: the nearest one around it that isn't an arrow function. */
function thisFunction(node: Node): Node | undefined {
  let current = node.parent;
  while (current && (current.type === 'ArrowFunctionExpression' || !FUNCTIONS.has(current.type))) {
    current = current.parent;
  }
  return current;
}

/** A readable condition, optionally using the truthiness of non-boolean literals; undefined when runtime data decides it. */
function booleanOf(
  sourceCode: SourceCode,
  node: Node | undefined,
  seen: readonly Node[] = [],
  truthiness = false,
): boolean | undefined {
  if (node === undefined) return undefined;
  const own = unwrap(node);
  const value = constantValue(sourceCode, own, seen) ?? own;
  if (seen.includes(value)) return undefined;
  const path = [...seen, value];
  if (value.type === 'UnaryExpression' && value.operator === '!') {
    const argument = booleanOf(sourceCode, value.argument, path, true);
    return argument === undefined ? undefined : !argument;
  }
  if (truthiness) {
    if (value.type === 'Identifier' && declaredWhere(sourceCode, value) === 'global') {
      if (value.name === 'undefined' || value.name === 'NaN') return false;
      if (value.name === 'Infinity') return true;
    }
    if (value.type === 'TemplateLiteral') {
      const text = staticText(sourceCode, value, seen);
      return text === undefined ? undefined : text !== '';
    }
    if (value.type === 'UnaryExpression') {
      if (value.operator === 'void') return false;
      if (value.operator === '+' || value.operator === '-') {
        const raw = unwrap(value.argument);
        const operand = constantValue(sourceCode, raw, path) ?? raw;
        if (
          operand.type === 'Literal' &&
          (typeof operand.value === 'number' || (value.operator === '-' && typeof operand.value === 'bigint'))
        ) {
          return Boolean(operand.value);
        }
      }
    }
  }
  if (value.type === 'ConditionalExpression') {
    const test = booleanOf(sourceCode, value.test, path, true);
    if (test !== undefined) return booleanOf(sourceCode, test ? value.consequent : value.alternate, path, truthiness);
    const consequent = booleanOf(sourceCode, value.consequent, path, truthiness);
    const alternate = booleanOf(sourceCode, value.alternate, path, truthiness);
    return consequent === alternate ? consequent : undefined;
  }
  return value.type === 'Literal' && (truthiness || typeof value.value === 'boolean')
    ? Boolean(value.value)
    : undefined;
}

/**
 * Whether a node:test option applies: Node counts any value but `false` and `undefined`, so a reason such
 * as `{ skip: 'flaky' }`, `''`, `0`, `null`, and an `expectFailure` pattern or matcher always do. Undefined
 * for a value only known when the test runs, such as `{ skip: isWindows }`.
 */
function optionApplies(sourceCode: SourceCode, node: Node): boolean | undefined {
  const own = unwrap(node);
  const value = constantValue(sourceCode, own) ?? own;
  if (value.type === 'Identifier' && value.name === 'undefined' && declaredWhere(sourceCode, value) === 'global')
    return false;
  if (value.type === 'Literal') return value.value !== false;
  const boolean = booleanOf(sourceCode, value);
  if (boolean !== undefined) return boolean;
  if (value.type === 'UnaryExpression' && value.operator === 'void') return false;
  return OPTION_VALUES.has(value.type) ? true : undefined;
}

/** Keys of a retry options object that hold a count: Vitest's `count`, Cypress's `runMode` and `openMode`. */
const RETRY_COUNT_KEYS = new Set(['count', 'runMode', 'openMode']);
const VITEST_RETRY_COUNT_KEYS = new Set(['count']);

/** Unshadowed CommonJS globals must not have been assigned elsewhere in the file. */
function configGlobal(sourceCode: SourceCode, id: TSESTree.Identifier): boolean {
  return (
    declaredWhere(sourceCode, id) === 'global' &&
    !isReassigned(sourceCode, id) &&
    !sourceCode.getScope(sourceCode.ast).through.some((ref) => ref.identifier.name === id.name && ref.isWrite())
  );
}

/** Resolves config factories by their imports, keeping unrelated helpers and shadowed require calls out. */
function configBinding(
  sourceCode: SourceCode,
  node: Node,
  framework: Framework,
  seen: readonly Node[] = [],
): 'module' | 'factory' | undefined {
  const own = unwrap(node);
  if (seen.includes(own)) return undefined;
  const path = [...seen, own];
  const ownsConfigModule = (source: string): boolean =>
    framework.name === 'vitest'
      ? source === 'vitest/config' || source === 'vite'
      : framework.name === 'playwright'
        ? framework.ownsModule(source)
        : source === 'cypress';
  const factory = (name: string | undefined): boolean =>
    name === 'defineConfig' || (framework.name === 'vitest' && name === 'defineProject');
  if (own.type === 'CallExpression') {
    const source = requireSource(own);
    return source !== undefined &&
      ownsConfigModule(source) &&
      own.callee.type === 'Identifier' &&
      configGlobal(sourceCode, own.callee)
      ? 'module'
      : undefined;
  }
  if (own.type === 'MemberExpression') {
    return factory(memberName(own)) && configBinding(sourceCode, own.object, framework, path) === 'module'
      ? 'factory'
      : undefined;
  }
  if (own.type !== 'Identifier' || isReassigned(sourceCode, own) || isMutated(sourceCode, own)) return undefined;
  const variable = declaredVariable(sourceCode, own);
  if (variable?.defs.length !== 1) return undefined;
  const [def] = variable.defs;
  if (
    def.type === 'ImportBinding' &&
    def.parent.type === 'ImportDeclaration' &&
    ownsConfigModule(def.parent.source.value)
  ) {
    if (def.node.type === 'ImportNamespaceSpecifier') return 'module';
    return def.node.type === 'ImportSpecifier' && factory(importedName(def.node)) ? 'factory' : undefined;
  }
  if (def.type === 'Variable' && def.parent.kind === 'const' && def.node.init !== null) {
    if (def.node.id.type === 'ObjectPattern') {
      const prop = def.node.id.properties.find(
        (p) => p.type === 'Property' && p.value.type === 'Identifier' && p.value.name === own.name,
      );
      return prop?.type === 'Property' &&
        factory(propertyName(prop)) &&
        configBinding(sourceCode, def.node.init, framework, path) === 'module'
        ? 'factory'
        : undefined;
    }
    const value = declaredValue(sourceCode, own);
    if (value !== undefined) return configBinding(sourceCode, value, framework, path);
  }
  return undefined;
}
const CYPRESS_RETRY_COUNT_KEYS = new Set(['runMode', 'openMode']);
const CYPRESS_FLAKE_STRATEGIES = new Set(['detect-flake-and-pass-on-threshold', 'detect-flake-but-always-fail']);
const NO_RETRY_COUNT_KEYS = new Set<string>();

function visitRunnerConfig(
  sourceCode: SourceCode,
  framework: Framework,
  visit: (
    key: string,
    property: TSESTree.Property['value'] | TSESTree.Property,
    stage: 'root' | 'options' | 'capabilities',
  ) => void,
): void {
  /** Reads only config schema paths, never arbitrary nested application options or config callbacks. */
  const readConfig = (
    node: Node,
    stage: 'root' | 'options' | 'projects' | 'capabilities',
    seen: readonly Node[] = [],
  ): void => {
    const own = unwrap(node);
    const value = constantValue(sourceCode, own) ?? own;
    if (seen.includes(value)) return;
    const path = [...seen, value];
    if (value.type === 'ConditionalExpression') {
      const condition = booleanOf(sourceCode, value.test, [], true);
      if (condition !== false) readConfig(value.consequent, stage, path);
      if (condition !== true) readConfig(value.alternate, stage, path);
    } else if (stage === 'root' && value.type === 'CallExpression') {
      const argument = value.arguments.at(0);
      if (
        argument !== undefined &&
        value.arguments.length === 1 &&
        ['playwright', 'vitest', 'cypress'].includes(framework.name) &&
        configBinding(sourceCode, value.callee, framework) === 'factory'
      )
        readConfig(argument, stage, path);
    } else if (
      stage === 'root' &&
      framework.name === 'vitest' &&
      (isFunction(value) || value.type === 'FunctionDeclaration')
    ) {
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- checked by isFunction above
      const fn = value.type === 'FunctionDeclaration' ? value : asFunction(value)!;
      if (!fn.async && !fn.generator) {
        const body = fn.body;
        if (body.type !== 'BlockStatement') readConfig(body, stage, path);
        else if (body.body.length === 1 && body.body[0].type === 'ReturnStatement' && body.body[0].argument)
          readConfig(body.body[0].argument, stage, path);
      }
    } else if ((stage === 'projects' || stage === 'capabilities') && value.type === 'ArrayExpression') {
      const next = stage === 'capabilities' ? 'capabilities' : 'root';
      for (const element of value.elements) {
        if (element === null) continue;
        if (element.type === 'SpreadElement') readConfig(element.argument, stage, path);
        else readConfig(element, next, path);
      }
    } else if (stage !== 'projects' && value.type === 'ObjectExpression') {
      for (const [key, property] of objectDetails(sourceCode, value, [], [], true)) {
        if (stage === 'root' && framework.name === 'vitest') {
          if (key === 'test') readConfig(property, 'options', path);
        } else if (
          key === 'projects' &&
          (framework.name === 'playwright' || framework.name === 'vitest' || framework.name === 'jest')
        ) {
          readConfig(property, 'projects', path);
        } else if (framework.name === 'cypress' && stage === 'root' && ['e2e', 'component'].includes(key)) {
          readConfig(property, 'options', path);
        } else if (framework.name === 'webdriverio' && stage === 'root' && key === 'mochaOpts') {
          readConfig(property, 'options', path);
        } else if (framework.name === 'webdriverio' && stage === 'root' && key === 'capabilities') {
          readConfig(property, 'capabilities', path);
        } else if (framework.name === 'webdriverio' && stage === 'capabilities' && key === 'alwaysMatch') {
          readConfig(property, 'capabilities', path);
        } else visit(key, property, stage);
      }
    }
  };
  for (const statement of sourceCode.ast.body) {
    if (statement.type === 'ExportNamedDeclaration') {
      if (framework.name === 'webdriverio' && statement.declaration?.type === 'VariableDeclaration') {
        for (const decl of statement.declaration.declarations) {
          if (
            decl.id.type === 'Identifier' &&
            decl.id.name === 'config' &&
            decl.init &&
            !isReassigned(sourceCode, decl.id) &&
            !isMutated(sourceCode, decl.id)
          ) {
            readConfig(decl.init, 'root');
          }
        }
      } else if (statement.source === null) {
        for (const spec of statement.specifiers) {
          const exported = spec.exported.type === 'Identifier' ? spec.exported.name : spec.exported.value;
          if (framework.name === 'webdriverio' ? exported === 'config' : exported === 'default') {
            readConfig(spec.local, 'root');
          }
        }
      }
    } else if (statement.type === 'ExportDefaultDeclaration' && framework.name !== 'webdriverio') {
      readConfig(statement.declaration, 'root');
    } else if (statement.type === 'TSExportAssignment' && framework.name !== 'webdriverio') {
      readConfig(statement.expression, 'root');
    } else if (statement.type === 'ExpressionStatement' && statement.expression.type === 'AssignmentExpression') {
      const { left, right, operator } = statement.expression;
      if (operator !== '=' || left.type !== 'MemberExpression') continue;
      if (
        left.object.type === 'Identifier' &&
        (framework.name === 'webdriverio'
          ? left.object.name === 'exports' && memberName(left) === 'config'
          : left.object.name === 'module' && memberName(left) === 'exports') &&
        configGlobal(sourceCode, left.object)
      ) {
        readConfig(right, 'root');
      } else if (
        framework.name === 'webdriverio' &&
        left.object.type === 'Identifier' &&
        left.object.name === 'module' &&
        memberName(left) === 'exports' &&
        configGlobal(sourceCode, left.object)
      ) {
        const value = unwrap(right);
        const obj = unwrap(constantValue(sourceCode, value) ?? value);
        if (obj.type === 'ObjectExpression') {
          const configProp = objectDetails(sourceCode, obj, []).findLast(([k]) => k === 'config')?.[1];
          if (configProp) readConfig(configProp, 'root');
        }
      } else if (
        framework.name === 'webdriverio' &&
        memberName(left) === 'config' &&
        left.object.type === 'MemberExpression' &&
        left.object.object.type === 'Identifier' &&
        left.object.object.name === 'module' &&
        memberName(left.object) === 'exports' &&
        configGlobal(sourceCode, left.object.object)
      ) {
        readConfig(right, 'root');
      }
    }
  }
}

export function snapshotSuppressions(
  sourceCode: SourceCode,
  options: ResolvedOptions,
): { node: Node; comments: Comment[] }[] {
  const found = new Map<Node, Comment[]>();
  if (options.framework.name === 'playwright')
    visitRunnerConfig(sourceCode, options.framework, (key, property) => {
      if (key === 'ignoreSnapshots' && booleanOf(sourceCode, property) === true) {
        found.set(property.parent, commentBlock(sourceCode, property.parent, options.allowBlankLine));
      }
    });
  return [...found].map(([node, comments]) => ({ node, comments }));
}

/** Match one spec filename, optionally searched across directories with a leading double star. */
const NAMED_SPEC = /^(?:\*\*\/)?(?:[^/*?{}[\]()!\\]+\/)*[^/*?{}[\]()!\\]+\.(?:spec|test|cy|e2e)\.[cm]?[jt]sx?$/u;

const SPEC_EXCLUSION_FRAMEWORKS = new Set([
  'playwright',
  'vitest',
  'jest',
  'cypress',
  'webdriverio',
  'mocha',
  'jasmine',
]);

export function specExclusions(
  sourceCode: SourceCode,
  options: ResolvedOptions,
): { node: Node; comments: Comment[] }[] {
  const anchors = new Set<Node>();
  const framework = options.framework.name;
  if (SPEC_EXCLUSION_FRAMEWORKS.has(framework)) {
    const allowsString = framework === 'playwright' || framework === 'cypress' || framework === 'mocha';
    visitRunnerConfig(sourceCode, options.framework, (key, property, stage) => {
      const matchesKey =
        framework === 'playwright'
          ? key === 'testIgnore'
          : framework === 'vitest'
            ? key === 'exclude'
            : framework === 'jest'
              ? key === 'testPathIgnorePatterns'
              : framework === 'cypress'
                ? key === 'excludeSpecPattern'
                : framework === 'webdriverio'
                  ? (stage === 'root' && key === 'exclude') ||
                    (stage === 'capabilities' && (key === 'exclude' || key === 'wdio:exclude'))
                  : framework === 'mocha'
                    ? key === 'ignore' || key === 'exclude'
                    : key === 'spec_files';
      if (!matchesKey) return;
      const raw = unwrap(property);
      const resolved = constantValue(sourceCode, raw) ?? raw;
      const value = unwrap(resolved);
      const array = value.type === 'ArrayExpression';
      if (!array && !allowsString) return;
      const collectEntries = (
        list: TSESTree.ArrayExpression,
        seen: readonly Node[] = [],
      ): { node: Node; anchor: Node }[] =>
        list.elements.flatMap((entry): { node: Node; anchor: Node }[] => {
          if (!entry) return [];
          if (entry.type === 'SpreadElement') {
            const spreadRaw = unwrap(entry.argument);
            const spreadResolved = constantValue(sourceCode, spreadRaw) ?? spreadRaw;
            const spread = unwrap(spreadResolved);
            if (spread.type !== 'ArrayExpression' || seen.includes(spread)) return [];
            return collectEntries(spread, [...seen, spread]).map(({ node }) => ({ node, anchor: entry }));
          }
          return [{ node: entry, anchor: entry }];
        });
      const items = array
        ? collectEntries(value, [value]).map(({ node, anchor }) => ({
            node,
            anchor: raw === value ? anchor : property.parent,
          }))
        : [{ node: property, anchor: property.parent }];
      for (const { node: entry, anchor } of items) {
        const text = staticText(sourceCode, entry);
        if (text === undefined) continue;
        const pattern = framework === 'jasmine' ? (text.startsWith('!') ? text.slice(1) : undefined) : text;
        if (pattern !== undefined && NAMED_SPEC.test(pattern) && !options.allowedSpecExclusions.has(text))
          anchors.add(anchor);
      }
    });
  }
  return [...anchors].map((node) => ({ node, comments: commentBlock(sourceCode, node, options.allowBlankLine) }));
}

function retryOptionKeys(framework: Framework): ReadonlySet<string> {
  if (framework.name === 'vitest') return VITEST_RETRY_COUNT_KEYS;
  if (framework.name === 'bun') return NO_RETRY_COUNT_KEYS;
  return CYPRESS_RETRY_COUNT_KEYS;
}

/**
 * Whether a retry count gives retries: anything but `0`, `false`, `null` or `undefined` written out, since a
 * count known only when the tests run, as `process.env.CI ? 2 : 0`, retries where flaky tests hide. An
 * object retries unless every count it holds is one of those.
 */
function retries(
  sourceCode: SourceCode,
  node: Node | undefined,
  keys: ReadonlySet<string> = RETRY_COUNT_KEYS,
  seen: readonly Node[] = [],
): boolean {
  if (node === undefined) return false;
  if (seen.includes(node)) return true;
  const own = unwrap(node);
  const value = constantValue(sourceCode, own) ?? own;
  if (value.type === 'Literal') return value.value !== 0 && value.value !== false && value.value !== null;
  if (value.type === 'Identifier') {
    return !(['undefined', 'NaN'].includes(value.name) && declaredWhere(sourceCode, value) === 'global');
  }
  if (value.type === 'UnaryExpression') {
    if (value.operator === 'void') return false;
    if (value.operator === '+' || value.operator === '-') {
      const argument = constantValue(sourceCode, unwrap(value.argument)) ?? unwrap(value.argument);
      if (argument.type === 'Literal' && typeof argument.value === 'number') {
        return (value.operator === '-' ? -argument.value : argument.value) > 0;
      }
      if (
        argument.type === 'Identifier' &&
        argument.name === 'Infinity' &&
        declaredWhere(sourceCode, argument) === 'global'
      ) {
        return value.operator === '+';
      }
      return true;
    }
  }
  if (value.type === 'ConditionalExpression') {
    const condition = booleanOf(sourceCode, value.test, [], true);
    if (condition !== undefined)
      return retries(sourceCode, condition ? value.consequent : value.alternate, keys, [...seen, node]);
    return (
      retries(sourceCode, value.consequent, keys, [...seen, node]) ||
      retries(sourceCode, value.alternate, keys, [...seen, node])
    );
  }
  if (value.type !== 'ObjectExpression') return true;
  const unread: Node[] = [];
  const counts = objectDetails(sourceCode, value, unread).filter(([key]) => keys.has(key));
  if (unread.length > 0 && ![...keys].every((key) => counts.some(([name]) => name === key))) return true;
  return counts.some(([, count]) => retries(sourceCode, count, keys, [...seen, node]));
}

/** Values that are never `false` or `undefined`. */
const OPTION_VALUES = new Set([
  'TemplateLiteral',
  'ObjectExpression',
  'ArrayExpression',
  'ArrowFunctionExpression',
  'FunctionExpression',
  'ClassExpression',
  'NewExpression',
]);

/**
 * Whether a runtime call always applies: it has no condition, or `true`, or with `notes` only a note, as
 * Vitest's `context.skip('Broker sandbox is down')`, and nothing around it makes it conditional.
 */
function isUnconditional(
  sourceCode: SourceCode,
  call: TSESTree.CallExpression,
  framework: Framework,
  stepBodies: ReadonlySet<Node>,
): boolean {
  const first = call.arguments.at(0);
  const firstOwn = first && unwrap(first);
  const firstValue = firstOwn && (constantValue(sourceCode, firstOwn) ?? firstOwn);
  const playwrightReason =
    framework.playwright &&
    call.arguments.length === 1 &&
    first !== undefined &&
    ((staticText(sourceCode, first) ?? '') !== '' ||
      (firstValue?.type === 'TemplateLiteral' && firstValue.quasis.some((quasi) => quasi.value.cooked !== '')));
  const always =
    first === undefined ||
    booleanOf(sourceCode, first) === true ||
    playwrightReason ||
    // Mocha ignores arguments; Node and Jasmine take a reason rather than a condition.
    framework.reasonArgument === undefined ||
    framework.reasonArgument === 'only' ||
    (framework.skipNotes && (isStaticText(unwrap(first)) || staticText(sourceCode, first) !== undefined));
  return always && !isGuarded(sourceCode, call, stepBodies);
}

/**
 * Whether a comment says anything: a line with text other than a marker keyword alone, such as `SKIP:`. A
 * directive counts only by its description.
 */
function hasText(comment: Comment): boolean {
  return commentLines(comment).some(({ text }) => /[^\s*]/.test(text) && MARKER_LINE_RE.exec(text)?.[2].trim() !== '');
}

/**
 * Whether a reason argument says why: text that isn't blank, or a value known only when the tests run, as
 * `reason` or `` `${browserName} has no clipboard` ``, which is taken on trust.
 */
function saysWhy(sourceCode: SourceCode, node: Node): boolean {
  const text = staticText(sourceCode, node);
  if (text !== undefined) return text.trim() !== '';
  const own = unwrap(node);
  const value = constantValue(sourceCode, own) ?? own;
  return (
    value.type !== 'Literal' &&
    !(value.type === 'Identifier' && value.name === 'undefined' && declaredWhere(sourceCode, value) === 'global') &&
    !(value.type === 'UnaryExpression' && value.operator === 'void')
  );
}

/**
 * Whether `node` is text that isn't blank, or a template with values in it, as `` `${browserName} has no
 * clipboard` ``, which is taken on trust.
 */
function isReasonText(sourceCode: SourceCode, node: Node): boolean {
  const text = staticText(sourceCode, node);
  if (text !== undefined) return text.trim() !== '';
  const own = unwrap(node);
  return (constantValue(sourceCode, own) ?? own).type === 'TemplateLiteral';
}

/** Whether a runtime call gives the reason for its state where its framework takes one (see `reasonArgument`). */
function callReason(
  sourceCode: SourceCode,
  call: TSESTree.CallExpression,
  where: NonNullable<Framework['reasonArgument']>,
  modifier: string,
): boolean {
  const first = call.arguments.at(0);
  const second = call.arguments.at(1);
  if (where === 'only') return first !== undefined && saysWhy(sourceCode, first);
  // Vitest's `context.skip(isMobile)` takes a condition, so only text first is a reason.
  // Playwright 1.65+ also accepts a single string reason, as in `if (isMobile) test.skip('why')` (not `test.slow`).
  const firstOwn = first && unwrap(first);
  const text =
    first !== undefined &&
    (staticText(sourceCode, first) !== undefined ||
      (firstOwn !== undefined && (constantValue(sourceCode, firstOwn) ?? firstOwn).type === 'TemplateLiteral'));
  if ((where === 'either' || (call.arguments.length === 1 && modifier !== 'slow')) && text) {
    return isReasonText(sourceCode, first);
  }
  return second !== undefined && saysWhy(sourceCode, second);
}

/**
 * Whether a conditional option gives its reason, as node:test's `{ skip: isWindows && 'no symlinks' }` or
 * `{ skip: isWindows ? 'no symlinks' : false }`, where the text is what Node reports.
 */
function optionReason(sourceCode: SourceCode, node: Node): boolean {
  const value = unwrap(node);
  if (value.type === 'LogicalExpression') return value.operator === '&&' && isReasonText(sourceCode, value.right);
  if (value.type !== 'ConditionalExpression') return false;
  return isReasonText(sourceCode, value.consequent) || isReasonText(sourceCode, value.alternate);
}

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

const LOOPS = new Set(['ForStatement', 'ForOfStatement', 'ForInStatement', 'WhileStatement', 'DoWhileStatement']);
const EMPTY_LABELS: ReadonlySet<string> = new Set();

/** Whether a statement can leave the enclosing body, without entering nested functions. */
function exits(
  statement: TSESTree.Statement,
  inSwitch = false,
  inLoop = false,
  innerLabels: ReadonlySet<string> = EMPTY_LABELS,
  caught = false,
): boolean {
  if (statement.type === 'ReturnStatement') return true;
  if (statement.type === 'ThrowStatement') return !caught;
  if (statement.type === 'ContinueStatement') {
    return statement.label !== null ? !innerLabels.has(statement.label.name) : !inLoop;
  }
  if (statement.type === 'BreakStatement') {
    return statement.label !== null ? !innerLabels.has(statement.label.name) : !inSwitch && !inLoop;
  }
  if (statement.type === 'LabeledStatement') {
    return exits(statement.body, inSwitch, inLoop, new Set([...innerLabels, statement.label.name]), caught);
  }
  if (LOOPS.has(statement.type)) {
    return exits((statement as TSESTree.WhileStatement).body, inSwitch, true, innerLabels, caught);
  }
  if (statement.type === 'IfStatement')
    return (
      exits(statement.consequent, inSwitch, inLoop, innerLabels, caught) ||
      (statement.alternate !== null && exits(statement.alternate, inSwitch, inLoop, innerLabels, caught))
    );
  if (statement.type === 'SwitchStatement')
    return statement.cases.some((c) => c.consequent.some((s) => exits(s, true, inLoop, innerLabels, caught)));
  if (statement.type === 'TryStatement') {
    return (
      exits(statement.block, inSwitch, inLoop, innerLabels, caught || statement.handler !== null) ||
      (statement.handler !== null && exits(statement.handler.body, inSwitch, inLoop, innerLabels, caught)) ||
      (statement.finalizer !== null && exits(statement.finalizer, inSwitch, inLoop, innerLabels, caught))
    );
  }
  return (
    statement.type === 'BlockStatement' && statement.body.some((s) => exits(s, inSwitch, inLoop, innerLabels, caught))
  );
}

/** `if (ready) return;` or `if (!ok) { throw error; }`: code after it only runs on some paths. */
function isEarlyExit(statement: TSESTree.Statement, innerLabels: ReadonlySet<string> = EMPTY_LABELS): boolean {
  if (statement.type === 'LabeledStatement') {
    return isEarlyExit(statement.body, new Set([...innerLabels, statement.label.name]));
  }
  if (LOOPS.has(statement.type)) return exits((statement as TSESTree.WhileStatement).body, false, true, innerLabels);
  if (statement.type === 'BlockStatement') return statement.body.some((s) => isEarlyExit(s, innerLabels));
  if (statement.type === 'SwitchStatement')
    return statement.cases.some((c) => c.consequent.some((s) => exits(s, true, false, innerLabels)));
  if (statement.type === 'TryStatement') {
    return (
      exits(statement.block, false, false, innerLabels, statement.handler !== null) ||
      (statement.handler !== null && exits(statement.handler.body, false, false, innerLabels)) ||
      (statement.finalizer !== null && exits(statement.finalizer, false, false, innerLabels))
    );
  }
  return (
    statement.type === 'IfStatement' &&
    (exits(statement.consequent, false, false, innerLabels) ||
      (statement.alternate !== null && exits(statement.alternate, false, false, innerLabels)))
  );
}

/**
 * Whether the call only runs on some paths of its function: under an `if`, a `switch` case, a ternary or a loop,
 * the right side of `&&`, `||` or `??`, in a `catch` block, after other code in a `try` block that has a
 * `catch`, or after an early exit such as `if (ready) return;`. `if (!enabled) test.skip()` is the same as `test.skip(!enabled)`, and
 * `catch { test.skip(true, 'service is down') }` only skips when the service is down.
 */
function isGuarded(sourceCode: SourceCode, call: TSESTree.CallExpression, stepBodies: ReadonlySet<Node>): boolean {
  let child: Node = call;
  for (
    let node: Node | undefined = call.parent;
    node && (!FUNCTIONS.has(node.type) || stepBodies.has(node));
    child = node, node = node.parent
  ) {
    const same = (other: Node): boolean => child.range[0] === other.range[0] && child.range[1] === other.range[1];
    if (node.type === 'IfStatement' && !same(node.test)) {
      const known = booleanOf(sourceCode, node.test, [], true);
      if (
        (known === true && same(node.consequent)) ||
        (known === false && node.alternate !== null && same(node.alternate))
      )
        continue;
      return true;
    }
    if (node.type === 'ConditionalExpression' && !same(node.test)) {
      const known = booleanOf(sourceCode, node.test, [], true);
      if (known !== undefined && same(known ? node.consequent : node.alternate)) continue;
      return true;
    }
    if (node.type === 'SwitchCase' && (node.test === null || !same(node.test))) return true;
    if (node.type === 'LogicalExpression' && same(node.right)) {
      const known = booleanOf(sourceCode, node.left, [], true);
      if ((node.operator === '&&' && known === true) || (node.operator === '||' && known === false)) continue;
      return true;
    }
    if (
      ((node.type === 'WhileStatement' || node.type === 'ForStatement') &&
        node.test !== null &&
        booleanOf(sourceCode, node.test, [], true) !== true &&
        child === node.body) ||
      ((node.type === 'ForInStatement' || node.type === 'ForOfStatement') && child === node.body)
    )
      return true;
    if (node.type === 'CatchClause') return true;
    if (node.type === 'BlockStatement') {
      const index = node.body.indexOf(child as TSESTree.Statement);
      if (node.body.slice(0, index).some((s) => isEarlyExit(s))) return true;
      // `try { await stat(target); test.skip(); } catch {}`: an error before the skip jumps to the catch.
      const owner: Node = node.parent;
      if (index > 0 && owner.type === 'TryStatement' && owner.block === node && owner.handler) return true;
    }
  }
  return false;
}

/** Keys that point back up the tree or at comments rather than at child nodes. */
const NON_CHILD_KEYS = new Set(['parent', 'leadingComments', 'trailingComments']);

/**
 * The keys of a node type that the parser gave no visitor keys for, read from the node itself, as
 * ESLint's own traverser does. Without this, tests inside such a node would go unchecked.
 */
function ownKeys(node: Node): string[] {
  return Object.keys(node).filter((key) => !NON_CHILD_KEYS.has(key) && !key.startsWith('_'));
}

function isNode(value: unknown): value is Node {
  return typeof (value as Partial<Node> | null)?.type === 'string';
}

const cache = new WeakMap<object, WeakMap<ResolvedOptions, Analysis>>();

export function analyze(sourceCode: SourceCode, options: ResolvedOptions): Analysis {
  let byOptions = cache.get(sourceCode);
  if (!byOptions) {
    byOptions = new WeakMap();
    cache.set(sourceCode, byOptions);
  }
  let analysis = byOptions.get(options);
  if (!analysis) {
    analysis = runAnalysis(sourceCode, options);
    byOptions.set(options, analysis);
  }
  return analysis;
}

function runAnalysis(sourceCode: SourceCode, options: ResolvedOptions): Analysis {
  const { states, framework } = options;
  const testNames = collectTestNames(sourceCode, options);
  /** Whole-module imports or requires, including constant aliases of them. */
  const moduleOf = (node: Node, seen: readonly Node[] = []): boolean => {
    const value = unwrap(node);
    if (seen.includes(value)) return false;
    if (framework.name === 'vitest' && isImportMetaVitest(value)) return true;
    if (value.type === 'Identifier') {
      if (isReassigned(sourceCode, value)) return false;
      if (testNames.modules.has(value.name) && declaredWhere(sourceCode, value) === 'top') return true;
      const alias = declaredValue(sourceCode, value);
      return alias !== undefined && moduleOf(alias, [...seen, value]);
    }
    const source = requireSource(value);
    return source !== undefined && framework.ownsModule(source);
  };
  /** Parameters bound to Vitest's `test` by `describe('suite', (t) => ...)`. */
  const describeTestParams = new Set<TSESLint.Scope.Variable>();
  /**
   * The test function a callee starts from and the members after it, such as `test` and
   * `['describe', 'skip']` for `test.describe.skip` or `pw.test.describe.skip`. Undefined when the callee
   * isn't one of the framework's test functions.
   */
  const target = (
    chain: Chain | undefined,
    seen: readonly Node[] = [],
  ): { root: Root; path: string[]; args: Chain['args'] } | undefined => {
    if (chain === undefined) return undefined;
    const { root, path, args } = chain;
    if (root.type === 'MetaProperty') {
      if (
        framework.name !== 'vitest' ||
        root.meta.name !== 'import' ||
        root.property.name !== 'meta' ||
        path[0] !== 'vitest' ||
        path.length < 2
      ) {
        return undefined;
      }
      const exported = framework.exports.get(path[1]);
      return exported === undefined ? undefined : { root: exported, path: path.slice(2), args };
    }
    // `require('node:test').test.skip(...)`, `require('./fixtures').checkoutTest.skip(...)`,
    // `test.extend({}).skip(...)`, or `mergeTests(a, b).skip(...)`.
    if (root.type !== 'Identifier') {
      const source = requireSource(root);
      if (source !== undefined) {
        if (framework.ownsModule(source)) {
          if (path.length === 0) {
            return framework.moduleIsDefault && framework.defaultExport
              ? { root: framework.defaultExport, path, args }
              : undefined;
          }
          const exported = framework.exports.get(path[0]);
          return exported === undefined ? undefined : { root: exported, path: path.slice(1), args };
        }
        const fixtureExports = options.fixtureImports.get(source);
        if (fixtureExports !== undefined) {
          if (path.length > 0 && fixtureExports.includes(path[0])) {
            return { root: testNames.fixtureRoot, path: path.slice(1), args };
          }
          if (fixtureExports.includes('default')) return { root: testNames.fixtureRoot, path, args };
        }
        return undefined;
      }
      const callCallee = unwrap(root.callee);
      const testRoot = framework.defaultExport ?? TEST;
      if (
        callCallee.type === 'Identifier' &&
        testNames.mergeTests.has(callCallee.name) &&
        declaredWhere(sourceCode, callCallee) === 'top'
      ) {
        return { root: testRoot, path, args };
      }
      if (callCallee.type === 'MemberExpression') {
        const name = memberName(callCallee);
        if (name === 'mergeTests' && callCallee.object.type === 'Identifier' && moduleOf(callCallee.object)) {
          return { root: testRoot, path, args };
        }
        if (name === 'extend' && !seen.includes(callCallee.object)) {
          const extended = target(chainOf(unwrap(callCallee.object), framework.factories), [
            ...seen,
            callCallee.object,
          ]);
          return extended?.path.length === 0 ? { root: extended.root, path, args } : undefined;
        }
      }
      return undefined;
    }
    if (isReassigned(sourceCode, root)) return undefined;
    if (framework.name === 'bun' && declaredVariable(sourceCode, root)?.defs.some((def) => def.type === 'Parameter'))
      return undefined;
    if (framework.name === 'vitest') {
      const variable = declaredVariable(sourceCode, root);
      if (variable !== undefined && describeTestParams.has(variable)) {
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- Vitest exports `test`
        return { root: framework.exports.get('test')!, path, args };
      }
    }
    let base = testNames.rootOf(root);
    let rest = path;
    // `pw.test.skip`, or node:test's `test.describe`, whose module is also its `test` even when
    // `test` was imported by name.
    const isModule = moduleOf(root);
    const moduleLike = isModule || (framework.defaultExport !== undefined && base === framework.defaultExport);
    const member = moduleLike ? framework.exports.get(path[0]) : undefined;
    if (member !== undefined || base === undefined) {
      base = member;
      rest = path.slice(1);
    }
    if (base !== undefined && (isModule || !isLocalVariable(sourceCode, root))) return { root: base, path: rest, args };
    const definition = declaredVariable(sourceCode, root)?.defs.find((def) => def.type === 'Variable');
    const declarator = definition?.node;
    if (
      declarator?.type === 'VariableDeclarator' &&
      declarator.id.type === 'ObjectPattern' &&
      declarator.init !== null
    ) {
      if (seen.includes(declarator)) return undefined;
      const property = declarator.id.properties.find((prop) => {
        if (prop.type !== 'Property') return false;
        const binding = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
        return binding.type === 'Identifier' && binding.name === root.name;
      });
      const key = property?.type === 'Property' ? propertyName(property) : undefined;
      const init = chainOf(unwrap(declarator.init), framework.factories);
      return key === undefined || init === undefined
        ? undefined
        : target({ ...init, path: [...init.path, key, ...path], args: [...args, ...init.args] }, [...seen, declarator]);
    }
    const value = declaredValue(sourceCode, root);
    if (value === undefined || seen.includes(value)) return undefined;
    const alias = target(chainOf(unwrap(value), framework.factories), [...seen, value]);
    return alias && { root: alias.root, path: [...alias.path, ...path], args: [...args, ...alias.args] };
  };
  let usesTest = testNames.usesModule;
  const subjects: Subject[] = [];
  const retryCounts: Analysis['retryCounts'] = [];
  const errorSuppressions: Analysis['errorSuppressions'] = [];
  const serialGroups: Analysis['serialGroups'] = [];
  const cypressReassigned =
    framework.name === 'cypress' &&
    sourceCode
      .getScope(sourceCode.ast)
      .through.some((reference) => reference.identifier.name === 'Cypress' && reference.isWrite());
  /** Follows local constants and conditional branches without executing a runtime expression. */
  const recordRetryCounts = (
    node: Node | undefined,
    keys?: ReadonlySet<string>,
    seen: readonly Node[] = [],
    scope: 'test' | 'file' | 'cypress-config' = 'test',
  ): void => {
    if (node === undefined) return;
    const own = unwrap(node);
    const value = constantValue(sourceCode, own) ?? own;
    const unreadable = (): void => {
      if (options.reportUnreadableRetries)
        retryCounts.push({ node: own, count: undefined, wholeFile: scope === 'file' });
    };
    if (seen.includes(value)) {
      unreadable();
      return;
    }
    const path = [...seen, value];
    if (value.type === 'Literal' && typeof value.value === 'number') {
      retryCounts.push({ node: own, count: value.value, wholeFile: scope === 'file' });
    } else if (
      value.type === 'Identifier' &&
      value.name === 'Infinity' &&
      declaredWhere(sourceCode, value) === 'global'
    ) {
      retryCounts.push({ node: own, count: Infinity, wholeFile: scope === 'file' });
    } else if (value.type === 'UnaryExpression' && (value.operator === '+' || value.operator === '-')) {
      const argument = constantValue(sourceCode, unwrap(value.argument)) ?? unwrap(value.argument);
      if (argument.type === 'Literal' && typeof argument.value === 'number') {
        retryCounts.push({
          node: own,
          count: value.operator === '-' ? -argument.value : argument.value,
          wholeFile: scope === 'file',
        });
      } else if (
        argument.type === 'Identifier' &&
        argument.name === 'Infinity' &&
        declaredWhere(sourceCode, argument) === 'global'
      ) {
        retryCounts.push({
          node: own,
          count: value.operator === '-' ? -Infinity : Infinity,
          wholeFile: scope === 'file',
        });
      } else unreadable();
    } else if (value.type === 'ConditionalExpression') {
      const condition = booleanOf(sourceCode, value.test, [], true);
      if (condition !== false) recordRetryCounts(value.consequent, keys, path, scope);
      if (condition !== true) recordRetryCounts(value.alternate, keys, path, scope);
    } else if (value.type === 'ObjectExpression' && keys !== undefined && keys.size > 0) {
      const unread: Node[] = [];
      const entries = new Map(objectDetails(sourceCode, value, unread, [], scope === 'cypress-config'));
      if (unread.length > 0 && ![...keys].every((key) => entries.has(key))) unreadable();
      if (scope === 'cypress-config') {
        const strategy = entries.get('experimentalStrategy');
        const settings = entries.get('experimentalOptions');
        if (
          strategy &&
          settings &&
          CYPRESS_FLAKE_STRATEGIES.has(staticText(sourceCode, strategy) ?? '') &&
          [...CYPRESS_RETRY_COUNT_KEYS].some((mode) => booleanOf(sourceCode, entries.get(mode)) === true)
        ) {
          const object = constantValue(sourceCode, unwrap(settings)) ?? unwrap(settings);
          if (object.type === 'ObjectExpression')
            recordRetryCounts(
              new Map(objectDetails(sourceCode, object, [], [], true)).get('maxRetries'),
              undefined,
              path,
            );
        }
      }
      for (const [key, count] of entries) {
        if (keys.has(key)) recordRetryCounts(count, undefined, path);
      }
    } else if (
      !(value.type === 'Literal' && (value.value === null || typeof value.value === 'boolean')) &&
      !(value.type === 'Identifier' && value.name === 'undefined' && declaredWhere(sourceCode, value) === 'global') &&
      !(value.type === 'UnaryExpression' && value.operator === 'void')
    )
      unreadable();
  };
  if (
    options.checkConfigRetries &&
    ['playwright', 'vitest', 'cypress', 'webdriverio', 'mocha'].includes(framework.name)
  ) {
    visitRunnerConfig(sourceCode, framework, (key, property, stage) => {
      if (framework.name === 'webdriverio') {
        if (stage === 'root' && key === 'specFileRetries') recordRetryCounts(property, undefined, [], 'file');
        else if (stage === 'options' && key === 'retries') recordRetryCounts(property);
      } else if (key === (framework.name === 'vitest' ? 'retry' : 'retries')) {
        recordRetryCounts(
          property,
          framework.name === 'vitest'
            ? VITEST_RETRY_COUNT_KEYS
            : framework.name === 'cypress'
              ? CYPRESS_RETRY_COUNT_KEYS
              : undefined,
          [],
          framework.name === 'cypress' ? 'cypress-config' : 'test',
        );
      }
    });
  }
  const claimed = new Set<Comment>();
  const allComments = sourceCode.getAllComments();
  const commentedOut = findCommentedOutTests(
    sourceCode,
    allComments,
    new Set([
      ...options.testFunctions,
      ...[...testNames.roots].flatMap(([name, root]) => (root.kind === 'hook' ? [] : [name])),
      ...[...framework.exports, ...framework.globals].flatMap(([name, root]) => (root.kind === 'hook' ? [] : [name])),
    ]),
    new Set(
      [...framework.testMembers, ...framework.describeMembers, 'describe', 'step'].map((m) => m.replace('()', '')),
    ),
    states,
  );
  const comments = allComments.filter((comment) => !commentedOut.comments.has(comment));
  const fileTagPattern =
    framework.name === 'vitest'
      ? /^(\s*(?:\*\s*)?@module-tag\s+)([\w\-/]+)\b/
      : framework.name === 'jest'
        ? /^(\s*(?:\*\s*)?@group\s+)([\w\-/]+)\b/
        : undefined;
  const fileTagBlocks: { comment: Comment; block: Comment[]; tags: TagOccurrence[]; loc: TSESTree.SourceLocation }[] =
    [];
  const fileTagComments = new Set<Comment>();
  if (fileTagPattern !== undefined) {
    for (let i = 0; i < comments.length; i++) {
      const comment = comments[i];
      const tags: TagOccurrence[] = [];
      let loc: TSESTree.SourceLocation | undefined;
      for (const { text, start } of commentLines(comment)) {
        const match = fileTagPattern.exec(text);
        if (!match) continue;
        const tagStart = start + match[1].length;
        const tagEnd = tagStart + match[2].length;
        const lineLoc = {
          start: sourceCode.getLocFromIndex(start + text.search(/\S/)),
          end: sourceCode.getLocFromIndex(start + text.trimEnd().length),
        };
        loc ??= lineLoc;
        tags.push({ tag: `@${match[2]}`, node: sourceCode.ast, loc: lineLoc, range: [tagStart, tagEnd], plain: true });
      }
      if (tags.length === 0 || loc === undefined) continue;
      const hasState = states.some((s) => s.tag !== undefined && tags.some((t) => t.tag === s.tag));
      const block: Comment[] = [comment];
      if (hasState) {
        let nextLine = comment.loc.start.line;
        for (let j = i - 1; j >= 0; j--) {
          const prev = comments[j];
          const prevDirective = directiveOf(prev);
          if (prevDirective?.kind === 'eslint-disable' || prevDirective?.kind === 'eslint-enable') break;
          if (!options.allowBlankLine && nextLine - prev.loc.end.line > 1) break;
          if (sourceCode.getTokensBetween(prev, comment, { includeComments: false }).length > 0) break;
          const before = sourceCode.getTokenBefore(prev, { includeComments: false });
          if (before?.loc.end.line === prev.loc.start.line) break;
          block.unshift(prev);
          nextLine = prev.loc.start.line;
        }
      }
      const previous = fileTagBlocks.at(-1);
      if (previous && block.includes(previous.comment)) {
        for (const item of block) {
          if (!previous.block.includes(item)) previous.block.push(item);
        }
        previous.tags.push(...tags);
        previous.comment = comment;
      } else {
        fileTagBlocks.push({ comment, block, tags, loc });
      }
      for (const item of block) fileTagComments.add(item);
    }
  }
  const callComments = (call: TSESTree.CallExpression, anchor = anchorOf(call)): Comment[] => {
    const block = commentBlock(sourceCode, anchor, options.allowBlankLine).filter(
      (comment) => !commentedOut.comments.has(comment) && !fileTagComments.has(comment),
    );
    let expr: Node = call;
    while (
      expr.parent.type === 'AwaitExpression' ||
      expr.parent.type === 'ChainExpression' ||
      expr.parent.type === 'TSAsExpression' ||
      expr.parent.type === 'TSNonNullExpression' ||
      expr.parent.type === 'TSSatisfiesExpression' ||
      expr.parent.type === 'TSTypeAssertion'
    ) {
      expr = expr.parent;
    }
    const inner =
      expr.parent.type === 'ArrowFunctionExpression' &&
      expr.parent.body.range[0] === expr.range[0] &&
      expr.parent.body.range[1] === expr.range[1]
        ? expr
        : expr.parent.type === 'ExpressionStatement' && expr.parent !== anchor
          ? expr.parent
          : undefined;
    if (inner && inner.loc.start.line > anchor.loc.start.line) {
      for (const comment of commentBlock(sourceCode, inner, options.allowBlankLine)) {
        if (!commentedOut.comments.has(comment) && !fileTagComments.has(comment) && !block.includes(comment))
          block.push(comment);
      }
    }
    return block;
  };
  const recordSerialGroup = (call: TSESTree.CallExpression): void => {
    serialGroups.push({
      node: call,
      comments: callComments(call),
    });
  };
  const regions = disableRegions(allComments, states);
  // A region's marker covers every test up to its `eslint-enable`, so it is never the own marker of the first.
  const regionComments = new Set(regions.map((r) => r.comment));
  // `test.skip(...); // eslint-disable-line rule -- SKIP: TRADE-1` holds its marker on the test's own line.
  const lineDirectives = new Map<number, Comment[]>();
  for (const comment of comments) {
    if (directiveOf(comment)?.kind !== 'eslint-disable-line') continue;
    lineDirectives.set(comment.loc.start.line, [...(lineDirectives.get(comment.loc.start.line) ?? []), comment]);
  }
  const stack: Subject[] = [];
  const infos: InfoName[] = [];
  const infoOf = (id: TSESTree.Identifier): InfoName | undefined => {
    const info = infos.findLast((entry) => entry.name === id.name);
    return info?.binding !== undefined &&
      declaredVariable(sourceCode, id) !== declaredVariable(sourceCode, info.binding)
      ? undefined
      : info;
  };
  const keys = sourceCode.visitorKeys as Record<string, readonly string[] | undefined>;
  /** States an options object can put a test in, such as `skip` for Vitest's `{ skip: true }`. */
  const optionModifiers = new Set<string>(framework.optionEffects.values());
  if (framework.retryOption !== undefined) optionModifiers.add('retry');
  /** Bodies of Playwright `test.step(...)` callbacks, so `isGuarded` sees enclosing branches. */
  const stepBodies = new Set<Node>();
  /** Bodies of Mocha and node:test tests and hooks written as a `function`, where `this.skip()` skips at runtime. */
  const thisBodies = new Map<Node, Subject | undefined>();
  /** Describe bodies written as a `function`, whose `this` is Mocha's suite, which `this.retries()` acts on. */
  const suiteBodies = new Map<Node, Subject | undefined>();
  /** Node context getters belong to the test or hook in which they are evaluated. */
  const contextBodies = new Map<Node, Subject | undefined>();

  /**
   * Whether `anchor` or a statement around it has a comment that says something above it or at the end of its
   * first line, as `// why` above an `if` or after its `{`, up to `owner`, the test or describe the call acts on. The walk goes on through a callback passed to another
   * call, such as a hook's or a step's, but stops at a function declared some other way.
   */
  const commentedAround = (anchor: Node, owner: Node | undefined): boolean => {
    for (let node: Node | undefined = anchor; node; node = node.parent) {
      if (FUNCTIONS.has(node.type)) {
        const call: Node | undefined = node.parent;
        if (
          call?.type !== 'CallExpression' ||
          (owner?.range[0] === call.range[0] && owner.range[1] === call.range[1]) ||
          !(call.arguments as Node[]).includes(node)
        ) {
          return false;
        }
        continue;
      }
      const container = node.parent;
      if (!container || !STATEMENT_CONTAINERS.has(container.type)) continue;
      const block = commentBlock(sourceCode, node, options.allowBlankLine);
      if (block.some((c) => !commentedOut.comments.has(c) && !regionComments.has(c) && hasText(c))) return true;
      // `if (isMobile) { // why`: a comment at the end of the line the statement starts on.
      if (
        sourceCode
          .getCommentsInside(node)
          .some(
            (c) =>
              c.loc.start.line === node.loc.start.line &&
              !commentedOut.comments.has(c) &&
              !regionComments.has(c) &&
              hasText(c),
          )
      ) {
        return true;
      }
    }
    return false;
  };

  /** Whether a comment that says something ends the line `node` ends on, as `test.skip(isMobile); // why`. */
  const trailingText = (node: Node): boolean =>
    sourceCode
      .getCommentsAfter(node)
      .some((comment) => comment.loc.start.line === node.loc.end.line && hasText(comment));

  /**
   * `modifiers` maps each state modifier the call has to whether it always applies; a conditional one,
   * like `test.skip(isMobile)` or Vitest's `skipIf(...)`, needs a ticket only with `requireTicketForConditional`.
   */
  const makeSubject = (
    kind: Subject['kind'],
    call: TSESTree.CallExpression,
    modifiers: ReadonlyMap<string, boolean>,
    tagInfo: TagInfo,
    parent = stack.at(-1),
  ): Subject => {
    const anchor = anchorOf(call);
    const block = callComments(call, anchor);
    block.push(...(lineDirectives.get(call.loc.start.line) ?? []));
    const inRegions = regions.filter((r) => r.start <= call.range[0] && call.range[0] < r.end);
    for (const comment of [...block, ...inRegions.map((r) => r.comment)]) claimed.add(comment);
    // A region's description says why a rule is off, not why a test is skipped; its marker's ticket counts.
    const commented = block.some((comment) => !regionComments.has(comment) && hasText(comment));
    // A comment at the end of the line also says why. A runtime call can also say why above the statements
    // around it in its function, above its test, or in its arguments.
    const reasonedCall = (modifier: string): boolean =>
      trailingText(anchor) ||
      (kind === 'runtime' &&
        ((framework.reasonArgument !== undefined && callReason(sourceCode, call, framework.reasonArgument, modifier)) ||
          parent?.commented === true ||
          commentedAround(anchor, parent?.node)));
    const ownTags = new Set(tagInfo.tags.map((t) => t.tag));
    const sources: StateSource[] = [];
    for (const state of states) {
      if (state.modifier === undefined) {
        if (ownTags.has(state.tag)) sources.push({ state, required: true });
        continue;
      }
      const always = modifiers.get(state.modifier);
      if (always === undefined) continue;
      const source: StateSource = { state, required: always || options.requireTicketForConditional };
      if (
        options.ticketsFromReasons &&
        kind === 'runtime' &&
        framework.reasonArgument !== undefined &&
        (state.modifier !== 'slow' || call.arguments.length > 1)
      ) {
        const argument =
          framework.reasonArgument === 'only'
            ? call.arguments.at(0)
            : call.arguments.length === 1
              ? call.arguments[0]
              : call.arguments.at(1);
        const text = argument && staticText(sourceCode, argument);
        if (argument && text !== undefined) source.reasonTicket = { node: argument, text };
      }
      if (!always) {
        source.reasoned = commented || tagInfo.reasonedOptions.has(state.modifier) || reasonedCall(state.modifier);
      }
      sources.push(source);
    }
    const inherited = new Set<string>();
    const unknownStates = new Set<string>();
    if (parent && kind !== 'runtime') {
      for (const name of parent.inherited) inherited.add(name);
      for (const source of parent.states) inherited.add(source.state.name);
      for (const name of parent.unknownStates) unknownStates.add(name);
    }
    for (const state of states) {
      const unknown =
        state.modifier === undefined
          ? tagInfo.unread.length > 0
          : tagInfo.opaqueDetails && optionModifiers.has(state.modifier);
      if (unknown) unknownStates.add(state.name);
    }
    const subject: Subject = {
      kind,
      node: call,
      anchor,
      parent,
      states: sources,
      commented,
      inherited,
      runtimeStates: new Set(),
      tags: tagInfo.tags,
      unreadTags: tagInfo.unread,
      unknownStates,
      sharedStates: new Set(),
      markers: block.flatMap((comment) => (regionComments.has(comment) ? [] : parseMarkers(comment, states))),
      regionMarkers: inRegions.flatMap((r) => r.markers),
      annotationTickets: tagInfo.annotations,
      unreadTickets: tagInfo.unreadAnnotations,
      dynamicTitle: tagInfo.dynamic,
    };
    subjects.push(subject);
    return subject;
  };

  /**
   * The state modifiers of a declaration, from its members and, in Vitest, its options object. `args`
   * holds the conditions of members such as `skipIf()`.
   */
  const modifiersOf = (members: string[], details: [string, Node][], args: Chain['args']): Map<string, boolean> => {
    const modifiers = new Map<string, boolean>();
    const add = (modifier: string, always: boolean): void => {
      if (!modifiers.get(modifier)) modifiers.set(modifier, always);
    };
    for (const member of framework.name === 'bun' ? new Set(members) : members) {
      const effect = framework.effects.get(member);
      if (!effect) continue;
      if (effect.when === undefined) {
        add(effect.modifier, true);
        continue;
      }
      // `skipIf(true)` always skips and `skipIf(false)` never does, like `{ skip: true }` and `{ skip: false }`.
      if (framework.name === 'bun') {
        for (const [factory, argument] of args) {
          if (factory !== member) continue;
          const condition = booleanOf(sourceCode, argument, [], true);
          if (condition === undefined) add(effect.modifier, false);
          else if (condition === effect.when) add(effect.modifier, true);
        }
        continue;
      }
      const condition = booleanOf(sourceCode, args.find(([factory]) => factory === member)?.[1]);
      if (condition === undefined) modifiers.set(effect.modifier, false);
      else if (condition === effect.when) modifiers.set(effect.modifier, true);
      else modifiers.delete(effect.modifier);
    }
    // `{ skip: true }` always skips, `{ skip: isMobile }` only sometimes, `{ skip: false }` never.
    for (const [key, value] of details) {
      if (key === framework.retryOption) {
        if (retries(sourceCode, value, retryOptionKeys(framework))) add('retry', true);
        continue;
      }
      const modifier = framework.optionEffects.get(key);
      const always = framework.anyOptionValue ? optionApplies(sourceCode, value) : booleanOf(sourceCode, value);
      if (modifier && always !== false) add(modifier, always === true);
    }
    const first = framework.exclusiveStates.findIndex((state) => modifiers.get(state) === true);
    if (first !== -1) for (const state of framework.exclusiveStates.slice(first + 1)) modifiers.delete(state);
    return modifiers;
  };

  /**
   * The modifiers of a declaration, with `todo` for a Mocha test that has only a title, which Mocha runs as
   * pending: someone has yet to write it. A skipped one, as `it.skip('title')`, stays a skip.
   */
  const declarationModifiers = (
    kind: Root['kind'],
    args: TSESTree.CallExpressionArgument[],
    modifiers: Map<string, boolean>,
    todoWithoutBody = framework.todoWithoutBody,
  ): Map<string, boolean> => {
    const withoutBody =
      args.length === 1 || (framework.name === 'vitest' && args.length === 2 && isObject(sourceCode, args[1]));
    if (todoWithoutBody && kind === 'test' && withoutBody && modifiers.get('skip') !== true) {
      modifiers.set('todo', true);
    }
    return modifiers;
  };

  /** Keeps the body of a test or hook written as a `function`, whose `this` can skip it, as in Mocha. */
  const addThisBody = (args: TSESTree.CallExpressionArgument[], owner?: Subject): void => {
    const body = asFunction(args.findLast(isFunction));
    if (body?.type === 'FunctionExpression') thisBodies.set(body, owner);
  };

  /**
   * What a body can change the test's state with: Playwright's `testInfo`, Vitest's test context, or
   * Jasmine's `pending()`.
   */
  const bodyInfos = (
    args: TSESTree.CallExpressionArgument[],
    path: string[],
    declaration = false,
    infoParam?: number,
  ): InfoName[] => {
    const body = asFunction(args.slice(framework.functionTitle && declaration ? 1 : 0).findLast(isFunction));
    if (!body) return [];
    if (framework.name === 'node-test') contextBodies.set(body, stack.at(-1));
    const functions = [
      ...[...framework.runtimeFunctions].map(([name, modifier]): InfoName => ({
        name,
        method: modifier,
        runtimeFunction: { name, imported: false },
      })),
      ...[...testNames.runtime].map(([local, fn]): InfoName => ({
        name: local,
        method: fn.modifier,
        runtimeFunction: { name: fn.name, imported: true },
      })),
    ];
    // `test.each(table)` passes the row to the body, and `test.for(cases)` passes it before the context.
    if (!framework.info || path.includes('each()')) return functions;
    const param = body.params.at((infoParam ?? framework.info.param) + (path.includes('for()') ? 1 : 0));
    return [...functions, ...infoNames(param, framework.info.methods)];
  };

  /**
   * What a callee declares and with which members: `describe` and `['skip']` for `test.describe.skip`.
   * Undefined for a hook.
   */
  const declarationOf = ({ root, path, args }: NonNullable<ReturnType<typeof target>>) => {
    if (root.kind === 'hook') return undefined;
    const playwrightDescribe = framework.playwright && path[0] === 'describe';
    const kind = playwrightDescribe ? 'describe' : root.kind;
    const written = playwrightDescribe ? path.slice(1) : path;
    return {
      kind,
      members: [...root.modifiers, ...written],
      written,
      args,
      todoWithoutBody: root.todoWithoutBody ?? framework.todoWithoutBody,
    };
  };
  type Declaration = NonNullable<ReturnType<typeof declarationOf>>;

  /**
   * Whether a call with these members and arguments declares a test or describe of this kind. Only the
   * members written after the name must exist: Jasmine's `xit` skips, but it has no `it.skip`.
   */
  const declares = (
    { kind, members, written, todoWithoutBody }: Declaration,
    args: TSESTree.CallExpressionArgument[],
  ): boolean => {
    const allowed = kind === 'test' ? framework.testMembers : framework.describeMembers;
    return (
      written.every((m) => allowed.has(m)) && isDeclaration(sourceCode, framework, kind, args, members, todoWithoutBody)
    );
  };

  /**
   * `(isCI ? describe.skip : describe)('order entry', ...)`: a test or describe whose function is picked by
   * a condition. A state that only one side has depends on the condition, like `test.skip(isCI)`.
   */
  const registerDescribeParam = (
    body: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression | undefined,
  ): void => {
    if (framework.name !== 'vitest') return;
    const firstParam = body?.params.at(0);
    const paramId = firstParam?.type === 'AssignmentPattern' ? firstParam.left : firstParam;
    if (paramId?.type === 'Identifier') {
      const variable = declaredVariable(sourceCode, paramId);
      if (variable) describeTestParams.add(variable);
    }
  };
  const pickedDeclaration = (
    call: TSESTree.CallExpression,
    picker: Node,
  ): { subject: Subject; infos: InfoName[] } | undefined => {
    const callee = unwrap(picker);
    if (callee.type !== 'ConditionalExpression') return undefined;
    const choices = (node: Node, seen: readonly Node[] = []): Declaration[] | undefined => {
      const value = unwrap(node);
      if (seen.includes(value)) return undefined;
      const next = [...seen, value];
      if (value.type === 'ConditionalExpression') {
        const condition = booleanOf(sourceCode, value.test);
        if (condition !== undefined) return choices(condition ? value.consequent : value.alternate, next);
        const yes = choices(value.consequent, next);
        const no = choices(value.alternate, next);
        return yes === undefined || no === undefined ? undefined : [...yes, ...no];
      }
      const picked = target(chainOf(value, framework.factories));
      const declaration = picked && declarationOf(picked);
      if (declaration) return [declaration];
      const aliased = aliasValue(value);
      return aliased === undefined ? undefined : choices(aliased, next);
    };
    const alternatives = choices(callee);
    const args = call.arguments;
    if (alternatives === undefined) return undefined;
    const [first] = alternatives;
    if (!alternatives.every((choice) => choice.kind === first.kind && declares(choice, args))) return undefined;
    usesTest = true;
    if (
      framework.playwright &&
      first.kind === 'describe' &&
      alternatives.every(
        ({ written }) =>
          written[0] === 'serial' && (written.length === 1 || (written.length === 2 && written[1] === 'only')),
      )
    ) {
      recordSerialGroup(call);
    }
    const { details, tagInfo } = headOf(call, first.kind);
    const branches = alternatives.map(({ members, args: conditions, todoWithoutBody }) => {
      const branch = declarationModifiers(
        first.kind,
        args,
        modifiersOf(members, details.entries, conditions),
        todoWithoutBody,
      );
      if (
        framework.name === 'webdriverio' &&
        first.kind === 'test' &&
        !members.includes('only') &&
        !members.includes('skip') &&
        args.length >= 3 &&
        !isFunction(args[2]) &&
        retries(sourceCode, args[2])
      ) {
        branch.set('retry', true);
      }
      return branch;
    });
    if (
      framework.name === 'webdriverio' &&
      first.kind === 'test' &&
      args.length >= 3 &&
      !isFunction(args[2]) &&
      alternatives.some(({ members }) => !members.includes('only') && !members.includes('skip'))
    ) {
      recordRetryCounts(args[2]);
    }
    const body = asFunction(args.findLast(isFunction));
    if (
      first.kind === 'describe' &&
      alternatives.every(({ members }) => !members.includes('each()') && !members.includes('for()'))
    ) {
      registerDescribeParam(body);
    }
    const modifiers = new Map<string, boolean>();
    for (const modifier of new Set(branches.flatMap((branch) => [...branch.keys()]))) {
      modifiers.set(
        modifier,
        branches.every((branch) => branch.get(modifier) === true),
      );
    }
    const infos = first.kind === 'test' ? bodyInfos(args, first.members, true) : [];
    const subject = makeSubject(first.kind, call, modifiers, tagInfo);
    if (first.kind === 'test') addThisBody(args, subject);
    if (first.kind === 'describe' && body?.type === 'FunctionExpression') suiteBodies.set(body, subject);
    return { subject, infos };
  };

  /** The details, tags and annotations of a declaration; node:test lets it leave out its title. */
  const headOf = (call: TSESTree.CallExpression, kind: 'test' | 'describe'): { details: Details; tagInfo: TagInfo } => {
    const args = call.arguments;
    const untitled = leavesOutTitle(sourceCode, framework, args);
    const index = untitled && !isFunction(args[0]) ? 0 : 1;
    const details =
      framework.name === 'bun'
        ? kind === 'describe' || args.length < 3
          ? { entries: [], unread: [] }
          : detailsOf(sourceCode, call, isObject(sourceCode, args[1]) ? 1 : 2)
        : detailsOf(sourceCode, call, index);
    if (framework.name === 'vitest' || framework.name === 'cypress' || framework.name === 'bun') {
      const count = details.entries.findLast(([key]) => key === framework.retryOption);
      recordRetryCounts(count?.[1], retryOptionKeys(framework));
    }
    const annotations =
      options.annotations === undefined || framework.annotations === undefined
        ? { annotations: [], unreadAnnotations: [] }
        : collectAnnotations(sourceCode, details, framework.annotations, options.annotations);
    const reasonedOptions = new Set<string>();
    if (framework.anyOptionValue) {
      for (const [key, value] of details.entries) {
        const modifier = framework.optionEffects.get(key);
        if (modifier && optionReason(sourceCode, value)) reasonedOptions.add(modifier);
      }
    }
    return {
      details,
      tagInfo: { ...collectTags(sourceCode, call, !untitled, framework, details), ...annotations, reasonedOptions },
    };
  };

  const declare = (
    call: TSESTree.CallExpression,
    { kind, members, args: conditions, todoWithoutBody }: Declaration,
    infos: InfoName[],
  ): { subject: Subject; infos: InfoName[] } => {
    const args = call.arguments;
    const { details, tagInfo } = headOf(call, kind);
    const modifiers = declarationModifiers(
      kind,
      args,
      modifiersOf(members, details.entries, conditions),
      todoWithoutBody,
    );
    if (
      framework.name === 'webdriverio' &&
      kind === 'test' &&
      !members.includes('only') &&
      !members.includes('skip') &&
      args.length >= 3 &&
      !isFunction(args[2])
    ) {
      recordRetryCounts(args[2]);
      if (retries(sourceCode, args[2])) modifiers.set('retry', true);
    }
    const subject = makeSubject(kind, call, modifiers, tagInfo);
    if (kind === 'test') addThisBody(args, subject);
    const body = asFunction(args.findLast(isFunction));
    if (kind === 'describe' && body?.type === 'FunctionExpression') suiteBodies.set(body, subject);
    if (kind === 'describe' && !members.includes('each()') && !members.includes('for()')) registerDescribeParam(body);
    return { subject, infos };
  };

  /** Whether a stable binding is node:test's getTestContext export. */
  const isContextGetter = (node: Node, seen: readonly Node[] = []): boolean => {
    const value = unwrap(node);
    if (seen.includes(value)) return false;
    if (value.type === 'MemberExpression') return memberName(value) === 'getTestContext' && moduleOf(value.object);
    if (value.type !== 'Identifier' || isReassigned(sourceCode, value)) return false;
    const definition = declaredVariable(sourceCode, value)?.defs[0];
    if (definition?.type === 'ImportBinding') {
      return (
        definition.node.type === 'ImportSpecifier' &&
        importedName(definition.node) === 'getTestContext' &&
        definition.parent.type === 'ImportDeclaration' &&
        framework.ownsModule(definition.parent.source.value)
      );
    }
    if (definition?.type !== 'Variable' || definition.node.init === null) return false;
    const { id, init } = definition.node;
    if (id.type === 'Identifier') return isContextGetter(init, [...seen, value]);
    return (
      id.type === 'ObjectPattern' &&
      moduleOf(init) &&
      id.properties.some(
        (prop) =>
          prop.type === 'Property' &&
          propertyName(prop) === 'getTestContext' &&
          prop.value.type === 'Identifier' &&
          prop.value.name === value.name,
      )
    );
  };

  /** A context or runtime method, following stable local aliases and bound methods. */
  const resolveInfo = (node: Node, seen: readonly Node[] = []): InfoName | undefined => {
    const value = unwrap(node);
    if (seen.includes(value)) return undefined;
    const path = [...seen, value];
    if (value.type === 'ThisExpression') {
      const owner = thisFunction(value);
      return owner !== undefined && thisBodies.has(owner) && framework.thisMethods.size > 0
        ? { name: 'this', methods: framework.thisMethods, owner: thisBodies.get(owner) }
        : undefined;
    }
    if (value.type === 'CallExpression') {
      if (framework.name === 'node-test' && isContextGetter(value.callee)) {
        for (let parent: Node | undefined = value.parent; parent; parent = parent.parent) {
          if (!FUNCTIONS.has(parent.type)) continue;
          return contextBodies.has(parent)
            ? { name: 'getTestContext', methods: framework.thisMethods, owner: contextBodies.get(parent) }
            : undefined;
        }
        return undefined;
      }
      if (framework.playwright && target(chainOf(value.callee, framework.factories))?.path.join('.') === 'info') {
        return { name: 'info', methods: RUNTIME_MODIFIERS };
      }
      const bind = unwrap(value.callee);
      if (bind.type !== 'MemberExpression' || memberName(bind) !== 'bind') return undefined;
      if (value.arguments[0]?.type === 'SpreadElement') return undefined;
      const source = resolveInfo(bind.object, path);
      return source?.method === undefined
        ? undefined
        : { ...source, boundArgs: [...(source.boundArgs ?? []), ...value.arguments.slice(1)] };
    }
    if (value.type === 'MemberExpression') {
      const name = memberName(value);
      if (name === undefined) return undefined;
      const object = resolveInfo(value.object, path);
      return object?.methods?.has(name) ? { name, method: name, step: object.step, owner: object.owner } : undefined;
    }
    if (value.type !== 'Identifier' || isReassigned(sourceCode, value)) return undefined;
    const direct = infoOf(value);
    if (direct !== undefined) {
      const fn = direct.runtimeFunction;
      return fn && declaredWhere(sourceCode, value) !== (fn.imported ? 'top' : 'global') ? undefined : direct;
    }
    const definition = declaredVariable(sourceCode, value)?.defs.find((def) => def.type === 'Variable');
    const declarator = definition?.node;
    if (declarator?.type !== 'VariableDeclarator' || declarator.init === null) return undefined;
    const source = resolveInfo(declarator.init, path);
    if (source === undefined) return undefined;
    if (declarator.id.type === 'Identifier') return { ...source, name: value.name, runtimeFunction: undefined };
    if (declarator.id.type !== 'ObjectPattern' || source.methods === undefined) return undefined;
    const property = declarator.id.properties.find((prop) => {
      if (prop.type !== 'Property') return false;
      const binding = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
      return binding.type === 'Identifier' && binding.name === value.name;
    });
    const name = property?.type === 'Property' ? propertyName(property) : undefined;
    return name !== undefined && source.methods.has(name)
      ? { name: value.name, method: name, step: source.step, owner: source.owner }
      : undefined;
  };

  /** node:test's `t.test('title', fn)`: a subtest declared through the context of the test around it. */
  const subtestOf = (call: TSESTree.CallExpression): { subject: Subject; infos: InfoName[] } | undefined => {
    const callee = unwrap(call.callee);
    if (!framework.subtests || callee.type !== 'MemberExpression' || memberName(callee) !== 'test') return undefined;
    if (!resolveInfo(callee.object)?.methods) return undefined;
    const declaration: Declaration = {
      kind: 'test',
      members: [],
      written: [],
      args: [],
      todoWithoutBody: false,
    };
    return declares(declaration, call.arguments)
      ? declare(call, declaration, bodyInfos(call.arguments, []))
      : undefined;
  };

  /**
   * The value of a constant that holds a test function the collected names can't: one a condition picks, as
   * `const itIf = isCI ? it.skip : it`, one a factory builds, as `const d = describe.runIf(hasDocker)`, or any
   * declared inside a function.
   */
  const aliasValue = (rawCallee: Node): Node | undefined => {
    const callee = unwrap(rawCallee);
    if (callee.type !== 'Identifier' || (testNames.rootOf(callee) && !isLocalVariable(sourceCode, callee)))
      return undefined;
    const seen = new Set<Node>();
    let value = declaredValue(sourceCode, callee);
    while (value !== undefined && !seen.has(value)) {
      seen.add(value);
      const expression = unwrap(value);
      if (expression.type !== 'Identifier') return ALIAS_VALUES.has(expression.type) ? value : undefined;
      value = declaredValue(sourceCode, expression);
    }
    return undefined;
  };

  /**
   * Whether the declaration of a constant that holds a test function says why above it or at the end of its
   * line, as `// no symlinks on Windows` above `const posixTest = isWindows ? test.skip : test`.
   */
  const aliasCommented = (value: Node): boolean => {
    const statement = anchorOf(value);
    const block = commentBlock(sourceCode, statement, options.allowBlankLine);
    return (
      block.some((c) => !commentedOut.comments.has(c) && !regionComments.has(c) && hasText(c)) ||
      trailingText(statement)
    );
  };

  const visitCall = (original: TSESTree.CallExpression): { subject?: Subject; infos?: InfoName[] } => {
    if (framework.playwright && options.annotations !== undefined && framework.annotations !== undefined) {
      const callee = unwrap(original.callee);
      if (callee.type === 'MemberExpression' && memberName(callee) === 'push') {
        const receiver = unwrap(callee.object);
        if (receiver.type === 'MemberExpression' && memberName(receiver) === 'annotations') {
          const info = resolveInfo(receiver.object);
          if (info?.methods === RUNTIME_MODIFIERS) {
            const owner = info.owner ?? stack.findLast((s) => s.kind === 'test' || s.kind === 'describe');
            if (owner) {
              const pushed = collectAnnotationValues(
                sourceCode,
                original.arguments.map((arg) => (arg.type === 'SpreadElement' ? arg.argument : arg)),
                framework.annotations,
                options.annotations,
              );
              owner.annotationTickets.push(...pushed.annotations);
              owner.unreadTickets.push(...pushed.unreadAnnotations);
            }
          }
        }
      }
    }
    if (framework.name === 'cypress') {
      const callee = unwrap(original.callee);
      const object = callee.type === 'MemberExpression' ? unwrap(callee.object) : undefined;
      const argument = original.arguments.at(1);
      const callback = argument && unwrap(argument);
      const firstArg = original.arguments.at(0);
      const event = firstArg && unwrap(firstArg);
      if (
        callee.type === 'MemberExpression' &&
        memberName(callee) === 'on' &&
        object?.type === 'Identifier' &&
        object.name === 'Cypress' &&
        !declaredVariable(sourceCode, object)?.defs.length &&
        !isReassigned(sourceCode, object) &&
        !cypressReassigned &&
        event?.type === 'Literal' &&
        event.value === 'uncaught:exception' &&
        (callback?.type === 'ArrowFunctionExpression' || callback?.type === 'FunctionExpression') &&
        !callback.async &&
        !callback.generator
      ) {
        const body = callback.body;
        const value =
          body.type === 'BlockStatement'
            ? body.body.length === 1 && body.body[0].type === 'ReturnStatement'
              ? body.body[0].argument
              : undefined
            : body;
        const returned = value && unwrap(value);
        if (returned?.type === 'Literal' && returned.value === false) {
          errorSuppressions.push({
            node: original,
            comments: callComments(original),
          });
        }
      }
    }
    const alias = aliasValue(throughFunctionMethods(original).callee);
    const visited = visitDeclaredCall(original, alias);
    if (alias && visited.subject && aliasCommented(alias)) {
      for (const source of visited.subject.states) if (source.reasoned === false) source.reasoned = true;
    }
    return visited;
  };

  const visitDeclaredCall = (
    original: TSESTree.CallExpression,
    alias: Node | undefined,
  ): { subject?: Subject; infos?: InfoName[] } => {
    const normalized = throughFunctionMethods(original);
    const expanded =
      alias === undefined
        ? normalized
        : throughFunctionMethods({ ...normalized, callee: alias as TSESTree.Expression });
    const call =
      expanded.arguments === normalized.arguments ? normalized : { ...normalized, arguments: expanded.arguments };
    const written = expanded.callee;
    const callee = target(chainOf(written, framework.factories));
    if (callee === undefined) {
      return (
        subtestOf({ ...call, callee: written }) ??
        pickedDeclaration(call, written) ?? {
          subject: runtimeCall(normalized) ?? retryCall({ ...call, callee: written }),
        }
      );
    }
    usesTest = true;
    const args = call.arguments;
    const { path } = callee;
    // `test.describe.configure(...)`, or `describe.configure(...)` with `const { describe } = test`.
    const configure =
      (path.length === 2 && path[0] === 'describe' && path[1] === 'configure') ||
      (callee.root === DESCRIBE && path.length === 1 && path[0] === 'configure');
    if (framework.retryCall === 'describe.configure' && configure) {
      const { entries } = detailsOf(sourceCode, call, 0);
      const mode = entries.findLast(([key]) => key === 'mode');
      if (mode && staticText(sourceCode, mode[1]) === 'serial') recordSerialGroup(call);
      const count = entries.findLast(([key]) => key === 'retries');
      return { subject: retrySubject(call, count?.[1], 'configure') };
    }
    if (framework.name === 'vitest' && path.length === 1 && (path[0] === 'beforeEach' || path[0] === 'aroundEach')) {
      return { infos: bodyInfos(args, [], false, path[0] === 'aroundEach' ? 1 : 0) };
    }
    const declaration = declarationOf(callee);
    // Vitest's `beforeEach((context) => context.skip())`, `aroundEach((run, context) => ...)` and
    // Mocha's `before(function () { this.skip(); })` skip the tests they run for.
    if (declaration === undefined) {
      if (callee.root.noContext) return { infos: [] };
      addThisBody(args);
      return { infos: bodyInfos(args, path, false, callee.root.infoParam) };
    }

    if (framework.playwright) {
      // `test.step('fills the order', async (step) => {...})` or `test.step.skip(...)`. The step's body
      // gets a `TestStepInfo` that can skip the step at runtime.
      const step = path.join('.');
      if ((step === 'step' || step === 'step.skip') && args.length >= 2) {
        const subject = makeSubject('step', call, modifiersOf(path.slice(1), [], callee.args), NO_TAGS);
        const body = asFunction(args[1]);
        if (body) stepBodies.add(body);
        const param = body?.params.at(0);
        return { subject, infos: infoNames(param, STEP_INFO_METHODS, subject) };
      }
    }
    const { kind, members, written: declarationMembers } = declaration;
    if (
      framework.playwright &&
      kind === 'describe' &&
      declarationMembers[0] === 'serial' &&
      (declarationMembers.length === 1 || (declarationMembers.length === 2 && declarationMembers[1] === 'only'))
    ) {
      recordSerialGroup(call);
    }
    // A describe's body gets no test context: node:test passes one that can't skip.
    const declared = declares(declaration, args);
    const bodyInfo = kind === 'describe' ? [] : bodyInfos(args, path, declared);
    if (declared) return declare(call, declaration, bodyInfo);
    // test.skip(), test.fixme(), test.fail() and test.slow() in a test, a describe or a hook.
    if (framework.playwright && members.length === 1 && RUNTIME_MODIFIERS.has(members[0])) {
      return { subject: runtimeSubject(call, members[0]), infos: bodyInfo };
    }
    return { infos: bodyInfo };
  };

  /**
   * `testInfo.skip()`, `step.skip()`, `test.info().skip()`, Vitest's `context.skip()` or `skip()`,
   * Mocha's `this.skip()`, node:test's `t.skip()` and `t.todo()`, and Jasmine's `pending()`.
   */
  const runtimeCall = (call: TSESTree.CallExpression): Subject | undefined => {
    const info = resolveInfo(call.callee);
    if (info?.method === undefined) return undefined;
    const applied =
      info.boundArgs === undefined ? call : { ...call, arguments: [...info.boundArgs, ...call.arguments] };
    const subject = runtimeSubject(applied, info.method, info.step ?? info.owner);
    if (subject) subject.functionName = info.runtimeFunction?.name;
    return subject;
  };

  /**
   * Mocha's `this.retries(2)` in a describe, test or hook written as a `function`, and Jest's
   * `jest.retryTimes(3)` with Jest's own `jest`.
   */
  const retryCall = (call: TSESTree.CallExpression): Subject | undefined => {
    const callee = unwrap(call.callee);
    if (callee.type !== 'MemberExpression') return undefined;
    const name = memberName(callee);
    const object = unwrap(callee.object);
    if (framework.retryCall === 'this.retries' && name === 'retries') {
      if (object.type === 'ThisExpression') {
        const owner = thisFunction(call);
        const ownsThis = owner !== undefined && (thisBodies.has(owner) || suiteBodies.has(owner));
        return ownsThis
          ? retrySubject(call, call.arguments.at(0), name, thisBodies.get(owner) ?? suiteBodies.get(owner))
          : undefined;
      }
      let base: Node = object;
      while (base.type === 'CallExpression') {
        const baseCallee = unwrap(base.callee);
        if (
          baseCallee.type === 'MemberExpression' &&
          ['timeout', 'slow', 'retries'].includes(memberName(baseCallee) ?? '')
        ) {
          base = unwrap(baseCallee.object);
          continue;
        }
        const targetCallee = target(chainOf(base.callee, framework.factories));
        const declaration = targetCallee && declarationOf(targetCallee);
        if (declaration && declares(declaration, base.arguments)) {
          return retrySubject(call, call.arguments.at(0), name);
        }
        break;
      }
      return undefined;
    }
    if (framework.retryCall !== 'jest.retryTimes' || name !== 'retryTimes') {
      return undefined;
    }
    const isJestObject = (value: Node, seen: readonly Node[] = []): boolean => {
      if (seen.includes(value)) return false;
      if (value.type === 'MemberExpression') return memberName(value) === 'jest' && moduleOf(value.object);
      if (value.type !== 'Identifier' || isReassigned(sourceCode, value)) return false;
      const def = declaredVariable(sourceCode, value)?.defs.at(0);
      if (def === undefined) return value.name === 'jest' && configGlobal(sourceCode, value);
      if (def.type === 'ImportBinding')
        return (
          def.node.type === 'ImportSpecifier' &&
          importedName(def.node) === 'jest' &&
          def.parent.type === 'ImportDeclaration' &&
          framework.ownsModule(def.parent.source.value)
        );
      if (def.type === 'Variable' && def.node.id.type === 'ObjectPattern' && def.node.init !== null) {
        const property = def.node.id.properties.find(
          (prop) => prop.type === 'Property' && prop.value.type === 'Identifier' && prop.value.name === value.name,
        );
        return property?.type === 'Property' && propertyName(property) === 'jest' && moduleOf(def.node.init);
      }
      const alias = declaredValue(sourceCode, value);
      return alias !== undefined && isJestObject(unwrap(alias), [...seen, value]);
    };
    const isJest = isJestObject(object);
    return isJest ? retrySubject(call, call.arguments.at(0), name) : undefined;
  };

  /** A call that gives retries when `count` does; retries need a ticket even when only some runs get them. */
  const retrySubject = (
    call: TSESTree.CallExpression,
    count: Node | undefined,
    name: string,
    owner?: Subject,
  ): Subject | undefined => {
    recordRetryCounts(count);
    if (!retries(sourceCode, count)) return undefined;
    const subject = runtimeSubject(call, 'retry', owner, true);
    if (subject) subject.functionName = name;
    return subject;
  };

  /** `step` is set for `step.skip()`, which skips only its step; the other calls act on the whole test. */
  const runtimeSubject = (
    call: TSESTree.CallExpression,
    modifier: string,
    step?: Subject,
    always = isUnconditional(sourceCode, call, framework, stepBodies),
  ): Subject | undefined => {
    if (!states.some((s) => s.modifier === modifier)) return undefined;
    const firstArg = call.arguments.at(0);
    if (
      framework.playwright &&
      call.arguments.length === 1 &&
      firstArg !== undefined &&
      staticText(sourceCode, firstArg) === ''
    )
      return undefined;
    if (
      framework.reasonArgument !== undefined &&
      framework.reasonArgument !== 'only' &&
      booleanOf(sourceCode, firstArg) === false
    )
      return undefined;
    const subject = makeSubject(
      'runtime',
      call,
      new Map([[modifier, always]]),
      NO_TAGS,
      step ?? stack.findLast((s) => s.kind !== 'step'),
    );
    const parent = subject.parent;
    if (parent) {
      parent.runtimeStates.add(subject.states[0].state.name);
    }
    return subject;
  };

  const functionTitles = new Set<Node>();
  const walk = (node: Node): void => {
    if (functionTitles.has(node)) return;
    let pushedSubject = false;
    let pushedInfos = 0;
    if (node.type === 'CallExpression') {
      const visit = visitCall(node);
      if (visit.subject && visit.subject.kind !== 'runtime') {
        stack.push(visit.subject);
        pushedSubject = true;
        const title = visit.subject.node.arguments[0];
        if (framework.functionTitle && isFunction(title)) functionTitles.add(title);
        if (visit.subject.kind === 'test') {
          for (const argument of visit.subject.node.arguments) {
            const fn = asFunction(argument);
            if (fn && contextBodies.has(fn)) contextBodies.set(fn, visit.subject);
          }
        }
      }
      for (const info of visit.infos ?? []) {
        if (!info.runtimeFunction && info.step === undefined && visit.subject?.kind === 'test')
          info.owner = visit.subject;
        infos.push(info);
        pushedInfos++;
      }
    }
    for (const key of keys[node.type] ?? ownKeys(node)) {
      const child = (node as unknown as Record<string, unknown>)[key];
      for (const item of Array.isArray(child) ? child : [child]) if (isNode(item)) walk(item);
    }
    if (pushedSubject) stack.pop();
    infos.splice(infos.length - pushedInfos, pushedInfos);
  };
  walk(sourceCode.ast);

  if (usesTest) {
    for (const { comment, block, tags, loc } of fileTagBlocks) {
      for (const item of block) claimed.add(item);
      const ownTags = new Set(tags.map((t) => t.tag));
      const sources: StateSource[] = states.flatMap((state) =>
        state.tag !== undefined && ownTags.has(state.tag) ? [{ state, required: true }] : [],
      );
      const inRegions = regions.filter((r) => r.start <= comment.range[0] && comment.range[0] < r.end);
      for (const region of inRegions) claimed.add(region.comment);
      subjects.push({
        kind: 'file-tag',
        node: sourceCode.ast as unknown as TSESTree.CallExpression,
        loc,
        anchor: sourceCode.ast,
        states: sources,
        commented: block.some(hasText),
        inherited: new Set(),
        runtimeStates: new Set(),
        tags,
        unreadTags: [],
        unknownStates: new Set(),
        sharedStates: new Set(),
        markers: block.flatMap((item) => parseMarkers(item, states)),
        regionMarkers: inRegions.flatMap((r) => r.markers),
        annotationTickets: [],
        unreadTickets: [],
        dynamicTitle: false,
      });
    }
  }

  const rawDetached = comments
    .filter((comment) => !claimed.has(comment))
    .flatMap((comment) => parseMarkers(comment, states))
    .filter(isStateMarker);
  const snapshotComments = rawDetached.some((m) => m.keyword === 'SUPPRESS')
    ? new Set(snapshotSuppressions(sourceCode, options).flatMap((s) => s.comments))
    : undefined;
  const exclusionComments = rawDetached.some((m) => m.keyword === 'EXCLUDE')
    ? new Set(specExclusions(sourceCode, options).flatMap((s) => s.comments))
    : undefined;
  const detachedMarkers = rawDetached.filter(
    (marker) =>
      (marker.keyword !== 'SUPPRESS' ||
        (!errorSuppressions.some((suppression) => suppression.comments.includes(marker.comment)) &&
          !snapshotComments?.has(marker.comment))) &&
      (marker.keyword !== 'SERIAL' || !serialGroups.some((group) => group.comments.includes(marker.comment))) &&
      (marker.keyword !== 'EXCLUDE' || !exclusionComments?.has(marker.comment)),
  );

  const serialState = states.find((state) => state.marker === 'SERIAL');
  if (serialState !== undefined && serialGroups.length > 0) {
    const serialNodes = new Set(serialGroups.map((group) => group.node));
    for (const subject of subjects) {
      if (serialNodes.has(subject.node)) subject.sharedStates.add(serialState.name);
    }
  }

  const byAnchor = new Map<Node, Subject[]>();
  for (const subject of subjects) {
    if (subject.kind === 'file-tag') continue;
    byAnchor.set(subject.anchor, [...(byAnchor.get(subject.anchor) ?? []), subject]);
  }
  for (const subject of subjects) {
    if (subject.kind === 'file-tag') continue;
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- every non-file-tag subject's anchor is a key
    for (const other of byAnchor.get(subject.anchor)!) {
      if (other === subject) continue;
      for (const marker of subject.markers) {
        const state = marker.state ?? marker.caseOf;
        if (state && (appliesTo(other, state.name) || other.unknownStates.has(state.name))) {
          subject.sharedStates.add(state.name);
        }
      }
    }
  }

  const idleRegionMarkers = regions
    .flatMap((region) => region.markers)
    .filter(isStateMarker)
    .filter((marker) => {
      const covered = subjects.filter((subject) => subject.regionMarkers.includes(marker));
      return (
        covered.length > 0 &&
        !isWorkComment(marker, options) &&
        !covered.some((s) => appliesTo(s, marker.state.name) || s.unknownStates.has(marker.state.name))
      );
    });

  return {
    subjects,
    retryCounts,
    errorSuppressions,
    serialGroups,
    detachedMarkers,
    idleRegionMarkers,
    commentedOutTests: commentedOut.found,
    isTestFile: usesTest,
  };
}

/** Whether `subject` is in `stateName` at all, required or not, including inherited and runtime states. */
export function appliesTo(subject: Subject, stateName: string): boolean {
  return (
    subject.states.some((s) => s.state.name === stateName) ||
    subject.inherited.has(stateName) ||
    subject.runtimeStates.has(stateName)
  );
}

/**
 * Markers that can satisfy `state` for `subject`: its own block and the `eslint-disable` regions it is
 * in, then the blocks of enclosing describes that are in the same state. A runtime call can also use any
 * enclosing test or describe.
 */
function candidateMarkers(subject: Subject, state: StateDef, matchCase = false): Marker[] {
  const matches = (m: Marker): boolean => (matchCase ? m.caseOf === state : m.state === state);
  const found = [...subject.markers, ...subject.regionMarkers].filter(matches);
  let current = subject.parent;
  while (current && (subject.kind === 'runtime' || appliesTo(current, state.name))) {
    found.push(...current.markers.filter(matches));
    current = current.parent;
  }
  return found;
}

/** Markers inspected by `require-ticket` for `state` on `subject`. */
export function ownedMarkers(subject: Subject, state: StateDef, annotationOnly: boolean): Marker[] {
  if (annotationOnly && (subject.kind === 'test' || subject.kind === 'describe')) {
    return [...subject.markers, ...subject.regionMarkers].filter(
      (m) => m.state === state || (m.caseOf === state && m.tickets.at(0)?.result === 'ok'),
    );
  }
  return [...candidateMarkers(subject, state), ...candidateMarkers(subject, state, true)];
}

export function evaluate(subject: Subject, state: StateDef): Evaluation {
  const markers = candidateMarkers(subject, state);
  if (markers.length === 0) {
    const marker = candidateMarkers(subject, state, true).at(0);
    return marker ? { kind: 'case', marker } : { kind: 'missing' };
  }
  const isValid = (m: Marker): boolean => m.tickets.length > 0 && m.tickets.every((t) => t.result === 'ok');
  // A broken marker in the subject's own block is reported even when another marker is valid: in
  // `// SKIP: TRADE-1` + `// SKIP: nope`, the second line is still wrong. Broken markers further up
  // are reported for the test or describe they sit above.
  const brokenOwn = markers.find((m) => subject.markers.includes(m) && !isValid(m));
  if (!brokenOwn && markers.some(isValid)) return { kind: 'ok' };
  // Report the problem with the closest broken marker.
  const marker = brokenOwn ?? markers[0];
  const bad = marker.tickets.find((t) => t.result !== 'ok');
  return bad ? { kind: 'bad-ticket', marker, ticket: bad } : { kind: 'no-ticket', marker };
}

/** Annotation tickets that can cover `subject`: its own and those of enclosing describes and tests. */
export function annotationTicketsOf(subject: Subject): { text: string; node: Node }[] {
  const found = [...subject.annotationTickets];
  let current = subject.parent;
  while (current) {
    found.push(...current.annotationTickets);
    current = current.parent;
  }
  return found;
}

/** Annotation values whose ticket can't be read, `subject`'s own and those of enclosing describes and tests. */
export function unreadAnnotationsOf(subject: Subject): Node[] {
  const found = [...subject.unreadTickets];
  let current = subject.parent;
  while (current) {
    found.push(...current.unreadTickets);
    current = current.parent;
  }
  return found;
}

/** Whether a valid annotation ticket covers `state` for `subject`. */
export function hasAnnotationTicket(subject: Subject, state: StateDef, options: ResolvedOptions): boolean {
  if (options.annotations === undefined) return false;
  return annotationTicketsOf(subject).some((ticket) => state.ticket.check(ticket.text) === 'ok');
}

/**
 * Required states on `subject` that have no ticket at all: no marker, not even a broken one, and no
 * valid annotation.
 */
export function missingStates(subject: Subject, options: ResolvedOptions): StateDef[] {
  return subject.states
    .filter(
      (s) =>
        s.required &&
        evaluate(subject, s.state).kind === 'missing' &&
        !hasAnnotationTicket(subject, s.state, options) &&
        !hasReasonTicket(s, options),
    )
    .map((s) => s.state);
}

/** Whether the opt-in native reason supplies a complete valid ticket list for this state. */
function hasReasonTicket(source: StateSource, options: ResolvedOptions): boolean {
  if (source.reasonTicket === undefined) return false;
  const { node, text } = source.reasonTicket;
  const { tickets, extra } = parseTickets(text, node.range[0], source.state.ticket);
  return (
    tickets.length > 0 &&
    tickets.every((ticket) => ticket.result === 'ok') &&
    (extra === undefined || options.allowNotes)
  );
}

/**
 * Whether a marker reads as an ordinary comment rather than a ticket reference, such as
 * `// FIXME: this breaks on slow machines`: it starts with something that is not a ticket and goes on
 * after it.
 */
export function isProse(marker: Marker): boolean {
  return marker.extra !== undefined && marker.tickets[0].result !== 'ok';
}

/**
 * Whether a marker is really an ordinary work comment such as `// FIXME: refactor this`: its keyword
 * is also a work-comment keyword and it doesn't start with a valid ticket. `require-ticket-in-comments`
 * reports those; the marker rules leave them alone.
 */
function isWorkComment(marker: Marker, options: ResolvedOptions): boolean {
  return options.workCommentKeywords.has(marker.keyword.toUpperCase()) && marker.tickets.at(0)?.result !== 'ok';
}

/**
 * Markers in the subject's own block for states that don't apply to it, leaving out work comments and
 * states its code may hide, such as a tag from a constant imported from another file. A marker in the
 * wrong case, as `// skip: TRADE-1`, counts when it starts with a valid ticket.
 */
export function strayMarkers(subject: Subject, options: ResolvedOptions): StateMarker[] {
  return subject.markers.flatMap((marker): StateMarker[] => {
    const state = marker.state ?? (marker.tickets.at(0)?.result === 'ok' ? marker.caseOf : undefined);
    if (
      state === undefined ||
      appliesTo(subject, state.name) ||
      subject.unknownStates.has(state.name) ||
      subject.sharedStates.has(state.name)
    ) {
      return [];
    }
    return isWorkComment(marker, options) ? [] : [{ ...marker, state }];
  });
}

/**
 * Where to report a problem with a test or describe: from the callee to the end of the title
 * (`test.skip('places a limit order'`), so editors underline the declaration rather than the whole body.
 * Runtime calls such as `test.skip()` are short, so they are reported whole.
 */
export function headLoc(subject: Subject): TSESTree.SourceLocation {
  if (subject.loc) return subject.loc;
  const { node } = subject;
  if (subject.kind === 'runtime') return node.loc;
  // A describe, or in node:test any declaration, can start with its body or options and have no title. A
  // todo test has only a title.
  const [first] = node.arguments;
  const title = isFunction(first) || first.type === 'ObjectExpression' ? undefined : first;
  return {
    start: node.callee.loc.start,
    end: (title && title.range[1] > node.callee.range[1] && title.range[1] <= node.range[1] ? title : node.callee).loc
      .end,
  };
}

export function describeSubject(subject: Subject): string {
  if (subject.kind === 'describe') return 'This describe block';
  if (subject.kind === 'step') return 'This step';
  if (subject.kind === 'file-tag') return 'This file tag';
  if (subject.kind === 'runtime') return `This ${subject.functionName ?? subject.states[0].state.modifier} call`;
  return 'This test';
}
