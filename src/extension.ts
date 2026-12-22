import * as vscode from 'vscode';
import { registerActions } from './actions';
import { Annotations } from './annotations';
import { git } from './git';
import { loadGitApi } from './gitExtension';
import { LogView } from './logView';
import { locate, registerRevisions } from './revisions';

export async function activate(context: vscode.ExtensionContext) {
  const api = await loadGitApi();
  git.path = api.git.path;

  const log = new LogView(context.extensionUri, api);
  const annotations = new Annotations((root, sha) => log.reveal(root, sha));

  context.subscriptions.push(
    registerRevisions(),
    ...log.register(),
    ...annotations.register(),
    ...registerActions(log, annotations),
    vscode.commands.registerCommand('gitUi.fileHistory', async (uri = vscode.window.activeTextEditor?.document.uri) => {
      if (!uri) return;
      try {
        const { root, ...file } = await locate(uri);
        await log.showHistory(root, file);
      } catch (error) {
        vscode.window.showErrorMessage(`Git UI: ${(error as Error).message}`);
      }
    })
  );
}
