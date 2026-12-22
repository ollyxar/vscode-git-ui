import { Graph, graphWidth, renderGraph } from './graph.js';
import { branchMenu, commitMenu, fileMenu, refType, shortRef } from './actions.js';
import { openMenu } from './menu.js';
import { buildTree, escape, icon, renderFolder, renderTree } from './tree.js';

const ROW_HEIGHT = 22;
const MAX_LABELS = 3;
const TAG_OFFSET = 5;
const MAX_FILES = 2000;
const ROOT_COLORS = 6;
const SIGNATURES = {
  G: { icon: 'workspace-trusted', className: 'good', text: 'Verified signature' },
  U: { icon: 'workspace-trusted', className: 'untrusted', text: 'Valid signature, but the key is not marked as trusted' },
  X: { icon: 'workspace-unknown', className: 'untrusted', text: 'Valid signature that has expired' },
  Y: { icon: 'workspace-unknown', className: 'untrusted', text: 'Valid signature made with a key that has expired' },
  E: { icon: 'workspace-unknown', className: 'untrusted', text: 'Signed, but the public key is missing, so it cannot be verified' },
  R: { icon: 'workspace-untrusted', className: 'bad', text: 'Signature made with a revoked key' },
  B: { icon: 'workspace-untrusted', className: 'bad', text: 'Bad signature' },
};
const vscode = acquireVsCodeApi();

const layout = { branches: 210, details: 340, message: 170, toggled: [], hideBranches: false, hideRootNames: false, ...vscode.getState() };
let state = { filter: {}, repositories: [] };
let commits = [];
let rows = [];
let indexByKey = new Map();
let refsByKey = new Map();
let repositoryByRoot = new Map();
const signatures = new Map();
let graph = new Graph();
let selected;
let details;
let isFlat = false;
let isIdle = false;
let isDone = false;
let selectTimer;
let signatureTimer;
let searchTimer;

document.body.innerHTML = `
  <button id="branches-stripe" title="Show Git Branches">${icon('chevron-right')}<span>Branches</span></button>
  <aside id="branches">
    <div class="toolbar"><button id="hide-branches" title="Hide Git Branches" aria-label="Hide Git Branches">${icon('chevron-left')}</button><label class="search">${icon('search')}<input id="branch-search" placeholder="Search branches" aria-label="Search branches"></label></div>
    <div id="branch-tree" class="tree" role="tree" aria-label="Branches"></div>
  </aside>
  <div class="splitter" data-size="branches" data-sign="1"></div>
  <main>
    <div class="toolbar">
      <label class="search">${icon('search')}<input id="text" placeholder="Text or hash" aria-label="Text or hash"></label>
      <button class="toggle" data-option="matchCase" title="Match Case">${icon('case-sensitive')}</button>
      <button class="toggle" data-option="regex" title="Regular Expression">${icon('regex')}</button>
      <button class="toggle" data-option="code" title="Search in changed code instead of commit messages">${icon('code')}</button>
      <span id="filters"></span>
    </div>
    <div id="path-menu" class="menu" role="menu" hidden></div>
    <div id="progress"></div>
    <div id="list" role="listbox" aria-label="Commits" tabindex="0"><div id="canvas"><div id="rows"></div></div></div>
    <div id="status" role="status"></div>
  </main>
  <div class="splitter" data-size="details" data-sign="-1"></div>
  <aside id="details">
    <div id="files" class="tree" role="tree" aria-label="Changed files"></div>
    <div class="splitter horizontal" data-size="message" data-sign="-1"></div>
    <div id="message"></div>
  </aside>`;

const $ = (id) => document.getElementById(id);
const list = $('list');
const keyOf = ({ root, sha }) => `${root}:${sha}`;
const refIcon = (name) => (refType(name) === 'tags' ? 'tag' : 'git-branch');

function saveLayout() {
  vscode.setState(layout);
  document.body.classList.toggle('hide-branches', layout.hideBranches);
  document.body.classList.toggle('hide-root-names', layout.hideRootNames);
  for (const size of ['branches', 'details', 'message']) document.body.style.setProperty(`--${size}`, `${layout[size]}px`);
}

