import type { TSESTree } from '@typescript-eslint/utils';
import { appliesTo, commentLines, directiveOf, ownedMarkers, parseTickets } from '../utils/analyze.ts';
import { createRule } from '../utils/create-rule.ts';
import { compileTicketSpec } from '../utils/tickets.ts';

/** Recognises anything shaped like a ticket, to tell a wrong-format ticket from plain prose. */
const ticketShape = compileTicketSpec([{ preset: 'any' }], []);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export default createRule({
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Require FIXME and TODO comments in test files to start with a ticket',
      recommended: 'error',
      url: 'https://github.com/Huldoser/eslint-plugin-test-governance/blob/main/docs/rules/require-ticket-in-comments.md',
    },
    hasSuggestions: true,
    schema: [],
    messages: {
      missingDirectiveTicket: 'This suppression needs a ticket in its description, e.g. `-- {{keyword}}: {{example}}`.',
      missingTicket:
        '`{{keyword}}` comments must start with a ticket, e.g. `// {{upper}}: {{example}}`. Put the details in the ticket.',
      invalidTicket: "'{{ticket}}' is not a valid ticket. Expected {{expected}}.",
      placeholderTicket: "'{{ticket}}' is a placeholder, not a real ticket. Link the ticket that tracks this work.",
      extraText:
        'Only ticket IDs are allowed after `{{keyword}}:`, separated by commas. Put details in the ticket instead of `{{text}}`.',
      removeExtraText: 'Remove `{{text}}`.',
    },
  },
  create(context, analysis, options) {
    const keywords = options.commentKeywords;
    if ((keywords.length === 0 && options.ticketedDisables.size === 0) || !analysis.isTestFile) return;
    const { sourceCode } = context;
    const matcher = options.commentTicket;

    // A marker checked by require-ticket belongs to it, so it isn't reported twice. Markers on
    // non-required states are left to require-ticket only when they carry valid tickets (so require-ticket
    // still checks `extraText` without duplicating reports, while broken or empty comments are caught here).
    const annotationOnly = options.annotations?.only === true && options.framework.annotations !== undefined;
    const owned = new Set<number>();
    const ownedComments = new Set<number>();
    const claim = (keywordStart: number, commentStart: number): void => {
      owned.add(keywordStart);
      ownedComments.add(commentStart);
    };
    for (const subject of analysis.subjects) {
      for (const { state, required } of subject.states) {
        if (!required) continue;
        for (const marker of ownedMarkers(subject, state, annotationOnly)) {
          claim(marker.keywordStart, marker.comment.range[0]);
        }
      }
      for (const marker of [...subject.markers, ...subject.regionMarkers]) {
        if (
          marker.state &&
          appliesTo(subject, marker.state.name) &&
          marker.tickets.length > 0 &&
          marker.tickets.every((t) => t.result === 'ok')
        ) {
          claim(marker.keywordStart, marker.comment.range[0]);
        }
      }
    }
    const skipState = options.states.find((state) => state.name === 'skip');
    if (skipState) {
      for (const block of analysis.commentedOutTests) {
        for (const marker of block.markers) {
          if (marker.state === skipState || marker.caseOf === skipState) {
            claim(marker.keywordStart, marker.comment.range[0]);
          }
        }
      }
    }
    const claimDirectiveMarkers = (
      declarations: readonly { comments: TSESTree.Comment[] }[],
      keyword: string,
    ): void => {
      const pattern = new RegExp(`^\\s*(?:\\*\\s*)?${keyword}\\s*:`);
      for (const { comments } of declarations) {
        for (const comment of comments) {
          if (commentLines(comment).some(({ text }) => pattern.test(text))) ownedComments.add(comment.range[0]);
        }
      }
    };
    claimDirectiveMarkers(analysis.serialGroups, 'SERIAL');
    claimDirectiveMarkers(analysis.errorSuppressions, 'SUPPRESS');

    // `TODO`/`FIXME` in capitals counts with or without a colon. Other casings need the colon, so a
    // sentence that happens to start with "Todo" is not mistaken for a work comment. The keyword can
    // carry its ticket in parentheses, `TODO(TRADE-123): ...`, a common style that tools also use for
    // a name, `TODO(alice)`, which is not a ticket. Some teams put a space before the parenthesis.
    const buildKeywordRe = (list: readonly string[]): RegExp =>
      new RegExp(
        `^(\\s*(?:\\*\\s*)?)(${list.map(escapeRegExp).join('|')})(?:\\s*\\(([^)]*)\\)\\s*:?|\\s*:|(?=\\s|$))`,
        'i',
      );
    const keywordRe = keywords.length > 0 ? buildKeywordRe(keywords) : undefined;
    // When `keywords` is empty but `ticketedDisables` is active, tracked directives still accept `TODO: <ticket>`.
    const directiveRe = keywordRe ?? buildKeywordRe(['TODO']);

    /**
     * `TODO(TRADE-1, TRADE-2): text`: the tickets are in the parentheses, and anything after them, from the
     * closing parenthesis on, is a note.
     */
    function parseParenthesized(
      line: string,
      start: number,
      open: number,
      inParens: string,
      keepColon: boolean,
    ): ReturnType<typeof parseTickets> {
      const parsed = parseTickets(inParens, start + open + 1, matcher);
      const close = open + inParens.length + 2;
      const tail = line.slice(close);
      const afterColon = tail.replace(/^\s*:?/, '');
      const colonLen = tail.length - afterColon.length;
      const note = afterColon.trim();
      if (note === '' || parsed.extra) return parsed;
      const extraStart = start + close + (keepColon ? colonLen : 0);
      return { ...parsed, extra: { text: note, range: [extraStart, start + line.trimEnd().length] } };
    }

    for (const comment of sourceCode.getAllComments()) {
      let handled = ownedComments.has(comment.range[0]);
      const directive = directiveOf(comment);
      const trackedDisable =
        options.ticketedDisables.size > 0 &&
        directive !== undefined &&
        directive.kind !== 'eslint-enable' &&
        (directive.rules.length === 0 || directive.rules.some((name) => options.ticketedDisables.has(name)));
      const activeRe = keywordRe ?? (trackedDisable ? directiveRe : undefined);
      if (activeRe) {
        for (const { text: line, start } of commentLines(comment)) {
          const match = activeRe.exec(line);
          if (!match) continue;
          const [whole, indent, keyword] = match;
          if (owned.has(start + indent.length)) continue;
          // The parenthesised group is optional, so it can be undefined despite RegExpExecArray's typing.
          const inParens = match[3] as string | undefined;
          const upper = keyword.toUpperCase();
          if (keyword !== upper && !whole.endsWith(':')) continue;
          handled = true;

          const { tickets, extra } =
            inParens === undefined
              ? parseTickets(line.slice(whole.length), start + whole.length, matcher)
              : parseParenthesized(
                  line,
                  start,
                  whole.indexOf('(', indent.length + keyword.length),
                  inParens,
                  keyword !== upper,
                );
          const loc = {
            start: sourceCode.getLocFromIndex(start + indent.length),
            end: sourceCode.getLocFromIndex(start + line.trimEnd().length),
          };
          const data = { keyword, upper, example: matcher.example };
          const first = tickets.at(0);
          const bad = tickets.find((t) => t.result !== 'ok');

          if (first === undefined || (first.result === 'format' && ticketShape.check(first.text) !== 'ok')) {
            context.report({ loc, messageId: 'missingTicket', data });
          } else if (bad) {
            context.report({
              loc,
              messageId: bad.result === 'placeholder' ? 'placeholderTicket' : 'invalidTicket',
              data: { ...data, ticket: bad.text, expected: matcher.expected },
            });
          } else if (extra && !options.allowNotes) {
            context.report({
              loc: {
                start: sourceCode.getLocFromIndex(extra.range[0]),
                end: sourceCode.getLocFromIndex(extra.range[1]),
              },
              messageId: 'extraText',
              data: { keyword, text: extra.text },
              suggest: [
                {
                  messageId: 'removeExtraText',
                  data: { text: extra.text },
                  fix: (fixer) => fixer.removeRange(extra.range),
                },
              ],
            });
          }
        }
      }
      if (!handled && trackedDisable) {
        context.report({
          loc: comment.loc,
          messageId: 'missingDirectiveTicket',
          data: { keyword: keywords[0] ?? 'TODO', example: matcher.example },
        });
      }
    }
  },
});
