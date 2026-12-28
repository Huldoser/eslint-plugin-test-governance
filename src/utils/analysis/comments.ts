import type { TSESTree } from '@typescript-eslint/utils';
import type { StateDef } from '../options.ts';
import type { TicketMatcher } from '../tickets.ts';
import type { Comment, CommentedOutTest, Directive, Marker, MarkerTicket, Node, Region, SourceCode } from './types.ts';

const MARKER_LINE_RE = /^\s*(?:\*\s*)?([A-Za-z][\w-]*)\s*:(.*)$/;
const DIRECTIVE_RE = /^\s*(eslint-disable-next-line|eslint-disable-line|eslint-disable|eslint-enable)(?=\s|$)/;
// ESLint splits a directive's description off at the first run of two or more dashes between spaces.
const DESCRIPTION_SEPARATOR_RE = /\s-{2,}\s/;
// A call at the start of a comment line, as `test('...'`, `test.describe.skip(` or `await test.step(`. Code has
// no space before a call's `(`, and a sentence such as `// it (see above) ...` has one. An empty call, as
// `test.skip()`, changes a test at runtime and declares none.
const COMMENTED_CALL_RE =
  /^(\s*(?:\*\s*)?)(?:await\s+)?([A-Za-z_$][\w$]*)((?:\.[A-Za-z_$][\w$]*)*)(?:<[^>\n]+>)?(\((?!\))|`)/;
const LINE_BREAK_RE = /\r\n|[\r\n\u2028\u2029]/g;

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

/**
 * Blocks of comments that hold a test or describe written out as code: comments on consecutive lines with
 * no code before them, one of whose lines starts with a call of `names` whose members all declare tests,
 * as `test.describe.skip(`, unlike `test.use(`. A JSDoc comment is documentation, so a test in its example
 * doesn't count.
 */
export function findCommentedOutTests(
  sourceCode: SourceCode,
  comments: Comment[],
  names: ReadonlySet<string>,
  members: ReadonlySet<string>,
  states: StateDef[],
  moduleMembers: ReadonlyMap<string, ReadonlySet<string>>,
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
        if (match === null) return [];
        const parts = match[3].split('.').slice(1);
        const viaModule = parts.length > 0 && moduleMembers.get(match[2])?.has(parts[0]) === true;
        const memberParts = viaModule ? parts.slice(1) : parts;
        const declares =
          (viaModule || names.has(match[2])) &&
          memberParts.every((member) => members.has(member)) &&
          (match[4] !== '`' || memberParts.at(-1) === 'each');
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

/**
 * The `eslint-disable` block comments with a description, each with the part of the file it covers: up
 * to the `eslint-enable` of one of its rules or of every rule, or the end of the file.
 */
export function disableRegions(comments: Comment[], states: StateDef[]): Region[] {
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

/** The contiguous comment block directly above `anchor`. */
export function commentBlock(sourceCode: SourceCode, anchor: Node, allowBlankLine: boolean): Comment[] {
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

export function parseMarkers(comment: Comment, states: StateDef[]): Marker[] {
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

/**
 * Whether a comment says anything: a line with text other than a marker keyword alone, such as `SKIP:`. A
 * directive counts only by its description.
 */
export function hasText(comment: Comment): boolean {
  return commentLines(comment).some(({ text }) => /[^\s*]/.test(text) && MARKER_LINE_RE.exec(text)?.[2].trim() !== '');
}
