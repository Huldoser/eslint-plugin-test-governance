import type { TSESTree } from '@typescript-eslint/utils';
import type { ResolvedOptions, StateDef } from '../options.ts';
import { isFunction } from './ast.ts';
import { parseTickets } from './comments.ts';
import type { Evaluation, Marker, Node, StateMarker, StateSource, Subject } from './types.ts';

/** Whether `subject` is in `stateName` at all, required or not, including inherited and runtime states. */
export function appliesTo(subject: Subject, stateName: string): boolean {
  return (
    subject.states.some((s) => s.state.name === stateName) ||
    subject.inherited.has(stateName) ||
    subject.runtimeStates.has(stateName)
  );
}

/**
 * Markers that can satisfy `state` for `subject`: its own block and the `eslint-disable` regions it is
 * in, then the blocks of enclosing describes that are in the same state. A runtime call can also use any
 * enclosing test or describe.
 */
function candidateMarkers(subject: Subject, state: StateDef, matchCase = false): Marker[] {
  const matches = (m: Marker): boolean => (matchCase ? m.caseOf === state : m.state === state);
  const found = [...subject.markers, ...subject.regionMarkers].filter(matches);
  let current = subject.parent;
  while (current && (subject.kind === 'runtime' || appliesTo(current, state.name))) {
    found.push(...current.markers.filter(matches));
    current = current.parent;
  }
  return found;
}

/** Markers inspected by `require-ticket` for `state` on `subject`. */
export function ownedMarkers(subject: Subject, state: StateDef, annotationOnly: boolean): Marker[] {
  if (annotationOnly && (subject.kind === 'test' || subject.kind === 'describe')) {
    return [...subject.markers, ...subject.regionMarkers].filter(
      (m) => m.state === state || (m.caseOf === state && m.tickets.at(0)?.result === 'ok'),
    );
  }
  return [...candidateMarkers(subject, state), ...candidateMarkers(subject, state, true)];
}

export function evaluate(subject: Subject, state: StateDef): Evaluation {
  const markers = candidateMarkers(subject, state);
  if (markers.length === 0) {
    const marker = candidateMarkers(subject, state, true).at(0);
    return marker ? { kind: 'case', marker } : { kind: 'missing' };
  }
  const isValid = (m: Marker): boolean => m.tickets.length > 0 && m.tickets.every((t) => t.result === 'ok');
  // A broken marker in the subject's own block is reported even when another marker is valid: in
  // `// SKIP: TRADE-1` + `// SKIP: nope`, the second line is still wrong. Broken markers further up
  // are reported for the test or describe they sit above.
  const brokenOwn = markers.find((m) => subject.markers.includes(m) && !isValid(m));
  if (!brokenOwn && markers.some(isValid)) return { kind: 'ok' };
  // Report the problem with the closest broken marker.
  const marker = brokenOwn ?? markers[0];
  const bad = marker.tickets.find((t) => t.result !== 'ok');
  return bad ? { kind: 'bad-ticket', marker, ticket: bad } : { kind: 'no-ticket', marker };
}

/** Annotation tickets that can cover `subject`: its own and those of enclosing describes and tests. */
export function annotationTicketsOf(subject: Subject): { text: string; node: Node }[] {
  const found = [...subject.annotationTickets];
  let current = subject.parent;
  while (current) {
    found.push(...current.annotationTickets);
    current = current.parent;
  }
  return found;
}

/** Annotation values whose ticket can't be read, `subject`'s own and those of enclosing describes and tests. */
export function unreadAnnotationsOf(subject: Subject): Node[] {
  const found = [...subject.unreadTickets];
  let current = subject.parent;
  while (current) {
    found.push(...current.unreadTickets);
    current = current.parent;
  }
  return found;
}

/** Whether a valid annotation ticket covers `state` for `subject`. */
export function hasAnnotationTicket(subject: Subject, state: StateDef, options: ResolvedOptions): boolean {
  if (options.annotations === undefined) return false;
  return annotationTicketsOf(subject).some((ticket) => state.ticket.check(ticket.text) === 'ok');
}

