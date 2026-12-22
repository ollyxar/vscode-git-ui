import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  branchesContaining,
  Commit,
  Filter,
  identifyRepository,
  isFlat,
  locateFile,
  log,
  mergeByTime,
  readAuthors,
  readDetails,
  readRefs,
  readSignatures,
  Refs,
} from './git';
import type { GitApi, GitRepository } from './gitExtension';
import { shortSha } from './revisions';

const PAGE = 500;
const FLUSH_INTERVAL = 200;
const REFRESH_DELAY = 500;
const DAY = 86400;

interface Repository {
  root: string;
  name: string;
  refs: Refs;
}

interface LogFilter extends Filter {
  hiddenRoots?: string[];
  branchRoot?: string;
  pathRoot?: string;
}

interface RootCommit extends Commit {
  root: string;
}

interface CommitId {
  root: string;
  sha: string;
}

async function* logOf(root: string, filter: Filter, signal: AbortSignal): AsyncGenerator<RootCommit> {
  for await (const commit of log(root, filter, signal)) yield { ...commit, root };
}

function hasBranch({ refs }: Repository, branch?: string) {
  return !branch?.startsWith('refs/') || refs.refs.some(({ name }) => name === branch);
}

function nameRoots(roots: string[]) {
  const names = roots.map((root) => path.basename(root));
  return roots.map((root, index) => {
    const isUnique = names.filter((name) => name === names[index]).length === 1;
    return isUnique ? names[index] : vscode.workspace.asRelativePath(vscode.Uri.file(root));
  });
}

export class LogView implements vscode.WebviewViewProvider {
  repositories: Repository[] = [];
  private readonly opened = new Map<string, GitRepository>();
  private readonly extraRoots = new Set<string>();
  private view?: vscode.WebviewView;
  private isReady = false;
  private filter: LogFilter = {};
  private target?: CommitId;
  private loaded = 0;
  private controller = new AbortController();
  private rows?: AsyncGenerator<RootCommit>;
  private refreshTimer?: NodeJS.Timeout;

  constructor(private readonly extensionUri: vscode.Uri, private readonly api: GitApi) {}

  register(): vscode.Disposable[] {
    const watch = (repository: GitRepository) => repository.state.onDidChange(() => this.scheduleRefresh());
    return [
      vscode.window.registerWebviewViewProvider('gitUi.log', this, { webviewOptions: { retainContextWhenHidden: true } }),
      vscode.commands.registerCommand('gitUi.refresh', () => {
        this.post({ type: 'verifyAgain' });
        return this.refresh(true);
      }),
      vscode.commands.registerCommand('gitUi.fetch', () =>
        vscode.window.withProgress({ location: { viewId: 'gitUi.log' } }, () => this.fetch())
      ),
      ...this.api.repositories.map(watch),
      this.api.onDidOpenRepository((repository) => {
        watch(repository);
        this.scheduleRefresh();
      }),
      this.api.onDidCloseRepository(() => this.scheduleRefresh()),
    ];
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    this.isReady = false;
    view.webview.options = { enableScripts: true, localResourceRoots: [this.extensionUri] };
    view.webview.onDidReceiveMessage((message) => this.onMessage(message));
    view.webview.html = this.html(view.webview);
    view.onDidDispose(() => {
      this.controller.abort();
      this.view = undefined;
      this.isReady = false;
    });
  }

  remoteAccess(root: string) {
    const repository = this.opened.get(root);
    if (!repository) throw new Error(`Open ${root} in VS Code to work with its remotes.`);
    return repository;
  }

  refsOf(root: string) {
    return this.repositories.find((repository) => repository.root === root)!.refs;
  }

  reveal(root: string, sha: string) {
    return this.show(root, {}, { root, sha });
  }

  showHistory(root: string, file: { path: string; sha?: string }) {
    return this.show(root, { path: file.path, pathRoot: root, branch: file.sha || 'HEAD' });
  }

  async refresh(force = false) {
    if (!this.isReady) return;
    const repositories = await this.readRepositories();
    const hasChanged = JSON.stringify(repositories) !== JSON.stringify(this.repositories);
    if (force || hasChanged) await this.load(Math.max(this.loaded, PAGE), true);
  }

  private async show(root: string, filter: LogFilter, target?: CommitId) {
    this.extraRoots.add(root);
    this.filter = filter;
    this.target = target;
    await vscode.commands.executeCommand('gitUi.log.focus');
    if (this.isReady) await this.load();
  }

