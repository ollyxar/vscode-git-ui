const assert = require('node:assert');
const { test } = require('node:test');

const root = '/repo';
const refs = { current: 'refs/heads/master' };
const ref = (name, upstream = '') => ({ name, upstream });
const labels = (groups) => groups.flat().map(({ label }) => label);

test('a remote branch offers the PhpStorm options', async () => {
  const { branchMenu } = await import('../media/actions.js');
  assert.deepEqual(labels(branchMenu(root, refs, ref('refs/remotes/origin/fix'))), [
    'Checkout',
    "New Branch from 'origin/fix'...",
    "Checkout and Rebase onto 'master'",
    "Compare with 'master'",
    'Show Diff with Working Tree',
    "Rebase 'master' onto 'origin/fix'",
    "Merge 'origin/fix' into 'master'",
    "Pull into 'master' Using Rebase",
    "Pull into 'master' Using Merge",
    'Copy Name',
    'Delete...',
  ]);
});

test('the current branch cannot be merged into itself or deleted', async () => {
  const { branchMenu } = await import('../media/actions.js');
  const menu = labels(branchMenu(root, refs, ref('refs/heads/master', 'refs/remotes/origin/master')));
  assert.deepEqual(menu, ["New Branch from 'master'...", 'Show Diff with Working Tree', 'Update', 'Push...', 'Rename...', 'Copy Name']);
});

test('a commit gets one submenu per label, with long names shortened', async () => {
  const { commitMenu } = await import('../media/actions.js');
  const long = 'refs/remotes/origin/ACME-8727-Deactivate-old-monitoring-servers';
  const menu = commitMenu({ root, sha: 'a', parents: [] }, refs, [ref(long), ref('refs/tags/v1')]).flat();
  const submenus = menu.filter(({ groups }) => groups);
  assert.deepEqual(labels(submenus), ["Branch 'origin/ACME-8727-Deactivate-old-m...rvers'", "Tag 'v1'"]);
  assert.equal(submenus[0].title, 'origin/ACME-8727-Deactivate-old-monitoring-servers');
  assert.ok(submenus.every(({ groups }) => groups.every((group) => group.length)));
});
