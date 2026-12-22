import * as path from 'node:path';
import * as vscode from 'vscode';
import { Change, locateFile, readSubmodule, run } from './git';

const SCHEME = 'git-ui';

export interface Revision {
  path: string;
  sha: string;
}

export interface Location {
  root: string;
  path: string;
  sha?: string;
}

export const shortSha = (sha: string) => sha.slice(0, 8);

export function revisionUri(root: string, revision: Revision) {
  return vscode.Uri.from({ scheme: SCHEME, path: `/${revision.path}`, query: JSON.stringify({ root, sha: revision.sha }) });
}

export function localUri(root: string, file: string) {
  return vscode.Uri.file(path.join(root, file));
}

export async function locate(uri: vscode.Uri): Promise<Location> {
  if (uri.scheme === SCHEME) {
    return { ...JSON.parse(uri.query), path: uri.path.slice(1) };
  }
  const { path: file, ref } = uri.scheme === 'git' ? JSON.parse(uri.query) : { path: uri.fsPath, ref: '' };
  const location = await locateFile(path.dirname(file), path.basename(file));
  const isWorkingCopy = !ref || ref.startsWith('~');
  return isWorkingCopy ? location : { ...location, sha: ref };
}

export function openDiff(root: string, left: Revision, right: Revision | undefined, options: { line?: number; preview: boolean }) {
  const file = right?.path ?? left.path;
  const label = (revision?: Revision) => (revision ? shortSha(revision.sha) || 'none' : 'Local');
  const position = new vscode.Position(options.line ?? 0, 0);
  return vscode.commands.executeCommand(
    'vscode.diff',
    revisionUri(root, left),
    right ? revisionUri(root, right) : localUri(root, file),
    `${path.basename(file)} (${label(left)} ↔ ${label(right)})`,
    { preview: options.preview, selection: options.line === undefined ? undefined : new vscode.Range(position, position) }
  );
}

export function openChanges(root: string, title: string, changes: Change[], left: string, right?: string) {
  const resources = changes.map(({ status, path, oldPath }) => [
    localUri(root, path),
    status === 'A' ? undefined : revisionUri(root, { path: oldPath, sha: left }),
    status === 'D' ? undefined : right ? revisionUri(root, { path, sha: right }) : localUri(root, path),
  ]);
  return vscode.commands.executeCommand('vscode.changes', title, resources);
}

export function openRevision(root: string, revision: Revision, preview = true) {
  return vscode.commands.executeCommand(
    'vscode.open',
    revisionUri(root, revision),
    { preview },
    `${path.basename(revision.path)} (${shortSha(revision.sha)})`
  );
}

class RevisionFileSystem implements vscode.FileSystemProvider {
  readonly onDidChangeFile = new vscode.EventEmitter<vscode.FileChangeEvent[]>().event;

  async stat(uri: vscode.Uri) {
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: (await this.readFile(uri)).length };
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const { root, path, sha } = await locate(uri);
    if (!sha) return new Uint8Array();
    try {
      return await run(root, ['cat-file', 'blob', `${sha}:${path}`]);
    } catch {
      const commit = await readSubmodule(root, sha, path).catch(() => undefined);
      if (commit) return Buffer.from(`Subproject commit ${commit}\n`);
      throw vscode.FileSystemError.FileNotFound(uri);
    }
  }

  watch = () => new vscode.Disposable(() => {});
  readDirectory = () => [];
  createDirectory = () => this.deny();
  writeFile = () => this.deny();
  delete = () => this.deny();
  rename = () => this.deny();

  private deny(): never {
    throw vscode.FileSystemError.NoPermissions();
  }
}

export function registerRevisions() {
  return vscode.workspace.registerFileSystemProvider(SCHEME, new RevisionFileSystem(), { isReadonly: true, isCaseSensitive: true });
}