function formatTime(time) {
  const date = new Date(time * 1000);
  const day = (value) => value.toLocaleDateString('sv');
  const clock = date.toLocaleTimeString('sv', { hour: '2-digit', minute: '2-digit' });
  if (day(date) === day(new Date())) return `Today ${clock}`;
  if (day(date) === day(new Date(Date.now() - 86400000))) return `Yesterday ${clock}`;
  return `${day(date)} ${clock}`;
}

const hasManyRoots = () => state.repositories.length > 1;
const rootColor = (root) => `--root-color: var(--root-${(repositoryByRoot.get(root)?.index ?? 0) % ROOT_COLORS})`;
const isShownRoot = (root) => !state.filter.hiddenRoots?.includes(root);

function renderRepositoryBranches({ root, refs: { refs, current, head } }, baseDepth, query, isOpen) {
  const isSelected = (ref) => state.filter.branch === ref && [undefined, '', root].includes(state.filter.branchRoot);
  const renderItem = ({ name, track }, label, depth) => {
    const isCurrent = name === current;
    const arrows = track.replace('ahead ', '↑').replace('behind ', '↓').replace(', ', ' ');
    return `<div class="node ref ${refType(name)} ${isCurrent ? 'current' : ''}" role="treeitem" tabindex="0" data-root="${escape(root)}" data-ref="${escape(name)}" aria-selected="${isSelected(name)}" style="--depth:${depth}" title="${escape(shortRef(name))}">${icon(isCurrent ? 'star-full' : refIcon(name))}<span class="label">${escape(label)}</span><span class="dim">${escape(arrows)}</span></div>`;
  };
  const section = (type, label) => {
    const items = refs.filter(({ name }) => refType(name) === type && shortRef(name).toLowerCase().includes(query));
    const key = `${root}//${type}`;
    if (!items.length) return '';
    return renderFolder({
      key,
      label,
      depth: baseDepth,
      detail: items.length,
      iconName: { heads: 'vm', remotes: 'cloud', tags: 'tag' }[type],
      isOpen: isOpen(key, type !== 'tags'),
      content: () => renderTree(buildTree(items, ({ name }) => shortRef(name)), { key, depth: baseDepth + 1, isOpen, renderItem }),
    });
  };
  const headRow = `<div class="node ref" role="treeitem" tabindex="0" data-root="${escape(root)}" data-ref="HEAD" aria-selected="${isSelected('HEAD')}" style="--depth:${baseDepth}">${icon('target')}<span class="label">HEAD</span><span class="dim">${escape(headName(current, head))}</span></div>`;
  return headRow + section('heads', 'Local') + section('remotes', 'Remote') + section('tags', 'Tags');
}

const headName = (current, head) => (current ? shortRef(current) : (head?.slice(0, 8) ?? ''));

function renderBranches() {
  const query = $('branch-search').value.toLowerCase();
  const isOpen = (key, isOpenByDefault = true) => Boolean(query) || layout.toggled.includes(key) !== isOpenByDefault;
  $('branch-tree').innerHTML = state.repositories
    .map((repository, index) => {
      if (!hasManyRoots()) return renderRepositoryBranches(repository, 0, query, isOpen);
      const { root, name, refs } = repository;
      return renderFolder({
        key: root,
        label: name,
        depth: 0,
        detail: headName(refs.current, refs.head),
        iconName: 'repo',
        style: rootColor(root),
        isOpen: isOpen(root, index === 0),
        content: () => renderRepositoryBranches(repository, 1, query, isOpen),
      });
    })
    .join('');
}

