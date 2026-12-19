import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import type { Modifier, Root } from '../frameworks.ts';
import type { StateDef } from '../options.ts';
import type { TicketCheck } from '../tickets.ts';

export type Node = TSESTree.Node;
export type Comment = TSESTree.Comment;
export type SourceCode = Readonly<TSESLint.SourceCode>;
export type Text = TSESTree.StringLiteral | TSESTree.TemplateLiteral;

export interface MarkerTicket {
  text: string;
  result: TicketCheck;
}

export interface Marker {
  comment: Comment;
  /** The keyword as written, e.g. `SKIP` or `skip`. */
  keyword: string;
  /** Set when the keyword is exactly a state's marker. */
  state?: StateDef;
  /** Set when the keyword matches a state's marker only when case is ignored. */
  caseOf?: StateDef;
  tickets: MarkerTicket[];
  /** Text after the last ticket, such as a note or a stray separator, with its source range. */
  extra?: { text: string; range: TSESTree.Range };
  /** The index of the marker's line in `commentLines(comment)`. */
  line: number;
  /** Where the keyword starts in the source. */
  keywordStart: number;
}

/** A marker whose keyword is exactly a state's marker. */
export type StateMarker = Marker & { state: StateDef };

export function isStateMarker(marker: Marker): marker is StateMarker {
  return marker.state !== undefined;
}

export interface Directive {
  kind: 'eslint-disable-next-line' | 'eslint-disable-line' | 'eslint-disable' | 'eslint-enable';
  /** The rules it names; none means every rule. */
  rules: string[];
  /** Where ` -- ` starts in the comment's value and where the description after it starts. */
  description?: { separator: number; start: number };
}

export interface Region {
  start: number;
  end: number;
  comment: Comment;
  markers: Marker[];
}

export interface TagOccurrence {
  tag: string;
  /** Where to report the tag: the text it is written in, or the name it comes from, as `Tags.NEW`. */
  node: Node;
  /** Location override for file-level tag comments such as Vitest's `// @module-tag`. */
  loc?: TSESTree.SourceLocation;
  /**
   * Where the tag is written in the source. Unset when it comes from a constant, or when an escape such
   * as `\u002D` comes before the tag or inside it, since the source then no longer lines up with the title.
   */
  range?: TSESTree.Range;
  /** Set for a Vitest tag name such as `'flaky'` in `tags`, which is written without its `@`. */
  plain?: true;
}

export interface StateSource {
  state: StateDef;
  /** False for conditional skips unless `requireTicketForConditional` is set. */
  required: boolean;
  /**
   * Set for a conditional state: whether something says why, a comment above it or its test, the reason its
   * call takes, or one its option gives.
   */
  reasoned?: boolean;
  /** A readable native reason in a supported runtime call, available as an opt-in ticket fallback. */
  reasonTicket?: { node: Node; text: string };
}

export interface Subject {
  kind: 'test' | 'describe' | 'step' | 'runtime' | 'file-tag';
  node: TSESTree.CallExpression;
  /** Location override for subjects without a call expression, such as file-level tag comments. */
  loc?: TSESTree.SourceLocation;
  /** The node the marker comment block sits above. */
  anchor: Node;
  parent?: Subject;
  /** States that start on this node: its modifier, its own tags, or a runtime call. */
  states: StateSource[];
  /** Names of states this node gets from enclosing describes. */
  inherited: Set<string>;
  /** Names of states added by runtime calls directly inside this test or describe. */
  runtimeStates: Set<string>;
  /** Whether the comment block above this node holds any text, an `eslint-disable` description included. */
  commented: boolean;
  /** Every tag written on this node, known or not. */
  tags: TagOccurrence[];
  /** Tag values, or a whole details object, on this node that can't be read, as `{ tag: TAGS.NEW }` with `TAGS` imported. */
  unreadTags: Node[];
  /**
   * States this node may be in without the code showing it: tag states when tags can't be read, and
   * Vitest's option states when its options object can't. Includes those of enclosing describes.
   */
  unknownStates: Set<string>;
  /**
   * States of other subjects whose comment block is this one's, as a test that is the arrow body of a
   * describe, `describe('d', () => test.skip(...))`, so a marker for them isn't left over here.
   */
  sharedStates: Set<string>;
  markers: Marker[];
  /** Markers of the `eslint-disable` regions this node is in, other than those in its own block. */
  regionMarkers: Marker[];
  /** Tickets read from annotations of the configured type on this call, with the node to report at. */
  annotationTickets: { text: string; node: Node }[];
  /** Annotation values of the configured type on this call whose ticket can't be read. */
  unreadTickets: Node[];
  dynamicTitle: boolean;
  /** For a runtime function such as Jasmine's `pending()`, its name; messages call the others by their state. */
  functionName?: string;
}

/** A block of comments holding a test or describe written out as code, as `// test('places an order', ...)`. */
export interface CommentedOutTest {
  /** The first line that is a commented-out test or describe, without the comment's leading space or `*`. */
  range: TSESTree.Range;
  /** The markers anywhere in the block. */
  markers: Marker[];
}

