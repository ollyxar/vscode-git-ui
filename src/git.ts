import { execFile, spawn } from 'node:child_process';
import { resolve } from 'node:path';

export interface Commit {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  time: number;
  commitTime: number;
  subject: string;
}

export interface Filter {
  text?: string;
  regex?: boolean;
  matchCase?: boolean;
  code?: boolean;
  branch?: string;
  author?: string;
  since?: string;
  until?: string;
  path?: string;
}

export interface Ref {
  name: string;
  sha: string;
  upstream: string;
  track: string;
}

export interface Refs {
  head?: string;
  current?: string;
  refs: Ref[];
}

export interface Change {
  status: string;
  path: string;
  oldPath: string;
}

export interface Details extends Commit {
  committer: string;
  committerEmail: string;
  message: string;
  changes: Change[];
}

export interface Signature {
  sha: string;
  status: string;
  signer: string;
  key: string;
}

export interface BlameCommit {
  sha: string;
  author: string;
  email: string;
  time: number;
  summary: string;
  path: string;
  previous?: { sha: string; path: string };
}

export interface BlameLine {
  commit: BlameCommit;
  line: number;
}

export const git = { path: 'git' };

const CONFIG = ['-c', 'core.quotepath=false', '-c', 'log.showSignature=false', '-c', 'i18n.logOutputEncoding=UTF-8'];
const ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
const ALL_REFS = ['--branches', '--tags', '--remotes', 'HEAD'];
const COMMIT_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%ct', '%s'].join('%x1f');
const DETAILS_FORMAT = [COMMIT_FORMAT, '%cn', '%ce', '%B'].join('%x1f');

