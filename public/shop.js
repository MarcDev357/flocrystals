// Small helpers. Everything on the storefront also works without this file.
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  document.documentElement.classList.add('js');
  $('[data-focus]')?.focus();
  $$('[data-autosubmit]').forEach((el) => el.addEventListener('change', () => el.form.requestSubmit(el.type === 'number' ? el.form.querySelector('[value=update]') : undefined)));
  // One press per form; the page is shown fresh when someone comes back to it.
  $$('form[data-once]').forEach((f) => f.addEventListener('submit', (e) => { if (f.dataset.sent) return e.preventDefault(); f.dataset.sent = '1'; }));
  addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
  const menu = $('.menu');
  if (menu) { document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu.open) { menu.open = false; $('summary', menu).focus(); } }); document.addEventListener('click', (e) => { if (menu.open && !menu.contains(e.target)) menu.open = false; }); }

  const gallery = $('[data-gallery]');
  if (gallery) { const main = $('.main-photo', gallery), links = $$('[data-photo]', gallery);
    links.forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); main.srcset = a.dataset.srcset; main.src = `/media/${a.dataset.photo}-400.webp`; main.alt = a.dataset.alt; links.forEach((x) => x.removeAttribute('aria-current')); a.setAttribute('aria-current', 'true'); })); }

  const form = $('[data-add]');
  if (form) {
    const qty = $('#qty', form), msg = $('[data-add-msg]', form), stock = $('[data-stock]', form), price = $('[data-price]');
    const clamp = () => { if (qty) qty.value = Math.min(Math.max(1, parseInt(qty.value, 10) || 1), Number(qty.max) || 10); };
    $$('[data-step]', form).forEach((b) => { b.hidden = false; b.addEventListener('click', () => { qty.value = Number(qty.value) + Number(b.dataset.step); clamp(); }); });
    $$('input[name=variant][data-price]', form).forEach((r) => r.addEventListener('change', () => {
      price.textContent = r.dataset.price; if (r.dataset.was) { const s = document.createElement('s'); s.textContent = r.dataset.was; price.append(' ', s); }
      const left = r.dataset.left === '' ? 99 : Number(r.dataset.left); if (qty) { qty.max = Math.min(10, left); clamp(); } if (stock) stock.textContent = left <= 3 ? `Only ${left} left` : '';
    }));
    form.addEventListener('submit', async (e) => {
      if (!qty) return; e.preventDefault(); clamp(); const btn = $('.btn', form); if (btn.getAttribute('aria-disabled')) return; btn.setAttribute('aria-disabled', 'true');
      try {
        const r = await fetch('/bag/add', { method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams(new FormData(form)) }), j = await r.json();
        msg.className = `msg ${j.ok ? 'ok' : 'error'}`; msg.textContent = j.text; msg.hidden = false;
        if (j.ok) { const a = document.createElement('a'); a.href = '/bag'; a.textContent = 'See your bag'; msg.append(' ', a); const bag = $('[data-bag]'), c = $('[data-bag-count]'); c.textContent = j.count; c.hidden = false; bag.setAttribute('aria-label', `Shopping bag, ${j.count} ${j.count === 1 ? 'item' : 'items'}`); }
      } catch { form.submit(); } finally { btn.removeAttribute('aria-disabled'); }
    });
  }

  const address = $('[data-address]');
  if (address) { const show = () => { const m = $('[data-method]:checked'); address.hidden = !!m && m.dataset.method === 'pickup'; }; $$('[data-method]').forEach((r) => r.addEventListener('change', show)); $$('[data-nojs]').forEach((x) => { x.hidden = true; }); show(); }

  const poll = $('[data-poll]');
  if (poll) { let n = 0; const ask = async () => { try { const j = await (await fetch(poll.dataset.poll)).json(); if (j.done) return location.reload(); } catch { /* try again */ } if (++n < 40) setTimeout(ask, n < 10 ? 2000 : 5000); }; setTimeout(ask, 1500); }
})();
