import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import { isOtherRunner, RUNTIME_MODIFIERS, type Root } from './frameworks.ts';
import type { ResolvedOptions } from './options.ts';
import {
  ALIAS_VALUES,
  anchorOf,
  asFunction,
  chainOf,
  declaredVariable,
  declaredWhere,
  FUNCTIONS,
  importedName,
  infoNames,
  isFunction,
  isImportMetaVitest,
  isLocalVariable,
  isNode,
  isReassigned,
  memberName,
  ownKeys,
  propertyName,
  requireSource,
  STATEMENT_CONTAINERS,
  thisFunction,
  throughFunctionMethods,
  unwrap,
} from './analysis/ast.ts';
import {
  commentBlock,
  commentLines,
  directiveOf,
  disableRegions,
  findCommentedOutTests,
  hasText,
  parseMarkers,
  parseTickets,
} from './analysis/comments.ts';
import {
  annotationTicketsOf,
  appliesTo,
  describeSubject,
  evaluate,
  hasAnnotationTicket,
  headLoc,
  isProse,
  isWorkComment,
  missingStates,
  ownedMarkers,
  strayMarkers,
  unreadAnnotationsOf,
} from './analysis/evaluate.ts';
import { isUnconditional } from './analysis/guards.ts';
import {
  configGlobal,
  CYPRESS_FLAKE_STRATEGIES,
  CYPRESS_RETRY_COUNT_KEYS,
  retries,
  retryOptionKeys,
  snapshotSuppressions,
  specExclusions,
  visitRunnerConfig,
  VITEST_RETRY_COUNT_KEYS,
} from './analysis/runner-config.ts';
import {
  isStateMarker,
  type Analysis,
  type Chain,
  type Comment,
  type CommentedOutTest,
  type Details,
  type Directive,
  type Evaluation,
  type InfoName,
  type Marker,
  type Node,
  type RuntimeFunction,
  type SourceCode,
  type StateMarker,
  type StateSource,
  type Subject,
  type TagInfo,
  type TagOccurrence,
  type TestNames,
} from './analysis/types.ts';
import {
  booleanOf,
  callReason,
  collectAnnotations,
  collectAnnotationValues,
  collectTags,
  constantValue,
  declaredValue,
  detailsOf,
  isDeclaration,
  isObject,
  leavesOutTitle,
  NO_TAGS,
  objectDetails,
  optionApplies,
  optionReason,
  staticText,
} from './analysis/values.ts';

export {
  annotationTicketsOf,
  appliesTo,
  commentLines,
  describeSubject,
  directiveOf,
  evaluate,
  hasAnnotationTicket,
  headLoc,
  isFunction,
  isProse,
  isStateMarker,
  missingStates,
  ownedMarkers,
  parseTickets,
  snapshotSuppressions,
  specExclusions,
  strayMarkers,
  unreadAnnotationsOf,
};
export type { Analysis, CommentedOutTest, Directive, Evaluation, Marker, StateMarker, Subject, TagOccurrence };

const TEST: Root = { kind: 'test', modifiers: [] };
const DESCRIBE: Root = { kind: 'describe', modifiers: [] };
/** What a step's `TestStepInfo` can do at runtime: `step.skip()`. */
const STEP_INFO_METHODS = new Set(['skip']);
/** playwright-bdd's `$test` is the whole `test` function, so it is told apart from `testInfo` by this set. */
const BDD_TEST_METHODS: ReadonlySet<string> = new Set(RUNTIME_MODIFIERS);
/**
 * The fixtures playwright-bdd passes to steps and hooks, with what each can do at runtime. Steps get them by
 * these reserved names, which hold also when `Given` comes from another file.
 */
