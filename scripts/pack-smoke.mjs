// Packs the plugin, installs the tarball into a copy of the sample project, lints it with the
// project's eslint.config.js and again with eslint.config.commonjs.cjs, and compares both outputs with
// the snapshot the unit tests use. It then type-checks a config that imports the plugin with
// TypeScript 5.0, the oldest version the type declarations support, and with the latest TypeScript.
// Usage: node scripts/pack-smoke.mjs [--eslint 9]
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { formatResults } from '../tests/fixtures/format.mjs';

const root = path.resolve(import.meta.dirname, '..');
const eslintArg = process.argv.indexOf('--eslint');
const eslintVersion = eslintArg === -1 ? '10' : process.argv[eslintArg + 1];
const OLDEST_TYPESCRIPT = '5.0';
const work = mkdtempSync(path.join(tmpdir(), 'test-governance-pack-'));
// `npm run` sets npm_execpath to npm's own script, and starting that with Node works on every platform.
// Windows can't start npm.cmd without a shell.
const npmCommand = process.env.npm_execpath ? [process.execPath, process.env.npm_execpath] : ['npm'];
const npm = (args, cwd) =>
  execFileSync(npmCommand[0], [...npmCommand.slice(1), ...args], {
    cwd,
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
  });

try {
  const packed = JSON.parse(npm(['pack', '--json', '--pack-destination', work], root));
  const [{ filename }] = Array.isArray(packed) ? packed : Object.values(packed);
  const project = path.join(work, 'sample-project');
  cpSync(path.join(root, 'tests/fixtures/sample-project'), project, { recursive: true });
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const parserSpec = `@typescript-eslint/parser@${pkg.devDependencies['@typescript-eslint/parser']}`;
  npm(
    [
      'install',
      '--no-audit',
      '--no-fund',
      path.join(work, filename),
      `eslint@${eslintVersion}`,
      parserSpec,
      `typescript@${OLDEST_TYPESCRIPT}`,
    ],
    project,
  );

  // Verify the published declaration files contain no `.ts` relative specifiers.
  const dtsRoot = path.join(project, 'node_modules/eslint-plugin-test-governance/dist');
  const checkDts = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        checkDts(full);
      } else if (entry.name.endsWith('.d.ts')) {
        const text = readFileSync(full, 'utf8');
        if (/\b(?:from\s+|import\s*\(\s*)['"]\.\.?\/[^'"]+\.ts['"]/.test(text)) {
          console.error(`Packed declaration still contains a .ts import: ${path.relative(dtsRoot, full)}`);
          process.exitCode = 1;
        }
      }
    }
  };
  checkDts(dtsRoot);

  const { ESLint } = createRequire(path.join(project, 'package.json'))('eslint');
  const expected = readFileSync(path.join(root, 'tests/__snapshots__/sample-project.txt'), 'utf8');
  console.log(`Packed ${filename}, linting with ESLint ${ESLint.version}.`);

  // The ESM config, then the CommonJS one that loads the plugin with require().
  for (const configFile of ['eslint.config.js', 'eslint.config.commonjs.cjs']) {
    const eslint = new ESLint({ cwd: project, overrideConfigFile: configFile });
    const actual = formatResults(await eslint.lintFiles(['tests']), project);
    if (actual !== expected) {
      console.error(`${configFile}: output differs from tests/__snapshots__/sample-project.txt:\n`);
      console.error(actual);
      process.exitCode = 1;
    } else {
      console.log(`${configFile}: output matches the snapshot (${actual.trim().split('\n').length} messages).`);
    }
  }

  writeFileSync(
    path.join(project, 'eslint.config.check.ts'),
    [
      'import testGovernance, {',
      '  configure,',
      '  rules,',
      '  type ConfigName,',
      '  type CustomState,',
      '  type FlatConfig,',
      '  type FrameworkName,',
      '  type GovernanceOptions,',
      '  type RuleName,',
      '  type StateOverride,',
      '  type TestGovernancePlugin,',
      '  type TicketSpec,',
      "} from 'eslint-plugin-test-governance';",
      '',
      "const framework: FrameworkName = 'playwright';",
      "const configName: ConfigName = 'playwright';",
      "const ruleName: RuleName = 'require-ticket';",
      "const ticket: TicketSpec = { preset: 'jira', projects: ['TRADE'] };",
      "const custom: CustomState = { when: '@needs-review', marker: 'REVIEW' };",
      'const override: StateOverride = { enabled: true };',
      'const options: GovernanceOptions = { framework, states: { fail: override }, customStates: { review: custom }, ticket };',
      'const plugin: TestGovernancePlugin = testGovernance;',
      'const configured: FlatConfig = configure(options);',
      'export const checkedRule = rules[ruleName];',
      'export default [configured, plugin.configs[configName]];',
      '',
    ].join('\n'),
  );
  const tsc = path.join(project, 'node_modules/typescript/bin/tsc');
  const tscArgs = ['--noEmit', '--strict', '--module', 'nodenext', '--skipLibCheck', 'eslint.config.check.ts'];
  // The oldest supported version is installed above; the newest replaces it for the second check.
  for (const typescript of [OLDEST_TYPESCRIPT, 'latest']) {
    if (typescript === 'latest')
      npm(['install', '--no-audit', '--no-fund', '--legacy-peer-deps', 'typescript@latest'], project);
    const { version } = JSON.parse(readFileSync(path.join(project, 'node_modules/typescript/package.json'), 'utf8'));
    try {
      execFileSync(process.execPath, [tsc, ...tscArgs], { cwd: project, encoding: 'utf8' });
      console.log(`TypeScript ${version}: a config importing the plugin type-checks.`);
    } catch (error) {
      console.error(`TypeScript ${version} rejects the type declarations:\n${error.stdout}`);
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
