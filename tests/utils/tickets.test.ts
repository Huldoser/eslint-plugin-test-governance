import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileTicketSpec, DEFAULT_PLACEHOLDERS, type TicketSpec } from '../../src/utils/tickets.ts';

interface Table {
  spec: TicketSpec | TicketSpec[];
  accepts: string[];
  rejects: string[];
}

it('matches the whole ticket with multiline pattern flags', () => {
  const matcher = compileTicketSpec([{ preset: 'pattern', pattern: 'PROJ-\\d+', flags: 'm' }], []);
  assert.equal(matcher.check('PROJ-1'), 'ok');
  for (const ticket of ['junk\nPROJ-1', 'PROJ-1\njunk', 'junk\nPROJ-1\njunk', 'PROJ-1\n']) {
    assert.equal(matcher.check(ticket), 'format', JSON.stringify(ticket));
  }
});

const tables: Record<string, Table> = {
  any: {
    spec: { preset: 'any' },
    accepts: [
      'TRADE-123',
      'AB_C-9',
      '#4821',
      'acme/trading-engine#4821',
      'group/sub/project#7',
      'https://example.com/x',
      'https://tracker.example.com/issues/4821?priority=P-0',
      'http://jira/browse/TRADE-1',
      // A URL scheme is case-insensitive.
      'HTTPS://example.com/x',
      'Http://jira/browse/TRADE-1',
    ],
    rejects: [
      'trade-123',
      'T-1',
      'TRADE-',
      '4821',
      'flaky',
      'ftp://example.com/x',
      'https://',
      'https://a:badport/1',
      'https://example.com',
      'https://example.com/',
      'https://example.com/#top',
      'https://example.com/#/',
      'https://example.com/#!/',
      'https:///example.com/x',
      'https://example.com\\x',
      'https://user:pass@example.com/x',
      './.#1',
      '-/-#1',
      'acme#4821',
      '#4821x',
      'git+https://github.com/acme/trading-engine/issues/1',
    ],
  },
  jira: {
    spec: { preset: 'jira' },
    accepts: [
      'TRADE-123',
      'https://acme.atlassian.net/browse/TRADE-123',
      'https://acme.atlassian.net/browse/TRADE-123/',
      'https://acme.atlassian.net/jira/software/projects/TRADE/issues/TRADE-123',
      'https://acme.atlassian.net/jira/software/projects/TRADE/boards/1?selectedIssue=TRADE-123',
      // Jira Server and Data Center under a path.
      'https://issues.example.com/jira/browse/TRADE-123',
      'https://tools.example.com/tracking/jira/browse/TRADE-123/',
      'HTTPS://acme.atlassian.net/browse/TRADE-123',
    ],
    rejects: [
      '#4821',
      'trade-123',
      'https://acme.atlassian.net/browse/trade-1',
      'https://acme.atlassian.net/boards/1',
      'https://acme.atlassian.net/x?selectedIssue=nope',
      'https://acme.atlassian.net/browse/TRADE-123x',
      'https://acme.atlassian.net/browse/TRADE-123/comments',
      'https://acme.atlassian.net/xbrowse/TRADE-123',
    ],
  },
  // A host of *.example.com matches its subdomains, for every preset that takes `host`.
  'jira with a host written with a trailing dot': {
    spec: { preset: 'jira', host: 'jira.acme.io.' },
    accepts: ['https://jira.acme.io/browse/TRADE-1'],
    rejects: ['https://other.io/browse/TRADE-1'],
  },
  'jira on any Atlassian site': {
    spec: { preset: 'jira', host: '*.atlassian.net' },
    accepts: ['https://acme.atlassian.net/browse/TRADE-1', 'https://ACME.atlassian.net/browse/TRADE-1'],
    rejects: ['https://atlassian.net/browse/TRADE-1', 'https://acme.atlassian.net.evil.io/browse/TRADE-1'],
  },
  'github on any subdomain': {
    spec: { preset: 'github', host: '*.acme.io' },
    accepts: ['https://git.acme.io/acme/trading-engine/issues/1'],
    rejects: ['https://acme.io/acme/trading-engine/issues/1'],
  },
  'jira with projects and host': {
    spec: { preset: 'jira', projects: ['TRADE', 'RISK'], host: 'jira.acme.io' },
    accepts: ['TRADE-1', 'RISK-22', 'https://JIRA.acme.io/browse/RISK-2'],
    rejects: ['OPS-1', 'https://other.io/browse/TRADE-1', 'https://jira.acme.io/browse/OPS-1'],
  },
  github: {
    spec: { preset: 'github' },
    accepts: [
      '#4821',
      'acme/trading-engine#4821',
      'acme/trading-engine.js#1',
      'alice_acme/repo#42',
      'https://github.com/acme/trading-engine/issues/4821',
      'https://github.com/acme/trading-engine/pull/7/',
      'Https://github.com/acme/trading-engine/issues/4821',
    ],
    rejects: [
      'TRADE-1',
      'acme#1',
      'https://github.com/acme/trading-engine',
      'https://gitlab.com/acme/trading-engine/issues/1',
      'https://github.com/acme/trading-engine/issues/x',
      'https://github.com/acme/trading-engine/issues/4821x',
      'https://github.com/acme/trading-engine/blob/main/issues/1',
      'acme/trading-engine#4821x',
      'a/..#1',
      'https:///github.com/acme/repo/issues/1',
      'https://github.com\\acme\\repo\\issues\\1',
      'https://evil.com@github.com/acme/repo/issues/1',
    ],
  },
  'github enterprise': {
    spec: { preset: 'github', host: 'git.acme.io' },
    accepts: ['https://git.acme.io/acme/trading-engine/issues/1'],
    rejects: ['https://github.com/acme/trading-engine/issues/1'],
  },
  // Gitea, Forgejo and Codeberg put pull requests at /pulls/N.
  codeberg: {
    spec: { preset: 'github', host: 'codeberg.org' },
    accepts: ['https://codeberg.org/acme/trading-engine/issues/1', 'https://codeberg.org/acme/trading-engine/pulls/2'],
    rejects: ['https://codeberg.org/acme/trading-engine/pulls', 'https://codeberg.org/acme/trading-engine/pulls/2x'],
  },
  gitlab: {
    spec: { preset: 'gitlab' },
    accepts: [
      '#4821',
      'group/project#1',
      'group/sub/project#1',
      'https://gitlab.com/group/sub/project/-/issues/9',
      'https://gitlab.com/g/p/-/work_items/9',
      'https://gitlab.com/group/project/-/merge_requests/4821',
    ],
    rejects: [
      'project#1',
      'https://gitlab.com/-/issues/9',
      'https://gitlab.com/project/-/merge_requests/7',
      'https://gitlab.com/group//project/-/work_items/3',
      'https://gitlab.com/g/p/issues/9',
      'https://example.com/g/p/-/issues/9',
      'https://gitlab.com/g/p/-/issues/9x',
      'group/project#1x',
    ],
  },
  linear: {
    spec: { preset: 'linear', teams: ['ENG'] },
    accepts: [
      'ENG-123',
      'https://linear.app/acme/issue/ENG-123',
      'https://linear.app/acme/issue/ENG-123/fix-stop-loss',
      'https://linear.app/acme/issue/ENG-123/fix-stop-loss/',
    ],
    rejects: [
      'OPS-1',
      'https://linear.app/acme/issue/OPS-1',
      'https://linear.app/acme/project/x',
      'https://example.com/acme/issue/ENG-1',
      'https://linear.app/x/acme/issue/ENG-1',
      'https://linear.app/acme/issue/ENG-123x',
      'https://linear.app/acme/issue/ENG-123//',
      'https://linear.app/acme/issue/ENG-123/fix-stop-loss//',
    ],
  },
  'azure-devops': {
    spec: { preset: 'azure-devops' },
    accepts: [
      'AB#4821',
      // Azure Repos links #4821 in commit messages and pull request descriptions.
      '#4821',
      'https://dev.azure.com/acme/trading-engine/_workitems/edit/4821',
      'https://acme.visualstudio.com/trading-engine/_workitems/edit/4821/',
      // Work items belong to the organization, so links may leave out the project.
      'https://dev.azure.com/acme/_workitems/edit/4821',
      'https://dev.azure.com./acme/trading-engine/_workitems/edit/4821',
    ],
    rejects: [
      '#4821x',
      'ab#1',
      'https://example.com/acme/trading-engine/_workitems/edit/4821',
      'https://dev.azure.com/acme/trading-engine/_boards',
      'https://dev.azure.com/acme/trading-engine/_workitems/edit/4821x',
      'XAB#4821',
      'AB#4821x',
    ],
  },
  'azure-devops on a server': {
    spec: { preset: 'azure-devops', host: 'tfs.acme.io' },
    accepts: [
      'https://tfs.acme.io/acme/trading-engine/_workitems/edit/1',
      // Server collections and projects can sit under a path.
      'https://tfs.acme.io/tfs/acme/Project/_workitems/edit/1',
    ],
    rejects: ['https://dev.azure.com/acme/trading-engine/_workitems/edit/1'],
  },
  trello: {
    spec: { preset: 'trello' },
    accepts: [
      'https://trello.com/c/nqPiDKmw',
      'https://trello.com/c/nqPiDKmw/',
      'https://trello.com/c/nqPiDKmw/9-fix-stop-loss-rounding',
      'https://trello.com/c/nqPiDKmw/9-fix-stop-loss-rounding/',
      'https://trello.com./c/nqPiDKmw',
    ],
    rejects: [
      '#9',
      'nqPiDKmw',
      'https://trello.com/b/nqPiDKmw/trading',
      'https://trello.com/c/nqPiDKm',
      'https://trello.com/c/nqPiDKmw1',
      'https://trello.com/c/nqPiDKmw/9-slug/extra',
      'https://trello.com/c/nqPiDKmw/9-slug//',
      'https://example.com/c/nqPiDKmw',
    ],
  },
  notion: {
    spec: { preset: 'notion' },
    accepts: [
      'TASK-123',
      'https://www.notion.so/TASK-123',
      'https://www.notion.so/Fix-stop-loss-rounding-1429989fe8ac4effbc8f57f56486db54',
      'https://www.notion.so/Fix-1429989FE8AC4EFFBC8F57F56486DB54',
      'https://notion.so/acme/1429989fe8ac4effbc8f57f56486db54',
      'https://www.notion.so/acme/Fix-1429989f-e8ac-4eff-bc8f-57f56486db54',
      'https://acme.notion.site/Fix-stop-loss-1429989fe8ac4effbc8f57f56486db54',
      'https://www.notion.so/acme/9a1f0c2b3d4e4f5a8b6c7d8e9f0a1b2c?v=0b1c2d3e4f5a4b6c8d7e9f0a1b2c3d4e&p=1429989fe8ac4effbc8f57f56486db54&pm=s',
      'https://www.notion.so/Fix-1429989fe8ac4effbc8f57f56486db54#0b1c2d3e4f5a4b6c8d7e9f0a1b2c3d4e',
      'https://www.notion.so/Fix-1429989fe8ac4effbc8f57f56486db54?pvs=4',
      // Notion's own links, since June 2026.
      'https://app.notion.com/p/1429989fe8ac4effbc8f57f56486db54',
      'https://app.notion.com/p/Fix-stop-loss-1429989fe8ac4effbc8f57f56486db54',
    ],
    rejects: [
      'task-123',
      'https://www.notion.so/acme/9a1f0c2b3d4e4f5a8b6c7d8e9f0a1b2c?v=0b1c2d3e4f5a4b6c8d7e9f0a1b2c3d4e',
      'https://www.notion.so/acme/x?p=nope',
      'https://www.notion.so/?p=1429989fe8ac4effbc8f57f56486db54',
      'https://acme.notion.site/',
      'https://acme.notion.site/my-custom-slug',
      'https://www.notion.so/Fix-1429989fe8ac4effbc8f57f56486db5',
      'https://www.notion.so/Fix-1429989fe8ac4effbc8f57f56486db54x',
      'https://www.notion.so/1429989fe8ac4effbc8f57f56486db54/comments',
      'https://example.com/Fix-1429989fe8ac4effbc8f57f56486db54',
      'https://notion.site/Fix-1429989fe8ac4effbc8f57f56486db54',
    ],
  },
  'notion with prefixes and a custom domain': {
    spec: { preset: 'notion', prefixes: ['TASK'], host: 'docs.acme.io' },
    accepts: ['TASK-1', 'https://docs.acme.io/TASK-1', 'https://docs.acme.io/Fix-1429989fe8ac4effbc8f57f56486db54'],
    rejects: ['BUG-1', 'https://docs.acme.io/BUG-1', 'https://www.notion.so/Fix-1429989fe8ac4effbc8f57f56486db54'],
  },
  asana: {
    spec: { preset: 'asana' },
    accepts: [
      'https://app.asana.com/0/1202805690238892/1203106234191599',
      'https://app.asana.com/0/1202805690238892/1203106234191599/f',
      'https://app.asana.com/0/0/1203106234191599',
      'https://app.asana.com/1/1201234567890123/project/1202805690238892/task/1203106234191599',
      'https://app.asana.com/1/1201234567890123/task/1203106234191599?focus=true',
      'https://app.asana.com/1/1201234567890123/home/task/1203106234191599',
      'https://app.asana.com/1/1201234567890123/task/1203106234191599/comment/1203106234191600',
    ],
    rejects: [
      'https://app.asana.com/0/1202805690238892/list',
      'https://app.asana.com/0/1202805690238892/board',
      'https://app.asana.com/1/1201234567890123/project/1202805690238892',
      'https://app.asana.com/1/1201234567890123/project/1202805690238892/list/1202805690238893',
      'https://app.asana.com/1/1201234567890123/home',
      'https://app.asana.com/1/1201234567890123/inbox/1201234567890124/item/1203106234191599/story/1',
      'https://example.com/0/1202805690238892/1203106234191599',
      '#1203106234191599',
    ],
  },
  clickup: {
    spec: { preset: 'clickup' },
    accepts: [
      'CU-86abc123',
      '#86abc123',
      'DEV-123',
      'https://app.clickup.com/t/86abc123',
      'https://app.clickup.com/t/9015210959/DEV-123',
      'https://app.clickup.com/t/9015210959/86abc123/',
      'https://app.clickup.com/9015210959/v/li/901500000001?p=86abc123',
      // The `CU-` prefix and a workspace segment say it's a task, so the ID may be digits only.
      'CU-4821',
      'https://app.clickup.com/t/9015210959/4821',
    ],
    rejects: [
      // Without them, digits alone are an issue number or a workspace link, not a task.
      '#4821',
      'https://app.clickup.com/t/9015210959',
      'https://app.clickup.com/t/9015210959/',
      'CU-86ABC123',
      'cu-86abc123',
      // ClickUp task IDs always have a digit, so placeholder words aren't IDs.
      'CU-todo',
      '#xxx',
      'https://app.clickup.com/t/todo',
      'https://app.clickup.com/9015210959/v/li/901500000001?p=tbd',
      'dev-123',
      '#86abc12_',
      'https://app.clickup.com/9015210959/v/li/901500000001',
      'https://app.clickup.com/9015210959/home',
      'https://app.clickup.com/9015210959/v/li/901500000001?p=86ABC',
      'https://app.clickup.com/t/9015210959/dev-123',
      'https://sharing.clickup.com/9015210959/t/h/86abc123/0123456789ABCDEF',
      'https://example.com/t/86abc123',
    ],
  },
  'clickup with prefixes': {
    spec: { preset: 'clickup', prefixes: ['DEV'] },
    accepts: ['DEV-1', 'CU-86abc123', 'https://app.clickup.com/t/9015210959/DEV-1'],
    rejects: ['OPS-1', 'https://app.clickup.com/t/9015210959/OPS-1'],
  },
  redmine: {
    spec: { preset: 'redmine' },
    // Redmine's own forms: a note of an issue, and the issue with its tracker and subject.
    accepts: ['#4821', '#4821-6', '#4821#note-6', '##4821'],
    rejects: [
      'issue#4821',
      '4821',
      '###4821',
      '#4821-',
      '#4821#note-',
      '#4821#comment-6',
      'https://redmine.acme.io/issues/4821',
      'https://github.com/acme/x/issues/4821',
    ],
  },
  'redmine with host': {
    spec: { preset: 'redmine', host: 'redmine.acme.io' },
    accepts: [
      '#4821',
      'https://redmine.acme.io/issues/4821',
      'https://redmine.acme.io/issues/4821/',
      'https://redmine.acme.io/issues/4821#note-4',
      'https://redmine.acme.io/issues/4821.json',
      'https://redmine.acme.io/redmine/issues/4821.pdf',
    ],
    rejects: [
      'https://redmine.acme.io/issues/new',
      'https://redmine.acme.io/issues/gantt',
      'https://redmine.acme.io/projects/trading/issues',
      'https://redmine.acme.io/issues/4821/edit',
      'https://redmine.acme.io/issues/4821.html',
      'https://other.io/issues/4821',
    ],
  },
  monday: {
    spec: { preset: 'monday' },
    accepts: [
      'TIX-001',
      'https://acme.monday.com/boards/1234567890/pulses/1234567891',
      'https://acme.monday.com/boards/1234567890/views/987654321/pulses/1234567891',
      'https://acme.monday.com/boards/1234567890/pulses/1234567891/item_views/1',
    ],
    rejects: [
      '1234567891',
      'tix-001',
      'https://acme.monday.com/boards/1234567890',
      'https://acme.monday.com/boards/1234567890/views/2',
      'https://acme.monday.com/boards/1234567890/pulses/x',
      'https://monday.com.example.io/boards/1234567890/pulses/1234567891',
      'https://example.com/boards/1234567890/pulses/1234567891',
    ],
  },
  'monday with prefixes': {
    spec: { preset: 'monday', prefixes: ['TIX'] },
    accepts: ['TIX-12'],
    rejects: ['OPS-12'],
  },
  youtrack: {
    spec: { preset: 'youtrack' },
    accepts: [
      'KT-11468',
      '4DM-12',
      'PRJ_ROAD-7',
      'https://youtrack.jetbrains.com/issue/KT-11468',
      'https://youtrack.jetbrains.com/issue/KT-11468/Fix-stop-loss-rounding',
      'https://youtrack.jetbrains.com/issue/KT-11468/Fix-stop-loss-rounding/',
      'https://acme.youtrack.cloud/issue/TRADE-1/',
      'https://acme.myjetbrains.com/youtrack/issue/TRADE-1',
      'https://youtrack.jetbrains.com/projects/KT/issues/KT-15984',
      'https://youtrack.jetbrains.com/projects/IJPL/issues/IJPL-204613/Losing-comments-on-Gitlab-merge-requests',
      'https://youtrack.jetbrains.com/projects/IJPL/issues/IJPL-204613/Losing-comments-on-Gitlab-merge-requests/',
      'https://youtrack.jetbrains.com/issue/KT-14652/slug#focus=Comments-27-1234.0-0',
    ],
    rejects: [
      '123-4',
      'kt-1',
      'https://youtrack.jetbrains.com/issues/KT',
      'https://youtrack.jetbrains.com/projects/KT/issues',
      'https://youtrack.jetbrains.com/projects/KT/issues/KT-1/slug/extra',
      'https://youtrack.jetbrains.com/issue/KT-1/slug/extra',
      'https://youtrack.jetbrains.com/issue/KT-1/slug/extra/',
      'https://youtrack.jetbrains.com/issue/kt-1',
      'https://youtrack.example.com/issue/KT-1',
      'https://jetbrains.com/issue/KT-1',
    ],
  },
  'youtrack on any subdomain': {
    spec: { preset: 'youtrack', host: '*.acme.io' },
    accepts: ['https://yt.acme.io/issue/KT-1'],
    rejects: ['https://acme.youtrack.cloud/issue/KT-1'],
  },
  'youtrack on a server with projects': {
    spec: { preset: 'youtrack', host: 'yt.acme.io', projects: ['TRADE', '4DM'] },
    accepts: ['TRADE-1', '4DM-2', 'https://yt.acme.io/youtrack/issue/TRADE-1'],
    rejects: ['KT-1', 'https://yt.acme.io/issue/KT-1', 'https://acme.youtrack.cloud/issue/TRADE-1'],
  },
  basecamp: {
    spec: { preset: 'basecamp' },
    accepts: [
      'https://3.basecamp.com/4821/buckets/4822/todos/4823',
      'https://3.basecamp.com/4821/buckets/4822/card_tables/cards/4823',
      'https://3.basecamp.com/4821/buckets/4822/card_tables/cards/4823#__recording_4824',
      'https://4.basecamp.com/4821/buckets/4822/todos/4823',
      'https://4.basecamp.com/4821/buckets/4822/card_tables/cards/4823',
    ],
    rejects: [
      'https://3.basecamp.com/4821/buckets/4822/messages/4823',
      'https://3.basecamp.com/4821/buckets/4822/todolists/4823',
      'https://3.basecamp.com/4821/buckets/4822/documents/4823',
      'https://3.basecamp.com/4821/buckets/4822/card_tables/4823',
      'https://3.basecampapi.com/4821/buckets/4822/todos/4823.json',
      '#4823',
    ],
  },
  shortcut: {
    spec: { preset: 'shortcut' },
    accepts: [
      'sc-27971',
      'SC-27971',
      '[sc-27971]',
      'https://app.shortcut.com/acme/story/27971',
      'https://app.shortcut.com/acme/story/27971/fix-stop-loss-rounding',
      'https://app.shortcut.com/acme/story/27971/fix-stop-loss-rounding/',
      'https://app.clubhouse.io/acme/story/27971',
    ],
    rejects: [
      'sc-new-story',
      '[sc-new-story]',
      '[sc-27971',
      'sc27971',
      'ch27971',
      'https://app.shortcut.com/acme/epic/27971',
      'https://app.shortcut.com/acme/iteration/27971',
      'https://app.shortcut.com/acme/story/new',
      'https://app.shortcut.com/acme/story/27971/slug/extra',
      'https://example.com/acme/story/27971',
    ],
  },
  openproject: {
    spec: { preset: 'openproject' },
    accepts: ['#24971', 'AGILE-1', 'OPS-42'],
    rejects: ['24971', 'agile-1', 'https://community.openproject.org/projects/AGILE/work_packages/AGILE-1'],
  },
  'openproject with host': {
    spec: { preset: 'openproject', host: 'community.openproject.org' },
    accepts: [
      'https://community.openproject.org/projects/AGILE/work_packages/AGILE-1',
      'https://community.openproject.org/projects/AGILE/work_packages/AGILE-1/activity',
      'https://community.openproject.org/projects/openproject/work_packages/24971',
      'https://community.openproject.org/projects/openproject/work_packages/details/24971/overview',
      'https://community.openproject.org/projects/AGILE/work_packages/24971/',
      'https://community.openproject.org/work_packages/24971',
      'https://community.openproject.org/wp/80962',
      'https://community.openproject.org/work_packages/AGILE-1',
      'https://community.openproject.org/wp/AGILE-1',
      'https://community.openproject.org/openproject/work_packages/24971',
      'https://community.openproject.org/tools/openproject/wp/80962',
      'https://community.openproject.org/openproject/work_packages/24971/activity',
    ],
    rejects: [
      'https://community.openproject.org/projects/AGILE',
      'https://community.openproject.org/projects/AGILE/work_packages',
      'https://community.openproject.org/projects/AGILE/work_packages/bad/wp/123',
      'https://community.openproject.org/work_packages/AGILE-1x',
      'https://community.openproject.org/wp/agile-1',
      'https://community.openproject.org/news',
      'https://tracker.example.org/projects/AGILE/work_packages/AGILE-1',
    ],
  },
  bugzilla: {
    spec: { preset: 'bugzilla' },
    accepts: ['4821', '4821736'],
    rejects: ['#4821', '4821x', 'T4821', 'https://bugzilla.mozilla.org/show_bug.cgi?id=4821'],
  },
  'bugzilla with host': {
    spec: { preset: 'bugzilla', host: 'bugzilla.acme.io' },
    accepts: [
      'https://bugzilla.acme.io/show_bug.cgi?id=4821',
      'https://bugzilla.acme.io/show_bug.cgi?id=4821/',
      'https://bugzilla.acme.io/show_bug.cgi?id=4821#c0',
      'https://bugzilla.acme.io/bugzilla/show_bug.cgi?id=4821',
    ],
    rejects: [
      'https://bugzilla.acme.io/buglist.cgi?id=4821',
      'https://bugzilla.acme.io/show_bug.cgi',
      'https://bugzilla.acme.io/show_bug.cgi?id=abc',
      'https://bugzilla.acme.io/4821',
      'https://bugs.example.io/show_bug.cgi?id=4821',
    ],
  },
  phabricator: {
    spec: { preset: 'phabricator' },
    accepts: ['T4821'],
    rejects: ['t4821', 'D4821', '4821', 'T4821x', 'https://phabricator.wikimedia.org/T4821'],
  },
  'phabricator with host': {
    spec: { preset: 'phabricator', host: 'phabricator.acme.io' },
    accepts: [
      'https://phabricator.acme.io/T4821',
      'https://phabricator.acme.io/T4821/',
      'https://phabricator.acme.io/T4821#c123',
    ],
    rejects: [
      'https://phabricator.acme.io/D4821',
      'https://phabricator.acme.io/maniphest',
      'https://phabricator.example.org/T4821',
    ],
  },
  rally: {
    spec: { preset: 'rally' },
    accepts: ['US4821', 'DE4821', 'TA4821', 'TC4821', 'US42', 'TC10'],
    rejects: [
      // MITRE ATT&CK technique IDs are zero-padded and Rally's are not; security suites put them in comments.
      'TA0006',
      'TA0001',
      'US0042',
      'TC0001',
      // A prefix alone is a word, as in "US date format", not a ticket.
      'US',
      'DE',
      'TA',
      'TC',
      'us4821',
      'US-4821',
      'TS4821',
      'TR4821',
      '4821',
      'US4821x',
      'https://rally1.rallydev.com/#/22527801475d/detail/userstory/47470635305',
    ],
  },
  servicenow: {
    spec: { preset: 'servicenow', prefixes: ['STRY', 'DFCT', 'KB'] },
    accepts: ['STRY0010001', 'DFCT0010002', 'KB0010001', 'STRY14', 'STRY0001234'],
    rejects: [
      'INC0010001',
      'stry0010001',
      'STRY-0010001',
      '0010001',
      'STRY0010001x',
      'https://acme.service-now.com/nav_to.do?uri=task.do%3Fsys_id%3Dabc',
    ],
  },
  'servicenow with one prefix': {
    spec: { preset: 'servicenow', prefixes: ['STRY'] },
    accepts: ['STRY0010001'],
    rejects: ['DFCT0010001'],
  },
  plane: {
    spec: { preset: 'plane' },
    accepts: [
      'WEB-142',
      'RAY-341',
      'https://app.plane.so/acme/web-platform/issues/WEB-142',
      'https://app.plane.so/acme/web-platform/issues/48217363-6a5b-4b1e-9f8a-0123456789ab',
      'https://app.plane.so/acme/web-platform/issues/48217363-6A5B-4B1E-9F8A-0123456789AB',
    ],
    rejects: ['web-142', '142', 'W-1', 'WEB-12x', 'https://app.plane.so/acme/web-platform/issues'],
  },
  'plane with projects': {
    spec: { preset: 'plane', projects: ['WEB'] },
    accepts: ['WEB-142', 'https://app.plane.so/acme/web-platform/issues/WEB-142'],
    rejects: ['RAY-341', 'https://app.plane.so/acme/web-platform/issues/RAY-341'],
  },
  'plane with host': {
    spec: { preset: 'plane', host: 'plane.acme.io' },
    accepts: [
      'https://plane.acme.io/acme/web-platform/issues/WEB-142',
      'https://plane.acme.io/acme/web-platform/issues/WEB-142/',
      'https://plane.acme.io/base/acme/web-platform/issues/WEB-142',
      'https://plane.acme.io/acme/web-platform/issues/48217363-6a5b-4b1e-9f8a-0123456789ab',
    ],
    rejects: [
      'https://app.plane.so/acme/web-platform/issues/WEB-142',
      'https://plane.acme.io/acme/web-platform/epics/WEB-142',
      'https://plane.acme.io/acme/web-platform/issues/WEB-142x',
    ],
  },
  url: {
    spec: { preset: 'url', hosts: ['www.wrike.com', '*.acme.io'] },
    accepts: [
      'https://www.wrike.com/open.htm?id=4821',
      'https://WWW.Wrike.com/open.htm?id=4821',
      'https://tracker.acme.io/tasks/4821',
      'https://a.b.acme.io/x',
      'https://tracker.acme.io/?task=4821',
      'https://tracker.acme.io/#/tasks/4821',
    ],
    rejects: [
      'https://wrike.com/open.htm?id=4821',
      'https://acme.io/tasks/4821',
      'https://evilacme.io/x',
      // The site's home page is no ticket.
      'https://www.wrike.com',
      'https://www.wrike.com/#footer',
      'https://tracker.acme.io/',
      'https://example.com/x',
      'TRADE-1',
      '#4821',
    ],
  },
  numeric: {
    spec: { preset: 'numeric', minLength: 4, maxLength: 6 },
    accepts: ['4821', '482173'],
    rejects: ['482', '4821735', '48a1', '#4821'],
  },
  pattern: {
    spec: { preset: 'pattern', pattern: 'BUG\\d+', flags: 'i' },
    accepts: ['BUG1', 'bug42'],
    rejects: ['BUG', 'xBUG1', 'BUG1x'],
  },
  'combined presets': {
    spec: [{ preset: 'jira', projects: ['TRADE'] }, { preset: 'github' }],
    accepts: ['TRADE-1', '#4821'],
    rejects: ['OPS-1', 'AB#1'],
  },
};

