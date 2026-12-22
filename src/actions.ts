import { isUtf8 } from 'node:buffer';
import * as vscode from 'vscode';
import { compare, createPatch, readDetails, readRemotes, resolveCommit, run } from './git';
import { localUri, openChanges, openDiff, openRevision, shortSha } from './revisions';
import type { LogView } from './logView';
import type { Annotations } from './annotations';

interface CommitContext {
  root: string;
  sha: string;
  isMerge: boolean;
}

interface BranchContext {
  root: string;
  ref: string;
  refType: 'heads' | 'remotes' | 'tags';
}

interface FileContext {
  root: string;
  sha: string;
  parent: string;
  status: string;
  path: string;
  oldPath: string;
}

const RESET_MODES = [
  { label: 'Soft', mode: '--soft', detail: 'Files stay as they are, differences are staged for commit.' },
  { label: 'Mixed', mode: '--mixed', detail: 'Files stay as they are, differences are not staged.' },
  { label: 'Hard', mode: '--hard', detail: 'Files are reverted to the selected commit. Uncommitted changes are lost.' },
  { label: 'Keep', mode: '--keep', detail: 'Files are reverted to the selected commit, but uncommitted changes are kept.' },
];

const shortName = (ref: string) => ref.replace(/^refs\/(heads|remotes|tags)\//, '');

const confirm = async (message: string, action: string, detail?: string) =>
  (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action;

const askName = (prompt: string, value = '') =>
  vscode.window.showInputBox({ prompt, value, validateInput: (name) => (/^-|[\s~^:?*[\\]|\.\./.test(name) ? 'Not a valid name' : undefined) });

const shownRevision = ({ status, oldPath, path, parent, sha }: FileContext) =>
  status === 'D' ? { path: oldPath, sha: parent } : { path, sha };

function showFileDiff({ root, status, oldPath, path, parent, sha }: FileContext) {
  const left = { path: oldPath, sha: status === 'A' ? '' : parent };
  const right = { path, sha: status === 'D' ? '' : sha };
  return openDiff(root, left, right, { preview: true });
}

export function registerActions(log: LogView, annotations: Annotations) {
  const execute = async (root: string, title: string, ...args: string[]) => {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title }, () => run(root, args));
    await log.refresh();
  };

  const remote = (ref: string) => {
    const [name, ...branch] = shortName(ref).split('/');
    return { name, branch: branch.join('/') };
  };

  const createBranch = async (root: string, start: string, suggestion = '') => {
    const name = await askName(`New branch from ${shortName(start)}`, suggestion);
    if (name) await execute(root, 'Creating branch', 'checkout', '--no-track', '-b', name, start);
  };

  const checkout = async ({ root, ref, refType }: BranchContext) => {
    if (refType === 'tags') return execute(root, 'Checking out', 'checkout', '--detach', ref);
    if (refType === 'heads') return execute(root, 'Checking out', 'checkout', shortName(ref), '--');
    const { branch } = remote(ref);
    const isLocal = log.refsOf(root).refs.some(({ name }) => name === `refs/heads/${branch}`);
    return isLocal
      ? execute(root, 'Checking out', 'checkout', branch, '--')
      : execute(root, 'Checking out', 'checkout', '-b', branch, '--track', shortName(ref));
  };

  const showChanges = async (root: string, title: string, left: string, right?: string) => {
    const [from, to] = await Promise.all([resolveCommit(root, left), right && resolveCommit(root, right)]);
    const changes = await compare(root, from, to);
    if (changes.length) return openChanges(root, title, changes, from, to);
    return vscode.window.showInformationMessage(`${title}: no differences.`);
  };

  const fetchBranch = async ({ root, ref }: BranchContext) => {
    const { name, branch } = remote(ref);
    await log.remoteAccess(root).fetch({ remote: name, ref: branch });
  };

  const push = async ({ root, ref }: BranchContext) => {
    const branch = shortName(ref);
    const { upstream } = log.refsOf(root).refs.find(({ name }) => name === ref)!;
    const remotes = await readRemotes(root);
    if (!remotes.length) throw new Error('This repository has no remotes.');
    const target = upstream ? remote(upstream) : { name: remotes.includes('origin') ? 'origin' : remotes[0], branch };
    if (!(await confirm(`Push '${branch}' to '${target.name}/${target.branch}'?`, 'Push'))) return;
    await log.remoteAccess(root).push(target.name, `${ref}:refs/heads/${target.branch}`, !upstream);
    await log.refresh();
  };

  const update = async ({ root, ref }: BranchContext) => {
    const { current, refs } = log.refsOf(root);
    const { name, branch } = remote(refs.find((other) => other.name === ref)!.upstream);
    const repository = log.remoteAccess(root);
    await (ref === current ? repository.pull() : repository.fetch({ remote: name, ref: `${branch}:${shortName(ref)}` }));
    await log.refresh();
  };

  const deleteLocalBranch = async (root: string, name: string) => {
    const sha = await resolveCommit(root, `refs/heads/${name}`);
    try {
      await execute(root, 'Deleting branch', 'branch', '-d', '--', name);
    } catch (error) {
      if (!/-D|not fully merged/.test((error as Error).message)) throw error;
      if (!(await confirm(`Branch '${name}' is not fully merged. Delete it anyway?`, 'Delete', 'Its unmerged commits may be lost.'))) return;
      await execute(root, 'Deleting branch', 'branch', '-D', '--', name);
    }
    const choice = await vscode.window.showInformationMessage(`Deleted branch '${name}'.`, 'Restore');
    if (choice) await execute(root, 'Restoring branch', 'branch', '--', name, sha);
  };

  const deleteRemoteBranch = async (root: string, ref: string) => {
    const { name, branch } = remote(ref);
    if (!(await confirm(`Delete '${branch}' from remote '${name}'?`, 'Delete', 'This removes the branch for everyone.'))) return;
    await log.remoteAccess(root).push(name, `:refs/heads/${branch}`);
    await log.refresh();
  };

  const deleteTag = async (root: string, name: string) => {
    if (await confirm(`Delete tag '${name}'?`, 'Delete')) await execute(root, 'Deleting tag', 'tag', '-d', '--', name);
  };

  const savePatch = async (root: string, name: string, patch: Uint8Array) => {
    const uri = await vscode.window.showSaveDialog({ title: 'Create Patch', defaultUri: localUri(root, name), filters: { Patch: ['patch', 'diff'] } });
    if (!uri) return;
    await vscode.workspace.fs.writeFile(uri, patch);
    const choice = await vscode.window.showInformationMessage(`Saved ${vscode.workspace.asRelativePath(uri)}.`, 'Open');
    if (choice) await vscode.commands.executeCommand('vscode.open', uri);
  };

  const copyPatch = async (patch: Buffer) => {
    if (!isUtf8(patch)) throw new Error('This patch contains text that is not UTF-8 and would be damaged by the clipboard. Save it to a file instead.');
    await vscode.env.clipboard.writeText(patch.toString());
    vscode.window.setStatusBarMessage('Patch copied to clipboard', 3000);
  };

  const commitActions: Record<string, (context: CommitContext) => unknown> = {
    copyHash: ({ sha }) => vscode.env.clipboard.writeText(sha),
    createPatch: async ({ root, sha, isMerge }) => {
      const { changes } = await readDetails(root, sha);
      if (!changes.length) throw new Error('This commit has no changes, so there is nothing to put in a patch.');
      const choice = await vscode.window.showQuickPick(['Save to File...', 'Copy to Clipboard'], { title: `Create patch from ${shortSha(sha)}` });
      if (!choice) return;
      const { name, patch } = await createPatch(root, sha, isMerge);
      await (choice === 'Copy to Clipboard' ? copyPatch(patch) : savePatch(root, name, patch));
    },
    reveal: ({ root, sha }) => log.reveal(root, sha),
    checkout: ({ root, sha }) => execute(root, 'Checking out', 'checkout', '--detach', sha),
    createBranch: ({ root, sha }) => createBranch(root, sha),
    createTag: async ({ root, sha }) => {
      const name = await askName(`New tag on ${shortSha(sha)}`);
      if (name) await execute(root, 'Creating tag', 'tag', '--', name, sha);
    },
    cherryPick: ({ root, sha, isMerge }) => execute(root, 'Cherry-picking', 'cherry-pick', ...(isMerge ? ['-m', '1'] : []), sha),
    revert: ({ root, sha, isMerge }) => execute(root, 'Reverting', 'revert', '--no-edit', ...(isMerge ? ['-m', '1'] : []), sha),
    reset: async ({ root, sha }) => {
      const choice = await vscode.window.showQuickPick(RESET_MODES, { title: `Reset current branch to ${shortSha(sha)}` });
      if (!choice) return;
      const isSafe = choice.mode !== '--hard' || (await confirm(`Hard reset to ${shortSha(sha)}?`, 'Reset', 'Uncommitted changes will be lost.'));
      if (isSafe) await execute(root, 'Resetting', 'reset', choice.mode, sha);
    },
  };

  const branchActions: Record<string, (context: BranchContext) => unknown> = {
    checkout,
    checkoutAndRebase: async (context) => {
      const { current, head } = log.refsOf(context.root);
      await checkout(context);
      await execute(context.root, 'Rebasing', 'rebase', current ?? head!);
    },
    create: ({ root, ref, refType }) => createBranch(root, ref, refType === 'remotes' ? remote(ref).branch : ''),
    merge: ({ root, ref }) => execute(root, 'Merging', 'merge', '--no-edit', ref),
    rebase: ({ root, ref }) => execute(root, 'Rebasing', 'rebase', ref),
    compare: ({ root, ref }) => {
      const active = log.refsOf(root).current ?? 'HEAD';
      return showChanges(root, `${shortName(active)} ↔ ${shortName(ref)}`, active, ref);
    },
    compareLocal: ({ root, ref }) => showChanges(root, `${shortName(ref)} ↔ Working Tree`, ref),
    pullRebase: async (context) => {
      await fetchBranch(context);
      await execute(context.root, 'Rebasing', 'rebase', context.ref);
    },
    pullMerge: async (context) => {
      await fetchBranch(context);
      await execute(context.root, 'Merging', 'merge', '--no-edit', context.ref);
    },
    update,
    push,
    rename: async ({ root, ref }) => {
      const name = await askName(`Rename ${shortName(ref)}`, shortName(ref));
      if (name && name !== shortName(ref)) await execute(root, 'Renaming branch', 'branch', '-m', '--', shortName(ref), name);
    },
    delete: ({ root, ref, refType }) => {
      const remove = { heads: deleteLocalBranch, remotes: deleteRemoteBranch, tags: deleteTag }[refType];
      return remove(root, refType === 'remotes' ? ref : shortName(ref));
    },
    copyName: ({ ref }) => vscode.env.clipboard.writeText(shortName(ref)),
  };

  const fileActions: Record<string, (context: FileContext) => unknown> = {
    diff: showFileDiff,
    compareLocal: (file) => openDiff(file.root, shownRevision(file), undefined, { preview: true }),
    openLocal: ({ root, path }) => vscode.commands.executeCommand('vscode.open', localUri(root, path)),
    openRevision: (file) => openRevision(file.root, shownRevision(file)),
    annotate: (file) => annotations.annotateRevision(file.root, shownRevision(file)),
    history: (file) => log.showHistory(file.root, shownRevision(file)),
    copyPath: ({ path }) => vscode.env.clipboard.writeText(path),
  };

  const register = <T>(prefix: string, actions: Record<string, (context: T) => unknown>) =>
    Object.entries(actions).map(([name, action]) =>
      vscode.commands.registerCommand(`gitUi.${prefix}.${name}`, async (context: T) => {
        try {
          await action(context);
        } catch (error) {
          vscode.window.showErrorMessage(`Git UI: ${(error as Error).message}`);
          await log.refresh();
        }
      })
    );

  return [...register('commit', commitActions), ...register('branch', branchActions), ...register('file', fileActions)];
}
