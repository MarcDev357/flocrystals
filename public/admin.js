// Back office helpers. Pages also work without this file.
(() => {
  'use strict';
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  document.querySelector('[data-focus]')?.focus();
  $$('[data-confirm]').forEach((b) => b.addEventListener('click', (e) => { if (!confirm(b.dataset.confirm)) e.preventDefault(); }));
  $$('form').forEach((f) => f.addEventListener('submit', (e) => { if (e.defaultPrevented) return; if (f.dataset.sent) return e.preventDefault(); f.dataset.sent = '1'; f.dataset.dirty = ''; if (f.enctype === 'multipart/form-data' && e.submitter) { e.submitter.dataset.label = e.submitter.textContent; e.submitter.textContent = 'Saving…'; } }));
  addEventListener('pageshow', (e) => { if (e.persisted) $$('form').forEach((f) => { delete f.dataset.sent; $$('[data-label]', f).forEach((b) => { b.textContent = b.dataset.label; }); }); });
  $$('form[data-guard]').forEach((f) => f.addEventListener('input', () => { f.dataset.dirty = '1'; }));
  addEventListener('beforeunload', (e) => { if ($$('form[data-guard]').some((f) => f.dataset.dirty)) e.preventDefault(); });

  $$('[data-rows]').forEach((set) => {
    const add = set.querySelector('[data-row-add]'), tpl = set.querySelector('template'), max = Number(set.dataset.max); let n = 500; add.hidden = false;
    const wire = (row) => { const x = row.querySelector('[data-row-remove]'); if (x) { x.hidden = false; x.addEventListener('click', () => { row.remove(); add.focus(); add.hidden = false; set.closest('form').dataset.dirty = '1'; }); } };
    $$('.row', set).forEach(wire);
    add.addEventListener('click', () => { const w = document.createElement('div'); w.innerHTML = tpl.innerHTML.replace(/999/g, String(n++)); const row = w.firstElementChild; tpl.before(row); wire(row); row.querySelector('input:not([type=hidden]),select')?.focus(); if ($$('.row', set).length >= max) add.hidden = true; });
  });

  const type = document.querySelector('[data-types]');
  if (type) { const show = () => { $$('[data-for]').forEach((d) => { d.hidden = !d.dataset.for.split(' ').includes(type.value); }); document.querySelector('[data-type-hint]').hidden = !!type.value; }; type.addEventListener('change', show); show(); }

  $$('[data-filter]').forEach((i) => i.addEventListener('input', () => { const w = i.value.toLowerCase().split(/\s+/).filter(Boolean); $$(i.dataset.filter).forEach((li) => { li.hidden = !w.every((x) => li.dataset.text.includes(x)); }); }));

  $$('[data-sortable]').forEach((list) => {
    let drag; list.addEventListener('dragstart', (e) => { drag = e.target.closest('li'); drag?.classList.add('dragging'); });
    list.addEventListener('dragover', (e) => { if (!drag) return; e.preventDefault(); const li = e.target.closest('li'); if (!li || li === drag || li.parentNode !== list) return; const r = li.getBoundingClientRect(); li[e.clientY > r.top + r.height / 2 ? 'after' : 'before'](drag); });
    list.addEventListener('dragend', () => { drag?.classList.remove('dragging'); drag = null; list.closest('form').dataset.dirty = '1'; });
  });
})();
