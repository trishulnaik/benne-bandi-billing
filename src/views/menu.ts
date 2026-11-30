import { addMenuItem, deleteMenuItem, patchMenuItem } from '../cloud';
import { app } from '../state';
import { $, $in, esc, money, renderKeepingFocus, round2, toast } from '../util';

export function renderMenu() {
  const html = !app.menuLoaded ? '<p class="muted">Loading…</p>' : app.menu.length ? app.menu.map(m => `
    <div class="menu-row ${m.active ? '' : 'off'}">
      <div class="menu-info">
        <input class="name-input" value="${esc(m.name)}" data-name="${m.id}" maxlength="40" aria-label="Item name">
        <small>${m.active ? 'Active' : 'Hidden'}</small>
      </div>
      <input class="rate-input" type="number" inputmode="decimal" min="0" step="any" value="${m.rate}" data-rate="${m.id}" aria-label="Rate">
      <button type="button" class="btn soft" data-toggle="${m.id}">${m.active ? 'Hide' : 'Show'}</button>
      <button type="button" class="icon-btn" data-del="${m.id}" aria-label="Delete ${esc(m.name)}" title="Delete">✕</button>
    </div>`).join('') : '<p class="muted">No items yet.</p>';
  renderKeepingFocus($('#menuList'), html);
}

export function bindMenu() {
  const list = $('#menuList');
  list.addEventListener('change', e => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.rate) {
      const m = app.menu.find(x => x.id === t.dataset.rate); const v = parseFloat(t.value);
      if (!m) return;
      if (!(v >= 0)) { t.value = String(m.rate); toast('Enter a valid rate', 2000, true); return; }
      patchMenuItem(m.id, { rate: round2(v) }); toast(`${m.name}: ₹${money(v)} (all devices)`);
    } else if (t.dataset.name) {
      const m = app.menu.find(x => x.id === t.dataset.name); const v = t.value.trim();
      if (!m) return;
      if (!v) { t.value = m.name; return; }
      patchMenuItem(m.id, { name: v }); toast('Name updated');
    }
  });
  list.addEventListener('keydown', e => { const t = e.target as HTMLElement; if (e.key === 'Enter' && t.matches('input')) t.blur(); });
  list.addEventListener('click', e => {
    const t = e.target as HTMLElement;
    const tg = t.closest<HTMLElement>('[data-toggle]'), del = t.closest<HTMLElement>('[data-del]');
    if (tg) { const m = app.menu.find(x => x.id === tg.dataset.toggle); if (m) patchMenuItem(m.id, { active: !m.active }); }
    if (del) {
      const m = app.menu.find(x => x.id === del.dataset.del);
      if (m && confirm(`Delete "${m.name}" from the menu on ALL devices?\n(Old bills keep their items.)`)) deleteMenuItem(m.id);
    }
  });
  $('#addItemForm').addEventListener('submit', e => {
    e.preventDefault();
    const name = $in('#newName').value.trim(), rate = parseFloat($in('#newRate').value);
    if (!name || !(rate >= 0)) { toast('Enter item name and rate', 2000, true); return; }
    if (app.menu.some(m => m.name.toLowerCase() === name.toLowerCase())) { toast('That item already exists', 2000, true); return; }
    addMenuItem(name, round2(rate));
    $in('#newName').value = ''; $in('#newRate').value = ''; toast(`Added ${name}`);
  });
}
