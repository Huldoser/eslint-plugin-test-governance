import type { TSESTree } from '@typescript-eslint/utils';
import type { Framework } from '../frameworks.ts';
import type { ResolvedOptions } from '../options.ts';
import {
  asFunction,
  declaredVariable,
  declaredWhere,
  importedName,
  isFunction,
  isReassigned,
  memberName,
  propertyName,
  requireSource,
  unwrap,
} from './ast.ts';
import { commentBlock } from './comments.ts';
import type { Comment, Node, SourceCode } from './types.ts';
import { booleanOf, constantValue, declaredValue, isMutated, objectDetails, staticText } from './values.ts';

/** Keys of a retry options object that hold a count: Vitest's `count`, Cypress's `runMode` and `openMode`. */
export const RETRY_COUNT_KEYS = new Set(['count', 'runMode', 'openMode']);
export const VITEST_RETRY_COUNT_KEYS = new Set(['count']);
export const CYPRESS_RETRY_COUNT_KEYS = new Set(['runMode', 'openMode']);
export const CYPRESS_FLAKE_STRATEGIES = new Set(['detect-flake-and-pass-on-threshold', 'detect-flake-but-always-fail']);
const NO_RETRY_COUNT_KEYS = new Set<string>();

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

/** Unshadowed CommonJS globals must not have been assigned elsewhere in the file. */
export function configGlobal(sourceCode: SourceCode, id: TSESTree.Identifier): boolean {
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
): 'module' | 'factory' | 'merge' | undefined {
  const own = unwrap(node);
  if (seen.includes(own)) return undefined;
  const path = [...seen, own];
  const ownsConfigModule = (source: string): boolean =>
    framework.name === 'vitest'
      ? source === 'vitest/config' || source === 'vite'
      : framework.name === 'playwright'
        ? framework.ownsModule(source)
        : source === 'cypress';
  const factoryKind = (name: string | undefined): 'factory' | 'merge' | undefined => {
    if (name === 'defineConfig' || (framework.name === 'vitest' && name === 'defineProject')) return 'factory';
    if (framework.name === 'vitest' && name === 'mergeConfig') return 'merge';
    return undefined;
  };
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
    const kind = factoryKind(memberName(own));
    return kind !== undefined && configBinding(sourceCode, own.object, framework, path) === 'module' ? kind : undefined;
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
    return def.node.type === 'ImportSpecifier' ? factoryKind(importedName(def.node)) : undefined;
  }
  if (def.type === 'Variable' && def.parent.kind === 'const' && def.node.init !== null) {
    if (def.node.id.type === 'ObjectPattern') {
      const prop = def.node.id.properties.find(
        (p) => p.type === 'Property' && p.value.type === 'Identifier' && p.value.name === own.name,
      );
      const kind = prop?.type === 'Property' ? factoryKind(propertyName(prop)) : undefined;
      return kind !== undefined && configBinding(sourceCode, def.node.init, framework, path) === 'module'
        ? kind
        : undefined;
    }
    const value = declaredValue(sourceCode, own);
    if (value !== undefined) return configBinding(sourceCode, value, framework, path);
  }
  return undefined;
}