export function run(cwd: string, args: string[], input?: Uint8Array): Promise<Buffer> {
  return new Promise((succeed, reject) => {
    const child = execFile(git.path, [...CONFIG, ...args], { cwd, env: ENV, encoding: 'buffer', maxBuffer: Infinity }, (error, stdout, stderr) =>
      error ? reject(new Error(stderr.toString().trim() || error.message)) : succeed(stdout)
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

async function text(cwd: string, args: string[]) {
  return (await run(cwd, args)).toString();
}

function parseCommit(record: string): Commit {
  const [sha, parents, author, email, time, commitTime, subject] = record.split('\x1f');
  return { sha, parents: parents.split(' ').filter(Boolean), author, email, time: Number(time), commitTime: Number(commitTime), subject };
}

export function isFlat(filter: Filter) {
  return Boolean(filter.text || filter.author || filter.since || filter.until || filter.path);
}

function logArgs(filter: Filter, follow: boolean) {
  const args = ['log', '-z', `--format=${COMMIT_FORMAT}`];
  const useRegex = filter.regex && filter.text;
  if (!isFlat(filter)) args.push('--date-order');
  if (!filter.matchCase) args.push('-i');
  args.push(useRegex ? '-E' : '-F');
  if (filter.text && filter.code) args.push(`${filter.regex ? '-G' : '-S'}${filter.text}`);
  if (filter.text && !filter.code) args.push(`--grep=${filter.text}`);
  if (filter.author) args.push(`--author=${useRegex ? filter.author.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : filter.author} <`);
  if (filter.since) args.push(`--since=${filter.since}`);
  if (filter.until) args.push(`--until=${filter.until}`);
  if (follow) args.push('--follow');
  args.push(...(filter.branch ? [filter.branch] : ALL_REFS), '--');
  if (filter.path) args.push(filter.path);
  return args;
}

async function isFile(root: string, { branch, path }: Filter) {
  if (!branch || !path) return false;
  const type = await text(root, ['cat-file', '-t', `${branch}:${path}`]).catch(() => '');
  return type.trim() === 'blob';
}

async function findByHash(root: string, hash: string) {
  try {
    return parseCommit(await text(root, ['log', '-1', `--format=${COMMIT_FORMAT}`, hash, '--']));
  } catch {
    return undefined;
  }
}

export async function* log(root: string, filter: Filter, signal: AbortSignal): AsyncGenerator<Commit> {
  const isHash = !filter.code && /^[0-9a-f]{4,64}$/i.test(filter.text ?? '');
  const exact = isHash ? await findByHash(root, filter.text!) : undefined;
  if (exact) yield exact;

  const args = logArgs(filter, await isFile(root, filter));
  const child = spawn(git.path, [...CONFIG, ...args], { cwd: root, env: ENV, signal });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const exit = new Promise<number | null>((finish) => {
    child.on('close', finish);
    child.on('error', (error) => {
      stderr ||= error.message;
      finish(1);
    });
  });

  try {
    let rest = '';
    for await (const chunk of child.stdout.setEncoding('utf8')) {
      const records = (rest + chunk).split('\0');
      rest = records.pop()!;
      for (const record of records) {
        const commit = parseCommit(record);
        if (commit.sha !== exact?.sha) yield commit;
      }
    }
    if (await exit) throw new Error(stderr.trim());
  } finally {
    child.kill();
  }
}

export async function* mergeByTime<T extends { commitTime: number }>(sources: AsyncGenerator<T>[]): AsyncGenerator<T> {
  const heads = await Promise.all(sources.map(async (source) => ({ source, next: await source.next() })));
  while (true) {
    const waiting = heads.filter(({ next }) => !next.done);
    if (!waiting.length) return;
    const newest = waiting.reduce((a, b) => (b.next.value.commitTime > a.next.value.commitTime ? b : a));
    yield newest.next.value;
    newest.next = await newest.source.next();
  }
}

export async function readRefs(root: string): Promise<Refs> {
  const format = ['%(refname)', '%(objectname)', '%(*objectname)', '%(upstream)', '%(upstream:track,nobracket)', '%(HEAD)', '%(symref)'].join('%1f');
  const [head, output] = await Promise.all([
    text(root, ['rev-parse', '--verify', 'HEAD']).catch(() => ''),
    text(root, ['for-each-ref', `--format=${format}`, 'refs/heads', 'refs/remotes', 'refs/tags']),
  ]);
  const rows = output.split('\n').filter(Boolean).map((line) => line.split('\x1f'));
  return {
    head: head.trim() || undefined,
    current: rows.find((row) => row[5] === '*')?.[0],
    refs: rows.filter((row) => !row[6]).map(([name, sha, peeled, upstream, track]) => ({ name, sha: peeled || sha, upstream, track })),
  };
}

export async function readDetails(root: string, sha: string): Promise<Details> {
  const output = await text(root, ['show', '-s', `--format=${DETAILS_FORMAT}`, sha, '--']);
  const commit = parseCommit(output);
  const [committer, committerEmail, message] = output.split('\x1f').slice(7);
  return {
    ...commit,
    committer,
    committerEmail,
    message: message.trim(),
    changes: await readChanges(root, sha, commit.parents[0]),
  };
}

function parseChanges(output: string): Change[] {
  const fields = output.split('\0');
  const changes: Change[] = [];
  for (let i = 0; i < fields.length - 1; ) {
    const status = fields[i++][0];
    const oldPath = fields[i++];
    const path = status === 'R' || status === 'C' ? fields[i++] : oldPath;
    changes.push({ status, path, oldPath });
  }
  return changes;
}

async function readChanges(root: string, sha: string, parent?: string) {
  const range = parent ? [parent, sha] : ['--root', '--no-commit-id', sha];
  return parseChanges(await text(root, ['diff-tree', '-r', '-M', '-z', '--name-status', ...range]));
}

export async function compare(root: string, left: string, right?: string) {
  const range = right ? [left, right] : ['--ignore-submodules', left];
  return parseChanges(await text(root, ['diff', '-M', '-z', '--name-status', ...range, '--']));
}

export async function createPatch(root: string, sha: string, isMerge: boolean) {
  const prefixes = ['--src-prefix=a/', '--dst-prefix=b/', '--submodule=short'];
  const patch = isMerge
    ? await run(root, ['diff-tree', '-p', '-M', '--binary', ...prefixes, `${sha}^1`, sha])
    : await run(root, ['format-patch', '-1', '--stdout', '--no-attach', '--no-cover-letter', '--no-ext-diff', ...prefixes, sha]);
  const name = (await text(root, ['log', '-1', '--format=%f', sha, '--'])).trim();
  return { name: `${name || sha}.patch`, patch };
}

export async function resolveCommit(root: string, name: string) {
  return (await text(root, ['rev-parse', '--verify', `${name}^{commit}`])).trim();
}

export async function readRemotes(root: string) {
  return (await text(root, ['remote'])).split('\n').filter(Boolean);
}

export async function readSignatures(root: string, shas: string[]): Promise<Signature[]> {
  const commits = (await run(root, ['rev-list', '--no-walk=unsorted', '--header', '--stdin'], Buffer.from(shas.join('\n')))).toString();
  const signed = commits.split('\0').filter((commit) => /^gpgsig/m.test(commit)).map((commit) => commit.split('\n')[0]);
  if (!signed.length) return [];
  const format = ['%H', '%G?', '%GS', '%GK'].join('%x1f');
  const output = (await run(root, ['log', '--no-walk=unsorted', `--format=${format}`, '--stdin'], Buffer.from(signed.join('\n')))).toString();
  return output.split('\n').filter(Boolean).map((line) => {
    const [sha, verdict, signer, key] = line.split('\x1f');
    return { sha, status: verdict === 'N' ? 'E' : verdict, signer, key };
  });
}

export async function branchesContaining(root: string, sha: string) {
  const output = await text(root, ['for-each-ref', '--contains', sha, '--format=%(refname:short) %(symref)', 'refs/heads', 'refs/remotes']);
  return output.split('\n').filter((line) => line.endsWith(' ')).map((line) => line.trim());
}

export async function readAuthors(root: string) {
  const output = await text(root, ['shortlog', '-sn', ...ALL_REFS]);
  return output.split('\n').filter(Boolean).map((line) => {
    const [count, name] = line.trim().split('\t');
    return { name, count: Number(count) };
  });
}

export async function readMessage(root: string, sha: string) {
  return (await text(root, ['show', '-s', '--format=%B', sha, '--'])).trim();
}

export async function identifyRepository(directory: string) {
  const [root, commonDirectory] = (await text(directory, ['rev-parse', '--show-toplevel', '--git-common-dir'])).split('\n');
  return { root, id: resolve(directory, commonDirectory) };
}

export async function readSubmodule(root: string, sha: string, path: string) {
  const [entry] = (await text(root, ['ls-tree', '-z', sha, '--', path])).split('\t');
  const [, type, commit] = entry.split(' ');
  return type === 'commit' ? commit : undefined;
}

export async function locateFile(directory: string, name: string) {
  const [root, prefix] = (await text(directory, ['rev-parse', '--show-toplevel', '--show-prefix'])).split('\n');
  return { root, path: prefix + name };
}

export async function blame(root: string, path: string, revision: { sha: string } | { contents: Uint8Array }, ignoreWhitespace: boolean) {
  const args = ['blame', '--porcelain', ...(ignoreWhitespace ? ['-w'] : [])];
  const output =
    'sha' in revision
      ? await run(root, [...args, revision.sha, '--', path])
      : await run(root, [...args, '--contents', '-', '--', path], revision.contents);
  return parseBlame(output.toString());
}

export function parseBlame(output: string): BlameLine[] {
  const commits = new Map<string, BlameCommit>();
  const lines: BlameLine[] = [];
  let commit: BlameCommit;
  let line = 0;
  for (const row of output.split('\n')) {
    if (row.startsWith('\t')) {
      lines.push({ commit: commit!, line });
      continue;
    }
    const [key] = row.split(' ', 1);
    const value = row.slice(key.length + 1);
    if (/^[0-9a-f]{40,64}$/.test(key)) {
      commit = commits.get(key) ?? { sha: key, author: '', email: '', time: 0, summary: '', path: '' };
      commits.set(key, commit);
      line = Number(value.split(' ')[0]);
    } else if (key === 'author') commit!.author = value;
    else if (key === 'author-mail') commit!.email = value.slice(1, -1);
    else if (key === 'author-time') commit!.time = Number(value);
    else if (key === 'summary') commit!.summary = value;
    else if (key === 'filename') commit!.path = value;
    else if (key === 'previous') {
      const space = value.indexOf(' ');
      commit!.previous = { sha: value.slice(0, space), path: value.slice(space + 1) };
    }
  }
  return lines;
}

export const isUncommitted = (commit: BlameCommit) => /^0+$/.test(commit.sha);