/**
 * Required states on `subject` that have no ticket at all: no marker, not even a broken one, and no
 * valid annotation.
 */
export function missingStates(subject: Subject, options: ResolvedOptions): StateDef[] {
  return subject.states
    .filter(
      (s) =>
        s.required &&
        evaluate(subject, s.state).kind === 'missing' &&
        !hasAnnotationTicket(subject, s.state, options) &&
        !hasReasonTicket(s, options),
    )
    .map((s) => s.state);
}

/** Whether the opt-in native reason supplies a complete valid ticket list for this state. */
function hasReasonTicket(source: StateSource, options: ResolvedOptions): boolean {
  if (source.reasonTicket === undefined) return false;
  const { node, text } = source.reasonTicket;
  const { tickets, extra } = parseTickets(text, node.range[0], source.state.ticket);
  return (
    tickets.length > 0 &&
    tickets.every((ticket) => ticket.result === 'ok') &&
    (extra === undefined || options.allowNotes)
  );
}

/**
 * Whether a marker reads as an ordinary comment rather than a ticket reference, such as
 * `// FIXME: this breaks on slow machines`: it starts with something that is not a ticket and goes on
 * after it.
 */
export function isProse(marker: Marker): boolean {
  return marker.extra !== undefined && marker.tickets[0].result !== 'ok';
}

/**
 * Whether a marker is really an ordinary work comment such as `// FIXME: refactor this`: its keyword
 * is also a work-comment keyword and it doesn't start with a valid ticket. `require-ticket-in-comments`
 * reports those; the marker rules leave them alone.
 */
export function isWorkComment(marker: Marker, options: ResolvedOptions): boolean {
  return options.workCommentKeywords.has(marker.keyword.toUpperCase()) && marker.tickets.at(0)?.result !== 'ok';
}

/**
 * Markers in the subject's own block for states that don't apply to it, leaving out work comments and
 * states its code may hide, such as a tag from a constant imported from another file. A marker in the
 * wrong case, as `// skip: TRADE-1`, counts when it starts with a valid ticket.
 */
export function strayMarkers(subject: Subject, options: ResolvedOptions): StateMarker[] {
  return subject.markers.flatMap((marker): StateMarker[] => {
    const state = marker.state ?? (marker.tickets.at(0)?.result === 'ok' ? marker.caseOf : undefined);
    if (
      state === undefined ||
      appliesTo(subject, state.name) ||
      subject.unknownStates.has(state.name) ||
      subject.sharedStates.has(state.name)
    ) {
      return [];
    }
    return isWorkComment(marker, options) ? [] : [{ ...marker, state }];
  });
}

/**
 * Where to report a problem with a test or describe: from the callee to the end of the title
 * (`test.skip('places a limit order'`), so editors underline the declaration rather than the whole body.
 * Runtime calls such as `test.skip()` are short, so they are reported whole.
 */
export function headLoc(subject: Subject): TSESTree.SourceLocation {
  if (subject.loc) return subject.loc;
  const { node } = subject;
  if (subject.kind === 'runtime') return node.loc;
  // A describe, or in node:test any declaration, can start with its body or options and have no title. A
  // todo test has only a title.
  const [first] = node.arguments;
  const title = isFunction(first) || first.type === 'ObjectExpression' ? undefined : first;
  return {
    start: node.callee.loc.start,
    end: (title && title.range[1] > node.callee.range[1] && title.range[1] <= node.range[1] ? title : node.callee).loc
      .end,
  };
}

export function describeSubject(subject: Subject): string {
  if (subject.kind === 'describe') return 'This describe block';
  if (subject.kind === 'step') return 'This step';
  if (subject.kind === 'file-tag') return 'This file tag';
  if (subject.kind === 'runtime') return `This ${subject.functionName ?? subject.states[0].state.modifier} call`;
  return 'This test';
}
