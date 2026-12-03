/* Cafresco customer screen: mirrors the POS ticket, then shows the order board as sticky notes. */
(function () {
  'use strict';
  const { esc, peso } = CF;
  const root = document.getElementById('root');
  const KEY = 'cf_screen_token';
  let token = null;
  try { token = localStorage.getItem(KEY); } catch (e) { /* ignore */ }
  let timer = null, last = '', lastQr = '';

  async function call(path, body) {
    const headers = { 'X-Requested-With': 'cafresco' };
    if (token) headers['X-Screen-Token'] = token;
    if (body) headers['Content-Type'] = 'application/json';
    const r = await fetch('api/' + path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, credentials: 'omit' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || 'Something went wrong'); e.status = r.status; throw e; }
    return d;
  }

  function pairView(msg) {
    clearTimeout(timer);
    root.innerHTML = `<div class="cd-pair">
      <div class="brand" style="font-size:1.6rem">Cafresco<small>Customer screen</small></div>
      <p>On the POS, tap <b>Customer screen</b> to get a 6-digit code, then enter it here.</p>
      ${msg ? `<div class="notice bad">${esc(msg)}</div>` : ''}
      <form id="pf"><input id="code" inputmode="numeric" maxlength="6" pattern="\\d{6}" placeholder="000000" autocomplete="one-time-code" required class="mono">
      <button class="btn clay block big">Pair this screen</button></form></div>`;
    const f = document.getElementById('pf');
    document.getElementById('code').focus();
    f.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await call('screen/pair', { code: document.getElementById('code').value });
        token = r.token;
        try { localStorage.setItem(KEY, token); } catch (err) { /* ignore */ }
        tick();
      } catch (err) { pairView(err.message); }
    };
  }

  const clock = () => new Date().toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
  const tilt = (i) => [-2.5, 1.8, -1.2, 2.6, -2, 1.1, -0.8, 2.2][i % 8];
  const COLORS = ['#fff3b0', '#ffd6e0', '#d7ecff', '#e4f5d4', '#ffe2c6', '#eadcff'];

  function note(n, i) {
    return `<div class="sticky ${n.status}" style="--tilt:${tilt(i)}deg;--note:${n.status === 'ready' ? '#d9f2cf' : COLORS[i % COLORS.length]}">
      <div class="tape"></div>
      <div class="row" style="justify-content:space-between;align-items:baseline"><b class="lbl">${esc(n.label)}</b><span class="tp">${esc(n.type)}</span></div>
      ${n.name ? `<div class="who">${esc(n.name)}</div>` : ''}
      <ul>${n.items.slice(0, 6).map((it) => `<li>${it.qty}× ${esc(it.name)}${it.variant ? ` <small>${esc(it.variant)}</small>` : ''}</li>`).join('')}${n.items.length > 6 ? `<li><small>+${n.items.length - 6} more</small></li>` : ''}</ul>
      ${n.status === 'ready' ? '<div class="stamp-ready">READY</div>' : ''}
    </div>`;
  }

  function board(d) {
    const prep = d.queue.filter((n) => n.status === 'preparing');
    const ready = d.queue.filter((n) => n.status === 'ready');
    return `<div class="cd-board">
      <header class="cd-top"><div class="brand">${esc(d.store.name)}<small>Order board</small></div><div class="mono cd-clock">${clock()}</div></header>
      <div class="cd-cols">
        <section><h2>☕ Preparing <span class="mono">${prep.length}</span></h2><div class="notes">${prep.map(note).join('') || '<div class="cd-empty">No orders in the works. Order at the counter!</div>'}</div></section>
        <section class="readycol"><h2>✓ Ready <span class="mono">${ready.length}</span></h2><div class="notes">${ready.map((n, i) => note(n, i + 3)).join('') || '<div class="cd-empty">Ready orders show up here.</div>'}</div></section>
      </div></div>`;
  }

  function ticket(s) {
    const charging = s.phase === 'charging';
    return `<div class="cd-ticket">
      <header class="cd-top"><div class="brand">Cafresco<small>${charging ? 'Almost done!' : 'Please check your order'}</small></div><div class="mono cd-clock">${clock()}</div></header>
      <div class="cd-split">
        <section class="cd-lines">
          <div class="label">${s.type === 'dine_in' ? 'Dine in' : 'Take out'}${s.customer ? ' · ' + esc(s.customer) : ''}</div>
          ${s.lines.map((l) => `<div class="cd-line"><b class="q mono">${l.qty}×</b><div class="grow"><b>${esc(l.name)}</b>${l.variant ? ` <span>${esc(l.variant)}</span>` : ''}${l.addons ? `<div class="small muted">+ ${esc(l.addons)}</div>` : ''}</div><b class="mono">${peso(l.amount)}</b></div>`).join('')
            || '<div class="cd-empty">Your items will show here.</div>'}
        </section>
        <aside class="cd-total">
          ${s.discount ? `<div class="row" style="justify-content:space-between"><span>Subtotal</span><span class="mono">${peso(s.subtotal)}</span></div><div class="row" style="justify-content:space-between"><span>Discount</span><span class="mono">−${peso(s.discount)}</span></div>` : ''}
          <div class="label">Total</div><div class="big mono">${peso(s.total)}</div>
          ${charging && s.method === 'gcash' && s.gcash ? `<div class="gqr"><div class="gqr-code" id="cdqr"></div><div>Scan with GCash. The amount is already filled in.</div></div>` : ''}
          ${charging && s.method === 'cash' ? '<div class="cd-hint">💵 Paying in cash</div>' : ''}
          ${s.stamps ? `<div class="cd-stamps">☕ ${esc(s.stamps)}</div>` : ''}
          ${!charging ? '<div class="cd-hint">Tell us if anything looks wrong 🙂</div>' : ''}
        </aside>
      </div></div>`;
  }

  function thanks(s) {
    return `<div class="cd-thanks"><div class="tick">✓</div><h1>Thank you${s.customer ? ', ' + esc(s.customer.split(' ')[0]) : ''}!</h1>
      <div class="mono code">${esc(s.code || '')}</div>
      ${s.method === 'cash' && s.change ? `<div class="chg">Your change: <b class="mono">${peso(s.change)}</b></div>` : ''}
      ${s.stamps ? `<div class="cd-stamps">☕ ${esc(s.stamps)}</div>` : ''}
      <p>We're making it now. Watch for your number on the board.</p></div>`;
  }

  async function tick() {
    clearTimeout(timer);
    if (!token) { pairView(); return; }
    let d;
    try { d = await call('screen/state'); }
    catch (e) {
      if (e.status === 401) { try { localStorage.removeItem(KEY); } catch (err) { /* ignore */ } token = null; pairView('This screen was unpaired. Enter a new code.'); return; }
      timer = setTimeout(tick, 5000); return;
    }
    const s = d.screen || { phase: 'idle' };
    s.gcash = d.store.gcash_qr_payload;
    let html, fast = false;
    if ((s.phase === 'cart' || s.phase === 'charging') && s.lines && s.lines.length) { html = ticket(s); fast = true; }
    else if (s.phase === 'done' && d.now - s.at < 12) { html = thanks(s); fast = true; }
    else html = board(d);
    const sig = html.replace(/<div class="mono cd-clock">[^<]*<\/div>/, '');
    if (sig !== last) {
      last = sig;
      root.innerHTML = html;
      const qr = document.getElementById('cdqr');
      if (qr && CF.gcashQR) { qr.dataset.gqr = s.gcash; qr.dataset.amt = Number(s.total).toFixed(2); CF.gcashQR.render(root); }
    } else { const c = root.querySelector('.cd-clock'); if (c) c.textContent = clock(); }
    timer = setTimeout(tick, fast ? 1200 : 3000);
  }

  // Keep the screen awake where the browser allows it.
  async function wake() { try { if ('wakeLock' in navigator) await navigator.wakeLock.request('screen'); } catch (e) { /* ignore */ } }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { wake(); tick(); } });
  document.addEventListener('click', () => { if (document.documentElement.requestFullscreen && !document.fullscreenElement && token) document.documentElement.requestFullscreen().catch(() => {}); });
  wake();
  tick();
})();
