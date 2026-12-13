import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import { commentLines, directiveOf, isFunction, type Marker } from './analyze.ts';

type SourceCode = Readonly<TSESLint.SourceCode>;

/** Range of a marker's keyword on the marker's own line. */
export function keywordRange(marker: Marker): TSESTree.Range {
  return [marker.keywordStart, marker.keywordStart + marker.keyword.length];
}

/**
 * Removes a marker. From a comment that says more, it removes only the marker's line. Otherwise it removes
 * the comment, and its whole line when nothing else is on it, or from an ESLint directive only the
 * description, so the directive keeps working.
 */
export function removeMarkerComment(sourceCode: SourceCode, marker: Marker): TSESLint.RuleFix {
  const { comment, line: index } = marker;
  const { text } = sourceCode;
  const lineStart = sourceCode.getIndexFromLoc({ line: comment.loc.start.line, column: 0 });
  const lineEnd =
    comment.loc.end.line < sourceCode.lines.length
      ? sourceCode.getIndexFromLoc({ line: comment.loc.end.line + 1, column: 0 })
      : text.length;
  const aloneOnLine =
    text.slice(lineStart, comment.range[0]).trim() === '' && text.slice(comment.range[1], lineEnd).trim() === '';
  // When removing a span inside an inline multiline block comment would eliminate its only line break,
  // keep a line break so Automatic Semicolon Insertion behaves the same.
  const replacementInside = (range: TSESTree.Range): TSESLint.RuleFix => {
    const removedBreak = /(?:\r\n|[\r\n\u2028\u2029])/.exec(text.slice(range[0], range[1]));
    const remaining = text.slice(comment.range[0], range[0]) + text.slice(range[1], comment.range[1]);
    const keepBreak =
      !aloneOnLine && removedBreak !== null && !/(?:\r\n|[\r\n\u2028\u2029])/.test(remaining) ? removedBreak[0] : '';
    return { range, text: keepBreak };
  };
  const lines = commentLines(comment);
  if (lines.some(({ text: lineText }, i) => i !== index && /[^\s*]/.test(lineText))) {
    const { start, text: lineText } = lines[index];
    if (index === 0) {
      // A JSDoc comment keeps the `*` of its `/**`.
      return replacementInside([start + lineText.search(/[^*]/), start + lineText.length]);
    }
    const previous = lines[index - 1];
    const end = index === lines.length - 1 ? lineText.trimEnd().length : lineText.length;
    return replacementInside([previous.start + previous.text.length, start + end]);
  }
  const description = directiveOf(comment)?.description;
  if (description) {
    // `//` and `/*` are both two characters; a block comment keeps the space before its `*/`.
    const valueStart = comment.range[0] + 2;
    return replacementInside([valueStart + description.separator, valueStart + comment.value.trimEnd().length]);
  }
  if (aloneOnLine) return { range: [lineStart, lineEnd], text: '' };
  // A multiline block comment acts as a line terminator for ASI, so keep its line break when removed inline.
  const lineBreak = /(?:\r\n|[\r\n\u2028\u2029])/.exec(comment.value);
  if (lineBreak) return { range: comment.range, text: lineBreak[0] };
  const prev = Array.from(text.slice(Math.max(0, comment.range[0] - 2), comment.range[0])).at(-1) ?? '';
  const next = Array.from(text.slice(comment.range[1], comment.range[1] + 2)).at(0) ?? '';
  const needsSpace =
    (ID_CHAR_RE.test(prev) && ID_CHAR_RE.test(next)) ||
    (/\d/.test(prev) && next === '.') ||
    (/[+\-/]/.test(prev) && prev === next) ||
    (prev === '<' && next === '!') ||
    ((prev === '!' || prev === '>') && next === '=');
  return { range: comment.range, text: needsSpace ? ' ' : '' };
}