const BDD_FIXTURES: ReadonlyMap<string | undefined, ReadonlySet<string>> = new Map([
  ['$test', BDD_TEST_METHODS],
  ['$testInfo', RUNTIME_MODIFIERS],
  ['$step', STEP_INFO_METHODS],
]);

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
  const fixtureModules = new Map<string, readonly string[]>();
  let usesModule = false;
  const mergeTests = new Set<string>();
  /** Names bound to another test runner, such as `ava` in `import ava from 'ava'`. */
  const others = new Set<string>();
  /** The member name of `pw.test` or `pw.mergeTests` on a framework module. */
  const moduleMember = (node: Node): string | undefined =>
    node.type === 'MemberExpression' && node.object.type === 'Identifier' && modules.has(node.object.name)
      ? memberName(node)
      : undefined;
  /** Whether `node` selects a configured fixture export off a namespace import or CommonJS module binding. */
  const fixtureModuleMember = (node: Node): boolean => {
    if (node.type !== 'MemberExpression' || node.object.type !== 'Identifier') return false;
    const exported = fixtureModules.get(node.object.name);
    const name = memberName(node);
    return (
      exported !== undefined && name !== undefined && exported.includes(name) && !isReassigned(sourceCode, node.object)
    );
  };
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
    if (fixtureModuleMember(target)) return fixtureRoot;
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
    if (fixtureModuleMember(target)) return true;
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
            if (spec.type === 'ImportNamespaceSpecifier') {
              usesModule = true;
              fixtureModules.set(spec.local.name, exports);
              continue;
            }
            const name = spec.type === 'ImportSpecifier' ? importedName(spec) : 'default';
            if (exports.includes(name)) {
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
          const fixtureExports = source !== undefined ? fixtureImports.get(source) : undefined;
          const memberSource = init.type === 'MemberExpression' ? requireSource(unwrap(init.object)) : undefined;
          const memberExport = memberSource !== undefined ? memberName(init as TSESTree.MemberExpression) : undefined;
          if (source !== undefined && framework.ownsModule(source)) {
            usesModule = true;
            modules.add(name);
            if (framework.moduleIsDefault && framework.defaultExport) roots.set(name, framework.defaultExport);
          } else if (fixtureExports !== undefined) {
            usesModule = true;
            fixtureModules.set(name, fixtureExports);
            if (fixtureExports.includes('default')) {
              fixtureNames.add(name);
              roots.set(name, fixtureRoot);
            }
          } else if (
            memberSource !== undefined &&
            memberExport !== undefined &&
            fixtureImports.get(memberSource)?.includes(memberExport)
          ) {
            usesModule = true;
            fixtureNames.add(name);
            roots.set(name, fixtureRoot);
          } else if (init.type === 'Identifier' && fixtureModules.has(init.name) && !isReassigned(sourceCode, init)) {
            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- checked by has above
            fixtureModules.set(name, fixtureModules.get(init.name)!);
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
          const fromFixture = init.type === 'Identifier' ? fixtureModules.get(init.name) : undefined;
          for (const prop of declarator.id.properties) {
            if (prop.type !== 'Property' || prop.value.type !== 'Identifier') continue;
            const name = propertyName(prop);
            if (name === undefined) continue;
            const root = memberRoot(base, name);
            if (root) roots.set(prop.value.name, root);
            else if (fromModule && name === 'mergeTests') mergeTests.add(prop.value.name);
            else if (fromFixture?.includes(name)) {
              fixtureNames.add(prop.value.name);
              roots.set(prop.value.name, fixtureRoot);
            }
          }
          continue;
        }
        const source = requireSource(init);
        const other = (source !== undefined && isOtherRunner(framework, source)) || isOtherFramework(init);
        const fixtureExports =
          source !== undefined
            ? fixtureImports.get(source)
            : init.type === 'Identifier' && !isReassigned(sourceCode, init)
              ? fixtureModules.get(init.name)
              : undefined;
        const ownModule =
          (source !== undefined && framework.ownsModule(source)) ||
          (framework.name === 'vitest' && isImportMetaVitest(init)) ||
          (init.type === 'Identifier' && modules.has(init.name) && !isReassigned(sourceCode, init));
        if (!other && fixtureExports === undefined && !ownModule) continue;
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
  return { roots, rootOf, modules, fixtureModules, mergeTests, fixtureRoot, runtime, usesModule };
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
  /** Configured fixture module namespaces, including local constant aliases of them. */
  const fixtureModuleOf = (node: Node, seen: readonly Node[] = []): readonly string[] | undefined => {
    const value = unwrap(node);
    if (seen.includes(value)) return undefined;
    if (value.type === 'Identifier') {
      if (isReassigned(sourceCode, value)) return undefined;
      if (declaredWhere(sourceCode, value) === 'top') {
        const direct = testNames.fixtureModules.get(value.name);
        if (direct !== undefined) return direct;
      }
      const alias = declaredValue(sourceCode, value);
      return alias === undefined ? undefined : fixtureModuleOf(alias, [...seen, value]);
    }
    const source = requireSource(value);
    return source === undefined ? undefined : options.fixtureImports.get(source);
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
    if (infoOf(root)?.methods === BDD_TEST_METHODS) return { root: TEST, path, args };
    const fixtureExports = fixtureModuleOf(root);
    if (fixtureExports !== undefined && path.length > 0 && fixtureExports.includes(path[0])) {
      return { root: testNames.fixtureRoot, path: path.slice(1), args };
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
    scope: 'test' | 'file' | 'cypress-config' | 'playwright' = 'test',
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
    } else if (value.type === 'ArrayExpression' && scope === 'playwright') {
      for (const element of value.elements) {
        if (element === null) continue;
        if (element.type === 'SpreadElement') {
          const spreadRaw = unwrap(element.argument);
          const spread = constantValue(sourceCode, spreadRaw) ?? spreadRaw;
          if (spread.type === 'ArrayExpression') recordRetryCounts(spread, keys, path, scope);
          else if (options.reportUnreadableRetries)
            retryCounts.push({ node: spreadRaw, count: undefined, wholeFile: false });
        } else {
          recordRetryCounts(element, VITEST_RETRY_COUNT_KEYS, path, 'test');
        }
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
          framework.name === 'cypress' ? 'cypress-config' : framework.name === 'playwright' ? 'playwright' : 'test',
        );
      }
    });
  }
  const claimed = new Set<Comment>();
  const allComments = sourceCode.getAllComments();
  const nonHookExports = new Set(
    [...framework.exports].flatMap(([name, root]) => (root.kind === 'hook' ? [] : [name])),
  );
  const commentedModuleMembers = new Map<string, ReadonlySet<string>>();
  for (const name of testNames.modules) commentedModuleMembers.set(name, nonHookExports);
  for (const [name, exports] of testNames.fixtureModules) commentedModuleMembers.set(name, new Set(exports));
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
    commentedModuleMembers,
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

  /** playwright-bdd's fixtures a function takes, as `$step` in `Given('...', async ({ $step }) => {...})`. */
  const bddInfos = (fn: TSESTree.FunctionLike): InfoName[] => {
    const param = fn.params.at(0);
    const fixtures = param?.type === 'AssignmentPattern' ? param.left : param;
    if (fixtures?.type !== 'ObjectPattern') return [];
    return fixtures.properties.flatMap((prop) => {
      if (prop.type !== 'Property') return [];
      const methods = BDD_FIXTURES.get(propertyName(prop));
      return methods === undefined ? [] : infoNames(prop.value as TSESTree.Parameter, methods);
    });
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
          : detailsOf(sourceCode, call, isObject(sourceCode, args[1]) || isFunction(args[2]) ? 1 : 2)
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
      // playwright-bdd's decorator steps keep fixtures on their page object: `this.$test.skip()`.
      const fixture = framework.playwright ? BDD_FIXTURES.get(name) : undefined;
      if (fixture !== undefined && unwrap(value.object).type === 'ThisExpression') return { name, methods: fixture };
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

  /** node:test's `t.test('title', fn)` subtests and `t.before`/`t.after`/`t.beforeEach`/`t.afterEach` hooks. */
  const subtestOf = (call: TSESTree.CallExpression): { subject?: Subject; infos: InfoName[] } | undefined => {
    const callee = unwrap(call.callee);
    if (!framework.subtests || callee.type !== 'MemberExpression') return undefined;
    const member = memberName(callee);
    if (member === undefined || !resolveInfo(callee.object)?.methods) return undefined;
    if (member === 'before' || member === 'after' || member === 'beforeEach' || member === 'afterEach') {
      addThisBody(call.arguments);
      return { infos: bodyInfos(call.arguments, []) };
    }
    if (member !== 'test') return undefined;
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
   * `testInfo.skip()`, `step.skip()`, `test.info().skip()`, playwright-bdd's `$step.skip()`, Vitest's `context.skip()` or `skip()`,
   * Mocha's `this.skip()`, node:test's `t.skip()` and `t.todo()`, and Jasmine's `pending()`.
   */
  const runtimeCall = (call: TSESTree.CallExpression): Subject | undefined => {
    const info = resolveInfo(call.callee);
    if (info?.method === undefined) return undefined;
    // A playwright-bdd step file may import neither the runner nor `test`.
    usesTest = true;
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
    recordRetryCounts(count, undefined, [], framework.playwright ? 'playwright' : 'test');
    if (!retries(sourceCode, count, undefined, [], framework.playwright)) return undefined;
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
    } else if (framework.playwright && FUNCTIONS.has(node.type)) {
      const fixtures = bddInfos(node as TSESTree.FunctionLike);
      infos.push(...fixtures);
      pushedInfos = fixtures.length;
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