describe('pattern preset flags', () => {
  for (const flags of ['g', 'y', 'gi']) {
    it(`accepts the same ticket every time with the ${flags} flag`, () => {
      const matcher = compileTicketSpec([{ preset: 'pattern', pattern: '[A-Z]+-\\d+', flags }], []);
      assert.deepEqual(
        ['ABC-1', 'ABC-1', 'ABC-2', 'ABC-3'].map((ticket) => matcher.check(ticket)),
        ['ok', 'ok', 'ok', 'ok'],
      );
    });
  }
});

for (const [name, { spec, accepts, rejects }] of Object.entries(tables)) {
  describe(`${name} preset`, () => {
    const matcher = compileTicketSpec(Array.isArray(spec) ? spec : [spec], []);
    for (const ticket of accepts) {
      it(`accepts ${ticket}`, () => {
        assert.equal(matcher.check(ticket), 'ok');
      });
    }
    for (const ticket of rejects) {
      it(`rejects ${ticket}`, () => {
        assert.equal(matcher.check(ticket), 'format');
      });
    }
  });
}

describe('placeholders', () => {
  const matcher = compileTicketSpec([{ preset: 'any' }], DEFAULT_PLACEHOLDERS);
  for (const ticket of ['TODO', 'todo', 'TBD', 'XXX-1', 'xxx-999', '0', '#0']) {
    it(`rejects ${ticket}`, () => {
      assert.equal(matcher.check(ticket), 'placeholder');
    });
  }
  // Small issue numbers are real issues in young repositories.
  for (const ticket of ['TRADE-123', '#4821', 'XXXX-1', '#123', '#1234', '#12345']) {
    it(`accepts ${ticket}`, () => {
      assert.equal(matcher.check(ticket), 'ok');
    });
  }

  it('ignores a leading # when matching a placeholder from the list', () => {
    const custom = compileTicketSpec([{ preset: 'any' }], ['123']);
    assert.equal(custom.check('#123'), 'placeholder');
    assert.equal(custom.check('#1234'), 'ok');
  });

  it('ignores a leading # on a placeholder in the list', () => {
    const custom = compileTicketSpec([{ preset: 'any' }], ['#TBD']);
    assert.equal(custom.check('TBD'), 'placeholder');
    assert.equal(custom.check('#TBD'), 'placeholder');
    assert.equal(compileTicketSpec([{ preset: 'any' }], DEFAULT_PLACEHOLDERS).check('#TBD'), 'placeholder');
  });

  it('matches a wildcard placeholder without backtracking', () => {
    const matcher = compileTicketSpec([{ preset: 'any' }], ['*a*a*a*a*b']);
    assert.equal(matcher.check(`${'a'.repeat(50)}b`), 'placeholder');
    const started = performance.now();
    assert.equal(matcher.check('a'.repeat(200)), 'format');
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 1000, `unmatched wildcard placeholder took ${elapsed.toFixed(0)} ms, so it backtracks`);
  });

  it('matches a wildcard placeholder whatever the shape', () => {
    const check = (glob: string, ticket: string) => compileTicketSpec([{ preset: 'any' }], [glob]).check(ticket);
    // A star at the end, in the middle and at the start.
    assert.equal(check('TRADE-*', 'TRADE-1'), 'placeholder');
    assert.equal(check('TRADE-*-1', 'TRADE-X-1'), 'placeholder');
    assert.equal(check('*1', 'TRADE-1'), 'placeholder');
    // No match: the same length, a star that finds nothing, and a placeholder longer than the ticket.
    assert.equal(check('TRADE-1', 'TRADE-2'), 'ok');
    assert.equal(check('TRADE-*', 'OTHER-1'), 'ok');
    assert.equal(check('TRADE-123', 'TRADE-1'), 'ok');
    // A trailing star that consumes nothing, as in the default `XXX-*` against `XXX-`.
    assert.equal(check('TRADE-*', 'TRADE-'), 'placeholder');
  });

  for (const ticket of [
    'TRADE-0',
    'TRADE-000',
    '#00',
    'acme/trading-engine#0',
    'AB#0',
    'https://github.com/acme/trading-engine/issues/0',
    'https://x.io/browse/TRADE-0/',
    '000',
    'TASK-000',
    'sc-0',
    '[sc-0]',
  ]) {
    it(`rejects ${ticket}, since no tracker issues number 0`, () => {
      assert.equal(
        compileTicketSpec(
          [{ preset: 'any' }, { preset: 'azure-devops' }, { preset: 'numeric' }, { preset: 'shortcut' }],
          [],
        ).check(ticket),
        'placeholder',
      );
    });
  }
  // The 0.11.0 presets find their IDs the same way.
  for (const ticket of ['#0', 'AGILE-0', '0', 'T0', 'US0', 'STRY0000000', 'WEB-0']) {
    it(`rejects ${ticket}, since no tracker issues number 0`, () => {
      assert.equal(
        compileTicketSpec(
          [
            { preset: 'openproject' },
            { preset: 'bugzilla' },
            { preset: 'phabricator' },
            { preset: 'rally' },
            { preset: 'servicenow', prefixes: ['STRY'] },
            { preset: 'plane' },
          ],
          [],
        ).check(ticket),
        'placeholder',
      );
    });
  }
  for (const ticket of ['TRADE-10', '#100', 'https://github.com/acme/trading-engine/issues/10', '1000', '004821']) {
    it(`still accepts ${ticket}`, () => {
      assert.equal(compileTicketSpec([{ preset: 'any' }, { preset: 'numeric' }], []).check(ticket), 'ok');
    });
  }

  // The zero check reads the ID each preset finds, so a title slug ending in -0 is no placeholder.
  for (const { spec, ticket } of [
    { spec: { preset: 'trello' }, ticket: 'https://trello.com/c/nqPiDKmw/12-retry-count-0' },
    { spec: { preset: 'youtrack' }, ticket: 'https://youtrack.jetbrains.com/issue/KT-123/Timeout-is-0' },
    { spec: { preset: 'shortcut' }, ticket: 'https://app.shortcut.com/acme/story/123/retries-set-to-0' },
    { spec: { preset: 'linear' }, ticket: 'https://linear.app/acme/issue/ENG-1/upgrade-to-node-0' },
    { spec: { preset: 'any' }, ticket: 'https://linear.app/acme/issue/ENG-1/upgrade-to-node-0' },
    { spec: { preset: 'monday' }, ticket: 'https://acme.monday.com/boards/1234567890/pulses/1234567891/posts/0' },
  ] satisfies { spec: TicketSpec; ticket: string }[]) {
    it(`accepts ${ticket} with the ${spec.preset} preset`, () => {
      assert.equal(compileTicketSpec([spec], DEFAULT_PLACEHOLDERS).check(ticket), 'ok');
    });
  }
  // Links to an unknown tracker keep their ID in the path, a `#/route` or a key in the query.
  for (const { specs, ticket, result } of [
    { specs: [{ preset: 'any' }], ticket: 'https://tracker.example.com/#/issues/0', result: 'placeholder' },
    {
      specs: [{ preset: 'any' }],
      ticket: 'https://acme.atlassian.net/jira/software/projects/TRADE/boards/1?selectedIssue=TRADE-0',
      result: 'placeholder',
    },
    { specs: [{ preset: 'any' }], ticket: 'https://tracker.example.com/search?page=0', result: 'ok' },
    { specs: [{ preset: 'any' }], ticket: '[TRADE-0]', result: 'placeholder' },
    // An `id` query of zeros is a zero ID, as in Wrike's links; other zero queries, and a 0 inside the path, are not.
    {
      specs: [{ preset: 'url', hosts: ['www.wrike.com'] }],
      ticket: 'https://www.wrike.com/open.htm?id=0',
      result: 'placeholder',
    },
    {
      specs: [{ preset: 'url', hosts: ['www.wrike.com'] }],
      ticket: 'https://www.wrike.com/open.htm?id=4821',
      result: 'ok',
    },
    { specs: [{ preset: 'any' }], ticket: 'https://tracker.example.com/a?id=0', result: 'placeholder' },
    { specs: [{ preset: 'any' }], ticket: 'https://tracker.example.com/a?ID=000/', result: 'placeholder' },
    { specs: [{ preset: 'any' }], ticket: 'https://tracker.example.com/issues/4821?page=0&tab=0', result: 'ok' },
    { specs: [{ preset: 'any' }], ticket: 'https://tracker.example.com/item/0/edit', result: 'ok' },
    { specs: [{ preset: 'jira' }], ticket: 'HTTPS://tracker.example.com/a?id=0', result: 'placeholder' },
    {
      specs: [{ preset: 'url', hosts: ['tracker.acme.io'] }],
      ticket: 'https://tracker.acme.io/#/tasks/0',
      result: 'placeholder',
    },
    // A tracker's own preset decides; `any` next to it only reads what that preset doesn't.
    {
      specs: [{ preset: 'jira' }, { preset: 'any' }],
      ticket: 'https://acme.atlassian.net/jira/software/projects/TRADE/boards/1?selectedIssue=TRADE-0',
      result: 'placeholder',
    },
    {
      specs: [{ preset: 'linear' }, { preset: 'any' }],
      ticket: 'https://linear.app/acme/issue/ENG-0/fix-rounding',
      result: 'placeholder',
    },
    { specs: [{ preset: 'jira' }, { preset: 'any' }], ticket: 'https://wiki.example.com/pages/4821', result: 'ok' },
    { specs: [{ preset: 'pattern', pattern: '\\S+' }], ticket: '-', result: 'ok' },
    { specs: [{ preset: 'pattern', pattern: '\\S+' }], ticket: '--', result: 'ok' },
    { specs: [{ preset: 'pattern', pattern: '\\S+' }], ticket: '0-', result: 'ok' },
    { specs: [{ preset: 'any' }], ticket: 'https://linear.app/acme/issue/ENG-0/fix-rounding', result: 'placeholder' },
    // As in 0.9.0, a zero anywhere among a link's IDs makes it a placeholder.
    { specs: [{ preset: 'any' }], ticket: 'https://linear.app/acme/issue/ENG-5/comments/0', result: 'placeholder' },
    { specs: [{ preset: 'any' }], ticket: 'https://tracker.example.com/TRADE-5/issues/0', result: 'placeholder' },
    { specs: [{ preset: 'any' }], ticket: 'https://tracker.example.com/#!/issues/0', result: 'placeholder' },
    {
      specs: [{ preset: 'any' }],
      ticket: 'https://acme.atlassian.net/jira/software/projects/TRADE/boards/1?selectedIssue=TRADE-0/',
      result: 'placeholder',
    },
    {
      specs: [{ preset: 'jira' }],
      ticket: 'https://acme.atlassian.net/jira/software/projects/TRADE/boards/1?selectedIssue=TRADE-0/',
      result: 'placeholder',
    },
    {
      specs: [{ preset: 'jira' }],
      ticket: 'https://acme.atlassian.net/jira/software/projects/TRADE/boards/1?selectedIssue=TRADE-1/',
      result: 'ok',
    },
    { specs: [{ preset: 'pattern', pattern: '\\[sc-\\d+\\]' }], ticket: '[sc-0]', result: 'placeholder' },
  ] satisfies { specs: TicketSpec[]; ticket: string; result: string }[]) {
    it(`reads ${ticket} with ${specs.map((spec) => spec.preset).join(' and ')} as ${result}`, () => {
      assert.equal(compileTicketSpec(specs, DEFAULT_PLACEHOLDERS).check(ticket), result);
    });
  }

  // A link the preset doesn't read is a wrong format, not a placeholder, even when its title ends in -0.
  for (const { spec, ticket } of [
    { spec: { preset: 'jira' }, ticket: 'https://trello.com/c/nqPiDKmw/12-retry-count-0' },
    { spec: { preset: 'jira' }, ticket: 'https://docs.example.com/upgrade-to-node-0' },
    { spec: { preset: 'github' }, ticket: 'https://linear.app/acme/issue/ENG-1/upgrade-to-node-0' },
    { spec: { preset: 'youtrack', projects: ['KT'] }, ticket: 'https://youtrack.jetbrains.com/issue/IDEA-1/v-0' },
  ] satisfies { spec: TicketSpec; ticket: string }[]) {
    it(`reports ${ticket} as a wrong format for the ${spec.preset} preset`, () => {
      assert.equal(compileTicketSpec([spec], DEFAULT_PLACEHOLDERS).check(ticket), 'format');
    });
  }
  for (const { spec, ticket } of [
    { spec: { preset: 'jira' }, ticket: 'https://github.com/acme/trading-engine/issues/0' },
    { spec: { preset: 'youtrack', projects: ['KT'] }, ticket: 'https://youtrack.jetbrains.com/issue/IDEA-0' },
  ] satisfies { spec: TicketSpec; ticket: string }[]) {
    it(`still reports ${ticket}, whose ID is 0, as a placeholder for the ${spec.preset} preset`, () => {
      assert.equal(compileTicketSpec([spec], DEFAULT_PLACEHOLDERS).check(ticket), 'placeholder');
    });
  }
  for (const { spec, ticket } of [
    { spec: { preset: 'youtrack' }, ticket: 'https://acme.youtrack.cloud/issue/KT-0/fix-rounding' },
    { spec: { preset: 'shortcut' }, ticket: 'https://app.shortcut.com/acme/story/0/fix-rounding' },
    { spec: { preset: 'monday' }, ticket: 'https://acme.monday.com/boards/1234567890/pulses/0/updates' },
    { spec: { preset: 'asana' }, ticket: 'https://app.asana.com/0/1202805690238892/0/f' },
    { spec: { preset: 'asana' }, ticket: 'https://app.asana.com/1/1201234567890123/task/0/comment/5' },
    { spec: { preset: 'redmine', host: 'redmine.acme.io' }, ticket: 'https://redmine.acme.io/issues/0.json' },
    { spec: { preset: 'notion' }, ticket: 'https://www.notion.so/acme/db?v=1&p=00000000000000000000000000000000' },
    { spec: { preset: 'notion' }, ticket: 'https://www.notion.so/Fix-00000000000000000000000000000000' },
    { spec: { preset: 'clickup' }, ticket: 'https://app.clickup.com/9015210959/v/li/901500000001?p=0' },
    { spec: { preset: 'linear' }, ticket: 'https://linear.app/acme/issue/ENG-0/fix-rounding' },
    { spec: { preset: 'github' }, ticket: 'https://github.com/acme/trading-engine/pull/0/' },
    { spec: { preset: 'basecamp' }, ticket: 'https://3.basecamp.com/4821/buckets/4822/todos/0' },
    { spec: { preset: 'basecamp' }, ticket: 'https://4.basecamp.com/4821/buckets/4822/todos/0' },
    { spec: { preset: 'any' }, ticket: 'https://tracker.example.com/#/issues/0?tab=1' },
    { spec: { preset: 'any' }, ticket: 'https://tracker.example.com/#/browse/TRADE-0?tab=1' },
    { spec: { preset: 'url', hosts: ['tracker.example.com'] }, ticket: 'https://tracker.example.com/#/open?id=0' },
    { spec: { preset: 'any' }, ticket: 'https://www.notion.so/00000000-0000-0000-0000-000000000000' },
    { spec: { preset: 'any' }, ticket: 'https://www.notion.so/Fix-login-00000000000000000000000000000000' },
    {
      spec: { preset: 'openproject', host: 'tracker.example.com' },
      ticket: 'https://tracker.example.com/projects/AGILE/work_packages/AGILE-0/activity',
    },
    {
      spec: { preset: 'openproject', host: 'tracker.example.com' },
      ticket: 'https://tracker.example.com/openproject/work_packages/AGILE-000/activity',
    },
    { spec: { preset: 'pattern', pattern: 'BUG-\\d+' }, ticket: 'BUG-0' },
  ] satisfies { spec: TicketSpec; ticket: string }[]) {
    it(`rejects ${ticket} with the ${spec.preset} preset, since its ID is 0`, () => {
      assert.equal(compileTicketSpec([spec], DEFAULT_PLACEHOLDERS).check(ticket), 'placeholder');
    });
  }

  it('uses a custom list with regex characters taken literally', () => {
    const custom = compileTicketSpec([{ preset: 'any' }], ['N/A', 'TRADE-0*', '(none)']);
    assert.equal(custom.check('N/A'), 'placeholder');
    assert.equal(custom.check('TRADE-007'), 'placeholder');
    assert.equal(custom.check('(none)'), 'placeholder');
    assert.equal(custom.check('TODO'), 'format');
    assert.equal(custom.check('TRADE-70'), 'ok');
  });

  it('ignores a # only at the start of the ticket', () => {
    assert.equal(
      compileTicketSpec([{ preset: 'jira', host: '*.atlassian.net' }], []).check(
        'https://-foo.atlassian.net/browse/TRADE-1',
      ),
      'format',
    );
    assert.equal(
      compileTicketSpec([{ preset: 'jira', host: '*.atlassian.net' }], []).check(
        'https://foo!bar.atlassian.net/browse/TRADE-1',
      ),
      'format',
    );
    assert.equal(compileTicketSpec([{ preset: 'azure-devops' }], ['AB4821']).check('AB#4821'), 'ok');
  });
});

