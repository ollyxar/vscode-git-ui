import * as vscode from 'vscode';

export interface GitRepository {
  rootUri: vscode.Uri;
  state: { onDidChange: vscode.Event<void> };
  fetch(options: { all?: boolean; remote?: string; ref?: string }): Promise<void>;
  pull(): Promise<void>;
  push(remote: string, branch: string, setUpstream?: boolean): Promise<void>;
}

export interface GitApi {
  git: { path: string };
  repositories: GitRepository[];
  onDidOpenRepository: vscode.Event<GitRepository>;
  onDidCloseRepository: vscode.Event<GitRepository>;
}

export async function loadGitApi(): Promise<GitApi> {
  const extension = await vscode.extensions.getExtension('vscode.git')!.activate();
  return extension.getAPI(1);
}
