# AGENTS.md

Notes for coding agents working in this repository. People should read CONTRIBUTING.md.

## Commands

- `npm ci` to install. Develop on Node.js 24 or 26; the oldest supported version is 22.12 (`engines` in `package.json`).
- Every pull request must pass these checks, which CI runs: `npm run lint`, `npm run format:check`,
  `npm run typecheck`, `npm run test:coverage`, `npm run test:pack` and `npm run docs:check`.
  `npm run format` fixes formatting.
- `npm test` runs the tests from the `.ts` sources without a build. On Node 22.12 it needs
  `NODE_OPTIONS=--experimental-strip-types`.
- After changing a rule's metadata or the list of rules, run `npm run docs` and commit what it regenerates.
- `UPDATE_SNAPSHOTS=1 node --test tests/sample-project.test.ts` rewrites the sample project's snapshot; check the diff.

## Layout

- `src/index.ts`: the plugin, its framework configs and `configure()`. `src/rules/`: one file per rule.
- `src/utils/analyze.ts` and `src/utils/analysis/`: the shared analysis (which calls are tests, which comments are
  markers, value/guard/config helpers). `src/utils/tickets.ts`: ticket formats. `src/utils/options.ts`: the shared
  options and their defaults.
- `tests/rules/`, `tests/utils/`: unit tests. Rule tests use `runRule()` from `tests/helpers.ts`, which runs every
  case under both espree and `@typescript-eslint/parser`. `tests/docs*.test.ts`: checks of the docs.
- `tests/fixtures/sample-project/`: linted by `tests/sample-project.test.ts` and, from the packed tarball, by
  `npm run test:pack`. ESLint and the typecheck skip `tests/fixtures/`.
- `docs/rules/`: one page per rule; the other pages in `docs/` are the guides. `docs/` ships with the package.
- `scripts/`: `pack-smoke.mjs` is `npm run test:pack`; the release workflows run the other two.

## Conventions that are easy to get wrong

- Coverage of `src/` stays at 100% for statements, lines, branches and functions. Remove a branch that can't be
  reached rather than excluding it.
- A pull request that changes `src/` needs an entry under `[Unreleased]` in `CHANGELOG.md`, or the Changelog check
  fails. For a change users won't notice, such as a refactor, the maintainer adds the `no changelog` label instead.
- Rules take no options of their own: every option is shared through `settings['test-governance']` and documented
  in `docs/configuration.md`. `meta.docs.recommended` is the severity the framework configs use.
- A rule change adds at least one valid and one invalid case, asserting the full message data and any suggestions.
- Docs change in the same pull request as the code (see CONTRIBUTING.md, "Keeping the docs current"). Examples marked
  `<!-- example: valid -->` or `<!-- example: invalid -->` and configs marked `<!-- config: name -->` run as tests.
- Relative imports in `src/` end in `.ts`; the build rewrites them. Type-only imports use `import type`. Node runs
  the tests with type stripping, so use only erasable syntax: no enums, namespaces or parameter properties.
- The package has no runtime dependencies: `eslint` is a peer dependency and `@typescript-eslint/utils` is imported
  for types only. Ask before adding one.
- Releases follow CONTRIBUTING.md, Releasing: the manual "Prepare release" workflow, then a release pull request
  whose merge publishes to npm. Only when a maintainer asks; never publish or push tags by hand, and if a step fails,
  stop and report.
