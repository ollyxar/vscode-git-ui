import { setTimeout as delay } from 'node:timers/promises';
import * as vscode from 'vscode';
import { ageColor, rankByAge } from './colors';
import { blame, BlameLine, isUncommitted, readMessage } from './git';
import { locate, Location, openDiff, openRevision, revisionUri, shortSha } from './revisions';

const DATE_LENGTH = 10;
const AUTHOR_LENGTH = 16;
const DOUBLE_CLICK_DELAY = 200;
const EDIT_DELAY = 500;
const SCHEMES = ['file', 'git', 'git-ui'];

interface Annotation {
  location: Location;
  lines: BlameLine[];
}

interface LineTarget {
  uri: vscode.Uri | string;
  lineNumber: number;
}

type Target = vscode.Uri | LineTarget | undefined;

const setting = (name: string) => vscode.workspace.getConfiguration('gitUi.annotations').get<boolean>(name, true);

export const formatDate = (time: number) => new Date(time * 1000).toLocaleDateString('sv');

function targetUri(target: Target) {
  if (!target) return vscode.window.activeTextEditor?.document.uri;
  const uri = target instanceof vscode.Uri ? target : target.uri;
  return typeof uri === 'string' ? vscode.Uri.parse(uri) : uri;
}

function activeUris() {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (input instanceof vscode.TabInputTextDiff) return { modified: input.modified, original: input.original };
  if (input instanceof vscode.TabInputText) return { modified: input.uri };
  return {};
}

function moveCursorOffAnnotation(editor: vscode.TextEditor) {
  const { active, isEmpty } = editor.selection;
  if (!isEmpty || active.character) return;
  const end = editor.document.lineAt(active).range.end;
  editor.selection = new vscode.Selection(end, end);
}

export class Annotations implements vscode.HoverProvider {
  private readonly annotations = new Map<string, Annotation>();
  private readonly edits = new Map<string, NodeJS.Timeout>();
  private readonly decoration = vscode.window.createTextEditorDecorationType({});

  constructor(private readonly showInLog: (root: string, sha: string) => void) {}