function renderFilters() {
  const { branch, branchRoot, author, since, until, path, pathRoot, hiddenRoots = [] } = state.filter;
  const inRoot = (root, value) => (value && root && hasManyRoots() ? `${repositoryByRoot.get(root)?.name}/${value}` : value);
  const dates = since || until ? `${since?.slice(0, 10) ?? ''}..${until?.slice(0, 10) ?? ''}` : '';
  const branchLabel = /^[0-9a-f]{40,}$/.test(branch) ? branch.slice(0, 8) : branch && shortRef(branch);
  const shownRoots = hiddenRoots.length ? state.repositories.filter(({ root }) => isShownRoot(root)).map(({ name }) => name).join(', ') : '';
  const pathLabel = [shownRoots, inRoot(pathRoot, path)].filter(Boolean).join(': ');
  const filter = (kind, label, value) =>
    `<span class="filter ${value ? 'active' : ''}"><button data-pick="${kind}" title="${escape(value || label)}">${label}${value ? `: ${escape(value)}` : icon('chevron-down')}</button>${value ? `<button data-clear="${kind}" title="Clear" aria-label="Clear ${label}">${icon('close')}</button>` : ''}</span>`;
  $('filters').innerHTML = filter('branch', 'Branch', inRoot(branchRoot, branchLabel)) + filter('author', 'User', author) + filter('date', 'Date', dates) + filter('path', 'Paths', pathLabel);
  if (!searchTimer) $('text').value = state.filter.text ?? '';
  for (const button of document.querySelectorAll('[data-option]')) button.setAttribute('aria-pressed', Boolean(state.filter[button.dataset.option]));
}

function renderPathMenu() {
  const menu = $('path-menu');
  const focused = document.activeElement?.dataset.toggleRoot;
  const roots = state.repositories.map(({ root, name }) => {
    const isShown = isShownRoot(root);
    return `<button role="menuitemcheckbox" aria-checked="${isShown}" data-toggle-root="${escape(root)}" title="${escape(root)}" style="${rootColor(root)}"><span class="check">${isShown ? icon('check') : ''}</span>${escape(name)}</button>`;
  });
  menu.innerHTML = `<button role="menuitem" data-pick="path" data-direct="true">Select...</button><button role="menuitem" data-pick="pathInTree">Select in Tree...</button>${hasManyRoots() ? `<hr><div class="heading">Roots</div>${roots.join('')}` : ''}`;
  if (focused) [...menu.children].find((item) => item.dataset.toggleRoot === focused)?.focus();
}

function togglePathMenu(isOpen, anchor) {
  const menu = $('path-menu');
  menu.hidden = !isOpen;
  if (!isOpen) return;
  renderPathMenu();
  const { left, bottom } = anchor.getBoundingClientRect();
  menu.style.left = `${Math.min(left, innerWidth - menu.offsetWidth - 4)}px`;
  menu.style.top = `${bottom + 2}px`;
  menu.style.maxHeight = `${innerHeight - bottom - 8}px`;
  menu.firstElementChild.focus();
}

function toggleRoot(root) {
  const { hiddenRoots = [] } = state.filter;
  const hidden = isShownRoot(root) ? [...hiddenRoots, root] : hiddenRoots.filter((other) => other !== root);
  if (state.repositories.every((repository) => hidden.includes(repository.root))) return;
  state.filter.hiddenRoots = hidden;
  renderPathMenu();
  applyFilter({ hiddenRoots: hidden });
}

function renderTags(kinds) {
  const tags = kinds.map((kind, index) => `<g class="tag-${kind}" transform="translate(${index * TAG_OFFSET} 0)"><path d="M1.5 2.5h5.5l6 6-4.8 4.8-6.7-6.3z"/><circle cx="4.5" cy="5.5" r="1.1"/></g>`);
  return `<svg class="tags" width="${14 + (kinds.length - 1) * TAG_OFFSET}" height="15" aria-hidden="true">${tags.reverse().join('')}</svg>`;
}

