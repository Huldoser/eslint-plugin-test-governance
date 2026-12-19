import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import type { Chain, InfoName, Node, SourceCode, Subject } from './types.ts';

export const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
export const ALIAS_VALUES = new Set([
  'MemberExpression',
  'CallExpression',
  'TaggedTemplateExpression',
  'ConditionalExpression',
]);

export const STATEMENT_CONTAINERS = new Set([
  'Program',
  'BlockStatement',
  'StaticBlock',
  'SwitchCase',
  'TSModuleBlock',
]);
const FUNCTION_METHODS = new Set(['call', 'apply', 'bind']);
/** Keys that point back up the tree or at comments rather than at child nodes. */
const NON_CHILD_KEYS = new Set(['parent', 'leadingComments', 'trailingComments']);

/** The names a parameter gives to runtime info: `testInfo`, or `skip` in `({ skip }) => ...`. */
export function infoNames(
  param: TSESTree.Parameter | undefined,
  methods: ReadonlySet<string>,
  step?: Subject,
): InfoName[] {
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

export function memberName(node: TSESTree.MemberExpression): string | undefined {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  const property = unwrap(node.property);
  if (property.type === 'Literal' && typeof property.value === 'string') return property.value;
  return undefined;
}

/** The key a member expression reads, including an array index as in `TAGS[1]`. */
export function memberKey(node: TSESTree.MemberExpression): string | undefined {
  const property = unwrap(node.property);
  if (property.type === 'Literal' && typeof property.value === 'number') return String(property.value);
  return memberName(node);
}

/**
 * The name a callee starts from and the members after it: `['describe', 'skip']` for
 * `test.describe.skip`. A member called to build the function, as `each` in `test.each(table)` or
 * ``test.each`...` ``, is written with parentheses: `['skip', 'each()']` for `test.skip.each(table)`.
 */
export function chainOf(node: Node, factories: ReadonlySet<string>): Chain | undefined {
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
export function isImportMetaVitest(node: Node): boolean {
  const value = unwrap(node);
  return (
    value.type === 'MemberExpression' &&
    value.object.type === 'MetaProperty' &&
    value.object.meta.name === 'import' &&
    value.object.property.name === 'meta' &&
    memberName(value) === 'vitest'
  );
}

export function unwrap(node: Node): Node {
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

export function asFunction(
  node: Node | undefined,
): TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression | undefined {
  const value = node && unwrap(node);
  return value?.type === 'ArrowFunctionExpression' || value?.type === 'FunctionExpression' ? value : undefined;
}

export function isFunction(node: Node | undefined): boolean {
  return asFunction(node) !== undefined;
}

/** The name a property key spells out: `test` in `{ test }`, `{ 'test': t }` or `{ ['test']: t }`. */
export function propertyName(prop: TSESTree.Property): string | undefined {
  if (!prop.computed && prop.key.type === 'Identifier') return prop.key.name;
  const key = unwrap(prop.key);
  return key.type === 'Literal' && typeof key.value === 'string' ? key.value : undefined;
}

export function importedName(spec: TSESTree.ImportSpecifier): string {
  return spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value;
}

/** The module name of `require('...')`, or undefined for anything else. */
export function requireSource(node: Node): string | undefined {
  if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'require')
    return undefined;
  const first = node.arguments.at(0);
  return first?.type === 'Literal' && typeof first.value === 'string' ? first.value : undefined;
}

/**
 * Where the file declares what `id` refers to: `inside` a function or block, a parameter included, at the
 * `top` level, or nowhere, for a `global`.
 */
export function declaredWhere(sourceCode: SourceCode, id: TSESTree.Identifier): 'inside' | 'top' | 'global' {
  for (let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name);
    if (!variable) continue;
    if (scope.block.type !== 'Program') return 'inside';
    return variable.defs.length > 0 ? 'top' : 'global';
  }
  return 'global';
}

/** The variable a name resolves to, walking out through the enclosing scopes. */
export function declaredVariable(sourceCode: SourceCode, id: TSESTree.Identifier): TSESLint.Scope.Variable | undefined {
  for (let scope: TSESLint.Scope.Scope | null = sourceCode.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name);
    if (variable) return variable;
  }
  return undefined;
}

const reassignedBindings = new WeakMap<TSESLint.Scope.Variable, boolean>();

/** Whether the binding has writes beyond its initial declaration. */
export function isReassigned(sourceCode: SourceCode, id: TSESTree.Identifier): boolean {
  const variable = declaredVariable(sourceCode, id);
  if (variable === undefined) return false;
  const cached = reassignedBindings.get(variable);
  if (cached !== undefined) return cached;
  const written = variable.references.some((reference) => reference.isWrite() && !reference.init);
  reassignedBindings.set(variable, written);
  return written;
}

/**
 * Whether `id` refers to a variable or function declared inside a function or block, such as a local
 * helper that happens to be called `test`. Top-level variables, imports, parameters and globals still count.
 */
export function isLocalVariable(sourceCode: SourceCode, id: TSESTree.Identifier): boolean {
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

/**
 * The declaration a call makes through `Function.prototype.call`, `apply` or `bind`, read as if it were
 * written plainly: `it.skip.call(null, 'title', fn)`, `it.skip.apply(null, ['title', fn])` and
 * `it.skip.bind(null)('title', fn)` all declare the test that `it.skip('title', fn)` declares. A call that
 * isn't read this way, such as an `apply` with a list this file can't see, comes back unchanged.
 */
export function throughFunctionMethods(original: TSESTree.CallExpression): TSESTree.CallExpression {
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

/** The statement a call, or a value, belongs to; its marker block sits above that statement. */
export function anchorOf(call: Node): Node {
  let node: Node = call;
  // A call always sits inside a statement container, so the walk stops before it runs out of parents.
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- see above
  while (!STATEMENT_CONTAINERS.has(node.parent!.type)) node = node.parent!;
  return node;
}

/** The function whose `this` a call sees: the nearest one around it that isn't an arrow function. */
export function thisFunction(node: Node): Node | undefined {
  let current = node.parent;
  while (current && (current.type === 'ArrowFunctionExpression' || !FUNCTIONS.has(current.type))) {
    current = current.parent;
  }
  return current;
}

/**
 * The keys of a node type that the parser gave no visitor keys for, read from the node itself, as
 * ESLint's own traverser does. Without this, tests inside such a node would go unchecked.
 */
export function ownKeys(node: Node): string[] {
  return Object.keys(node).filter((key) => !NON_CHILD_KEYS.has(key) && !key.startsWith('_'));
}

export function isNode(value: unknown): value is Node {
  return typeof (value as Partial<Node> | null)?.type === 'string';
}