describe('messages', () => {
  const expectedOf = (spec: TicketSpec) => compileTicketSpec([spec], []);
  it('describes each preset', () => {
    assert.equal(expectedOf({ preset: 'jira' }).expected, 'a Jira key like PROJ-123, or a Jira URL');
    assert.equal(
      expectedOf({ preset: 'jira', projects: ['TRADE', 'RISK'] }).expected,
      'a Jira key like TRADE-123 in project TRADE or RISK, or a Jira URL',
    );
    assert.equal(
      expectedOf({ preset: 'gitlab' }).expected,
      'a GitLab issue like #4821 or group/project#4821, or an issue URL on gitlab.com',
    );
    assert.equal(expectedOf({ preset: 'linear' }).example, 'ENG-123');
    assert.equal(expectedOf({ preset: 'azure-devops' }).example, 'AB#4821');
    assert.equal(expectedOf({ preset: 'numeric' }).expected, 'a number with 1 to 20 digits');
    assert.equal(expectedOf({ preset: 'numeric', minLength: 5, maxLength: 5 }).expected, 'a 5-digit number');
    assert.equal(expectedOf({ preset: 'pattern', pattern: 'X\\d+' }).expected, 'a ticket matching /X\\d+/');
    assert.equal(
      expectedOf({ preset: 'pattern', pattern: 'X\\d+', flags: 'i' }).expected,
      'a ticket matching /X\\d+/i',
    );
    assert.equal(
      compileTicketSpec([{ preset: 'jira' }, { preset: 'github' }], []).expected,
      'a Jira key like PROJ-123, or a Jira URL; or a GitHub issue like #4821 or owner/repo#4821, or an issue URL on github.com',
    );
  });

  it('describes Linear and Azure DevOps tickets', () => {
    assert.equal(expectedOf({ preset: 'linear' }).expected, 'a Linear issue like ENG-123, or a Linear URL');
    assert.equal(
      expectedOf({ preset: 'linear', teams: ['TRADE', 'RISK'] }).expected,
      'a Linear issue like TRADE-123 in team TRADE or RISK, or a Linear URL',
    );
    assert.equal(
      expectedOf({ preset: 'azure-devops' }).expected,
      'an Azure Boards work item like AB#4821 or #4821, or a work item URL',
    );
  });

  it('describes the presets for other trackers', () => {
    assert.deepEqual(
      (
        [
          { preset: 'trello' },
          { preset: 'notion' },
          { preset: 'notion', prefixes: ['DOC', 'BUG'] },
          { preset: 'asana' },
          { preset: 'clickup' },
          { preset: 'clickup', prefixes: ['DEV'] },
          { preset: 'redmine' },
          { preset: 'redmine', host: 'redmine.acme.io' },
          { preset: 'monday', prefixes: ['TIX'] },
          { preset: 'youtrack', projects: ['KT'] },
          { preset: 'basecamp' },
          { preset: 'shortcut' },
          { preset: 'url', hosts: ['www.wrike.com', '*.acme.io'] },
          { preset: 'notion', host: 'docs.acme.io' },
          { preset: 'jira', host: 'jira.acme.io' },
          { preset: 'azure-devops', host: 'tfs.acme.io' },
          { preset: 'youtrack', host: 'yt.acme.io' },
          { preset: 'openproject' },
          { preset: 'openproject', host: 'community.openproject.org' },
          { preset: 'bugzilla' },
          { preset: 'bugzilla', host: 'bugzilla.acme.io' },
          { preset: 'phabricator' },
          { preset: 'phabricator', host: 'phabricator.acme.io' },
          { preset: 'rally' },
          { preset: 'servicenow', prefixes: ['STRY', 'DFCT'] },
          { preset: 'plane' },
          { preset: 'plane', projects: ['WEB'] },
          { preset: 'plane', host: 'plane.acme.io' },
        ] satisfies TicketSpec[]
      ).map((spec) => expectedOf(spec).expected),
      [
        'a Trello card link like https://trello.com/c/nqPiDKmw',
        'a Notion ID like TASK-123, or a Notion page link',
        'a Notion ID like DOC-123 with prefix DOC or BUG, or a Notion page link',
        'an Asana task link like https://app.asana.com/0/0/1204821736251904',
        'a ClickUp task like CU-86abc123 or DEV-123, or a ClickUp task link',
        'a ClickUp task like CU-86abc123 or DEV-123 with prefix DEV, or a ClickUp task link',
        'a Redmine issue like #4821 (set host to accept issue links)',
        'a Redmine issue like #4821, or an issue URL on redmine.acme.io',
        'a monday.com item link like https://acme.monday.com/boards/1234567890/pulses/1234567891, or a custom key like TIX-001 with prefix TIX',
        'a YouTrack issue like KT-123 in project KT, or a YouTrack issue link',
        'a Basecamp to-do or card link like https://3.basecamp.com/4821/buckets/4822/todos/4823',
        'a Shortcut story like sc-123, or a story link',
        'a link to www.wrike.com or *.acme.io',
        'a Notion ID like TASK-123, or a Notion page link on docs.acme.io',
        'a Jira key like PROJ-123, or a Jira URL on jira.acme.io',
        'an Azure Boards work item like AB#4821 or #4821, or a work item URL on tfs.acme.io',
        'a YouTrack issue like PROJ-123, or a YouTrack issue link on yt.acme.io',
        'an OpenProject work package like #4821 or AGILE-1 (set host to accept work package links)',
        'an OpenProject work package like #4821 or AGILE-1, or a work package URL on community.openproject.org',
        'a Bugzilla bug number like 4821 (set host to accept bug links)',
        'a Bugzilla bug number like 4821, or a bug URL on bugzilla.acme.io',
        'a Phabricator task like T4821 (set host to accept task links)',
        'a Phabricator task like T4821, or a task URL on phabricator.acme.io',
        'a Rally formatted ID like US4821, DE4821, TA4821 or TC4821, without a leading zero',
        'a ServiceNow record number like STRY0010001 with prefix STRY or DFCT',
        'a Plane work item like WEB-142, or a Plane work item link',
        'a Plane work item like WEB-142 in project WEB, or a Plane work item link',
        'a Plane work item like WEB-142, or a Plane work item link on plane.acme.io',
      ],
    );
  });

  it('gives an example each new preset accepts', () => {
    const specs: TicketSpec[] = [
      { preset: 'trello' },
      { preset: 'notion' },
      { preset: 'asana' },
      { preset: 'clickup' },
      { preset: 'clickup', prefixes: ['DEV'] },
      { preset: 'redmine' },
      { preset: 'monday' },
      { preset: 'youtrack' },
      { preset: 'basecamp' },
      { preset: 'shortcut' },
      { preset: 'openproject' },
      { preset: 'bugzilla' },
      { preset: 'phabricator' },
      { preset: 'rally' },
      { preset: 'servicenow', prefixes: ['STRY'] },
      { preset: 'plane' },
      { preset: 'url', hosts: ['*.acme.io'] },
      { preset: 'azure-devops' },
    ];
    for (const spec of specs) {
      const matcher = compileTicketSpec([spec], DEFAULT_PLACEHOLDERS);
      assert.equal(matcher.check(matcher.example), 'ok', `${spec.preset}: ${matcher.example}`);
    }
    assert.equal(expectedOf({ preset: 'clickup', prefixes: ['DEV'] }).example, 'DEV-123');
    assert.equal(expectedOf({ preset: 'url', hosts: ['*.acme.io'] }).example, 'https://tasks.acme.io/4821');
  });

  it('gives a sample ticket for each preset', () => {
    const specs: TicketSpec[] = [
      { preset: 'jira' },
      { preset: 'github' },
      { preset: 'gitlab' },
      { preset: 'pattern', pattern: 'TRADE-\\d+' },
    ];
    assert.deepEqual(
      specs.map((spec) => expectedOf(spec).example),
      ['PROJ-123', '#4821', '#4821', 'TICKET'],
    );
  });

  it('gives a numeric example that fits the length limits and is not a placeholder', () => {
    const example = (minLength: number, maxLength: number) =>
      compileTicketSpec([{ preset: 'numeric', minLength, maxLength }], DEFAULT_PLACEHOLDERS).example;
    for (const [min, max] of [
      [1, 20],
      [5, 5],
      [2, 3],
      [8, 10],
      [25, 25],
      [32, 64],
    ]) {
      const sample = example(min, max);
      assert.ok(sample.length >= min);
      assert.ok(sample.length <= max);
      assert.equal(
        compileTicketSpec([{ preset: 'numeric', minLength: min, maxLength: max }], DEFAULT_PLACEHOLDERS).check(sample),
        'ok',
      );
    }
  });

  it('uses a length hint for numeric examples too long to display', () => {
    const spec = { preset: 'numeric', minLength: 1000000, maxLength: 1000000 } as const;
    assert.equal(expectedOf(spec).example, '<1000000-digit ticket>');
  });

  it('rejects an invalid custom pattern', () => {
    assert.throws(() => compileTicketSpec([{ preset: 'pattern', pattern: '(' }], []), /invalid ticket pattern "\("/);
  });

  it('rejects a custom pattern whose stray parenthesis would close the anchoring group', () => {
    assert.throws(
      () => compileTicketSpec([{ preset: 'pattern', pattern: 'TRADE-\\d+)|(.*' }], []),
      /invalid ticket pattern "TRADE-\\d\+\)\|\(\.\*": .*Unmatched '\)'/,
    );
  });

  it('rejects a servicenow preset without usable prefixes', () => {
    assert.throws(
      () => compileTicketSpec([{ preset: 'servicenow' } as unknown as TicketSpec], []),
      /needs a `prefixes` array/,
    );
    assert.throws(() => compileTicketSpec([{ preset: 'servicenow', prefixes: [] }], []), /needs a `prefixes` array/);
    assert.throws(
      () => compileTicketSpec([{ preset: 'servicenow', prefixes: ['stry'] } as unknown as TicketSpec], []),
      /needs a `prefixes` array/,
    );
  });
});