  register(): vscode.Disposable[] {
    const command = (name: string, run: (target: Target) => unknown) =>
      vscode.commands.registerCommand(`gitUi.${name}`, async (target: Target) => {
        try {
          await run(target);
        } catch (error) {
          vscode.window.showErrorMessage(`Git UI: ${(error as Error).message}`);
        }
      });
    return [
      this.decoration,
      command('annotate', (target) => this.annotate(targetUri(target))),
      command('closeAnnotations', (target) => this.close(targetUri(target))),
      command('annotateDiff', () => Promise.all(Object.values(activeUris()).map((uri) => this.annotate(uri, true)))),
      command('closeDiffAnnotations', () => Object.values(activeUris()).forEach((uri) => this.close(uri))),
      command('showLineDiff', (target) => this.withLine(target, (location, line) => this.showDiff(location, line))),
      command('annotatePrevious', (target) => this.withLine(target, (location, line) => this.annotatePrevious(location, line))),
      command('showLineInLog', (target) => this.withLine(target, ({ root }, line) => this.showInLog(root, line.commit.sha))),
      vscode.languages.registerHoverProvider(SCHEMES.map((scheme) => ({ scheme })), this),
      vscode.window.onDidChangeVisibleTextEditors(() => this.renderAll()),
      vscode.window.tabGroups.onDidChangeTabs(() => this.updateContext()),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.updateContext()),
      vscode.window.onDidChangeTextEditorSelection((event) => this.onSelection(event)),
      vscode.workspace.onDidChangeTextDocument((event) => event.contentChanges.length && this.onEdit(event.document)),
      vscode.workspace.onDidCloseTextDocument((document) => this.close(document.uri)),
    ];
  }

  async annotate(uri: vscode.Uri | undefined, skipEmpty = false) {
    if (!uri) return;
    const document = await vscode.workspace.openTextDocument(uri);
    if (!document.getText()) {
      if (!skipEmpty) vscode.window.showInformationMessage('This revision of the file is empty, so there is nothing to annotate.');
      return;
    }
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Annotating' }, () => this.load(document));
    for (const editor of this.editorsOf(document)) moveCursorOffAnnotation(editor);
  }

  async annotateRevision(root: string, revision: { path: string; sha: string }, line = 0) {
    await openRevision(root, revision, false);
    const uri = revisionUri(root, revision);
    const editor = vscode.window.visibleTextEditors.find((editor) => editor.document.uri.toString() === uri.toString());
    if (editor) {
      const { range } = editor.document.lineAt(Math.min(line, editor.document.lineCount - 1));
      editor.selection = new vscode.Selection(range.end, range.end);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
    }
    await this.annotate(uri);
  }

  async provideHover(document: vscode.TextDocument, position: vscode.Position) {
    const annotation = this.annotations.get(document.uri.toString());
    const line = annotation?.lines[position.line];
    if (!annotation || !line || position.character || isUncommitted(line.commit)) return;

    const { commit } = line;
    const args = encodeURIComponent(JSON.stringify([{ uri: document.uri.toString(), lineNumber: position.line + 1 }]));
    const header = new vscode.MarkdownString();
    header.appendText(`${commit.author} <${commit.email}>, ${new Date(commit.time * 1000).toLocaleString('sv')}, ${shortSha(commit.sha)}`);
    const message = new vscode.MarkdownString();
    message.appendText(await readMessage(annotation.location.root, commit.sha));
    const links = new vscode.MarkdownString(
      [
        `[Show Diff](command:gitUi.showLineDiff?${args})`,
        ...(commit.previous ? [`[Annotate Previous Revision](command:gitUi.annotatePrevious?${args})`] : []),
        `[Show in Git Log](command:gitUi.showLineInLog?${args})`,
      ].join(' | ')
    );
    links.isTrusted = { enabledCommands: ['gitUi.showLineDiff', 'gitUi.annotatePrevious', 'gitUi.showLineInLog'] };
    return new vscode.Hover([header, message, links], new vscode.Range(position, position));
  }

  private async load(document: vscode.TextDocument) {
    const location = await locate(document.uri);
    const { version } = document;
    const revision = location.sha
      ? { sha: location.sha }
      : { contents: await vscode.workspace.encode(document.getText(), { encoding: document.encoding }) };
    const lines = await blame(location.root, location.path, revision, setting('ignoreWhitespace'));
    if (document.isClosed || document.version !== version) return;
    this.annotations.set(document.uri.toString(), { location, lines });
    this.renderAll();
  }

  private close(uri: vscode.Uri | undefined) {
    if (!uri || !this.annotations.delete(uri.toString())) return;
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === uri.toString()) editor.setDecorations(this.decoration, []);
    }
    this.updateContext();
  }

  private editorsOf(document: vscode.TextDocument) {
    return vscode.window.visibleTextEditors.filter((editor) => editor.document === document);
  }

  private renderAll() {
    for (const editor of vscode.window.visibleTextEditors) {
      const annotation = this.annotations.get(editor.document.uri.toString());
      if (annotation) editor.setDecorations(this.decoration, this.decorate(editor.document, annotation.lines));
    }
    this.updateContext();
  }

  private decorate(document: vscode.TextDocument, lines: BlameLine[]) {
    const ages = rankByAge(lines.map((line) => line.commit).filter((commit) => !isUncommitted(commit)));
    const base = {
      width: `${DATE_LENGTH + AUTHOR_LENGTH + 3}ch`,
      margin: '0 1ch 0 0',
      fontWeight: 'normal',
      fontStyle: 'normal',
      textDecoration: 'none; display: inline-block; box-sizing: border-box; padding: 0 1ch; white-space: pre; overflow: hidden; vertical-align: top; cursor: pointer',
    };
    return lines.slice(0, document.lineCount).map(({ commit }, index): vscode.DecorationOptions => {
      const range = new vscode.Range(index, 0, index, 0);
      const age = ages.get(commit.sha);
      if (age === undefined) return { range, renderOptions: { before: { ...base, contentText: ' ' } } };
      return {
        range,
        renderOptions: {
          before: { ...base, contentText: `${formatDate(commit.time)} ${commit.author.slice(0, AUTHOR_LENGTH)}` },
          light: { before: { color: '#1f2933', backgroundColor: ageColor(age, 'light') } },
          dark: { before: { color: '#e6ebf1', backgroundColor: ageColor(age, 'dark') } },
        },
      };
    });
  }

  private updateContext() {
    const { modified, original } = activeUris();
    const has = (uri?: vscode.Uri) => Boolean(uri && this.annotations.has(uri.toString()));
    vscode.commands.executeCommand('setContext', 'gitUi.annotated', has(modified));
    vscode.commands.executeCommand('setContext', 'gitUi.annotatedOriginal', has(original));
  }

  private onEdit(document: vscode.TextDocument) {
    const key = document.uri.toString();
    if (!this.annotations.has(key)) return;
    clearTimeout(this.edits.get(key));
    this.edits.set(
      key,
      setTimeout(() => {
        this.edits.delete(key);
        if (this.annotations.has(key)) this.load(document).catch(() => this.close(document.uri));
      }, EDIT_DELAY)
    );
  }

  private async onSelection({ kind, textEditor }: vscode.TextEditorSelectionChangeEvent) {
    const uri = textEditor.document.uri;
    const { active, isEmpty } = textEditor.selection;
    const isAnnotationClick =
      kind === vscode.TextEditorSelectionChangeKind.Mouse &&
      textEditor.selections.length === 1 &&
      isEmpty &&
      active.character === 0 &&
      this.annotations.has(uri.toString()) &&
      textEditor.document.lineAt(active).text !== '' &&
      setting('openDiffOnClick');
    if (!isAnnotationClick) return;

    await delay(DOUBLE_CLICK_DELAY);
    if (!textEditor.selection.isEmpty || !textEditor.selection.active.isEqual(active)) return;
    moveCursorOffAnnotation(textEditor);
    vscode.commands.executeCommand('gitUi.showLineDiff', { uri, lineNumber: active.line + 1 });
  }

  private async withLine(target: Target, run: (location: Location, line: BlameLine) => unknown) {
    const uri = targetUri(target);
    const annotation = uri && this.annotations.get(uri.toString());
    if (!annotation || !target || !('lineNumber' in target)) return;
    const line = annotation.lines[target.lineNumber - 1];
    if (!line || isUncommitted(line.commit)) {
      vscode.window.setStatusBarMessage('This line is not committed yet', 3000);
      return;
    }
    await run(annotation.location, line);
  }

  private showDiff({ root }: Location, { commit, line }: BlameLine) {
    const left = commit.previous ?? { path: commit.path, sha: '' };
    return openDiff(root, left, commit, { line: line - 1, preview: false });
  }

  private async annotatePrevious({ root }: Location, { commit, line }: BlameLine) {
    if (!commit.previous) {
      vscode.window.showInformationMessage(`The file was added in ${shortSha(commit.sha)}, so there is no previous revision.`);
      return;
    }
    await this.annotateRevision(root, commit.previous, line - 1);
  }
}
