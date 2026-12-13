import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import { commentLines, parseTickets } from './analyze.ts';
import type { ResolvedOptions } from './options.ts';

export const commentTicketMessages = {
  invalidTicket: "'{{ticket}}' is not a valid ticket. Expected {{expected}}.",
  placeholderTicket: "'{{ticket}}' is a placeholder, not a tracking ticket.",
  markerCase: 'Write the marker in uppercase: `{{marker}}:`.',
  uppercaseMarker: 'Change to `{{marker}}:`.',
  extraText: 'Only tickets are allowed after `{{marker}}:` unless allowNotes is enabled.',
  removeExtraText: 'Remove `{{text}}`.',
};
export function checkCommentTickets(
  context: Readonly<TSESLint.RuleContext<keyof typeof commentTicketMessages | 'missingTicket', []>>,
  declarations: readonly { node: TSESTree.Node; comments: TSESTree.Comment[] }[],
  options: ResolvedOptions,
  keyword: 'SUPPRESS' | 'SERIAL' | 'EXCLUDE',
): void {
  const matcher = options.commentTicket;
  const markerPattern = new RegExp(`^\\s*(?:\\*\\s*)?${keyword}\\s*:`, 'i');
  const markerData = { marker: keyword };
  const reported = new Set<number>();
  for (const { node, comments } of declarations) {
    const allMarkers = comments.flatMap(commentLines).filter(({ text }) => markerPattern.test(text));
    if (allMarkers.length === 0) {
      context.report({ node, messageId: 'missingTicket', data: { example: matcher.example } });
      continue;
    }
    const uppercase = allMarkers.filter(({ text }) => text.slice(0, text.indexOf(':')).includes(keyword));
    const markers = uppercase.length > 0 ? uppercase : allMarkers;
    for (const marker of markers) {
      if (reported.has(marker.start)) continue;
      reported.add(marker.start);
      const colon = marker.text.indexOf(':');
      const loc = {
        start: context.sourceCode.getLocFromIndex(marker.start),
        end: context.sourceCode.getLocFromIndex(marker.start + marker.text.length),
      };
      const prefix = marker.text.slice(0, colon);
      if (!prefix.includes(keyword)) {
        const offset = prefix.toUpperCase().indexOf(keyword);
        context.report({
          loc,
          messageId: 'markerCase',
          data: markerData,
          suggest: [
            {
              messageId: 'uppercaseMarker',
              data: markerData,
              fix: (fixer) =>
                fixer.replaceTextRange([marker.start + offset, marker.start + offset + keyword.length], keyword),
            },
          ],
        });
        continue;
      }
      const { tickets, extra } = parseTickets(marker.text.slice(colon + 1), marker.start + colon + 1, matcher);
      const bad = tickets.find((ticket) => ticket.result !== 'ok');
      if (tickets.length === 0) {
        context.report({ loc, messageId: 'missingTicket', data: { example: matcher.example } });
      } else if (bad) {
        context.report({
          loc,
          messageId: bad.result === 'placeholder' ? 'placeholderTicket' : 'invalidTicket',
          data: { ticket: bad.text, expected: matcher.expected },
        });
      } else if (extra && !options.allowNotes) {
        context.report({
          loc: {
            start: context.sourceCode.getLocFromIndex(extra.range[0]),
            end: context.sourceCode.getLocFromIndex(extra.range[1]),
          },
          messageId: 'extraText',
          data: markerData,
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
}
