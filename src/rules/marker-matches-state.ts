import {
  appliesTo,
  describeSubject,
  directiveOf,
  isProse,
  isStateMarker,
  missingStates,
  strayMarkers,
} from '../utils/analyze.ts';
import { createRule } from '../utils/create-rule.ts';
import { indentOf, keywordRange, lineBreakAfter } from '../utils/fix.ts';

export default createRule({
  meta: {
    type: 'problem',
    docs: {
      description: "Require the marker keyword to match the test's state",
      recommended: 'error',
      url: 'https://github.com/Huldoser/eslint-plugin-test-governance/blob/main/docs/rules/marker-matches-state.md',
    },
    hasSuggestions: true,
    schema: [],
    messages: {
      wrongMarker:
        "`{{found}}:` doesn't match this code: {{subject}} is in the '{{state}}' state, so the marker should be `{{expected}}:`.",
      sharedMarker:
        "`{{found}}:` covers only the '{{foundState}}' state. {{subject}} is also in the '{{state}}' state, which needs its own `// {{expected}}: <ticket>` marker.",
      renameMarker: 'Rename the marker to `{{expected}}:`.',
      addMarker: 'Add `// {{expected}}: {{tickets}}` with the same ticket.',
    },
  },
  create(context, analysis, options) {
    const { sourceCode } = context;
    const annotationOnly = options.annotations?.only === true && options.framework.annotations !== undefined;
    const reportedWrong = new Set<number>();
    const reportedShared = new Set<string>();
    for (const subject of analysis.subjects) {
      if (annotationOnly && (subject.kind === 'test' || subject.kind === 'describe')) continue;
      const missing = missingStates(subject, options);
      if (missing.length === 0) continue;
      const stray = strayMarkers(subject, options).filter((marker) => !isProse(marker));
      const subjectName = describeSubject(subject);

      for (const marker of stray) {
        if (reportedWrong.has(marker.keywordStart)) continue;
        reportedWrong.add(marker.keywordStart);
        context.report({
          loc: marker.comment.loc,
          messageId: 'wrongMarker',
          data: {
            found: marker.keyword,
            expected: missing[0].marker,
            state: missing[0].name,
            subject: subjectName.replace(/^This/, 'this'),
          },
          suggest: missing.map((state) => ({
            messageId: 'renameMarker' as const,
            data: { expected: state.marker },
            fix: (fixer) => fixer.replaceTextRange(keywordRange(marker), state.marker),
          })),
        });
      }
      if (stray.length > 0) continue;

      // One marker written for a test that is in two states. A marker for a state the test isn't in
      // is not "shared": with no stray markers left, it can only be a work comment such as
      // `// FIXME: flaky` above `test.skip(...)`, which require-ticket-in-comments reports.
      const present = subject.markers
        .filter(isStateMarker)
        .find((m) => m.state !== missing[0] && appliesTo(subject, m.state.name));
      if (!present) continue;
      // A marker added after an `eslint-disable-next-line` would take the line it disables, so it goes above.
      // One on the test's own line, in an `eslint-disable-line`, has no line of its own to go next to.
      const directive = directiveOf(present.comment);
      const lineComments = sourceCode
        .getAllComments()
        .filter((comment) => comment.loc.end.line === present.comment.loc.start.line);
      const disableNextLine = lineComments.find((comment) => directiveOf(comment)?.kind === 'eslint-disable-next-line');
      const indent = indentOf(sourceCode, disableNextLine ?? present.comment);
      for (const state of missing) {
        const key = `${present.keywordStart}:${state.name}`;
        if (reportedShared.has(key)) continue;
        reportedShared.add(key);
        const tickets = present.tickets.map((t) => t.text).join(', ');
        const added = `// ${state.marker}: ${tickets}`;
        context.report({
          loc: present.comment.loc,
          messageId: 'sharedMarker',
          data: {
            found: present.keyword,
            foundState: present.state.name,
            expected: state.marker,
            state: state.name,
            subject: subjectName,
          },
          suggest:
            present.comment.type === 'Line' &&
            tickets !== '' &&
            present.tickets.every((ticket) => state.ticket.check(ticket.text) === 'ok') &&
            directive?.kind !== 'eslint-disable-line'
              ? [
                  {
                    messageId: 'addMarker' as const,
                    data: { expected: state.marker, tickets },
                    fix: (fixer) => {
                      const lineBreak = lineBreakAfter(sourceCode, present.comment);
                      return disableNextLine
                        ? fixer.insertTextBeforeRange(disableNextLine.range, `${added}${lineBreak}${indent}`)
                        : fixer.insertTextAfterRange(present.comment.range, `${lineBreak}${indent}${added}`);
                    },
                  },
                ]
              : [],
        });
      }
    }
  },
});