function renderLabels(key, current) {
  const refs = refsByKey.get(key) ?? [];
  const names = new Set(refs.map(({ name }) => name));
  const tracked = new Set(refs.map(({ upstream }) => upstream).filter((name) => names.has(name)));
  const labels = refs.filter(({ name }) => !tracked.has(name)).map(({ name, upstream }) => {
    const text = tracked.has(upstream) ? `${shortRef(upstream).split('/')[0]} & ${shortRef(name)}` : shortRef(name);
    const kinds = [name === current && 'current', refType(name), tracked.has(upstream) && 'remotes'].filter(Boolean);
    return `<span class="ref-label" title="${escape(text)}">${renderTags(kinds)}<span>${escape(text)}</span></span>`;
  });
  const hidden = labels.length - MAX_LABELS;
  return labels.slice(0, MAX_LABELS).join('') + (hidden > 0 ? `<span class="ref-label" title="${escape(refs.map(({ name }) => shortRef(name)).join('\n'))}">+${hidden}</span>` : '');
}

function renderDetailLabels({ root, sha }) {
  const { head, current } = repositoryByRoot.get(root)?.refs ?? {};
  const label = (kind, text) => `<span class="ref-label" title="${escape(text)}">${renderTags([kind])}<span>${escape(text)}</span></span>`;
  const order = ['heads', 'remotes', 'tags'];
  const refs = [...(refsByKey.get(keyOf({ root, sha })) ?? [])].sort(
    (a, b) => (b.name === current) - (a.name === current) || order.indexOf(refType(a.name)) - order.indexOf(refType(b.name))
  );
  const labels = [...(sha === head ? [label('current', 'HEAD')] : []), ...refs.map(({ name }) => label(refType(name), shortRef(name)))];
  return labels.length ? `<div class="detail-labels">${labels.join('')}</div>` : '';
}

function describeSignature({ status, signer, key }) {
  const { text } = SIGNATURES[status] ?? SIGNATURES.E;
  return [text, signer && `Signed by ${signer}`, key && `Key ${key}`].filter(Boolean).join('\n');
}

function renderSignature(key) {
  const signature = signatures.get(key);
  if (!signature) return '';
  const { icon: name, className } = SIGNATURES[signature.status] ?? SIGNATURES.E;
  return `<span class="${className}" role="img" title="${escape(describeSignature(signature))}" aria-label="${escape(describeSignature(signature))}">${icon(name)}</span>`;
}

function renderRoot(index, firstVisible) {
  const { root } = commits[index];
  const isFirst = index === firstVisible || commits[index - 1]?.root !== root;
  const name = repositoryByRoot.get(root)?.name ?? '';
  return `<span class="root" title="${escape(name)}" style="${rootColor(root)}">${isFirst ? escape(name) : ''}</span>`;
}

function renderRow(index, firstVisible) {
  const { root, sha, subject, author, email, time, parents } = commits[index];
  const key = keyOf(commits[index]);
  const { head, current } = repositoryByRoot.get(root)?.refs ?? {};
  const isHead = sha === head;
  const isMerge = parents.length > 1;
  const drawing = isFlat ? icon('circle-filled', 'dot') : renderGraph(rows[index], isHead);
  const width = isFlat ? 18 : graphWidth(rows[index]);
  return `<div class="row ${isMerge ? 'merge' : ''} ${isHead ? 'is-head' : ''}" role="option" id="row-${index}" data-index="${index}" aria-selected="${key === selected}" style="top:${index * ROW_HEIGHT}px">
    ${hasManyRoots() ? renderRoot(index, firstVisible) : ''}<span class="graph" style="width:${width}px">${drawing}</span><span class="subject" title="${escape(subject)}">${escape(subject)}</span><span class="labels">${renderLabels(key, current)}</span><span class="signature">${renderSignature(key)}</span><span class="author" title="${escape(`${author} <${email}>`)}">${escape(author)}</span><span class="time">${formatTime(time)}</span>
  </div>`;
}

function requestSignatures(first, last) {
  clearTimeout(signatureTimer);
  signatureTimer = setTimeout(() => {
    const unknown = commits.slice(first, last).filter((commit) => !signatures.has(keyOf(commit)));
    if (!unknown.length) return;
    for (const commit of unknown) signatures.set(keyOf(commit), undefined);
    vscode.postMessage({ type: 'signatures', commits: unknown.map(({ root, sha }) => ({ root, sha })) });
  }, 100);
}

