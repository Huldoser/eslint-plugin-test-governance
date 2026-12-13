import { describeSubject, isProse, missingStates, strayMarkers, type StateMarker } from '../utils/analyze.ts';
import { createRule } from '../utils/create-rule.ts';
import { removeMarkerComment } from '../utils/fix.ts';

export default createRule({
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow marker comments that no longer match a test state',
      recommended: 'error',
      url: 'https://github.com/Huldoser/eslint-plugin-test-governance/blob/main/docs/rules/no-orphaned-marker.md',
    },
    hasSuggestions: true,
    schema: [],
    messages: {
      orphaned: "`{{marker}}:` is left over: {{subject}} is not in the '{{state}}' state.",
      orphanedRegion:
        "`{{marker}}:` is left over: no test up to the `eslint-enable` of this comment is in the '{{state}}' state.",
      detached: '`{{marker}}:` is not directly above a test, describe or skip call, so it has no effect.',
      removeMarker: 'Remove this comment.',
    },
  },
  create(context, analysis, options) {
    // Files without tests, such as application code, have no markers to check.
    if (!analysis.isTestFile) return;
    const { sourceCode } = context;
    const markers: { marker: StateMarker; messageId: 'orphaned' | 'orphanedRegion' | 'detached'; subject: string }[] =
      [];
    for (const marker of analysis.detachedMarkers) {
      // `// FIXME: TRADE-12` above a helper is a tracked work comment, checked by require-ticket-in-comments.
      if (options.workCommentKeywords.has(marker.keyword)) continue;
      markers.push({ marker, messageId: 'detached', subject: '' });
    }
    // TODO is the everyday work-comment keyword, so `// TODO: TRADE-12` above a test that isn't a todo
    // is a tracked note about it far more often than a todo test's forgotten marker.
    const trackedNote = (marker: StateMarker): boolean =>
      marker.state.name === 'todo' && options.workCommentKeywords.has(marker.keyword.toUpperCase());
    for (const marker of analysis.idleRegionMarkers) {
      if (!trackedNote(marker)) markers.push({ marker, messageId: 'orphanedRegion', subject: '' });
    }
    const annotationOnly = options.annotations?.only === true && options.framework.annotations !== undefined;
    // A stray marker that marker-matches-state reports as a mismatch is not reported again here.
    const mismatched = new Set<number>();
    for (const subject of analysis.subjects) {
      if (annotationOnly && (subject.kind === 'test' || subject.kind === 'describe')) continue;
      if (missingStates(subject, options).length === 0) continue;
      for (const marker of strayMarkers(subject, options)) mismatched.add(marker.keywordStart);
    }
    const seen = new Set<number>();
    for (const subject of analysis.subjects) {
      const name = describeSubject(subject).replace(/^This/, 'this');
      for (const marker of strayMarkers(subject, options)) {
        if (trackedNote(marker) || mismatched.has(marker.keywordStart) || seen.has(marker.keywordStart)) continue;
        seen.add(marker.keywordStart);
        markers.push({ marker, messageId: 'orphaned', subject: name });
      }
    }
    for (const { marker, messageId, subject } of markers) {
      // `// SKIP: this is flaky` is prose, not a leftover ticket.
      if (isProse(marker)) continue;
      context.report({
        loc: marker.comment.loc,
        messageId,
        data: { marker: marker.keyword, state: marker.state.name, subject },
        suggest: [{ messageId: 'removeMarker', fix: () => removeMarkerComment(sourceCode, marker) }],
      });
    }
  },
});
