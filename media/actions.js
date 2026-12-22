const MAX_NAME = 41;
const KINDS = { heads: 'Branch', remotes: 'Branch', tags: 'Tag' };

export const shortRef = (name) => name.replace(/^refs\/(heads|remotes|tags)\//, '');
export const refType = (name) => name.split('/')[1];

export function shorten(name) {
  return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 8)}...${name.slice(-5)}` : name;
}

const itemsFor = (section, context) => (action, label, isShown = true) => (isShown ? [{ action: `${section}.${action}`, label, context }] : []);

export function branchMenu(root, { current }, { name, upstream }) {
  const type = refType(name);
  const isCurrent = name === current;
  const isRemote = type === 'remotes';
  const isLocal = type === 'heads';
  const selected = `'${shorten(shortRef(name))}'`;
  const active = `'${current ? shorten(shortRef(current)) : 'HEAD'}'`;
  const item = itemsFor('branch', { root, ref: name, refType: type });
  return [
    [
      ...item('checkout', 'Checkout', !isCurrent),
      ...item('create', `New Branch from ${selected}...`),
      ...item('checkoutAndRebase', `Checkout and Rebase onto ${active}`, !isCurrent && type !== 'tags'),
    ],
    [...item('compare', `Compare with ${active}`, !isCurrent), ...item('compareLocal', 'Show Diff with Working Tree')],
    [...item('rebase', `Rebase ${active} onto ${selected}`, !isCurrent), ...item('merge', `Merge ${selected} into ${active}`, !isCurrent)],
    [...item('pullRebase', `Pull into ${active} Using Rebase`, isRemote), ...item('pullMerge', `Pull into ${active} Using Merge`, isRemote)],
    [...item('update', 'Update', isLocal && Boolean(upstream)), ...item('push', 'Push...', isLocal)],
    [...item('rename', 'Rename...', isLocal), ...item('copyName', 'Copy Name'), ...item('delete', isRemote ? 'Delete...' : 'Delete', !isCurrent)],
  ];
}

export function commitMenu({ root, sha, parents }, repositoryRefs, refs) {
  const item = itemsFor('commit', { root, sha, isMerge: parents.length > 1 });
  const branches = refs.map((ref) => ({
    label: `${KINDS[refType(ref.name)]} '${shorten(shortRef(ref.name))}'`,
    title: shortRef(ref.name),
    groups: branchMenu(root, repositoryRefs, ref).filter((group) => group.length),
  }));
  return [
    [...item('copyHash', 'Copy Revision Number'), ...item('createPatch', 'Create Patch...'), ...item('cherryPick', 'Cherry-Pick')],
    [...item('checkout', 'Checkout Revision'), ...item('reveal', 'Show in Full Graph')],
    [...item('reset', 'Reset Current Branch to Here...'), ...item('revert', 'Revert Commit')],
    [...branches, ...item('createBranch', 'New Branch...'), ...item('createTag', 'New Tag...')],
  ];
}

export function fileMenu(file) {
  const item = itemsFor('file', file);
  return [
    [...item('diff', 'Show Diff'), ...item('compareLocal', 'Compare with Local')],
    [...item('openLocal', 'Edit Source'), ...item('openRevision', 'Open Repository Version'), ...item('annotate', 'Annotate Revision')],
    [...item('history', 'History Up to Here'), ...item('copyPath', 'Copy Path')],
  ];
}
