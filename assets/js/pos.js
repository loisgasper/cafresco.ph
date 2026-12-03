/* Cafresco POS: in-store sales for the owner, in the same look as the menu. Prints to the receipt printer. */
(function () {
  'use strict';
  const { api, esc, peso, $, $$, toast, modal, busy, fmtDate } = CF;
  const T = { lines: [], customer: null, type: 'take_out' };
  const KEY = 'cf_pos_ticket';
  try { Object.assign(T, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { /* ignore */ }
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(T)); } catch (e) { /* ignore */ } };
  const P = () => CF.printer;
  let ctx = null; // { view, menu, openProduct, setNav }
  let cat = 'all', q = '';

  const total = () => T.lines.reduce((s, l) => s + l.unit * l.qty, 0);
  const count = () => T.lines.reduce((s, l) => s + l.qty, 0);
  const sig = (l) => JSON.stringify([l.product_id, l.variant_id, l.addon_ids.slice().sort(), l.note || '']);

  // ---------- Customer screen (tablet) ----------
  let pushT = null, extra = {}, doneAt = 0;
  function push(phase, more = {}) {
    const ph = phase || (T.lines.length ? 'cart' : 'idle');
    if (ph === 'done') doneAt = Date.now();
    else if (ph === 'idle' && Date.now() - doneAt < 12000) return; // keep the thank-you up
    extra = more;
    clearTimeout(pushT);
    const c = T.customer;
    const body = Object.assign({
        phase: ph, type: T.type, customer: c ? c.name.split(' ')[0] : '',
        stamps: c ? `${c.on_card}/${c.card_size} on your Cup Club card` : '',
        lines: T.lines.map((l) => ({ name: l.name, variant: l.variant_name || '', addons: (l.addon_names || []).join(', '), qty: l.qty, amount: l.unit * l.qty })),
        subtotal: total(), discount: 0, total: total(),
      }, extra);
    pushT = setTimeout(() => { api('admin/pos/screen', { body }).catch(() => {}); }, ph === 'done' ? 0 : 250);
  }

  function addLine(item) {
    const s = sig(item);
    const same = T.lines.find((l) => sig(l) === s);
    if (same) same.qty = Math.min(50, same.qty + item.qty); else T.lines.push(item);
    keep(); renderTicket(); bump();
  }
  function bump() { const b = $('#posbar'); if (b) { b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); } }

  function tap(p) {
    if (!p.variants.length && !p.addon_groups.length) {
      addLine({ product_id: p.id, variant_id: null, addon_ids: [], qty: 1, note: '', name: p.name, variant_name: null, addon_names: [], unit: p.price });
      return;
    }
    // Only one size and no add-ons: add straight away.
    if (p.variants.length === 1 && !p.addon_groups.length) {
      const v = p.variants[0];
      addLine({ product_id: p.id, variant_id: v.id, addon_ids: [], qty: 1, note: '', name: p.name, variant_name: v.name, addon_names: [], unit: v.price });
      return;
    }
    ctx.openProduct(p.id, (item) => addLine(item));
  }

  // ---------- Screen ----------
  async function show(c) {
    ctx = c;
    const m = ctx.menu;
    const cats = [{ id: 'all', name: 'All' }, ...m.categories.filter((k) => m.products.some((p) => p.category_id === Number(k.id)))];
    if (m.products.some((p) => p.featured)) cats.splice(1, 0, { id: 'fav', name: '✿ Favorites' });
    ctx.view.innerHTML = `<div class="pos">
      <div class="wrap">
        <div class="poshead">
          <div><div class="label">Point of sale</div><h1>Counter</h1></div>
          <div class="row" style="gap:8px">
            <span class="poschip" id="todayChip">Today …</span>
            <button class="btn sm ghost" id="printChip"></button>
            <button class="btn sm ghost" id="queueBtn">📝 Queue</button>
            <button class="btn sm ghost" id="screenBtn">📺 Customer screen</button>
            <button class="btn sm ghost" id="salesBtn">Sales</button>
            <button class="btn sm" id="eodBtn">End of day</button>
          </div>
        </div>
        <div class="posgrid">
          <section>
            <div class="row" style="gap:8px;flex-wrap:nowrap;margin-bottom:4px"><input id="posq" type="search" placeholder="Search drinks and bakes" value="${esc(q)}" autocomplete="off"></div>
            <div class="cats" style="top:60px">${cats.map((k) => `<button data-pcat="${k.id}" class="${String(cat) === String(k.id) ? 'on' : ''}">${esc(k.name)}</button>`).join('')}</div>
            <div class="postiles" id="tiles"></div>
          </section>
          <aside class="ticket" id="ticket"></aside>
        </div>
      </div>
      <button class="posbar" id="posbar"><span>🧾 <b id="pbCount">0</b> items</span><b class="mono" id="pbTotal">₱0.00</b><span class="btn sm clay">View &amp; charge</span></button>
    </div>`;
    $$('[data-pcat]').forEach((b) => b.onclick = () => { cat = b.dataset.pcat; $$('[data-pcat]').forEach((x) => x.classList.toggle('on', x === b)); tiles(); });
    $('#posq').oninput = (e) => { q = e.target.value; tiles(); };
    $('#salesBtn').onclick = showSales;
    $('#queueBtn').onclick = showQueue;
    $('#screenBtn').onclick = showScreenPair;
    $('#eodBtn').onclick = () => showEod();
    $('#posbar').onclick = () => openTicketSheet();
    tiles(); renderTicket(); printChip(); today();
    if (P()) P().onChange(printChip);
  }

  function tiles() {
    const m = ctx.menu;
    const s = q.trim().toLowerCase();
    let list = m.products.filter((p) => cat === 'all' || (cat === 'fav' ? p.featured : p.category_id === Number(cat)));
    if (s) list = m.products.filter((p) => p.name.toLowerCase().includes(s));
    const from = (p) => p.variants.length ? Math.min(...p.variants.map((v) => v.price)) : p.price;
    $('#tiles').innerHTML = list.map((p) => `<button class="postile${p.sold_out ? ' soldout' : ''}" data-tid="${p.id}" ${p.sold_out ? 'disabled' : ''}>
        <span class="nm">${p.featured ? '<span class="fav">✿</span>' : ''}${esc(p.name)}</span>
        <span class="pr mono">${p.variants.length > 1 ? 'from ' : ''}${peso(from(p)).replace('.00', '')}</span>
        ${p.sold_out ? '<span class="tag">Sold out</span>' : ''}</button>`).join('') || '<div class="empty small">Nothing found.</div>';
    $$('[data-tid]').forEach((b) => b.onclick = () => tap(m.products.find((p) => p.id === Number(b.dataset.tid))));
  }

  function ticketHtml() {
    return `<div class="row" style="justify-content:space-between"><h2 style="margin:0">Ticket</h2>${T.lines.length ? '<button class="btn sm ghost" data-clear>Clear</button>' : ''}</div>
      <div class="seg" style="margin:12px 0">${[['take_out', 'Take out'], ['dine_in', 'Dine in']].map(([k, l]) => `<button data-otype="${k}" class="${T.type === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${T.customer ? `<div class="poscust"><span><b>👤 ${esc(T.customer.name)}</b><small>☕ ${T.customer.on_card}/${T.customer.card_size} on their card</small></span><button class="iconbtn" data-uncust aria-label="Remove customer">✕</button></div>`
        : '<button class="btn sm ghost block" data-cust style="margin-bottom:10px">👤 Add customer for Cup Club stamps</button>'}
      <div class="tlines">${T.lines.map((l, i) => `<div class="tline">
          <div class="grow"><b>${esc(l.name)}</b>${l.variant_name ? ` <span class="small">${esc(l.variant_name)}</span>` : ''}
            ${l.addon_names && l.addon_names.length ? `<div class="small muted">+ ${esc(l.addon_names.join(', '))}</div>` : ''}${l.note ? `<div class="small">“${esc(l.note)}”</div>` : ''}</div>
          <div class="qty sm"><button data-dq="${i}" data-d="-1" aria-label="Less">−</button><span>${l.qty}</span><button data-dq="${i}" data-d="1" aria-label="More">+</button></div>
          <b class="mono amt">${peso(l.unit * l.qty)}</b></div>`).join('') || '<div class="empty small">Tap items to add them.</div>'}</div>
      <div class="totals"><div class="grand"><span>Total</span><span>${peso(total())}</span></div></div>
      <button class="btn clay block big" data-charge ${T.lines.length ? '' : 'disabled'}>Charge ${peso(total())}</button>`;
  }
  function wireTicket(root, after) {
    $$('[data-dq]', root).forEach((b) => b.onclick = () => {
      const l = T.lines[Number(b.dataset.dq)];
      l.qty += Number(b.dataset.d);
      if (l.qty <= 0) T.lines.splice(Number(b.dataset.dq), 1);
      keep(); renderTicket(); if (after) after();
    });
    $$('[data-otype]', root).forEach((b) => b.onclick = () => { T.type = b.dataset.otype; keep(); renderTicket(); if (after) after(); });
    const cl = $('[data-clear]', root); if (cl) cl.onclick = () => { if (confirm('Clear this ticket?')) { T.lines = []; T.customer = null; keep(); renderTicket(); if (after) after(); } };
    const cu = $('[data-cust]', root); if (cu) cu.onclick = () => pickCustomer(after);
    const uc = $('[data-uncust]', root); if (uc) uc.onclick = () => { T.customer = null; keep(); renderTicket(); if (after) after(); };
    const ch = $('[data-charge]', root); if (ch) ch.onclick = () => charge();
  }
  let sheet = null, charging = false;
  function renderTicket() {
    const t = $('#ticket');
    if (t) { t.innerHTML = ticketHtml(); wireTicket(t); }
    if (sheet && document.body.contains(sheet.el)) { const c = $('.content', sheet.el); c.innerHTML = ticketHtml(); wireTicket(c, () => {}); }
    if (charging && !document.querySelector('#tend')) charging = false;
    if (!charging) push();
    const n = count();
    if ($('#pbCount')) { $('#pbCount').textContent = n; $('#pbTotal').textContent = peso(total()); $('#posbar').classList.toggle('hidden', !n); }
  }
  function openTicketSheet() {
    sheet = modal('Ticket', '');
    renderTicket();
  }

  // ---------- Customer (Cup Club) ----------
  function pickCustomer(after) {
    const m = modal('Add customer', `<input id="cq" type="search" placeholder="Name, mobile or email" autocomplete="off"><div id="cres" style="margin-top:12px"></div>
      <p class="small muted">Each drink on this sale adds a stamp to their Cup Club card.</p>`);
    let tm = null;
    $('#cq', m.el).focus();
    $('#cq', m.el).oninput = (e) => {
      clearTimeout(tm);
      tm = setTimeout(async () => {
        const { customers } = await api('admin/pos/customers?q=' + encodeURIComponent(e.target.value)).catch(() => ({ customers: [] }));
        $('#cres', m.el).innerHTML = customers.map((c) => `<button class="poscust pick" data-cid="${c.id}"><span><b>${esc(c.name)}</b><small>${esc(c.mobile || '')} · ☕ ${c.on_card}/${c.card_size}</small></span><span>Add</span></button>`).join('')
          || (e.target.value.length > 1 ? '<div class="small muted">No customer found. They can sign up on the website.</div>' : '');
        $$('[data-cid]', m.el).forEach((b) => b.onclick = () => { T.customer = customers.find((c) => c.id === Number(b.dataset.cid)); keep(); m.close(); renderTicket(); if (after) after(); });
      }, 250);
    };
  }

  // ---------- Charge ----------
  function charge() {
    if (!T.lines.length) return;
    if (sheet) { sheet.close(); sheet = null; }
    const st = { method: 'cash', discount: 0 };
    const html = `<div class="chargebig"><span class="label">Total</span><b class="mono" id="cTotal"></b></div>
      <div class="seg" style="margin:6px 0 14px">${[['cash', '💵 Cash'], ['gcash', '📱 GCash']].map(([k, l]) => `<button data-pm="${k}" class="${k === 'cash' ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div id="cashBox">
        <label class="field"><span>Cash received</span><input id="tend" type="number" inputmode="decimal" min="0" step="1" class="mono big"></label>
        <div class="row" id="quick" style="gap:6px;margin:-4px 0 12px"></div>
        <div class="changebox"><span>Change</span><b class="mono" id="chg">₱0.00</b></div>
      </div>
      <div id="gcBox" class="hidden">
        ${CF.gcashQR && ctx.cfg.gcash_qr_payload ? '<div class="gqr"><div class="gqr-code" id="posqr"></div><div class="small">Customer scans to pay. The amount is filled in.</div></div>' : ''}
        <label class="field" style="margin-top:10px"><span>GCash reference no. (optional)</span><input id="gref" inputmode="numeric" maxlength="20" class="mono"></label>
      </div>
      <details class="small" style="margin:6px 0 12px"><summary>Discount or note</summary>
        <label class="field" style="margin-top:10px"><span>Discount (₱)</span><input id="disc" type="number" inputmode="decimal" min="0" step="1" value=""></label>
        <label class="field"><span>Note on receipt</span><input id="cnote" maxlength="200"></label></details>
      <label class="row small"><input type="checkbox" id="doPrint" ${localStorage.getItem('cf_pos_print') === '0' ? '' : 'checked'}> Print receipt</label>`;
    const m = modal('Charge', html, { footer: '<button class="btn clay block big" id="done">Complete sale</button>' });
    charging = true;
    const tot = () => Math.max(0, total() - st.discount);
    m.el.addEventListener('click', (e) => { if (e.target === m.el || e.target.closest('[data-close]')) { charging = false; push(); } });
    const sync = () => {
      $('#cTotal', m.el).textContent = peso(tot());
      const t = tot();
      const opts = [t, ...[50, 100, 200, 500, 1000].filter((n) => n > t)].slice(0, 5);
      $('#quick', m.el).innerHTML = opts.map((n, i) => `<button class="btn sm ghost" data-cash="${n}">${i === 0 ? 'Exact' : peso(n).replace('.00', '')}</button>`).join('');
      $$('[data-cash]', m.el).forEach((b) => b.onclick = () => { $('#tend', m.el).value = b.dataset.cash; chg(); });
      chg();
      const qr = $('#posqr', m.el);
      if (qr && st.method === 'gcash') { qr.dataset.gqr = ctx.cfg.gcash_qr_payload; qr.dataset.amt = t.toFixed(2); CF.gcashQR.render(m.el); }
      push('charging', { method: st.method, discount: st.discount, total: t });
    };
    const chg = () => {
      const v = $('#tend', m.el).value;
      const c = (v === '' ? tot() : Number(v)) - tot();
      $('#chg', m.el).textContent = c < 0 ? 'Short ' + peso(-c) : peso(c);
      $('#chg', m.el).classList.toggle('bad', c < 0);
    };
    $('#tend', m.el).oninput = chg;
    $('#disc', m.el).oninput = (e) => { st.discount = Math.min(total(), Math.max(0, Number(e.target.value) || 0)); sync(); };
    $$('[data-pm]', m.el).forEach((b) => b.onclick = () => {
      st.method = b.dataset.pm;
      $$('[data-pm]', m.el).forEach((x) => x.classList.toggle('on', x === b));
      $('#cashBox', m.el).classList.toggle('hidden', st.method !== 'cash');
      $('#gcBox', m.el).classList.toggle('hidden', st.method !== 'gcash');
      sync();
    });
    sync();
    $('#done', m.el).onclick = (e) => busy(e.target, async () => {
      const doPrint = $('#doPrint', m.el).checked;
      try { localStorage.setItem('cf_pos_print', doPrint ? '1' : '0'); } catch (err) { /* ignore */ }
      const body = {
        items: T.lines.map((l) => ({ product_id: l.product_id, variant_id: l.variant_id, addon_ids: l.addon_ids, qty: l.qty, note: l.note })),
        order_type: T.type, payment_method: st.method, discount: st.discount,
        tendered: st.method === 'cash' ? $('#tend', m.el).value : null, gcash_ref: $('#gref', m.el).value,
        note: $('#cnote', m.el).value, customer_id: T.customer ? T.customer.id : null,
      };
      const { sale } = await api('admin/pos/sales', { body });
      const c = T.customer;
      push('done', { code: sale.code, method: sale.payment_method, total: sale.total, change: sale.change_due, tendered: sale.tendered,
        stamps: sale.stamps_earned && c ? `+${sale.stamps_earned} stamp${sale.stamps_earned > 1 ? 's' : ''} · ${Math.min(c.card_size, c.on_card + sale.stamps_earned)}/${c.card_size} on your card` : '' });
      charging = false;
      m.close();
      T.lines = []; T.customer = null; keep(); renderTicket(); today();
      done(sale, doPrint);
    });
  }

  async function printSale(sale) {
    if (!P()) { toast('Printer is not set up on this device.', true); return; }
    const pr = P();
    if (pr.settings.method === 'bluetooth' && !pr.connected() && !(await pr.btReconnect())) await pr.btConnect();
    await pr.print(sale);
  }

  function done(sale, doPrint) {
    const m = modal('Sale complete', `<div class="saledone">
        <div class="tick">✓</div>
        <div class="mono">${esc(sale.code)}</div>
        ${sale.payment_method === 'cash' ? `<div class="label">Change</div><b class="mono huge">${peso(sale.change_due)}</b><div class="small muted">Cash ${peso(sale.tendered)} · Total ${peso(sale.total)}</div>`
          : `<div class="label">Paid by GCash</div><b class="mono huge">${peso(sale.total)}</b>`}
        ${sale.stamps_earned ? `<div class="notice small" style="margin-top:12px">☕ +${sale.stamps_earned} Cup Club stamp${sale.stamps_earned > 1 ? 's' : ''} for ${esc(sale.customer_name)}</div>` : ''}
      </div>`, { footer: '<button class="btn ghost" id="reprint">🖨 Print</button><button class="btn clay" style="flex:1" id="next">New sale</button>' });
    $('#next', m.el).onclick = () => m.close();
    $('#reprint', m.el).onclick = (e) => busy(e.target, () => printSale(sale));
    if (doPrint) printSale(sale).catch((err) => toast('Printer: ' + err.message, true));
  }

  // ---------- Header bits ----------
  function printChip() {
    const b = $('#printChip');
    if (!b || !P()) { if (b) b.classList.add('hidden'); return; }
    const pr = P();
    const ok = pr.connected();
    b.innerHTML = ok ? `🖨 ${esc(pr.statusText())}` : '🖨 Connect printer';
    b.className = ok ? 'btn sm ghost' : 'btn sm clay';
    b.onclick = () => busy(b, async () => {
      if (pr.settings.method !== 'bluetooth') { toast('Printing: ' + pr.statusText() + '. Change it in Back office > Live orders > Printer settings.'); return; }
      await pr.btConnect(); toast('Printer connected'); printChip();
    });
  }
  async function today() {
    try {
      const { sales } = await api('admin/pos/sales');
      const paid = sales.filter((s) => s.status === 'paid');
      const chip = $('#todayChip');
      if (chip) chip.innerHTML = `Today · <b>${paid.length}</b> sales · <b class="mono">${peso(paid.reduce((a, s) => a + s.total, 0))}</b>`;
    } catch (e) { /* ignore */ }
  }

  // ---------- Prep queue (sticky notes) ----------
  async function showQueue() {
    const m = modal('Order queue', '<div class="spinner"></div>', { wide: true });
    const draw = (queue) => {
      const prep = queue.filter((n) => n.status === 'preparing'), ready = queue.filter((n) => n.status === 'ready');
      const card = (n, i) => `<div class="sticky ${n.status}" style="--tilt:${[-1.5, 1.2, -0.8, 1.6][i % 4]}deg;--note:${n.status === 'ready' ? '#d9f2cf' : ['#fff3b0', '#ffd6e0', '#d7ecff', '#e4f5d4'][i % 4]}">
          <div class="tape"></div><div class="row" style="justify-content:space-between"><b class="lbl">${esc(n.label)}</b><span class="tp">${esc(n.type)}</span></div>
          ${n.name ? `<div class="who">${esc(n.name)}</div>` : ''}<ul>${n.items.map((it) => `<li>${it.qty}× ${esc(it.name)}${it.variant ? ` <small>${esc(it.variant)}</small>` : ''}</li>`).join('')}</ul>
          ${n.src === 'pos' ? `<div class="row" style="gap:6px;margin-top:8px">${n.status === 'preparing' ? `<button class="btn sm clay" data-prep="${n.id}" data-st="ready">Ready</button>` : `<button class="btn sm" data-prep="${n.id}" data-st="served">Served ✓</button>`}</div>`
            : '<div class="small muted" style="margin-top:6px">Online order · update it in Back office</div>'}</div>`;
      $('.content', m.el).innerHTML = `<p class="small muted" style="margin-top:0">This is what the customer screen shows. Tap <b>Ready</b> when an order is done, then <b>Served</b> once it's handed over.</p>
        <h2>Preparing · ${prep.length}</h2><div class="notes">${prep.map(card).join('') || '<div class="empty small">Nothing being prepared.</div>'}</div>
        <h2 style="margin-top:18px">Ready · ${ready.length}</h2><div class="notes">${ready.map(card).join('') || '<div class="empty small">Nothing waiting for pickup.</div>'}</div>`;
      $$('[data-prep]', m.el).forEach((b) => b.onclick = () => busy(b, async () => { const r = await api(`admin/pos/sales/${b.dataset.prep}/prep`, { body: { status: b.dataset.st } }); draw(r.queue); }));
    };
    const { queue } = await api('admin/pos/queue');
    draw(queue);
  }

  // ---------- Pair a customer screen ----------
  async function showScreenPair() {
    const r = await api('admin/pos/pair', { body: {} });
    const url = location.origin + '/display/';
    const m = modal('Customer screen', `<div style="text-align:center">
        <p>On the tablet facing customers, open</p>
        <div class="mono" style="font-size:1.2rem;font-weight:700;margin:6px 0 14px">${esc(url.replace(/^https?:\/\//, ''))}</div>
        <p>and enter this code:</p>
        <div class="mono paircode">${esc(r.code)}</div>
        <p class="small muted">The code works once and expires in 10 minutes. ${r.paired_screens ? `${r.paired_screens} screen${r.paired_screens > 1 ? 's are' : ' is'} already paired.` : ''}</p>
        <p class="small">The screen shows each ticket as you ring it up, the total (and GCash QR when you charge), then the order board with sticky notes.</p>
      </div>`, { footer: `${r.paired_screens ? '<button class="btn ghost" id="unpair">Unpair all screens</button>' : ''}<button class="btn clay" style="flex:1" data-close>Done</button>` });
    const u = $('#unpair', m.el);
    if (u) u.onclick = () => { if (confirm('Unpair every customer screen? They will need a new code.')) busy(u, async () => { await api('admin/pos/unpair', { body: {} }); toast('All screens unpaired'); m.close(); }); };
  }

  // ---------- Sales list ----------
  async function showSales() {
    const { sales } = await api('admin/pos/sales');
    const m = modal('Sales today', `<div class="lines">${sales.map((s) => `<button class="line saleln${s.status === 'voided' ? ' voided' : ''}" data-sid="${s.id}">
        <div class="grow"><b class="mono">${esc(s.code)}</b> <span class="small muted">${fmtDate(s.created_at)}</span>${s.status === 'voided' ? ' <span class="tag bad">Voided</span>' : ''}
          <div class="small">${esc(s.summary || '')}</div><div class="small muted">${s.payment_method === 'cash' ? 'Cash' : 'GCash'} · ${s.order_type === 'dine_in' ? 'Dine in' : 'Take out'}${s.customer_name ? ' · ' + esc(s.customer_name) : ''}</div></div>
        <div class="amt">${peso(s.total)}</div></button>`).join('') || '<div class="empty small">No in-store sales yet today.</div>'}</div>`, { wide: true });
    $$('[data-sid]', m.el).forEach((b) => b.onclick = () => saleDetail(Number(b.dataset.sid), m));
  }
  async function saleDetail(id, parent) {
    const { sale: s } = await api('admin/pos/sales/' + id);
    const m = modal(s.code, `<div class="small muted" style="margin-bottom:8px">${fmtDate(s.created_at)} · ${esc(s.staff_name)} · ${s.order_type === 'dine_in' ? 'Dine in' : 'Take out'}${s.status === 'voided' ? ' · <span class="tag bad">Voided</span>' : ''}</div>
      <div class="lines">${s.items.map((i) => `<div class="line"><div class="grow"><b>${i.qty}× ${esc(i.name)}</b>${i.variant_name ? ' · ' + esc(i.variant_name) : ''}${i.addons.length ? `<div class="small muted">+ ${esc(i.addons.map((a) => a.name).join(', '))}</div>` : ''}</div><div class="amt">${peso(i.line_total)}</div></div>`).join('')}</div>
      <div class="totals">${s.discount ? `<div><span>Discount</span><span>−${peso(s.discount)}</span></div>` : ''}<div class="grand"><span>${s.payment_method === 'cash' ? 'Cash' : 'GCash'}</span><span>${peso(s.total)}</span></div></div>
      ${s.customer_name ? `<p class="small">👤 ${esc(s.customer_name)}${s.stamps_earned ? ` · +${s.stamps_earned} stamps` : ''}</p>` : ''}`,
    { footer: `<button class="btn ghost" id="rp">🖨 Reprint</button>${s.status === 'paid' ? '<button class="btn danger" id="vd">Void sale</button>' : ''}` });
    $('#rp', m.el).onclick = (e) => busy(e.target, () => printSale(s));
    const vd = $('#vd', m.el);
    if (vd) vd.onclick = () => { if (confirm(`Void ${s.code}? It will be removed from today's sales${s.stamps_earned ? ' and the customer loses the stamps' : ''}.`)) busy(vd, async () => { await api(`admin/pos/sales/${id}/void`, { body: {} }); toast('Sale voided'); m.close(); parent.close(); today(); showSales(); }); };
  }

  // ---------- End of day ----------
  function eodHtml(r) {
    const row = (l, v, cls = '') => `<div class="${cls}"><span>${l}</span><span>${v}</span></div>`;
    const maxH = Math.max(1, ...r.hours.map((h) => h.amount));
    const hr = (h) => { const d = new Date(); d.setHours(h, 0, 0, 0); return d.toLocaleTimeString('en-PH', { hour: 'numeric' }); };
    return `<div class="eod">
      <div class="kpis">
        <div class="kpi concrete"><span class="label">Total sales</span><b>${peso(r.total.net)}</b><span class="small muted">${r.total.count} transactions</span></div>
        <div class="kpi"><span class="label">Cash in drawer</span><b>${peso(r.total.cash)}</b><span class="small muted">from POS cash sales</span></div>
        <div class="kpi"><span class="label">All GCash</span><b>${peso(r.total.gcash)}</b><span class="small muted">POS + online</span></div>
      </div>
      <div class="grid2" style="align-items:start">
        <div class="panel"><h2>In-store (POS)</h2><div class="totals">
          ${row(`Sales (${r.pos.count})`, peso(r.pos.gross))}${r.pos.discount ? row('Discounts', '−' + peso(r.pos.discount)) : ''}
          ${row(`💵 Cash (${r.pos.cash_count})`, peso(r.pos.cash))}${row(`📱 GCash (${r.pos.gcash_count})`, peso(r.pos.gcash))}
          ${row('Dine in / Take out', `${r.pos.dine_in} / ${r.pos.take_out}`)}${r.pos.voids ? row(`Voided (${r.pos.voids})`, peso(r.pos.void_amount)) : ''}
          ${row('Net', peso(r.pos.net), 'grand')}</div></div>
        <div class="panel"><h2>Online orders</h2><div class="totals">
          ${row(`Completed (${r.online.count})`, peso(r.online.gross))}${r.online.discount ? row('Discounts & rewards', '−' + peso(r.online.discount)) : ''}
          ${row(`📱 GCash (${r.online.gcash_count})`, peso(r.online.gcash))}${row(`Pay on pickup (${r.online.pickup_count})`, peso(r.online.pickup))}
          ${r.online.cancelled ? row('Cancelled / rejected', r.online.cancelled) : ''}
          ${row('Net', peso(r.online.net), 'grand')}</div></div>
      </div>
      <div class="grid2" style="align-items:start">
        <div class="panel"><h2>Items sold</h2>${r.items.length ? `<div class="lines">${r.items.map((i) => `<div class="line"><div class="grow"><b>${i.qty}×</b> ${esc(i.name)}</div><div class="amt">${peso(i.amount)}</div></div>`).join('')}</div>` : '<p class="muted">No sales yet.</p>'}</div>
        <div class="panel"><h2>By hour</h2>${r.hours.length ? r.hours.map((h) => `<div style="margin-bottom:8px"><div class="row small" style="justify-content:space-between"><span>${hr(h.hour)} · ${h.count}</span><span class="mono">${peso(h.amount)}</span></div>
          <div style="height:10px;margin-top:3px;background:var(--concrete)"><div style="height:100%;width:${(h.amount / maxH) * 100}%;background:var(--ink)"></div></div></div>`).join('') : '<p class="muted">No sales yet.</p>'}</div>
      </div></div>`;
  }
  async function eodInto(el, date) {
    const r = await api('admin/eod' + (date ? '?date=' + date : ''));
    el.innerHTML = `<div class="row" style="gap:8px;margin-bottom:14px"><input type="date" id="eodDate" value="${r.date}" style="max-width:180px"><button class="btn sm clay" id="eodPrint">🖨 Print summary</button></div>${eodHtml(r)}`;
    $('#eodDate', el).onchange = (e) => eodInto(el, e.target.value);
    $('#eodPrint', el).onclick = (e) => busy(e.target, async () => {
      if (!P()) throw new Error('Printer is not set up on this device.');
      const pr = P();
      if (pr.settings.method === 'bluetooth' && !pr.connected() && !(await pr.btReconnect())) await pr.btConnect();
      await pr.print(Object.assign({ eod: true, code: 'EOD ' + r.date }, r));
      toast('Summary sent to the printer');
    });
    return r;
  }
  function showEod() {
    const m = modal('End of day', '<div class="spinner"></div>', { wide: true });
    eodInto($('.content', m.el)).catch((e) => { $('.content', m.el).innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; });
  }

  CF.pos = { show, eodInto };
})();
