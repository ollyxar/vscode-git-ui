const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GNUPGHOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gpg-'));
const { blame, branchesContaining, compare, createPatch, identifyRepository, locateFile, log, mergeByTime, readAuthors, readDetails, readRefs, readSignatures, readSubmodule } = require('../out/git.js');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-ui-')));
let clock = Date.UTC(2012, 0, 1) / 1000;

function git(...args) {
  const date = `${(clock += 86400)} +0000`;
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }).trim();
}

function commit(message, files, author = 'Nils <nils@example.com>') {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  git('add', '-A');
  git('commit', '-q', '-m', message, `--author=${author}`);
  return git('rev-parse', 'HEAD');
}

async function search(filter) {
  const commits = [];
  for await (const item of log(root, filter, new AbortController().signal)) commits.push(item);
  return commits;
}

const subjects = async (filter) => (await search(filter)).map(({ subject }) => subject);

git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Таїсія');
git('config', 'user.email', 'tonya@example.com');
const first = commit('Initial import', { 'src/old name.php': 'one\ntwo\nthree\nfour\nfive\n' });
const second = commit('Fix bug (#12)\n\nneedle in body', { 'src/old name.php': 'one\nTWO\nthree\nfour\nfive\n' }, 'Таїсія (Dev) <tonya@example.com>');
git('mv', 'src/old name.php', 'src/Новий.php');
const renamed = commit('Rename', {});
git('checkout', '-q', '-b', 'feature/x', first);
const feature = commit('Feature work', { 'feature.php': 'x\n' });
git('checkout', '-q', 'main');
git('merge', '-q', '--no-ff', '--no-edit', 'feature/x');
const merge = git('rev-parse', 'HEAD');
git('tag', '-a', 'v1', '-m', 'v1');

after(() => {
  for (const directory of [root, `${root}-worktree`, `${root}-patch`, process.env.GNUPGHOME]) fs.rmSync(directory, { recursive: true, force: true });
});

test('log returns every commit of every branch, newest first', async () => {
  assert.deepEqual(await subjects({}), ["Merge branch 'feature/x'", 'Feature work', 'Rename', 'Fix bug (#12)', 'Initial import']);
});

test('text search covers bodies, case, regex and special characters', async () => {
  assert.deepEqual(await subjects({ text: 'NEEDLE' }), ['Fix bug (#12)']);
  assert.deepEqual(await subjects({ text: 'NEEDLE', matchCase: true }), []);
  assert.deepEqual(await subjects({ text: 'bug (#12)' }), ['Fix bug (#12)']);
  assert.deepEqual(await subjects({ text: '^(Fix|Rename)', regex: true }), ['Rename', 'Fix bug (#12)']);
});

test('hash search finds a commit once', async () => {
  assert.deepEqual((await search({ text: first.slice(0, 7) })).map(({ sha }) => sha), [first]);
});

test('code search finds the commits that added or removed the text', async () => {
  assert.deepEqual(await subjects({ text: 'TWO', matchCase: true, code: true }), ['Fix bug (#12)']);
});

test('author, date, branch and path filters', async () => {
  assert.deepEqual(await subjects({ author: 'Таїсія (Dev)' }), ['Fix bug (#12)']);
  assert.deepEqual(await subjects({ author: 'Таїсія (Dev)', text: 'f.x', regex: true }), ['Fix bug (#12)']);
  assert.deepEqual(await subjects({ until: '2012-01-07 23:59:59' }), ['Initial import']);
  assert.deepEqual(await subjects({ branch: 'refs/heads/feature/x' }), ['Feature work', 'Initial import']);
  assert.deepEqual(await subjects({ path: 'src' }), ['Rename', 'Fix bug (#12)', 'Initial import']);
});

test('file history follows renames', async () => {
  assert.deepEqual(await subjects({ path: 'src/Новий.php', branch: 'HEAD' }), ['Rename', 'Fix bug (#12)', 'Initial import']);
});

test('folder history on a branch is complete', async () => {
  assert.deepEqual(await subjects({ path: 'src', branch: 'HEAD' }), ['Rename', 'Fix bug (#12)', 'Initial import']);
});

test('an invalid search reports the error', async () => {
  await assert.rejects(search({ text: '(', regex: true }));
});

test('refs, authors and containing branches', async () => {
  const { head, current, refs } = await readRefs(root);
  assert.equal(head, merge);
  assert.equal(current, 'refs/heads/main');
  assert.equal(refs.find(({ name }) => name === 'refs/tags/v1').sha, merge);
  assert.deepEqual((await readAuthors(root)).map(({ count }) => count).reduce((a, b) => a + b), 5);
  assert.deepEqual(await branchesContaining(root, feature), ['feature/x', 'main']);
});

test('details list changes for root, rename and merge commits', async () => {
  assert.deepEqual((await readDetails(root, first)).changes, [{ status: 'A', path: 'src/old name.php', oldPath: 'src/old name.php' }]);
  assert.deepEqual((await readDetails(root, renamed)).changes, [{ status: 'R', path: 'src/Новий.php', oldPath: 'src/old name.php' }]);
  assert.deepEqual((await readDetails(root, merge)).changes, [{ status: 'A', path: 'feature.php', oldPath: 'feature.php' }]);
  assert.equal((await readDetails(root, second)).message, 'Fix bug (#12)\n\nneedle in body');
});