function renderList() {
  $('canvas').style.height = `${commits.length * ROW_HEIGHT}px`;
  const first = Math.max(0, Math.floor(list.scrollTop / ROW_HEIGHT) - 10);
  const last = Math.min(commits.length, Math.ceil((list.scrollTop + list.clientHeight) / ROW_HEIGHT) + 10);
  const firstVisible = Math.floor(list.scrollTop / ROW_HEIGHT);
  let html = '';
  for (let index = first; index < last; index++) html += renderRow(index, firstVisible);
  $('rows').innerHTML = html;
  list.setAttribute('aria-activedescendant', indexByKey.has(selected) ? `row-${indexByKey.get(selected)}` : '');
  requestSignatures(first, last);
  if (isIdle && !isDone && last > commits.length - 100) {
    setIdle(false);
    vscode.postMessage({ type: 'more' });
  }
}

function statusText() {
  if (!state.repositories.length) return 'Open a folder with a Git repository to see its log';
  const count = `${commits.length.toLocaleString()} commits`;
  if (isDone) return commits.length ? count : state.isFlat ? 'No commits match the filter' : 'No commits yet';
  if (!isIdle) return state.isFlat ? `Searching the whole history, ${count} so far...` : 'Loading...';
  return `${count} loaded, scroll for more`;
}

function setIdle(value) {
  isIdle = value;
  $('progress').classList.toggle('active', !value);
  $('status').textContent = statusText();
}

function addCommits(message) {
  if (message.reset) {
    isFlat = state.isFlat;
    commits = [];
    rows = [];
    indexByKey = new Map();
    graph = new Graph();
    if (!message.keepScroll) list.scrollTop = 0;
  }
  for (const commit of message.commits) {
    const key = keyOf(commit);
    indexByKey.set(key, commits.length);
    commits.push(commit);
    if (!isFlat) rows.push(graph.add({ sha: key, parents: commit.parents.map((sha) => keyOf({ root: commit.root, sha })) }));
  }
  isDone = message.isDone;
  setIdle(message.isIdle);
  renderList();
}

function select(index) {
  const commit = commits[Math.max(0, Math.min(index, commits.length - 1))];
  if (!commit) return;
  selected = keyOf(commit);
  const top = indexByKey.get(selected) * ROW_HEIGHT;
  if (top < list.scrollTop) list.scrollTop = top;
  if (top + ROW_HEIGHT > list.scrollTop + list.clientHeight) list.scrollTop = top + ROW_HEIGHT - list.clientHeight;
  renderList();
  clearTimeout(selectTimer);
  selectTimer = setTimeout(() => vscode.postMessage({ type: 'select', root: commit.root, sha: commit.sha }), 80);
}

function renderFiles() {
  const { changes } = details;
  const isOpen = (key) => !details.closed.has(key);
  const renderItem = (change, label, depth) => {
    const index = changes.indexOf(change);
    const from = change.oldPath === change.path ? '' : `from ${change.oldPath}`;
    return `<div class="node file status-${change.status}" role="treeitem" tabindex="0" data-file="${index}" style="--depth:${depth}" title="${escape(change.path)}">${icon('file')}<span class="label">${escape(label)}</span><span class="dim">${escape(from)}</span></div>`;
  };
  const shown = changes.slice(0, MAX_FILES);
  const summary = `<div class="summary">${changes.length} ${changes.length === 1 ? 'file' : 'files'} changed${shown.length < changes.length ? `, first ${MAX_FILES} shown` : ''}</div>`;
  $('files').innerHTML = summary + renderTree(buildTree(shown, ({ path }) => path), { key: '', depth: 0, isOpen, renderItem });
}