describe('backtracking', () => {
  const presets: TicketSpec[] = [
    { preset: 'any' },
    { preset: 'jira' },
    { preset: 'github' },
    { preset: 'gitlab' },
    { preset: 'linear' },
    { preset: 'azure-devops' },
    { preset: 'trello' },
    { preset: 'notion' },
    { preset: 'asana' },
    { preset: 'clickup' },
    { preset: 'redmine', host: 'x.io' },
    { preset: 'monday' },
    { preset: 'youtrack', host: 'x.io' },
    { preset: 'basecamp' },
    { preset: 'shortcut' },
    { preset: 'openproject', host: 'x.io' },
    { preset: 'bugzilla', host: 'x.io' },
    { preset: 'phabricator', host: 'x.io' },
    { preset: 'rally' },
    { preset: 'servicenow', prefixes: ['STRY'] },
    { preset: 'plane', host: 'x.io' },
    { preset: 'url', hosts: ['*.x.io'] },
    { preset: 'numeric' },
  ];
  const n = 50_000;
  const inputs = [
    'A'.repeat(n) + '!',
    'A'.repeat(n) + '-',
    '1'.repeat(n) + 'x',
    'a/'.repeat(n) + '#x',
    'a.'.repeat(n) + '/#',
    '#' + '1'.repeat(n) + 'x',
    'https://gitlab.com/' + '/-'.repeat(n) + '/issues/x',
    'https://dev.azure.com/' + '/_workitems/edit'.repeat(n / 20) + '/x',
    'https://linear.app/a/issue/' + 'A'.repeat(n) + '-',
    'https://x.io/browse/' + 'A'.repeat(n),
    'https://x.io' + '/browse/A'.repeat(n / 10) + '-',
    'https://www.notion.so/' + 'a-'.repeat(n) + 'x',
    'https://www.notion.so/' + '0'.repeat(n) + 'x',
    'https://app.asana.com/1/1' + '/project/1'.repeat(n / 10) + '/x',
    'https://x.io' + '/issues/1'.repeat(n / 10) + 'x',
    'https://x.io' + '/issue/A-1'.repeat(n / 10) + '/x/',
    'https://app.clickup.com/t/' + '1'.repeat(n) + '/x/',
    '[sc-' + '1'.repeat(n),
    'https://x.io/projects/a/work_packages/' + 'A'.repeat(n) + '-',
    'https://x.io/wp/' + '1'.repeat(n) + 'x',
    'T' + '1'.repeat(n) + 'x',
    'US' + '1'.repeat(n) + 'x',
    'STRY' + '1'.repeat(n) + 'x',
    'https://x.io/show_bug.cgi?id=' + '1'.repeat(n) + 'x',
    'https://app.plane.so/a/b/issues/' + 'A'.repeat(n) + '-',
    'https://app.plane.so/a/b/issues/' + '0'.repeat(n) + 'x',
  ];

  for (const preset of presets) {
    it(`${preset.preset} stays linear on long input`, () => {
      const matcher = compileTicketSpec([preset], DEFAULT_PLACEHOLDERS);
      const start = performance.now();
      for (const input of inputs) matcher.check(input);
      assert.ok(performance.now() - start < 500);
    });
  }
});