export interface Analysis {
  subjects: Subject[];
  /** Direct Cypress handlers that unconditionally suppress uncaught application errors. */
  errorSuppressions: { node: TSESTree.CallExpression; comments: Comment[] }[];
  serialGroups: { node: TSESTree.CallExpression; comments: Comment[] }[];
  /** Statically readable native retry counts, collected even when retry ticketing is off. */
  retryCounts: { node: Node; count: number | undefined; wholeFile: boolean }[];
  /** Markers that are not in the comment block of any test, describe or runtime call. */
  detachedMarkers: StateMarker[];
  /** Markers of `eslint-disable` regions that cover tests, none of them in the marker's state. */
  idleRegionMarkers: StateMarker[];
  /** Commented-out tests; their comments are left out of the comment blocks of the tests around them. */
  commentedOutTests: CommentedOutTest[];
  /** Whether the file uses the test framework at all: an import from it or a call to a test function. */
  isTestFile: boolean;
}

export type Evaluation =
  | { kind: 'ok' }
  | { kind: 'missing' }
  | { kind: 'case'; marker: Marker }
  | { kind: 'no-ticket'; marker: Marker }
  | { kind: 'bad-ticket'; marker: Marker; ticket: MarkerTicket };

export interface Chain {
  root: TSESTree.Identifier | TSESTree.CallExpression | TSESTree.MetaProperty;
  path: string[];
  /** The first argument of each member called to build the function: `isMobile` in `test.skipIf(isMobile)`. */
  args: [member: string, argument: Node | undefined][];
}

/**
 * A name for what can change a test's state at runtime: a parameter such as `testInfo`, a step's
 * `TestStepInfo` or Vitest's test context, with its methods, one of those methods taken out of it, as
 * `skip` in Vitest's `({ skip }) => ...`, or a runtime function such as Jasmine's `pending`.
 */
export type InfoName = {
  name: string;
  /** The parameter binding, so a nested variable with the same name isn't a test context. */
  binding?: TSESTree.Identifier;
  /** Arguments supplied before the call by a bound runtime method. */
  boundArgs?: TSESTree.CallExpressionArgument[];
  /** The step a `TestStepInfo` belongs to. Unset for the others, which act on the whole test. */
  step?: Subject;
  /** The test whose context this binding represents, including inside nested subtests. */
  owner?: Subject;
  /** For a runtime function, its own name, as `pending` also when imported as `pend`, and how it is reached. */
  runtimeFunction?: { name: string; imported: boolean };
} & ({ methods: ReadonlySet<string>; method?: undefined } | { method: string; methods?: undefined });

/** A piece of text a title or tag is made of. */
export interface FoundText {
  text: Text;
  /** The name the text was reached through, such as `Tags.NEW`. Unset when the call itself holds the text. */
  via?: Node;
  /** The rest of a template around this text, so tag boundaries use its rendered title. */
  before?: string;
  after?: string;
  /** Text inside an interpolation is part of its outer tag value, not a separate plain tag. */
  embedded?: true;
}

export interface Details {
  /** The plain-keyed properties, with spread objects that can be read folded in. */
  entries: [string, Node][];
  /** Values spread into the object that can't be read, such as an object imported from another file. */
  unread: Node[];
}

export interface TagInfo {
  tags: TagOccurrence[];
  /** Whether the title isn't text, so its tags can't be read. */
  dynamic: boolean;
  /** Tag values, or a whole details object, that can't be read. */
  unread: Node[];
  /** Whether the details or options object can't be read, so it may hold Vitest's `{ skip: true }`. */
  opaqueDetails: boolean;
  /** Tickets read from annotations of the configured type, with the node to report at. */
  annotations: { text: string; node: Node }[];
  /** Annotation values of the configured type whose ticket can't be read. */
  unreadAnnotations: Node[];
  /** Modifiers whose option gives its own reason, as node:test's `{ skip: isWindows && 'no symlinks' }`. */
  reasonedOptions: ReadonlySet<string>;
}

export interface RuntimeFunction {
  name: string;
  modifier: Modifier;
}

export interface TestNames {
  usesModule: boolean;
  /** Names that refer to the framework's test functions, with what each one is. */
  roots: Map<string, Root>;
  rootOf: (id: TSESTree.Identifier) => Root | undefined;
  /** Names bound to a whole framework module, as in `import * as pw`, whose `test` is `pw.test`. */
  modules: Set<string>;
  /** Names bound to a configured fixture module namespace, as `import * as fixtures` or `const fixtures = require(...)`. */
  fixtureModules: Map<string, readonly string[]>;
  /** Names imported as `mergeTests` (Playwright). */
  mergeTests: Set<string>;
  /** Root kind used for configured `fixtureImports`. */
  fixtureRoot: Root;
  /** Names imported for the framework's runtime functions, as `pend` in `import { pending as pend }`. */
  runtime: Map<string, RuntimeFunction>;
}