function renderDetails() {
  const { root, sha, author, email, time, committer, committerEmail, commitTime, message, containing } = details;
  const [subject, ...body] = message.split('\n');
  const committed = committer === author && committerEmail === email ? '' : `<div class="dim">committed by ${escape(committer)} &lt;${escape(committerEmail)}&gt; on ${formatTime(commitTime)}</div>`;
  const branches = containing ? `In ${containing.length} ${containing.length === 1 ? 'branch' : 'branches'}: ${escape(containing.slice(0, 20).join(', '))}${containing.length > 20 ? '...' : ''}` : 'Looking up branches...';
  const signature = signatures.get(keyOf(details));
  const signed = signature ? `<div class="signature">${renderSignature(keyOf(details))} ${escape(describeSignature(signature).replaceAll('\n', '. '))}</div>` : '';
  const repository = hasManyRoots() ? `<div class="dim">Repository: ${escape(repositoryByRoot.get(root)?.name ?? root)}</div>` : '';
  $('message').innerHTML = `<div class="title">${escape(subject)}</div><pre>${escape(body.join('\n').trim())}</pre><div><code>${sha.slice(0, 8)}</code> ${escape(author)} <span class="dim">&lt;${escape(email)}&gt;</span> on ${formatTime(time)}</div>${committed}${renderDetailLabels(details)}${signed}${repository}<div class="dim">${branches}</div>`;
}

const handlers = {
  state(message) {
    state = message;
    refsByKey = new Map();
    repositoryByRoot = new Map(state.repositories.map((repository, index) => [repository.root, { ...repository, index }]));
    for (const { root, refs } of state.repositories) {
      for (const ref of refs.refs) {
        const key = keyOf({ root, sha: ref.sha });
        refsByKey.set(key, [...(refsByKey.get(key) ?? []), ref]);
      }
    }
    const longest = Math.max(0, ...state.repositories.map(({ name }) => name.length));
    document.body.style.setProperty('--root-width', `${Math.min(longest, 22) + 2}ch`);
    renderBranches();
    renderFilters();
    if (details) renderDetails();
    if (!$('path-menu').hidden) renderPathMenu();
    isDone = false;
    setIdle(false);
  },
  commits: addCommits,
  reveal(commit) {
    const index = indexByKey.get(keyOf(commit));
    list.scrollTop = index * ROW_HEIGHT - list.clientHeight / 2;
    select(index);
  },
  details(message) {
    if (keyOf(message.details) !== selected) return;
    details = { ...message.details, closed: new Set() };
    renderFiles();
    renderDetails();
  },
  containing({ branches, ...commit }) {
    if (!details || keyOf(details) !== keyOf(commit)) return;
    details.containing = branches;
    renderDetails();
  },
  signatures(message) {
    for (const signature of message.signatures) signatures.set(keyOf({ root: message.root, sha: signature.sha }), signature);
    if (!message.signatures.length) return;
    renderList();
    if (details) renderDetails();
  },
  verifyAgain: () => signatures.clear(),
  error({ message }) {
    addCommits({ reset: true, commits: [], isDone: true });
    setIdle(true);
    $('status').textContent = message;
  },
};

window.addEventListener('message', ({ data }) => handlers[data.type]?.(data));

const CLEARED = {
  branch: { branch: '', branchRoot: '' },
  author: { author: '' },
  date: { since: '', until: '' },
  path: { path: '', pathRoot: '', hiddenRoots: [] },
};

function applyFilter(filter) {
  clearTimeout(searchTimer);
  searchTimer = undefined;
  vscode.postMessage({ type: 'filter', filter: { text: $('text').value, ...filter } });
}

function searchText() {
  if ($('text').value !== (state.filter.text ?? '')) applyFilter({});
}

list.addEventListener('scroll', renderList);
new ResizeObserver(renderList).observe(list);
list.addEventListener('mousedown', ({ target }) => {
  if (target.closest('.root')) {
    layout.hideRootNames = !layout.hideRootNames;
    return saveLayout();
  }
  const row = target.closest('.row');
  if (row) select(Number(row.dataset.index));
});
list.addEventListener('keydown', (event) => {
  const page = Math.floor(list.clientHeight / ROW_HEIGHT) - 1;
  const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity }[event.key];
  if (!step) return;
  event.preventDefault();
  select((indexByKey.get(selected) ?? -1) + step);
});