  private async fetch() {
    const results = await Promise.allSettled([...this.opened.values()].map((repository) => repository.fetch({ all: true })));
    for (const result of results) {
      if (result.status === 'rejected') vscode.window.showErrorMessage(`Git UI: ${result.reason.message}`);
    }
    await this.refresh();
  }

  private scheduleRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refresh().catch(() => {}), REFRESH_DELAY);
  }

  private async readRepositories(): Promise<Repository[]> {
    const known = new Map<string, string>();
    const opened = new Map<string, GitRepository>();
    const identify = (directory: string) => identifyRepository(directory).catch(() => undefined);
    for (const repository of this.api.repositories) {
      const found = await identify(repository.rootUri.fsPath);
      if (!found || known.has(found.id)) continue;
      known.set(found.id, found.root);
      opened.set(found.root, repository);
    }
    for (const root of this.extraRoots) {
      if (opened.has(root)) this.extraRoots.delete(root);
      else if (await identify(root)) known.set(root, root);
    }
    this.opened.clear();
    for (const [root, repository] of opened) this.opened.set(root, repository);

    const roots = [...known.values()].sort();
    const names = nameRoots(roots);
    return Promise.all(roots.map(async (root, index) => ({ root, name: names[index], refs: await readRefs(root) })));
  }

  private matchingRepositories() {
    const { hiddenRoots = [], branch, branchRoot, pathRoot } = this.filter;
    return this.repositories.filter(
      (repository) =>
        repository.refs.head &&
        !hiddenRoots.includes(repository.root) &&
        (!branchRoot || branchRoot === repository.root) &&
        (!pathRoot || pathRoot === repository.root) &&
        hasBranch(repository, branch)
    );
  }

  private async load(count = PAGE, keepScroll = false) {
    this.controller.abort();
    const controller = (this.controller = new AbortController());
    try {
      const repositories = await this.readRepositories();
      if (controller.signal.aborted) return;
      this.repositories = repositories;
      this.loaded = 0;
      this.post({ type: 'state', repositories, filter: this.filter, isFlat: isFlat(this.filter) });
      this.rows = mergeByTime(this.matchingRepositories().map(({ root }) => logOf(root, this.filter, controller.signal)));
      await this.more(count, { reset: true, keepScroll });
    } catch (error) {
      if (!controller.signal.aborted) this.post({ type: 'error', message: (error as Error).message });
    }
  }

  private async more(count: number, first: { reset?: boolean; keepScroll?: boolean } = {}) {
    const { rows, target, controller } = this;
    if (!rows) return;
    let batch: RootCommit[] = [];
    let options = first;
    let isFound = !target;
    const flush = (isIdle: boolean, isDone = false) => {
      if (controller.signal.aborted) return;
      this.post({ type: 'commits', commits: batch, isIdle, isDone, ...options });
      this.loaded += batch.length;
      batch = [];
      options = {};
    };
    const timer = setInterval(() => batch.length && flush(false), FLUSH_INTERVAL);
    try {
      let isDone = false;
      for (let received = 0; !isDone && (received < count || !isFound); received++) {
        const next = await rows.next();
        isDone = Boolean(next.done);
        if (next.done) break;
        batch.push(next.value);
        isFound ||= next.value.sha === target?.sha && next.value.root === target?.root;
      }
      flush(true, isDone);
    } catch (error) {
      if (controller.signal.aborted) return;
      controller.abort();
      this.post({ type: 'error', message: (error as Error).message });
    } finally {
      clearInterval(timer);
    }
    if (!target || controller.signal.aborted) return;
    this.target = undefined;
    if (isFound) this.post({ type: 'reveal', ...target });
    else vscode.window.showInformationMessage(`${shortSha(target.sha)} is not reachable from any branch or tag.`);
  }

  private async onMessage(message: any) {
    try {
      if (message.type === 'ready') {
        this.isReady = true;
        await this.load();
      } else if (message.type === 'more') await this.more(PAGE);
      else if (message.type === 'select') await this.sendDetails(message);
      else if (message.type === 'signatures') await this.sendSignatures(message.commits);
      else if (message.type === 'action') await vscode.commands.executeCommand(`gitUi.${message.action}`, message.context);
      else if (message.type === 'filter') await this.applyFilter(message.filter);
      else if (message.type === 'pick') await this.pick(message.kind);
    } catch (error) {
      vscode.window.showErrorMessage(`Git UI: ${(error as Error).message}`);
    }
  }

  private applyFilter(change: LogFilter) {
    this.filter = { ...this.filter, ...change };
    return this.load();
  }

  private async sendDetails({ root, sha }: CommitId) {
    this.post({ type: 'details', details: { ...(await readDetails(root, sha)), root } });
    this.post({ type: 'containing', root, sha, branches: await branchesContaining(root, sha) });
  }

  private async sendSignatures(commits: CommitId[]) {
    const roots = new Set(commits.map(({ root }) => root));
    await Promise.all(
      [...roots].map(async (root) => {
        const shas = commits.filter((commit) => commit.root === root).map(({ sha }) => sha);
        this.post({ type: 'signatures', root, signatures: await readSignatures(root, shas) });
      })
    );
  }

  private async pick(kind: 'branch' | 'author' | 'date' | 'path' | 'pathInTree') {
    if (kind === 'branch') await this.pickBranch();
    else if (kind === 'author') await this.pickAuthor();
    else if (kind === 'date') await this.pickDate();
    else if (kind === 'path') await this.pickPath();
    else await this.pickPathInTree();
  }

  private async pickBranch() {
    const names = new Set(this.repositories.flatMap(({ refs }) => refs.refs.map(({ name }) => name)));
    const items = [...names].map((name) => ({ label: name.replace(/^refs\/(heads|remotes|tags)\//, ''), description: name.split('/')[1], branch: name }));
    const choice = await vscode.window.showQuickPick([{ label: 'HEAD', description: 'current', branch: 'HEAD' }, ...items], { title: 'Filter by Branch or Tag' });
    if (choice) await this.applyFilter({ branch: choice.branch, branchRoot: undefined });
  }

  private async pickAuthor() {
    const readAll = async () => {
      const counts = new Map<string, number>();
      const authors = await Promise.all(this.repositories.filter(({ refs }) => refs.head).map(({ root }) => readAuthors(root)));
      for (const { name, count } of authors.flat()) counts.set(name, (counts.get(name) ?? 0) + count);
      return [...counts].sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, description: `${count} commits` }));
    };
    const choice = await vscode.window.showQuickPick(readAll(), { title: 'Filter by User' });
    if (choice) await this.applyFilter({ author: choice.label });
  }

  private async pickDate() {
    const since = (days: number) => new Date(Date.now() - days * DAY * 1000).toISOString();
    const choice = await vscode.window.showQuickPick(
      [
        { label: 'Last 24 hours', days: 1 },
        { label: 'Last 7 days', days: 7 },
        { label: 'Last 30 days', days: 30 },
        { label: 'Last year', days: 365 },
        { label: 'Select range...', days: 0 },
      ],
      { title: 'Filter by Date' }
    );
    if (!choice) return;
    if (choice.days) return this.applyFilter({ since: since(choice.days), until: undefined });
    const range = await vscode.window.showInputBox({
      title: 'Date Range',
      prompt: 'From..To, either side can be left out',
      placeHolder: '2012-01-01..2012-12-31',
      validateInput: (value) => (/^(\d{4}-\d\d-\d\d)?\.\.(\d{4}-\d\d-\d\d)?$/.test(value) ? undefined : 'Use YYYY-MM-DD..YYYY-MM-DD'),
    });
    if (!range) return;
    const [from, to] = range.split('..');
    await this.applyFilter({ since: from && `${from} 00:00:00`, until: to && `${to} 23:59:59` });
  }

  private async pickPath() {
    const file = await vscode.window.showInputBox({
      title: 'Filter by Path',
      prompt: 'File or folder relative to the repository root. Deleted files and wildcards work too.',
      placeHolder: 'src/Controller or *.php',
      value: this.filter.path,
    });
    if (file) await this.applyFilter({ path: file, pathRoot: undefined });
  }

  private async pickPathInTree() {
    const [uri] =
      (await vscode.window.showOpenDialog({
        title: 'Filter by Path',
        openLabel: 'Select',
        canSelectFiles: true,
        canSelectFolders: true,
        defaultUri: vscode.Uri.file(this.repositories[0].root),
      })) ?? [];
    if (!uri) return;
    const { root, path: file } = await locateFile(path.dirname(uri.fsPath), path.basename(uri.fsPath));
    await this.applyFilter({ path: file, pathRoot: root });
  }

  private post(message: object) {
    this.view?.webview.postMessage(message);
  }

  private html(webview: vscode.Webview) {
    const uri = (...segments: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, ...segments));
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource}">
  <link rel="stylesheet" href="${uri('node_modules', '@vscode', 'codicons', 'dist', 'codicon.css')}">
  <link rel="stylesheet" href="${uri('media', 'log.css')}">
</head>
<body>
  <script type="module" src="${uri('media', 'log.js')}"></script>
</body>
</html>`;
  }
}
