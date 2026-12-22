import { escape, icon } from './tree.js';

const MARGIN = 4;
let layers = [];
let returnFocus;
let onPick;

function place(element, left, top, anchor) {
  const { offsetWidth: width, offsetHeight: height } = element;
  const isOverflowing = left + width > innerWidth - MARGIN;
  const x = isOverflowing && anchor ? anchor.left - width : left;
  element.style.left = `${Math.max(MARGIN, Math.min(x, innerWidth - width - MARGIN))}px`;
  element.style.top = `${Math.max(MARGIN, Math.min(top, innerHeight - height - MARGIN))}px`;
}

function addLayer(groups, left, top, anchor) {
  const items = groups.flat();
  const element = document.createElement('div');
  element.className = 'menu context-menu';
  element.setAttribute('role', 'menu');
  element.innerHTML = groups
    .map((group) => group.map((item) => `<button role="menuitem" data-item="${items.indexOf(item)}" title="${escape(item.title ?? '')}" ${item.groups ? 'aria-haspopup="true"' : ''}><span>${escape(item.label)}</span>${item.groups ? icon('chevron-right') : ''}</button>`).join(''))
    .join('<hr>');
  document.body.append(element);
  layers.push({ element, items });
  place(element, left, top, anchor);
}

function trimLayers(count) {
  for (const { element } of layers.splice(count)) element.remove();
}

function find(target) {
  const button = target.closest?.('.context-menu button');
  const depth = layers.findIndex(({ element }) => element.contains(button));
  return depth < 0 ? undefined : { button, depth, item: layers[depth].items[button.dataset.item] };
}

function openSubmenu({ button, depth, item }) {
  if (layers[depth + 1]?.owner === button) return;
  trimLayers(depth + 1);
  if (!item.groups) return;
  const anchor = button.getBoundingClientRect();
  addLayer(item.groups, anchor.right, anchor.top - 5, anchor);
  layers.at(-1).owner = button;
}

export function closeMenu() {
  if (!layers.length) return;
  trimLayers(0);
  returnFocus?.focus();
}

export function openMenu(groups, left, top, pick) {
  if (!layers.length) returnFocus = document.activeElement;
  trimLayers(0);
  onPick = pick;
  addLayer(groups.filter((group) => group.length), left, top);
  layers[0].element.firstElementChild.focus();
}

document.addEventListener('mouseover', ({ target }) => {
  const found = find(target);
  if (!found) return;
  found.button.focus();
  openSubmenu(found);
});

document.addEventListener(
  'click',
  (event) => {
    const found = find(event.target);
    if (!found) return;
    event.stopPropagation();
    if (found.item.groups) return openSubmenu(found);
    closeMenu();
    onPick(found.item);
  },
  true
);

document.addEventListener('pointerdown', ({ target }) => !target.closest('.context-menu') && closeMenu(), true);
window.addEventListener('blur', closeMenu);

document.addEventListener(
  'keydown',
  (event) => {
    if (!layers.length) return;
    const found = find(event.target);
    const { key } = event;
    if (key === 'Escape') closeMenu();
    else if (!found) return;
    else if (key === 'ArrowDown' || key === 'ArrowUp') {
      const buttons = [...layers[found.depth].element.querySelectorAll('button')];
      buttons.at((buttons.indexOf(found.button) + (key === 'ArrowDown' ? 1 : -1)) % buttons.length).focus();
    } else if ((key === 'ArrowRight' || key === 'Enter') && found.item.groups) {
      openSubmenu(found);
      layers[found.depth + 1].element.querySelector('button').focus();
    } else if (key === 'ArrowLeft' && found.depth) {
      const { owner } = layers[found.depth];
      trimLayers(found.depth);
      owner.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  },
  true
);