$('text').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(searchText, 400);
});
$('text').addEventListener('keydown', ({ key }) => {
  if (key === 'Escape') $('text').value = '';
  if (key === 'Escape' || key === 'Enter') searchText();
});
$('branch-search').addEventListener('input', renderBranches);

document.addEventListener('click', ({ target }) => {
  const button = target.closest('button');
  const { option, pick, clear, direct, toggleRoot: root } = button?.dataset ?? {};
  if (button?.id === 'hide-branches' || button?.id === 'branches-stripe') {
    layout.hideBranches = !layout.hideBranches;
    saveLayout();
    $(layout.hideBranches ? 'branches-stripe' : 'hide-branches').focus();
  }
  if (root) return toggleRoot(root);
  const opensMenu = pick === 'path' && !direct;
  togglePathMenu(opensMenu && $('path-menu').hidden, button);
  if (opensMenu) return;
  if (option) applyFilter({ [option]: !state.filter[option] });
  if (pick) vscode.postMessage({ type: 'pick', kind: pick });
  if (clear) applyFilter(CLEARED[clear]);

  const node = target.closest('.node');
  if (node) activate(node);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') togglePathMenu(false);
  const node = event.target.closest?.('.node');
  if (!node) return;
  const sibling = { ArrowDown: 'nextElementSibling', ArrowUp: 'previousElementSibling' }[event.key];
  if (sibling) node[sibling]?.focus();
  if (event.key === 'Enter' || event.key === ' ') activate(node);
  if (sibling || event.key === ' ') event.preventDefault();
});

function fileContext(index) {
  const { root, sha, parents, changes } = details;
  return { ...changes[index], root, sha, parent: parents[0] ?? '' };
}

function menuFor(target) {
  const row = target.closest('.row') ?? (target === list ? $(`row-${indexByKey.get(selected)}`) : null);
  if (row) {
    const commit = commits[row.dataset.index];
    return commitMenu(commit, repositoryByRoot.get(commit.root).refs, refsByKey.get(keyOf(commit)) ?? []);
  }
  const { root, ref: name, file } = target.closest('.node')?.dataset ?? {};
  if (file) return fileMenu(fileContext(file));
  const refs = repositoryByRoot.get(root)?.refs;
  const ref = refs?.refs.find((other) => other.name === name);
  return ref && branchMenu(root, refs, ref);
}

document.body.addEventListener('contextmenu', (event) => {
  const { target, clientX, clientY } = event;
  if (target.closest('.context-menu')) return event.preventDefault();
  const menu = menuFor(target);
  if (!menu) return;
  event.preventDefault();
  openMenu(menu, clientX, clientY, ({ action, context }) => vscode.postMessage({ type: 'action', action, context }));
});

function activate(node) {
  const { key, ref, root, file } = node.dataset;
  const tree = node.parentElement;
  const position = [...tree.children].indexOf(node);
  if (ref) applyFilter(node.ariaSelected === 'true' ? CLEARED.branch : { branch: ref, branchRoot: root });
  if (file) {
    vscode.postMessage({ type: 'action', action: 'file.diff', context: fileContext(file) });
  }
  if (key === undefined) return;
  if (tree.id === 'files') {
    if (!details.closed.delete(key)) details.closed.add(key);
    renderFiles();
  } else {
    layout.toggled = layout.toggled.includes(key) ? layout.toggled.filter((other) => other !== key) : [...layout.toggled, key];
    saveLayout();
    renderBranches();
  }
  tree.children[position]?.focus();
}

document.addEventListener('pointerdown', (event) => {
  const { size, sign } = event.target.dataset;
  if (!size) return;
  const axis = event.target.classList.contains('horizontal') ? 'clientY' : 'clientX';
  const start = event[axis];
  const initial = layout[size];
  event.target.setPointerCapture(event.pointerId);
  event.target.onpointermove = (move) => {
    layout[size] = Math.max(80, initial + (move[axis] - start) * Number(sign));
    saveLayout();
  };
  event.target.onpointerup = () => (event.target.onpointermove = null);
});

saveLayout();
vscode.postMessage({ type: 'ready' });