/** The line break that ends the line `comment` ends on. */
export function lineBreakAfter(sourceCode: SourceCode, comment: TSESTree.Comment): string {
  // A line comment above a test always ends at a line break.
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- see above
  return /^(?:\r\n|[\r\n\u2028\u2029])/.exec(sourceCode.text.slice(comment.range[1]))![0];
}

/** Indentation of the line `comment` starts on. */
export function indentOf(sourceCode: SourceCode, comment: TSESTree.Comment): string {
  const line = sourceCode.lines[comment.loc.start.line - 1];
  return line.slice(0, line.length - line.trimStart().length);
}

const ID_CHAR_RE = /[\p{ID_Continue}$\\]/u;

const IDENTIFIER_RE = /^[A-Za-z_$][\w$]*$/;

function quote(text: string): string {
  return `'${text
    .replace(/[\\']/g, '\\$&')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')}'`;
}

/**
 * Moves a marker's tickets into an annotation on `call`: Playwright's `annotation` or Vitest's `meta`,
 * written as the details object after the title or added to one written there. Undefined when that can't be
 * done cleanly: a directive or a note would be lost, the details are not an object written there, they
 * already have the key, or Vitest's `meta` would need more than one ticket under one key.
 */
export function moveToAnnotation(
  sourceCode: SourceCode,
  call: TSESTree.CallExpression,
  marker: Marker,
  source: { key: string; shape: 'annotation' | 'meta' },
  type: string,
): ((fixer: TSESLint.RuleFixer) => TSESLint.RuleFix[]) | undefined {
  const { comment, extra } = marker;
  const tickets = marker.tickets.map((ticket) => ticket.text);
  if (
    comment.type !== 'Line' ||
    directiveOf(comment) ||
    extra ||
    tickets.length === 0 ||
    marker.tickets.some((ticket) => ticket.result !== 'ok')
  ) {
    return undefined;
  }
  if (source.shape === 'meta' && tickets.length > 1) return undefined;
  const one = (ticket: string): string => `{ type: ${quote(type)}, description: ${quote(ticket)} }`;
  const value =
    source.shape === 'meta'
      ? `{ ${type === '__proto__' ? `[${quote(type)}]` : IDENTIFIER_RE.test(type) ? type : quote(type)}: ${quote(tickets[0])} }`
      : tickets.length === 1
        ? one(tickets[0])
        : `[${tickets.map(one).join(', ')}]`;
  const property = `${source.key}: ${value}`;
  const [title] = call.arguments;
  // Vitest's `test.skip('title')` has no second argument.
  const details = call.arguments.at(1);
  const insideCall = (node: TSESTree.Node): boolean => node.range[0] >= call.range[0] && node.range[1] <= call.range[1];
  if (!insideCall(title) || (details !== undefined && !insideCall(details))) return undefined;
  if (source.shape !== 'meta' && isFunction(title)) return undefined;
  const remove = removeMarkerComment(sourceCode, marker);
  if (details !== undefined && isFunction(details)) {
    // Vitest reads a timeout or options after the function only as the third argument.
    if (call.arguments.length > 2 || title.parent !== details.parent) return undefined;
    // Insert before the separating comma so a parenthesized title like `test.skip(('a'), fn)` stays valid.
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- two arguments in the same list are comma-separated
    const comma = sourceCode.getTokenAfter(title, (token) => token.value === ',')!;
    return (fixer) => [remove, fixer.insertTextBefore(comma, `, { ${property} }`)];
  }
  if (details?.type !== 'ObjectExpression') return undefined;
  const taken = details.properties.some(
    (prop) =>
      prop.type === 'SpreadElement' ||
      prop.computed ||
      (prop.key.type === 'Identifier' ? prop.key.name : String(prop.key.value)) === source.key,
  );
  if (taken) return undefined;
  const last = details.properties.at(-1);
  return (fixer) => [
    remove,
    last === undefined
      ? fixer.insertTextBeforeRange([details.range[1] - 1, details.range[1]], ` ${property} `)
      : fixer.insertTextAfter(last, `, ${property}`),
  ];
}
