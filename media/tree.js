export const escape = (value) => String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export const icon = (name, className = '') => `<i class="codicon codicon-${name} ${className}"></i>`;

export function buildTree(items, pathOf) {
  const root = { folders: new Map(), items: [] };
  for (const item of items) {
    const parts = pathOf(item).split('/');
    const label = parts.pop();
    let node = root;
    for (const part of parts) {
      if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), items: [] });
      node = node.folders.get(part);
    }
    node.items.push({ item, label });
  }
  return root;
}

function mergeSingleFolders(name, node) {
  while (!node.items.length && node.folders.size === 1) {
    const [[child, next]] = node.folders;
    name += `/${child}`;
    node = next;
  }
  return [name, node];
}

export function renderFolder({ key, label, depth, isOpen, content, detail = '', iconName = 'folder', style = '' }) {
  const row = `<div class="node folder" role="treeitem" aria-expanded="${isOpen}" tabindex="0" data-key="${escape(key)}" style="--depth:${depth};${style}">${icon(isOpen ? 'chevron-down' : 'chevron-right')}${icon(iconName)}<span class="label">${escape(label)}</span><span class="dim">${escape(detail)}</span></div>`;
  return row + (isOpen ? content() : '');
}

export function renderTree(node, { key, depth, isOpen, renderItem }) {
  const folders = [...node.folders].map(([name, child]) => {
    const [label, merged] = mergeSingleFolders(name, child);
    const folderKey = `${key}/${label}`;
    return renderFolder({
      key: folderKey,
      label,
      depth,
      isOpen: isOpen(folderKey),
      content: () => renderTree(merged, { key: folderKey, depth: depth + 1, isOpen, renderItem }),
    });
  });
  return folders.join('') + node.items.map(({ item, label }) => renderItem(item, label, depth)).join('');
}