export function visitRunnerConfig(
  sourceCode: SourceCode,
  framework: Framework,
  visit: (
    key: string,
    property: TSESTree.Property['value'] | TSESTree.Property,
    stage: 'root' | 'options' | 'capabilities' | 'tag',
  ) => void,
): void {
  /** Reads only config schema paths, never arbitrary nested application options or config callbacks. */
  const readConfig = (
    node: Node,
    stage: 'root' | 'options' | 'projects' | 'capabilities' | 'tags' | 'tag',
    seen: readonly Node[] = [],
    skipTopRetry = false,
  ): boolean => {
    const own = unwrap(node);
    const value = constantValue(sourceCode, own) ?? own;
    if (seen.includes(value)) return false;
    const path = [...seen, value];
    if (value.type === 'ConditionalExpression') {
      const condition = booleanOf(sourceCode, value.test, [], true);
      if (condition !== undefined) {
        return readConfig(condition ? value.consequent : value.alternate, stage, path, skipTopRetry);
      }
      const left = readConfig(value.consequent, stage, path, skipTopRetry);
      const right = readConfig(value.alternate, stage, path, skipTopRetry);
      return left && right;
    }
    if (stage === 'root' && value.type === 'CallExpression') {
      const kind = ['playwright', 'vitest', 'cypress'].includes(framework.name)
        ? configBinding(sourceCode, value.callee, framework)
        : undefined;
      if (kind === 'factory' && value.arguments.length === 1) {
        return readConfig(value.arguments[0], stage, path, skipTopRetry);
      }
      if (kind === 'merge' && value.arguments.length >= 2) {
        const overridesRetry = readConfig(value.arguments[1], stage, path, skipTopRetry);
        const defaultsRetry = readConfig(value.arguments[0], stage, path, skipTopRetry || overridesRetry);
        return overridesRetry || defaultsRetry;
      }
      return false;
    }
    if (
      stage === 'root' &&
      (framework.name === 'vitest' || framework.name === 'jest') &&
      (isFunction(value) || value.type === 'FunctionDeclaration')
    ) {
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- checked by isFunction above
      const fn = value.type === 'FunctionDeclaration' ? value : asFunction(value)!;
      if (!fn.async && !fn.generator) {
        const body = fn.body;
        if (body.type !== 'BlockStatement') return readConfig(body, stage, path, skipTopRetry);
        if (body.body.length === 1 && body.body[0].type === 'ReturnStatement' && body.body[0].argument)
          return readConfig(body.body[0].argument, stage, path, skipTopRetry);
      }
      return false;
    }
    if ((stage === 'projects' || stage === 'capabilities' || stage === 'tags') && value.type === 'ArrayExpression') {
      const next = stage === 'capabilities' ? 'capabilities' : stage === 'tags' ? 'tag' : 'root';
      for (const element of value.elements) {
        if (element === null) continue;
        if (element.type === 'SpreadElement') readConfig(element.argument, stage, path);
        else readConfig(element, next, path);
      }
      return false;
    }
    if (stage !== 'projects' && stage !== 'tags' && value.type === 'ObjectExpression') {
      let setsTopRetry = false;
      for (const [key, property] of objectDetails(sourceCode, value, [], [], true)) {
        if (stage === 'tag') {
          visit(key, property, stage);
        } else if (stage === 'root' && framework.name === 'vitest') {
          if (key === 'test' && readConfig(property, 'options', path, skipTopRetry)) setsTopRetry = true;
        } else if (framework.name === 'vitest' && stage === 'options' && key === 'tags') {
          readConfig(property, 'tags', path);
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
        } else if (framework.name === 'vitest' && stage === 'options' && key === 'retry') {
          setsTopRetry = true;
          if (!skipTopRetry) visit(key, property, stage);
        } else visit(key, property, stage);
      }
      return setsTopRetry;
    }
    return false;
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
            ? stage === 'options' && key === 'exclude'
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

export function retryOptionKeys(framework: Framework): ReadonlySet<string> {
  if (framework.name === 'vitest') return VITEST_RETRY_COUNT_KEYS;
  if (framework.name === 'bun') return NO_RETRY_COUNT_KEYS;
  return CYPRESS_RETRY_COUNT_KEYS;
}

/**
 * Whether a retry count gives retries: anything but `0`, `false`, `null` or `undefined` written out, since a
 * count known only when the tests run, as `process.env.CI ? 2 : 0`, retries where flaky tests hide. An
 * object retries unless every count it holds is one of those.
 */
export function retries(
  sourceCode: SourceCode,
  node: Node | undefined,
  keys: ReadonlySet<string> = RETRY_COUNT_KEYS,
  seen: readonly Node[] = [],
  allowArray = false,
): boolean {
  if (node === undefined) return false;
  const own = unwrap(node);
  const value = constantValue(sourceCode, own) ?? own;
  if (seen.includes(node) || seen.includes(value)) return true;
  const path = [...seen, node, value];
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
      return retries(sourceCode, condition ? value.consequent : value.alternate, keys, path, allowArray);
    return (
      retries(sourceCode, value.consequent, keys, path, allowArray) ||
      retries(sourceCode, value.alternate, keys, path, allowArray)
    );
  }
  if (allowArray && value.type === 'ArrayExpression') {
    return value.elements.some((element) => {
      if (element === null) return false;
      if (element.type === 'SpreadElement') {
        const spreadRaw = unwrap(element.argument);
        const spread = constantValue(sourceCode, spreadRaw) ?? spreadRaw;
        return spread.type === 'ArrayExpression' ? retries(sourceCode, spread, keys, path, true) : true;
      }
      return retries(sourceCode, element, VITEST_RETRY_COUNT_KEYS, path, false);
    });
  }
  if (value.type !== 'ObjectExpression') return true;
  const unread: Node[] = [];
  const counts = objectDetails(sourceCode, value, unread).filter(([key]) => keys.has(key));
  if (unread.length > 0 && ![...keys].every((key) => counts.some(([name]) => name === key))) return true;
  return counts.some(([, count]) => retries(sourceCode, count, keys, path));
}
