import type { TSESTree } from '@typescript-eslint/utils';
import type { Framework } from '../frameworks.ts';
import { FUNCTIONS, unwrap } from './ast.ts';
import type { Node, SourceCode } from './types.ts';
import { booleanOf, constantValue, isStaticText, staticText } from './values.ts';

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
export function isGuarded(
  sourceCode: SourceCode,
  call: TSESTree.CallExpression,
  stepBodies: ReadonlySet<Node>,
): boolean {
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

/**
 * Whether a runtime call always applies: it has no condition, or `true`, or with `notes` only a note, as
 * Vitest's `context.skip('Broker sandbox is down')`, and nothing around it makes it conditional.
 */
export function isUnconditional(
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