describe('ticket edge cases', () => {
  it('rejects leading-dot Azure hosts, empty subdomain labels, and double-slash url roots', () => {
    const azure = compileTicketSpec([{ preset: 'azure-devops' }], DEFAULT_PLACEHOLDERS);
    assert.equal(azure.check('https://.visualstudio.com/_workitems/edit/4821'), 'format');
    const jira = compileTicketSpec([{ preset: 'jira', host: '*.atlassian.net' }], DEFAULT_PLACEHOLDERS);
    assert.equal(jira.check('https://a..atlassian.net/browse/PROJ-1'), 'format');
    const monday = compileTicketSpec([{ preset: 'monday' }], DEFAULT_PLACEHOLDERS);
    assert.equal(monday.check('https://a..monday.com/boards/123/pulses/456'), 'format');
    const url = compileTicketSpec([{ preset: 'url', hosts: ['tracker.acme.io'] }], DEFAULT_PLACEHOLDERS);
    assert.equal(url.check('https://tracker.acme.io//'), 'format');
  });

  it('matches ServiceNow prefixes independently of prefix order', () => {
    const matcher = compileTicketSpec([{ preset: 'servicenow', prefixes: ['STRY1', 'STRY'] }], DEFAULT_PLACEHOLDERS);
    assert.equal(matcher.check('STRY10'), 'ok');
    assert.equal(matcher.check('STRY0'), 'placeholder');
    assert.equal(matcher.check('NOPE'), 'format');
  });

  it('detects digit-leading zero-ID YouTrack URLs as placeholders even when filtered by projects', () => {
    const matcher = compileTicketSpec([{ preset: 'youtrack', projects: ['KT'] }], DEFAULT_PLACEHOLDERS);
    assert.equal(matcher.check('https://youtrack.jetbrains.com/issue/4DM-0'), 'placeholder');
  });
});