test('compare lists differences between commits and with the working tree', async () => {
  assert.deepEqual(await compare(root, first, second), [{ status: 'M', path: 'src/old name.php', oldPath: 'src/old name.php' }]);
  assert.deepEqual(await compare(root, merge, renamed), [{ status: 'D', path: 'feature.php', oldPath: 'feature.php' }]);
  assert.deepEqual(await compare(root, merge), []);
});

test('patches recreate root, rename, binary and merge commits exactly', async () => {
  git('checkout', '-q', '-b', 'patches');
  git('config', 'diff.noprefix', 'true');
  git('config', 'format.attach', 'true');
  const binary = commit('Add logo & cp1251', { 'logo.bin': Buffer.from([0, 1, 2, 255]), 'old.php': Buffer.from([0xcf, 0xf0, 0xe8, 0x0a]) });
  const apply = async (sha, isMerge) => {
    const { name, patch } = await createPatch(root, sha, isMerge);
    fs.rmSync(`${root}-patch`, { recursive: true, force: true });
    git('worktree', 'prune');
    git('worktree', 'add', '-q', '--detach', `${root}-patch`, sha === first ? sha : `${sha}^1`);
    const run = (...args) => execFileSync('git', args, { cwd: `${root}-patch`, input: patch, encoding: 'utf8' }).trim();
    if (sha === first) run('rm', '-rq', '.');
    run(...(isMerge || sha === first ? ['apply', '--index'] : ['am', '-q']));
    assert.equal(run('write-tree'), git('rev-parse', `${sha}^{tree}`));
    return name;
  };
  assert.equal(await apply(first, false), 'Initial-import.patch');
  assert.equal(await apply(renamed, false), 'Rename.patch');
  assert.equal(await apply(binary, false), 'Add-logo-cp1251.patch');
  assert.equal(await apply(merge, true), 'Merge-branch-feature-x.patch');
  git('config', '--unset', 'diff.noprefix');
  git('checkout', '-q', 'main');
});

test('blame walks back through a rename to the first commit', async () => {
  const location = await locateFile(path.join(root, 'src'), 'Новий.php');
  assert.deepEqual(location, { root, path: 'src/Новий.php' });

  const contents = Buffer.from('one\nTWO\nedited\nfour\nfive\n');
  const lines = await blame(root, location.path, { contents }, true);
  assert.deepEqual(lines.map(({ commit }) => commit.sha), [first, second, '0'.repeat(40), first, first]);

  const { previous } = lines[1].commit;
  assert.deepEqual(previous, { sha: first, path: 'src/old name.php' });
  const earlier = await blame(root, previous.path, previous, true);
  assert.equal(earlier[1].commit.sha, first);
  assert.equal(earlier[1].commit.previous, undefined);
});

test('merged logs are ordered by date and keep the order inside each repository', async () => {
  async function* source(root, times) {
    for (const commitTime of times) yield { root, commitTime };
  }
  const merged = [];
  for await (const { root, commitTime } of mergeByTime([source('a', [9, 5, 7, 1]), source('b', [8, 6]), source('c', [])])) merged.push(`${root}${commitTime}`);
  assert.deepEqual(merged, ['a9', 'b8', 'b6', 'a5', 'a7', 'a1']);
});

test('a worktree is recognised as the same repository', async () => {
  git('worktree', 'add', '-q', '--detach', `${root}-worktree`);
  const [main, worktree] = await Promise.all([identifyRepository(root), identifyRepository(`${root}-worktree`)]);
  assert.equal(main.root, root);
  assert.equal(worktree.root, `${root}-worktree`);
  assert.equal(worktree.id, main.id);
});

test('a submodule entry resolves to its commit', async () => {
  git('checkout', '-q', '-b', 'submodule');
  git('update-index', '--add', '--cacheinfo', `160000,${first},common`);
  git('commit', '-q', '-m', 'Bump submodule');
  assert.equal(await readSubmodule(root, 'HEAD', 'common'), first);
  assert.equal(await readSubmodule(root, 'HEAD', 'feature.php'), undefined);
});

const hasGpg = (() => {
  try {
    return Boolean(execFileSync('gpg', ['--version']));
  } catch {
    return false;
  }
})();

test('signatures are verified, and reported when the key is missing', { skip: !hasGpg }, async () => {
  execFileSync('gpg', ['-q', '--batch', '--passphrase', '', '--quick-gen-key', 'Nils <nils@example.com>', 'ed25519', 'sign', 'never'], { stdio: 'ignore' });
  git('config', 'user.signingkey', 'nils@example.com');
  git('commit', '-q', '-S', '--allow-empty', '-m', 'Signed');
  const signed = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'Unsigned\n\ngpgsig in the message');
  const unsigned = git('rev-parse', 'HEAD');

  const [signature, ...others] = await readSignatures(root, [unsigned, signed, first]);
  assert.deepEqual(others, []);
  assert.equal(signature.sha, signed);
  assert.equal(signature.status, 'G');
  assert.equal(signature.signer, 'Nils <nils@example.com>');

  const fingerprint = /^fpr:+([0-9A-F]+):/m.exec(execFileSync('gpg', ['--list-keys', '--with-colons'], { encoding: 'utf8', stdio: 'pipe' }))[1];
  execFileSync('gpg', ['--batch', '--yes', '--delete-secret-and-public-key', fingerprint], { stdio: 'ignore' });
  assert.deepEqual((await readSignatures(root, [signed])).map(({ status }) => status), ['E']);
});
