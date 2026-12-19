import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import { RUNTIME_MODIFIERS, type Framework, type Root } from '../frameworks.ts';
import { declaredVariable, declaredWhere, isFunction, memberKey, memberName, propertyName, unwrap } from './ast.ts';
import type { Details, FoundText, Node, SourceCode, TagInfo, TagOccurrence, Text } from './types.ts';

const TAG_RE = /(?<![\w@])@[\w-]+/g;
const PLAIN_TAG_RE = /^[\w-]+$/;

const mutatedBindings = new WeakMap<TSESLint.Scope.Variable, Map<number, boolean>>();
const checkingMutations = new Set<TSESLint.Scope.Variable>();
const ARRAY_MUTATORS = new Set(['copyWithin', 'fill', 'pop', 'push', 'reverse', 'shift', 'sort', 'splice', 'unshift']);
const OBJECT_MUTATORS = new Set(['assign', 'defineProperty', 'defineProperties']);
const REFLECT_MUTATORS = new Set(['set', 'deleteProperty', 'defineProperty']);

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

export const NO_TAGS: TagInfo = {
  tags: [],
  dynamic: false,
  unread: [],
  opaqueDetails: false,
  annotations: [],
  unreadAnnotations: [],
  reasonedOptions: new Set(),
};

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
export function isMutated(sourceCode: SourceCode, id: TSESTree.Identifier, minimumDepth = 1): boolean {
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

export function isStaticText(node: Node): node is Text {
  return (node.type === 'Literal' && typeof node.value === 'string') || node.type === 'TemplateLiteral';
}

/**
 * The value a `const` or enum declared in this file gives a name: the `'@new'` of `const NEW = '@new'`,
 * or the enum itself. Undefined for any other name, such as an import, a parameter or a `let`.
 */
export function declaredValue(
  sourceCode: SourceCode,
  id: TSESTree.Identifier,
  seen: readonly Node[] = [],
): Node | undefined {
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
export function constantValue(sourceCode: SourceCode, node: Node, seen: readonly Node[] = []): Node | undefined {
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
export function objectDetails(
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
export function detailsOf(sourceCode: SourceCode, call: TSESTree.CallExpression, detailsIndex: number): Details {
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
export function staticText(sourceCode: SourceCode, node: Node, seen: readonly Node[] = []): string | undefined {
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
export function collectAnnotationValues(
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

export function collectAnnotations(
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

export function collectTags(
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
export function isObject(sourceCode: SourceCode, node: Node): boolean {
  const target = unwrap(node);
  const value = target.type === 'ObjectExpression' ? target : constantValue(sourceCode, target);
  return value !== undefined && unwrap(value).type === 'ObjectExpression';
}

/**
 * Whether a declaration leaves out its title: a describe with only a body, or in node:test any test or
 * describe that starts with its body or its options.
 */
export function leavesOutTitle(
  sourceCode: SourceCode,
  framework: Framework,
  args: TSESTree.CallExpressionArgument[],
): boolean {
  const [first] = args;
  return (!framework.functionTitle && isFunction(first)) || (framework.optionalTitle && isObject(sourceCode, first));
}

/** Whether a title is text, written out or held in a constant declared in this file. */
export function isTextTitle(sourceCode: SourceCode, node: Node): boolean {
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
export function isDeclaration(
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

/** A readable condition, optionally using the truthiness of non-boolean literals; undefined when runtime data decides it. */
export function booleanOf(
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
export function optionApplies(sourceCode: SourceCode, node: Node): boolean | undefined {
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
export function callReason(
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
export function optionReason(sourceCode: SourceCode, node: Node): boolean {
  const value = unwrap(node);
  if (value.type === 'LogicalExpression') return value.operator === '&&' && isReasonText(sourceCode, value.right);
  if (value.type !== 'ConditionalExpression') return false;
  return isReasonText(sourceCode, value.consequent) || isReasonText(sourceCode, value.alternate);
}
