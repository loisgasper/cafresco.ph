/* Cafresco admin / POS-style back office */
(function () {
  'use strict';
  const { api, esc, peso, $, $$, toast, modal, busy, formData, router, beep, systemNotify, fmtDate } = CF;
  const root = $('#root');
  const S = { user: null, lastFeed: 0, catalog: null };

  const STATUS = {
    pending_payment: 'Waiting for GCash', payment_submitted: 'Check payment', pending_confirmation: 'Confirm order',
    confirmed: 'Confirmed', preparing: 'Preparing', ready: 'Ready', out_for_delivery: 'With rider', completed: 'Completed', cancelled: 'Cancelled', rejected: 'Rejected',
  };
  const ACTION_LABEL = {
    confirmed: 'Confirm', rejected: 'Reject', pending_payment: 'Ask to re-upload proof', cancelled: 'Cancel order',
    preparing: 'Start preparing', ready: 'Mark ready', out_for_delivery: 'Handed to rider', completed: 'Complete',
  };
  const FF = { pickup: 'Pickup', own_rider: 'Own rider', partner_rider: 'Partner rider' };
  const tag = (s) => `<span class="tag ${{ payment_submitted: 'clay', pending_confirmation: 'clay', completed: 'ok', cancelled: 'bad', rejected: 'bad', ready: 'dark' }[s] || ''}">${esc(STATUS[s] || s)}</span>`;

  // ---------- Shell ----------
  const NAV = [
    ['live', 'Live orders'], ['inbox', 'Inbox'], ['orders', 'Order history'], ['menu', 'Products'], ['addons', 'Add-ons'], ['discounts', 'Discounts'],
    ['customers', 'Customers'], ['riders', 'Riders'], ['palihog', 'Palihog Riders'], ['reports', 'Reports'], ['settings', 'Settings'],
  ];
  function shell() {
    root.innerHTML = `<div class="shell">
      <aside class="side" id="side">
        <a class="brand" href="admin/#/">Cafresco<small>Back office</small></a>
        ${NAV.map(([k, l]) => `<a class="nav" href="admin/#/${k === 'live' ? '' : k}" data-nav="${k}">${l}${k === 'live' ? ' <span class="badge hidden" id="needBadge">0</span>' : ''}${k === 'inbox' ? ' <span class="badge hidden" id="chatBadge">0</span>' : ''}</a>`).join('')}
        <div style="padding:18px;border-top:0;margin-top:12px">
          <label class="row small" style="margin-bottom:12px"><input type="checkbox" id="storeOpen"> Accepting online orders</label>
          <div class="small muted">${esc(S.user.name)} · ${esc(S.user.role)}</div>
          <div class="row" style="margin-top:8px"><a class="btn sm ghost" href="./">Shop</a><button class="btn sm ghost" id="logout">Log out</button></div>
        </div>
      </aside>
      <div>
        <div class="adminbar"><button class="iconbtn" id="burger" aria-label="Menu">☰</button><b class="brand" style="font-size:.9rem">Cafresco</b><span class="badge hidden" id="needBadge2">0</span></div>
        <main id="main"></main>
      </div></div>`;
    $('#burger').onclick = () => $('#side').classList.toggle('open');
    $('#side').addEventListener('click', (e) => { if (e.target.closest('a.nav')) $('#side').classList.remove('open'); });
    $('#logout').onclick = async () => { await api('auth/logout', { body: {} }); location.reload(); };
    api('admin/dashboard').then((d) => { $('#storeOpen').checked = d.store_open; });
    $('#storeOpen').onchange = (e) => busy(null, async () => {
      await api('admin/settings', { body: { store_open: e.target.checked ? '1' : '0' } });
      toast(e.target.checked ? 'Store is open for online orders' : 'Online ordering paused');
    });
  }
  const main = () => $('#main');
  function setNav(k) { $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === k)); }

  // ---------- Live feed (polling) ----------
  async function pollFeed() {
    try {
      const f = await api('admin/feed?since=' + S.lastFeed);
      if (S.lastFeed && f.items.length) {
        beep();
        f.items.forEach((n) => { toast(n.title + (n.body ? ' — ' + n.body : '')); systemNotify(n.title, n.body || ''); });
        if (location.hash === '' || location.hash === '#/') showLive();
      }
      S.lastFeed = f.last_id;
      ['#needBadge', '#needBadge2'].forEach((id) => { const b = $(id); if (b) { b.textContent = f.needs_action; b.classList.toggle('hidden', !f.needs_action); } });
      const cb = $('#chatBadge');
      if (cb) { cb.textContent = f.chat_unread; cb.classList.toggle('hidden', !f.chat_unread); }
      const total = (f.needs_action || 0) + (f.chat_unread || 0);
      document.title = (total ? `(${total}) ` : '') + 'Cafresco · Admin';
    } catch (e) { /* offline */ }
    autoPrint();
  }

  // ---------- Printing (see printer.js) ----------
  const PR = CF.printer;
  const PRINTED_KEY = 'cf_printed';
  const printedSet = () => { try { return new Set(JSON.parse(localStorage.getItem(PRINTED_KEY) || '[]')); } catch (e) { return new Set(); } };
  const savePrinted = (set) => { try { localStorage.setItem(PRINTED_KEY, JSON.stringify([...set].slice(-400))); } catch (e) { /* ignore */ } };
  const KITCHEN = ['confirmed', 'preparing', 'ready', 'out_for_delivery'];
  // GCash orders only print once staff verify the payment; pay-on-pickup orders follow the setting.
  const wantsPrint = (o) => (PR.settings.trigger === 'confirmed' || o.payment_method === 'gcash') ? KITCHEN.includes(o.status) : true;
  async function markAllPrinted() {
    const { orders } = await api('admin/orders?status=open');
    const set = printedSet();
    orders.filter(wantsPrint).forEach((o) => set.add(o.id));
    savePrinted(set);
  }
  let printing = false;
  async function autoPrint() {
    if (!PR.settings.auto || printing) return;
    printing = true;
    try {
      const { orders } = await api('admin/orders?status=open');
      const set = printedSet();
      const todo = orders.filter((o) => wantsPrint(o) && !set.has(o.id)).sort((a, b) => a.id - b.id);
      if (!todo.length) return;
      if (!PR.connected() && !(await PR.btReconnect())) { printerBar(); return; }
      for (const o of todo) {
        const { order } = await api('admin/orders/' + o.id);
        await PR.print(order);
        set.add(o.id);
        savePrinted(set);
        toast('🖨 Printed ' + order.code);
      }
    } catch (e) {
      toast('Printer: ' + e.message);
    } finally { printing = false; printerBar(); }
  }
  async function printOne(id, btn) {
    return busy(btn, async () => {
      if (PR.settings.method === 'bluetooth' && !PR.connected() && !(await PR.btReconnect())) await PR.btConnect();
      const { order } = await api('admin/orders/' + id);
      await PR.print(order);
      const set = printedSet(); set.add(order.id); savePrinted(set);
      toast('🖨 Sent ' + order.code + ' to the printer');
    });
  }
  /** Small status strip at the top of Live orders. */
  function printerBar() {
    const el = $('#printerBar');
    if (!el) return;
    const p = PR.settings;
    const needsTap = p.auto && p.method === 'bluetooth' && !PR.connected();
    el.innerHTML = `<div class="printbar${needsTap ? ' warn' : ''}">
      <span>🖨 <b>Auto-print ${p.auto ? 'ON' : 'off'}</b> · ${esc(PR.statusText())} · ${p.width} mm${p.auto ? ` · ${p.trigger === 'confirmed' ? 'after you confirm' : 'when placed'}` : ''}</span>
      <span class="row">${needsTap ? '<button class="btn sm clay" id="pbConnect">Connect printer</button>' : ''}<button class="btn sm ghost" id="pbSetup">Printer settings</button></span>
      ${needsTap ? '<div class="small" style="flex-basis:100%">New orders will print once the printer is connected. Chrome asks for one tap each time this page is reopened.</div>' : ''}</div>`;
    $('#pbSetup', el).onclick = printerSettings;
    const c = $('#pbConnect', el);
    if (c) c.onclick = () => busy(c, async () => { await PR.btConnect(); toast('Printer connected'); printerBar(); autoPrint(); });
  }
  PR.onChange(printerBar);

  function printerSettings() {
    const p = PR.settings;
    const m = modal('Printer', `
      <p class="small muted" style="margin-top:0">These settings are saved on <b>this device only</b>. Keep this Live orders page open on the device that is next to the printer, with the screen on.</p>
      <label class="field"><span>How to print</span><select id="pm">
        <option value="bluetooth" ${p.method === 'bluetooth' ? 'selected' : ''}>Bluetooth printer, direct from Chrome (Android)</option>
        <option value="rawbt" ${p.method === 'rawbt' ? 'selected' : ''}>RawBT app (Android, any Bluetooth printer)</option>
        <option value="browser" ${p.method === 'browser' ? 'selected' : ''}>Print dialog (computer / USB printer)</option></select></label>
      <div id="pmHelp" class="notice small"></div>
      <div class="grid2"><label class="field"><span>Paper width</span><select id="pw"><option value="58" ${Number(p.width) !== 80 ? 'selected' : ''}>58 mm</option><option value="80" ${Number(p.width) === 80 ? 'selected' : ''}>80 mm</option></select></label>
      <label class="field"><span>Copies</span><select id="pc">${[1, 2, 3].map((n) => `<option ${Number(p.copies) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
      <label class="field"><span>Text size</span><select id="ps"><option value="small" ${p.size === 'small' ? 'selected' : ''}>Small</option><option value="medium" ${p.size !== 'small' && p.size !== 'normal' ? 'selected' : ''}>Medium (recommended)</option><option value="normal" ${p.size === 'normal' ? 'selected' : ''}>Large</option></select><small class="muted">Medium prints the receipt as an image, so it takes a few seconds longer over Bluetooth.</small></label>
      <label class="row" style="margin:6px 0 10px"><input type="checkbox" id="pa" ${p.auto ? 'checked' : ''}> <b>Auto-print new orders on this device</b></label>
      <label class="field"><span>Print when</span><select id="pt">
        <option value="placed" ${p.trigger !== 'confirmed' ? 'selected' : ''}>The order is placed (like Loyverse)</option>
        <option value="confirmed" ${p.trigger === 'confirmed' ? 'selected' : ''}>I confirm the order</option></select><small class="muted">GCash orders always wait until you verify the payment.</small></label>
      <div class="row" style="margin-top:14px"><button class="btn clay" id="pConnect">Connect printer</button><button class="btn ghost" id="pTest">Test print</button></div>
      <p class="small muted" id="pState" style="margin-bottom:0"></p>`);
    const help = {
      bluetooth: 'Turn on Bluetooth, tap <b>Connect printer</b> and pick your printer (e.g. <b>PT-210</b>). Works in Chrome on Android. If your printer is not in the list, use the RawBT option.',
      rawbt: 'Install the free <b>RawBT</b> app from the Play Store, select your printer inside RawBT, then tap Test print here. Android may switch to RawBT briefly for each receipt.',
      browser: 'Opens the print dialog. For printing with no dialog on a Windows PC, start Chrome with the <code>--kiosk-printing</code> option and set the receipt printer as default.',
    };
    const sync = () => {
      p.method = $('#pm', m.el).value; p.width = Number($('#pw', m.el).value); p.copies = Number($('#pc', m.el).value); p.trigger = $('#pt', m.el).value; p.size = $('#ps', m.el).value;
      $('#pmHelp', m.el).innerHTML = help[p.method];
      $('#pConnect', m.el).classList.toggle('hidden', p.method !== 'bluetooth');
      $('#pState', m.el).textContent = 'Status: ' + PR.statusText();
      PR.save(); printerBar();
    };
    ['#pm', '#pw', '#pc', '#pt', '#ps'].forEach((s) => { $(s, m.el).onchange = sync; });
    $('#pa', m.el).onchange = (e) => busy(null, async () => {
      if (e.target.checked) await markAllPrinted(); // only orders that come in from now on
      p.auto = e.target.checked; PR.save(); printerBar();
      toast(p.auto ? 'Auto-print is on. New orders will print here.' : 'Auto-print is off');
    });
    $('#pConnect', m.el).onclick = (e) => busy(e.target, async () => { await PR.btConnect(); sync(); toast('Printer connected'); });
    $('#pTest', m.el).onclick = (e) => busy(e.target, async () => {
      if (p.method === 'bluetooth' && !PR.connected() && !(await PR.btReconnect())) await PR.btConnect();
      await PR.testPrint(); sync();
    });
    sync();
  }

  // ---------- Live orders board ----------
  async function showLive() {
    setNav('live');
    const { orders } = await api('admin/orders?status=open');
    const cols = [
      ['Needs action', ['payment_submitted', 'pending_confirmation']],
      ['Awaiting GCash', ['pending_payment']],
      ['In the kitchen', ['confirmed', 'preparing']],
      ['Ready / with rider', ['ready', 'out_for_delivery']],
    ];
    main().innerHTML = `<div class="toolbar"><h1>Live orders</h1>
      ${'Notification' in window && Notification.permission !== 'granted' ? '<button class="btn sm ghost" id="enableNotif">Enable alerts</button>' : ''}
      <button class="btn sm" id="refresh">Refresh</button></div>
      <div id="printerBar"></div>
      <div class="board">${cols.map(([title, sts]) => {
        const list = orders.filter((o) => sts.includes(o.status));
        return `<section><div class="label" style="margin-bottom:8px">${title} · ${list.length}</div>
          <div style="display:flex;flex-direction:column;gap:10px">${list.map(orderCard).join('') || '<div class="empty small">Nothing here</div>'}</div></section>`;
      }).join('')}</div>`;
    $('#refresh').onclick = showLive;
    printerBar();
    const en = $('#enableNotif');
    if (en) en.onclick = async () => { await Notification.requestPermission(); beep(); showLive(); };
    $$('[data-oid]').forEach((c) => c.onclick = (e) => { if (e.target.closest('[data-quick],[data-stop]')) return; openOrder(Number(c.dataset.oid)); });
    $$('[data-ask]').forEach((b) => b.onclick = () => openOrder(Number(b.dataset.ask)));
    $$('[data-quick]').forEach((b) => b.onclick = () => busy(b, async () => {
      await api(`admin/orders/${b.dataset.qid}/status`, { body: { status: b.dataset.quick, note: '' } });
      toast('Order confirmed. The customer has been notified.');
      showLive();
    }));
  }

  function orderCard(o) {
    const alert = ['payment_submitted', 'pending_confirmation'].includes(o.status);
    return `<div class="ocard${alert ? ' alert' : ''}" data-oid="${o.id}">
      <div class="row" style="justify-content:space-between"><b class="mono">${esc(o.code)}</b>${tag(o.status)}</div>
      <div><b>${esc(o.customer_name)}</b> <span class="small muted">${esc(o.customer_mobile)}</span></div>
      <div class="small">${esc(o.summary || '')}</div>
      <div class="row small" style="justify-content:space-between"><span class="tag">${FF[o.fulfillment]}</span><span class="tag">${o.payment_method === 'gcash' ? 'GCash' : 'Pay on pickup'}</span><b class="mono">${peso(o.total)}</b></div>
      <div class="small muted">${fmtDate(o.created_at)}${o.pickup_time ? ' · for ' + fmtDate(o.pickup_time) : ''}${o.fulfillment === 'partner_rider' ? (o.rider_id ? ' · rider assigned' : ' · no rider yet') : ''}</div>
      ${o.status === 'payment_submitted' ? `<div class="quickpay">
        ${Number(o.has_proof) ? `<a href="api/files/proof/${o.id}" target="_blank" rel="noopener" data-stop><img src="api/files/proof/${o.id}" alt="GCash receipt" class="proofthumb" loading="lazy"></a>` : ''}
        <div class="small">${o.gcash_ref ? `GCash ref <b class="mono">${esc(o.gcash_ref)}</b>` : 'No ref typed. Read it from the screenshot.'}${o.gcash_sender ? ' · ' + esc(o.gcash_sender) : ''}${Number(o.dup_ref) ? ' <span class="tag bad">Ref used before!</span>' : ''}</div>
        <div class="small muted">Find <b>${peso(o.total)}</b>${o.gcash_ref ? ' with this ref' : ''} in your GCash history, then:</div>
        <div class="row"><button class="btn sm clay" data-quick="confirmed" data-qid="${o.id}">✓ Paid, confirm</button><button class="btn sm ghost" data-stop data-ask="${o.id}">Not received</button></div></div>`
      : o.status === 'pending_confirmation' ? `<div class="row"><button class="btn sm clay" data-quick="confirmed" data-qid="${o.id}">✓ Confirm order</button></div>` : ''}
    </div>`;
  }

  async function openOrder(id) {
    const { order: o } = await api('admin/orders/' + id);
    const m = modal(`Order ${o.code}`, `
      <div class="row" style="justify-content:space-between;margin-bottom:12px">${tag(o.status)}<span class="row"><span class="small muted">${fmtDate(o.created_at)}</span><button class="btn sm ghost" id="printOrder">🖨 Print</button></span></div>
      <div class="grid2">
        <div class="panel"><div class="label">Customer</div><b>${esc(o.customer_name)}</b>
          <div class="small"><a href="tel:${esc(o.customer_mobile)}">${esc(o.customer_mobile)}</a> ${o.customer_mobile_verified ? '<span class="tag ok">verified</span>' : '<span class="tag warn">mobile unverified</span>'}</div>
          <div class="small muted">${esc(o.customer_email)}</div>
          <div class="small" style="margin-top:6px">${o.customer_completed_orders ? `${o.customer_completed_orders} completed orders` : '<span class="tag clay">First order</span>'}</div></div>
        <div class="panel"><div class="label">Fulfilment</div><b>${FF[o.fulfillment]}</b>${o.pickup_time ? ` · ${fmtDate(o.pickup_time)}` : ' · ASAP'}
          ${o.delivery_address ? `<div class="small">${esc(o.delivery_address)}</div>` : ''}
          ${o.own_rider_info ? `<div class="small">Rider: ${esc(o.own_rider_info)}</div>` : ''}
          ${o.rider ? `<div class="small">Partner: <b>${esc(o.rider.name)}</b> (${esc(o.rider.company)}) ${esc(o.rider.plate_no || '')} · ${esc(o.rider.mobile)}${o.rider_fee !== null ? ` · fee ${peso(o.rider_fee)} ${o.rider_quote_status === 'pending' ? '<span class="tag warn">waiting for customer</span>' : '<span class="tag ok">accepted</span>'}` : ''}</div>` : ''}
          ${o.fulfillment === 'partner_rider' && !o.rider && o.declined_count ? `<div class="small muted">Customer declined ${o.declined_count} rider offer(s). Looking for another rider.</div>` : ''}
          ${o.delivery_lat !== null ? `<div class="small"><a href="${CF.mapsLink(o.delivery_lat, o.delivery_lng)}" target="_blank" rel="noopener">📍 Customer GPS pin</a></div>` : ''}
          ${o.customer_note ? `<div class="notice small" style="margin:8px 0 0">“${esc(o.customer_note)}”</div>` : ''}</div>
      </div>
      <div class="lines">${o.items.map((i) => `<div class="line"><div class="grow"><b>${i.qty}× ${esc(i.name)}</b>${i.variant_name ? ' · ' + esc(i.variant_name) : ''}
        ${i.addons.length ? `<div class="small muted">+ ${esc(i.addons.map((a) => a.name).join(', '))}</div>` : ''}${i.note ? `<div class="small">“${esc(i.note)}”</div>` : ''}</div><div class="amt">${peso(i.line_total)}</div></div>`).join('')}</div>
      <div class="totals" style="margin:10px 0 16px"><div><span>Subtotal</span><span>${peso(o.subtotal)}</span></div>
        ${o.discount_total ? `<div><span>Discount</span><span>−${peso(o.discount_total)}</span></div>` : ''}
        ${o.points_value ? `<div><span>Points (${o.points_redeemed})</span><span>−${peso(o.points_value)}</span></div>` : ''}
        <div class="grand"><span>${o.payment_method === 'gcash' ? 'GCash total' : 'Collect on pickup'}</span><span>${peso(o.total)}</span></div></div>
      ${o.payment_method === 'gcash' ? `<div class="panel"><div class="label">GCash payment</div>
        ${o.gcash_ref ? `<div>Ref <b class="mono">${esc(o.gcash_ref)}</b> ${o.duplicate_ref ? '<span class="tag bad">Ref used on another order!</span>' : ''}</div><div class="small">Sender: ${esc(o.gcash_sender || '—')}</div>` : '<div class="muted small">No proof uploaded yet.</div>'}
        ${o.has_proof ? `<a href="api/files/proof/${o.id}" target="_blank" rel="noopener"><img src="api/files/proof/${o.id}" alt="Payment proof" style="max-height:360px;border:0;margin-top:10px"></a>
          <p class="small muted" style="margin-top:8px">Check your GCash app: amount <b>${peso(o.total)}</b> and the reference number must match before confirming.</p>` : ''}</div>` : ''}
      <div class="panel"><div class="label">Staff note (private)</div><div class="row" style="flex-wrap:nowrap"><input id="snote" value="${esc(o.staff_note || '')}" maxlength="500"><button class="btn sm ghost" id="saveNote" style="min-height:46px">Save</button></div></div>
      <details><summary class="small">History</summary><ul class="timeline" style="margin-top:10px">${o.events.map((e) => `<li><b>${esc(STATUS[e.status] || e.status)}</b> <span class="small muted">${fmtDate(e.created_at)}</span>${e.note ? `<div class="small muted">${esc(e.note)}</div>` : ''}</li>`).join('')}</ul></details>
      ${o.next_statuses.length ? `<div style="margin-top:16px;border-top:0;padding-top:16px">
        ${o.next_statuses.includes('confirmed') && !o.customer_mobile_verified ? '<label class="row small" style="margin-bottom:10px"><input type="checkbox" id="vm"> I called/messaged the customer, mark their mobile as verified</label>' : ''}
        <input id="actNote" placeholder="Note to customer (optional, e.g. reason for rejecting)" style="margin-bottom:10px">
        <div class="row">${o.next_statuses.map((s) => `<button class="btn ${['rejected', 'cancelled'].includes(s) ? 'danger' : s === 'pending_payment' ? 'ghost' : 'clay'}" data-to="${s}">${ACTION_LABEL[s] || s}</button>`).join('')}</div></div>` : ''}
    `, { wide: true });
    $('#printOrder', m.el).onclick = (e) => printOne(id, e.target);
    $('#saveNote', m.el).onclick = (e) => busy(e.target, async () => { await api(`admin/orders/${id}/note`, { body: { staff_note: $('#snote', m.el).value } }); toast('Note saved'); });
    $$('[data-to]', m.el).forEach((b) => b.onclick = () => {
      const to = b.dataset.to;
      if (['rejected', 'cancelled'].includes(to) && !confirm(`${ACTION_LABEL[to]}? The customer will be notified and any points refunded.`)) return;
      busy(b, async () => {
        await api(`admin/orders/${id}/status`, { body: { status: to, note: $('#actNote', m.el).value, verify_mobile: $('#vm', m.el)?.checked || false } });
        toast(`${o.code}: ${STATUS[to]}`);
        m.close();
        route();
      });
    });
  }

  // ---------- Order history ----------
  async function showOrders() {
    setNav('orders');
    const p = new URLSearchParams(location.hash.split('?')[1] || '');
    const st = p.get('status') || 'all', q = p.get('q') || '', date = p.get('date') || '';
    const { orders } = await api(`admin/orders?status=${encodeURIComponent(st)}&q=${encodeURIComponent(q)}&date=${encodeURIComponent(date)}`);
    main().innerHTML = `<div class="toolbar"><h1>Orders</h1>
      <form id="of" class="row"><input name="q" placeholder="Code, name, mobile, GCash ref" value="${esc(q)}">
      <select name="status"><option value="all">All statuses</option><option value="open" ${st === 'open' ? 'selected' : ''}>Open</option>${Object.keys(STATUS).map((s) => `<option value="${s}" ${st === s ? 'selected' : ''}>${STATUS[s]}</option>`).join('')}</select>
      <input type="date" name="date" value="${esc(date)}"><button class="btn sm" style="min-height:46px">Filter</button></form></div>
      <div class="tablewrap"><table class="t"><thead><tr><th>Order</th><th>Customer</th><th>Items</th><th>Type</th><th>Status</th><th>Total</th></tr></thead><tbody>
      ${orders.map((o) => `<tr class="click" data-oid="${o.id}"><td><b class="mono">${esc(o.code)}</b><div class="small muted">${fmtDate(o.created_at)}</div></td>
        <td>${esc(o.customer_name)}<div class="small muted">${esc(o.customer_mobile)}</div></td><td class="small">${esc(o.summary || '')}</td>
        <td class="small">${FF[o.fulfillment]}<br>${o.payment_method === 'gcash' ? 'GCash' : 'On pickup'}</td><td>${tag(o.status)}</td><td class="mono">${peso(o.total)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No orders found.</td></tr>'}
      </tbody></table></div>`;
    $('#of').onsubmit = (e) => { e.preventDefault(); const f = formData(e.target); location.hash = '#/orders?' + new URLSearchParams(f).toString(); };
    $$('[data-oid]').forEach((r) => r.onclick = () => openOrder(Number(r.dataset.oid)));
  }

  // ---------- Products ----------
  async function loadCatalog() { S.catalog = await api('admin/catalog'); return S.catalog; }

  async function showMenu() {
    setNav('menu');
    const c = await loadCatalog();
    const catName = (id) => c.categories.find((x) => Number(x.id) === Number(id))?.name || '—';
    main().innerHTML = `<div class="toolbar"><h1>Products</h1>
      <button class="btn sm ghost" id="cats">Categories</button>
      ${S.user.role === 'admin' ? '<button class="btn sm ghost" id="lv">Import from Loyverse</button>' : ''}
      <button class="btn sm clay" id="newP">+ New product</button></div>
      <input id="filter" placeholder="Search products" style="margin-bottom:14px;max-width:360px">
      <div class="tablewrap"><table class="t"><thead><tr><th>Product</th><th>Category</th><th>Price</th><th>Options</th><th>Status</th><th></th></tr></thead><tbody>
      ${c.products.map((p) => `<tr data-name="${esc(p.name.toLowerCase())}"><td>${Number(p.featured) ? '<span style="color:var(--clay)">✿</span> ' : ''}<b>${esc(p.name)}</b>${p.loyverse_id ? ' <span class="tag">Loyverse</span>' : ''}</td><td>${esc(catName(p.category_id))}</td>
        <td class="mono">${p.variants.length ? p.variants.map((v) => `${esc(v.name)} ${peso(v.price)}`).join('<br>') : peso(p.base_price)}</td>
        <td class="small">${p.addon_group_ids.map((g) => esc(c.addon_groups.find((x) => Number(x.id) === g)?.name || '')).join(', ') || '—'}</td>
        <td><button class="btn sm ${Number(p.active) ? 'ghost' : 'danger'}" data-toggle="${p.id}" data-field="active">${Number(p.active) ? 'Visible' : 'Hidden'}</button>
          <button class="btn sm ${Number(p.sold_out) ? 'danger' : 'ghost'}" data-toggle="${p.id}" data-field="sold_out">${Number(p.sold_out) ? 'Sold out' : 'In stock'}</button></td>
        <td><button class="btn sm" data-edit="${p.id}">Edit</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">No products yet. Add one or import from Loyverse.</td></tr>'}
      </tbody></table></div>`;
    $('#filter').oninput = (e) => $$('tr[data-name]').forEach((r) => { r.style.display = r.dataset.name.includes(e.target.value.toLowerCase()) ? '' : 'none'; });
    $('#newP').onclick = () => editProduct(null);
    $('#cats').onclick = editCategories;
    const lv = $('#lv');
    if (lv) lv.onclick = () => { if (confirm('Import categories, items, variants and modifiers from Loyverse? Existing imported items are updated; your own products are kept.')) busy(lv, async () => { const r = await api('admin/loyverse/sync', { body: {} }); toast(`Imported ${r.stats.products} products, ${r.stats.variants} variants, ${r.stats.addon_groups} modifier groups.`); showMenu(); }); };
    $$('[data-edit]').forEach((b) => b.onclick = () => editProduct(c.products.find((p) => Number(p.id) === Number(b.dataset.edit))));
    $$('[data-toggle]').forEach((b) => b.onclick = () => busy(b, async () => { await api(`admin/products/${b.dataset.toggle}/toggle`, { body: { field: b.dataset.field } }); showMenu(); }));
  }

  function subRow(item = {}, i) {
    return `<div class="subrow" data-row><input placeholder="Name" value="${esc(item.name || '')}" data-k="name"><input type="number" step="0.01" min="0" placeholder="Price" value="${item.price ?? ''}" data-k="price">
      <label class="row small" style="gap:4px"><input type="checkbox" data-k="active" ${item.active === undefined || Number(item.active) ? 'checked' : ''}>On</label>
      <button type="button" class="iconbtn" data-del aria-label="Remove">✕</button><input type="hidden" data-k="id" value="${item.id || ''}"></div>`;
  }
  function wireRows(container, addBtn) {
    container.addEventListener('click', (e) => { if (e.target.closest('[data-del]')) e.target.closest('[data-row]').remove(); });
    addBtn.onclick = () => container.insertAdjacentHTML('beforeend', subRow());
  }
  const readRows = (container) => $$('[data-row]', container).map((r) => ({
    id: Number($('[data-k=id]', r).value) || null, name: $('[data-k=name]', r).value, price: Number($('[data-k=price]', r).value || 0), active: $('[data-k=active]', r).checked,
  })).filter((r) => r.name.trim());

  function editProduct(p) {
    const c = S.catalog;
    p = p || { name: '', base_price: '', variants: [], addon_group_ids: [], active: 1, sold_out: 0, sort: 0 };
    const m = modal(p.id ? 'Edit product' : 'New product', `<form id="pf">
      <div class="grid2"><label class="field"><span>Name</span><input name="name" value="${esc(p.name)}" required maxlength="120"></label>
      <label class="field"><span>Category</span><select name="category_id"><option value="">—</option>${c.categories.map((x) => `<option value="${x.id}" ${Number(x.id) === Number(p.category_id) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label></div>
      <label class="field"><span>Description</span><textarea name="description" maxlength="500">${esc(p.description || '')}</textarea></label>
      <div class="grid2"><label class="field"><span>Base price (used when there are no variants)</span><input name="base_price" type="number" step="0.01" min="0" value="${p.base_price}"></label>
      <label class="field"><span>Sort order</span><input name="sort" type="number" value="${p.sort || 0}"></label>
      <label class="field"><span>Menu filter</span><select name="drink_type"><option value="">— (not a drink)</option><option value="coffee" ${p.drink_type === 'coffee' ? 'selected' : ''}>Coffee</option><option value="non_coffee" ${p.drink_type === 'non_coffee' ? 'selected' : ''}>Non-Coffee</option></select></label></div>
      <p class="small muted" style="margin:-4px 0 12px">Sizes: name variants <b>Hot 8oz</b> and <b>Iced 16oz</b> (typing “Hot” or “16oz” is renamed automatically).</p>
      <label class="field"><span>Photo</span><div class="row" style="flex-wrap:nowrap"><input name="image_url" value="${esc(p.image_url || '')}" placeholder="Image URL or upload →"><input type="file" id="img" accept="image/*" style="max-width:130px"></div></label>
      <div class="label" style="margin:16px 0 8px">Variants (sizes, temperature…) · customer must pick one</div>
      <div id="vars">${p.variants.map(subRow).join('')}</div><button type="button" class="btn sm ghost" id="addVar">+ Variant</button>
      <div class="label" style="margin:16px 0 8px">Add-on groups</div>
      ${c.addon_groups.length ? c.addon_groups.map((g) => `<label class="check"><input type="checkbox" name="g_${g.id}" ${p.addon_group_ids.includes(Number(g.id)) ? 'checked' : ''}> ${esc(g.name)} <span class="price small">${g.addons.length} options</span></label>`).join('') : '<p class="small muted">No add-on groups yet. Create them under Add-ons.</p>'}
      <div class="row" style="margin-top:16px"><label class="row small"><input type="checkbox" name="active" ${Number(p.active) ? 'checked' : ''}> Visible on menu</label>
      <label class="row small"><input type="checkbox" name="sold_out" ${Number(p.sold_out) ? 'checked' : ''}> Sold out</label>
      <label class="row small"><input type="checkbox" name="featured" ${Number(p.featured) ? 'checked' : ''}> ✿ Customer favorite</label></div>
    </form>`, { wide: true, footer: `${p.id ? '<button class="btn danger" id="delP">Delete</button>' : ''}<span style="flex:1"></span><button class="btn clay" id="saveP">Save product</button>` });
    wireRows($('#vars', m.el), $('#addVar', m.el));
    $('#img', m.el).onchange = (e) => busy(null, async () => {
      const fd = new FormData(); fd.append('file', e.target.files[0]);
      const r = await api('admin/upload', { body: fd });
      $('[name=image_url]', m.el).value = r.url; toast('Photo uploaded');
    });
    $('#saveP', m.el).onclick = (e) => busy(e.target, async () => {
      const f = $('#pf', m.el); if (!f.reportValidity()) return;
      const d = formData(f);
      const body = {
        id: p.id || null, name: d.name, category_id: d.category_id || null, description: d.description, base_price: Number(d.base_price || 0), sort: Number(d.sort || 0),
        image_url: d.image_url, active: d.active, sold_out: d.sold_out, featured: d.featured, drink_type: d.drink_type || null, variants: readRows($('#vars', m.el)),
        addon_group_ids: c.addon_groups.filter((g) => d['g_' + g.id]).map((g) => Number(g.id)),
      };
      await api('admin/products', { body }); toast('Saved'); m.close(); showMenu();
    });
    const del = $('#delP', m.el);
    if (del) del.onclick = () => { if (confirm('Delete this product? Past orders keep their item names.')) busy(del, async () => { await api(`admin/products/${p.id}/delete`, { body: {} }); m.close(); showMenu(); }); };
  }

  function editCategories() {
    const c = S.catalog;
    const m = modal('Categories', `<div id="catList">${c.categories.map((x) => `<form class="row" data-cid="${x.id}" style="margin-bottom:8px;flex-wrap:nowrap">
      <input name="name" value="${esc(x.name)}" required><input name="sort" type="number" value="${x.sort}" style="width:80px"><label class="row small"><input type="checkbox" name="active" ${Number(x.active) ? 'checked' : ''}>On</label>
      <button class="btn sm">Save</button><button type="button" class="iconbtn" data-cdel="${x.id}">✕</button></form>`).join('')}</div>
      <form class="row" id="newCat" style="flex-wrap:nowrap;margin-top:12px"><input name="name" placeholder="New category" required><button class="btn sm clay">Add</button></form>`);
    $$('[data-cid]', m.el).forEach((f) => f.onsubmit = (e) => { e.preventDefault(); busy(null, async () => { await api('admin/categories', { body: { id: Number(f.dataset.cid), ...formData(f) } }); toast('Saved'); await loadCatalog(); }); });
    $$('[data-cdel]', m.el).forEach((b) => b.onclick = () => { if (confirm('Delete category? Products stay, without a category.')) busy(b, async () => { await api(`admin/categories/${b.dataset.cdel}/delete`, { body: {} }); m.close(); await showMenu(); editCategories(); }); });
    $('#newCat', m.el).onsubmit = (e) => { e.preventDefault(); busy(null, async () => { await api('admin/categories', { body: { name: e.target.name.value, active: true } }); m.close(); await showMenu(); editCategories(); }); };
  }

  // ---------- Add-ons ----------
  async function showAddons() {
    setNav('addons');
    const c = await loadCatalog();
    main().innerHTML = `<div class="toolbar"><h1>Add-ons</h1><button class="btn sm clay" id="newG">+ New group</button></div>
      <p class="muted">Groups like “Milk”, “Extra shot” or “Sugar level”. Attach groups to products on the Products page.</p>
      <div class="board">${c.addon_groups.map((g) => `<div class="ocard" data-gid="${g.id}"><b>${esc(g.name)}</b>
        <div class="small muted">Pick ${g.min_select}–${g.max_select}</div>
        <div class="small">${g.addons.map((a) => `${esc(a.name)} ${Number(a.price) ? '+' + peso(a.price) : ''}`).join(' · ') || 'No options yet'}</div></div>`).join('') || '<div class="empty">No add-on groups yet.</div>'}</div>`;
    $('#newG').onclick = () => editGroup(null);
    $$('[data-gid]').forEach((el) => el.onclick = () => editGroup(c.addon_groups.find((g) => Number(g.id) === Number(el.dataset.gid))));
  }

  function editGroup(g) {
    g = g || { name: '', min_select: 0, max_select: 1, addons: [] };
    const m = modal(g.id ? 'Edit add-on group' : 'New add-on group', `<form id="gf">
      <label class="field"><span>Group name</span><input name="name" value="${esc(g.name)}" required placeholder="e.g. Milk options"></label>
      <div class="grid2"><label class="field"><span>Minimum picks (1 = required)</span><input name="min_select" type="number" min="0" value="${g.min_select}"></label>
      <label class="field"><span>Maximum picks (1 = choose one)</span><input name="max_select" type="number" min="1" value="${g.max_select}"></label></div>
      <div class="label" style="margin-bottom:8px">Options</div><div id="opts">${g.addons.map(subRow).join('')}</div><button type="button" class="btn sm ghost" id="addOpt">+ Option</button></form>`,
    { footer: `${g.id ? '<button class="btn danger" id="delG">Delete</button>' : ''}<span style="flex:1"></span><button class="btn clay" id="saveG">Save</button>` });
    wireRows($('#opts', m.el), $('#addOpt', m.el));
    $('#saveG', m.el).onclick = (e) => busy(e.target, async () => {
      const f = $('#gf', m.el); if (!f.reportValidity()) return;
      await api('admin/addon-groups', { body: { id: g.id || null, ...formData(f), addons: readRows($('#opts', m.el)) } });
      toast('Saved'); m.close(); showAddons();
    });
    const del = $('#delG', m.el);
    if (del) del.onclick = () => { if (confirm('Delete this add-on group?')) busy(del, async () => { await api(`admin/addon-groups/${g.id}/delete`, { body: {} }); m.close(); showAddons(); }); };
  }

  // ---------- Discounts ----------
  async function showDiscounts() {
    setNav('discounts');
    const { discounts } = await api('admin/discounts');
    main().innerHTML = `<div class="toolbar"><h1>Discounts</h1><button class="btn sm clay" id="newD">+ New discount</button></div>
      <p class="muted">With a code, customers type it at checkout. Without a code, it applies automatically (the best one wins).</p>
      <div class="tablewrap"><table class="t"><thead><tr><th>Name</th><th>Code</th><th>Value</th><th>Min order</th><th>Period</th><th>Used</th><th>Status</th></tr></thead><tbody>
      ${discounts.map((d) => `<tr class="click" data-did="${d.id}"><td><b>${esc(d.name)}</b></td><td class="mono">${esc(d.code || 'auto')}</td>
        <td>${d.type === 'percent' ? Number(d.value) + '%' : peso(d.value)}</td><td>${Number(d.min_subtotal) ? peso(d.min_subtotal) : '—'}</td>
        <td class="small">${d.starts_at ? fmtDate(d.starts_at) : 'now'} → ${d.ends_at ? fmtDate(d.ends_at) : 'no end'}</td><td>${d.uses}${d.max_uses ? ' / ' + d.max_uses : ''}</td>
        <td>${Number(d.active) ? '<span class="tag ok">Active</span>' : '<span class="tag">Off</span>'}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No discounts yet.</td></tr>'}</tbody></table></div>`;
    $('#newD').onclick = () => editDiscount(null);
    $$('[data-did]').forEach((r) => r.onclick = () => editDiscount(discounts.find((d) => Number(d.id) === Number(r.dataset.did))));
  }

  function editDiscount(d) {
    d = d || { name: '', code: '', type: 'percent', value: '', min_subtotal: 0, active: 1 };
    const dt = (s) => (s ? s.replace(' ', 'T').slice(0, 16) : '');
    const m = modal(d.id ? 'Edit discount' : 'New discount', `<form id="df">
      <label class="field"><span>Name (shown to customers)</span><input name="name" value="${esc(d.name)}" required placeholder="e.g. Grand opening 10% off"></label>
      <div class="grid2"><label class="field"><span>Code (blank = automatic)</span><input name="code" value="${esc(d.code || '')}" style="text-transform:uppercase"></label>
      <label class="field"><span>Type</span><select name="type"><option value="percent" ${d.type === 'percent' ? 'selected' : ''}>Percent %</option><option value="fixed" ${d.type === 'fixed' ? 'selected' : ''}>Fixed ₱</option></select></label>
      <label class="field"><span>Value</span><input name="value" type="number" step="0.01" min="0" value="${d.value}" required></label>
      <label class="field"><span>Minimum order ₱</span><input name="min_subtotal" type="number" step="0.01" min="0" value="${d.min_subtotal}"></label>
      <label class="field"><span>Starts</span><input name="starts_at" type="datetime-local" value="${dt(d.starts_at)}"></label>
      <label class="field"><span>Ends</span><input name="ends_at" type="datetime-local" value="${dt(d.ends_at)}"></label>
      <label class="field"><span>Max total uses</span><input name="max_uses" type="number" min="0" value="${d.max_uses ?? ''}"></label>
      <label class="field"><span>Max uses per customer</span><input name="per_user_limit" type="number" min="0" value="${d.per_user_limit ?? ''}"></label></div>
      <label class="row small"><input type="checkbox" name="active" ${Number(d.active) ? 'checked' : ''}> Active</label></form>`,
    { footer: `${d.id ? '<button class="btn danger" id="delD">Delete</button>' : ''}<span style="flex:1"></span><button class="btn clay" id="saveD">Save</button>` });
    $('#saveD', m.el).onclick = (e) => busy(e.target, async () => { const f = $('#df', m.el); if (!f.reportValidity()) return; await api('admin/discounts', { body: { id: d.id || null, ...formData(f) } }); m.close(); showDiscounts(); });
    const del = $('#delD', m.el);
    if (del) del.onclick = () => { if (confirm('Delete discount?')) busy(del, async () => { await api(`admin/discounts/${d.id}/delete`, { body: {} }); m.close(); showDiscounts(); }); };
  }

  // ---------- Inbox (support chat) ----------
  let inboxTimer = null;
  async function showInbox(openId) {
    setNav('inbox');
    clearInterval(inboxTimer);
    const sel = openId ? Number(openId) : null;
    main().innerHTML = `<div class="toolbar"><h1>Inbox</h1><span class="small muted">Customers and riders can message you from the chat bubble. Replies show up in their app.</span></div>
      <div class="inbox ${sel ? 'has-sel' : ''}"><div class="threads" id="threads"><div class="spinner"></div></div><div class="convo" id="convo">${sel ? '<div class="spinner"></div>' : '<div class="empty">Pick a conversation.</div>'}</div></div>`;
    let lastId = 0;
    const loadThreads = async () => {
      const { threads } = await api('admin/chats');
      const el = $('#threads'); if (!el) return;
      el.innerHTML = threads.length ? threads.map((t) => `<a class="thread ${t.user_id === sel ? 'on' : ''} ${t.unread ? 'unread' : ''}" href="admin/#/inbox/${t.user_id}">
          <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><b>${esc(t.name)}</b><span class="small muted">${fmtDate(t.last_at)}</span></div>
          <div class="small muted ellip">${t.last_from_staff ? 'You: ' : ''}${esc(t.last_body)}</div>
          <div class="row small" style="gap:6px">${t.role === 'rider' ? '<span class="tag">Rider</span>' : ''}${t.trusted ? '<span class="tag clay">Trusted</span>' : ''}${t.unread ? `<span class="badge">${t.unread}</span>` : ''}</div></a>`).join('')
        : '<div class="empty small">No messages yet. When a customer or rider uses the chat bubble, it lands here.</div>';
    };
    const append = (msgs, reset) => {
      const log = $('#clog'); if (!log) return;
      if (reset) { log.innerHTML = ''; lastId = 0; }
      msgs.filter((m) => m.id > lastId).forEach((m) => {
        const d = document.createElement('div');
        d.className = 'msg ' + (m.from_staff ? 'me' : 'them');
        d.innerHTML = `<div class="bubble">${esc(m.body).replace(/\n/g, '<br>')}</div><small>${m.from_staff ? esc(m.staff_name || '') + ' · ' : ''}${fmtDate(m.created_at)}</small>`;
        log.appendChild(d);
        lastId = Math.max(lastId, m.id);
      });
      if (!log.children.length) log.innerHTML = '<div class="empty small">No messages yet. Say hi!</div>';
      log.scrollTop = log.scrollHeight;
    };
    const loadConvo = async (reset) => {
      if (!sel) return;
      const r = await api(`admin/chats/${sel}` + (reset ? '' : `?after=${lastId}`));
      if (reset) {
        const u = r.user;
        $('#convo').innerHTML = `<header class="convo-head"><a class="iconbtn back" href="admin/#/inbox" aria-label="Back">←</a>
            <div style="flex:1"><b>${esc(u.name)}</b> ${u.role === 'rider' ? '<span class="tag">Rider</span>' : ''} ${u.trusted ? '<span class="tag clay">✓ Trusted</span>' : ''}
            <div class="small muted">${esc(u.mobile)} · ${u.completed_orders} completed order(s)</div></div>
            ${u.facebook_url ? `<a class="btn sm ghost" href="${esc(u.facebook_url)}" target="_blank" rel="noopener">Facebook ↗</a>` : ''}
            ${u.instagram_url ? `<a class="btn sm ghost" href="${esc(u.instagram_url)}" target="_blank" rel="noopener">Instagram ↗</a>` : ''}
            ${u.role === 'customer' ? `<button class="btn sm ${u.trusted ? 'ghost' : 'clay'}" id="trustBtn">${u.trusted ? 'Remove trusted' : 'Mark trusted'}</button>` : ''}</header>
          <div class="chatlog" id="clog"></div>
          <form class="chatform" id="cform"><textarea rows="2" maxlength="2000" placeholder="Reply to ${esc(u.name.split(' ')[0])}…"></textarea><button class="btn clay" type="submit">Send</button></form>`;
        const f = $('#cform'), ta = $('textarea', f);
        ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); f.requestSubmit(); } });
        f.onsubmit = (e) => { e.preventDefault(); const body = ta.value.trim(); if (!body) return; busy(e.submitter || $('button', f), async () => { const x = await api(`admin/chats/${sel}`, { body: { body } }); ta.value = ''; append(x.messages, true); loadThreads(); }); };
        const tb = $('#trustBtn');
        if (tb) tb.onclick = () => {
          const make = !u.trusted;
          if (make && !confirm(`Mark ${u.name} as a trusted customer? They will be able to order and pay on pickup without GCash upfront.`)) return;
          busy(tb, async () => { await api(`admin/customers/${sel}`, { body: { trusted: make } }); toast(make ? 'Marked as trusted' : 'Trusted removed'); showInbox(sel); });
        };
        ta.focus();
      }
      append(r.messages, reset);
    };
    await Promise.all([loadThreads(), loadConvo(true)]);
    let tick = 0;
    inboxTimer = setInterval(() => {
      if (!/^#\/inbox/.test(location.hash)) { clearInterval(inboxTimer); return; }
      if (document.hidden) return;
      tick++;
      if (sel) loadConvo(false).catch(() => {});
      if (tick % 2 === 0 || !sel) loadThreads().catch(() => {});
    }, 6000);
  }

  // ---------- Customers ----------
  async function showCustomers() {
    setNav('customers');
    const q = new URLSearchParams(location.hash.split('?')[1] || '').get('q') || '';
    const { customers } = await api('admin/customers?q=' + encodeURIComponent(q));
    main().innerHTML = `<div class="toolbar"><h1>Customers</h1><form id="cf" class="row"><input name="q" value="${esc(q)}" placeholder="Name, email, mobile"><button class="btn sm" style="min-height:46px">Search</button></form></div>
      <div class="tablewrap"><table class="t"><thead><tr><th>Customer</th><th>Verified</th><th>Orders</th><th>Spend</th><th>Cup Club</th><th>Status</th></tr></thead><tbody>
      ${customers.map((c) => `<tr class="click" data-cid="${c.id}"><td><b>${esc(c.name)}</b><div class="small muted">${esc(c.email)} · ${esc(c.mobile)}</div>${c.staff_note ? `<div class="small">📝 ${esc(c.staff_note)}</div>` : ''}
          <div class="row small" style="gap:6px;margin-top:4px">${Number(c.trusted) ? '<span class="tag clay">✓ Trusted</span>' : ''}${c.facebook_url ? `<a href="${esc(c.facebook_url)}" target="_blank" rel="noopener" data-stop>Facebook ↗</a>` : ''}${c.instagram_url ? `<a href="${esc(c.instagram_url)}" target="_blank" rel="noopener" data-stop>Instagram ↗</a>` : ''}${!c.facebook_url && !c.instagram_url ? '<span class="muted">No Facebook / Instagram</span>' : ''}</div></td>
        <td class="small">${c.email_verified_at ? '✓ email' : '✗ email'}<br>${c.mobile_verified_at ? '✓ mobile' : '✗ mobile'}</td><td>${c.completed_orders}</td><td class="mono">${peso(c.lifetime_spend)}</td>
        <td>☕ ${c.stamps} cups${Number(c.rewards_available) ? `<div><span class="tag clay">🎁 ${c.rewards_available} reward${c.rewards_available > 1 ? 's' : ''}</span></div>` : ''}${Number(c.points_balance) ? `<div class="small muted">${c.points_balance} old pts</div>` : ''}</td><td>${c.status === 'blocked' ? '<span class="tag bad">Blocked</span>' : '<span class="tag ok">Active</span>'}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No customers yet.</td></tr>'}</tbody></table></div>`;
    $('#cf').onsubmit = (e) => { e.preventDefault(); location.hash = '#/customers?q=' + encodeURIComponent(e.target.q.value); };
    $$('[data-cid]').forEach((r) => r.onclick = (e) => { if (e.target.closest('[data-stop]')) return; editCustomer(customers.find((c) => Number(c.id) === Number(r.dataset.cid))); });
  }

  function editCustomer(c) {
    const m = modal(c.name, `<p class="small muted">${esc(c.email)} · ${esc(c.mobile)} · joined ${fmtDate(c.created_at)}</p>
      <div class="row" style="margin-bottom:14px">${c.facebook_url ? `<a class="btn sm ghost" href="${esc(c.facebook_url)}" target="_blank" rel="noopener">Open Facebook ↗</a>` : ''}${c.instagram_url ? `<a class="btn sm ghost" href="${esc(c.instagram_url)}" target="_blank" rel="noopener">Open Instagram ↗</a>` : ''}${!c.facebook_url && !c.instagram_url ? '<span class="small muted">No Facebook or Instagram yet.</span>' : ''}<a class="btn sm" href="admin/#/inbox/${c.id}">💬 Message in app</a></div>
      <form id="cuf">
        <label class="check" style="display:flex;gap:10px;align-items:flex-start;padding:12px;margin-bottom:14px"><input type="checkbox" name="trusted" ${Number(c.trusted) ? 'checked' : ''} style="margin-top:3px">
          <span><b>Trusted customer</b><br><span class="small muted">Can skip GCash and pay on pickup, with no first-order limit. Only turn this on after you've confirmed who they are (for example on Facebook).</span></span></label>
        <label class="field"><span>Staff note (private)</span><input name="staff_note" value="${esc(c.staff_note || '')}" placeholder="e.g. regular, always on time"></label>
        <div class="notice small">☕ <b>${c.stamps}</b> cups stamped in total${Number(c.rewards_available) ? ` · 🎁 ${c.rewards_available} reward(s) ready` : ''}</div>
        <label class="field"><span>Add or remove cup stamps (+/−)</span><input name="stamps_adjust" type="number" value="0" min="-100" max="100"><small class="muted">For example +1 for a cup bought in store. Adding stamps unlocks rewards the same way as orders.</small></label>
        <div class="grid2"><label class="field"><span>Adjust points (+/−)</span><input name="points_adjust" type="number" value="0"></label>
        <label class="field"><span>Reason</span><input name="points_reason" placeholder="e.g. goodwill"></label></div>
        ${!c.mobile_verified_at ? '<label class="row small" style="margin-bottom:8px"><input type="checkbox" name="verify_mobile"> Mark mobile as verified</label>' : ''}
        ${!c.email_verified_at ? '<label class="row small" style="margin-bottom:8px"><input type="checkbox" name="verify_email"> Mark email as verified</label>' : ''}
        <label class="field"><span>Account status</span><select name="status"><option value="active">Active</option><option value="blocked" ${c.status === 'blocked' ? 'selected' : ''}>Blocked (cannot log in)</option></select></label>
      </form>`, { footer: '<span style="flex:1"></span><button class="btn clay" id="saveC">Save</button>' });
    $('#saveC', m.el).onclick = (e) => busy(e.target, async () => { await api(`admin/customers/${c.id}`, { body: formData($('#cuf', m.el)) }); toast('Saved'); m.close(); showCustomers(); });
  }

  // ---------- Riders ----------
  async function showRiders() {
    setNav('riders');
    const { companies, riders } = await api('admin/riders');
    const cname = (id) => companies.find((c) => Number(c.id) === Number(id))?.name || '—';
    main().innerHTML = `<div class="toolbar"><h1>Riders</h1><button class="btn sm clay" id="newCo">+ Rider company</button></div>
      <p class="muted">Riders sign up at <b class="mono">${location.origin}/rider/</b> and pick their company. Approve them here. Online riders get alerts for “Find a rider” orders.</p>
      <div class="board" style="margin-bottom:24px">${companies.map((c) => `<div class="ocard" data-coid="${c.id}"><b>${esc(c.name)}</b><div class="small muted">${esc(c.contact || '')}</div><div class="small">${c.base_rate !== null ? 'From <b>' + peso(c.base_rate) + '</b>' : '<span class="muted">No starting rate set</span>'}${c.rate_note ? ' · ' + esc(c.rate_note) : ''}</div>
        <div class="small">${c.rider_count} approved riders ${Number(c.active) ? '' : '<span class="tag">inactive</span>'}</div></div>`).join('') || '<div class="empty">Add the rider companies in your city first.</div>'}</div>
      <div class="tablewrap"><table class="t"><thead><tr><th>Rider</th><th>Company</th><th>Vehicle</th><th>Status</th><th>Deliveries</th><th></th></tr></thead><tbody>
      ${riders.map((r) => `<tr><td><b>${esc(r.name)}</b><div class="small muted">${esc(r.mobile)} · ${esc(r.email)}</div>
          <div class="row small" style="gap:8px;margin-top:4px">${r.facebook_url ? `<a href="${esc(r.facebook_url)}" target="_blank" rel="noopener">Facebook ↗</a>` : ''}${r.instagram_url ? `<a href="${esc(r.instagram_url)}" target="_blank" rel="noopener">Instagram ↗</a>` : ''}${!r.facebook_url && !r.instagram_url ? '<span class="muted">No Facebook / Instagram</span>' : ''}<a href="admin/#/inbox/${r.id}">💬 Message</a></div></td><td>${esc(cname(r.company_id))}</td>
        <td class="small">${esc(r.vehicle || '')} ${esc(r.plate_no || '')}<div>${Number(r.has_gcash) ? '<span class="tag ok">GCash QR ✓</span>' : '<span class="tag warn">No GCash QR</span>'}</div></td>
        <td>${r.approval === 'approved' ? (Number(r.is_online) ? '<span class="tag ok">● Online</span>' : '<span class="tag">Offline</span>') : `<span class="tag ${r.approval === 'pending' ? 'clay' : 'bad'}">${r.approval}</span>`}
          ${r.status === 'blocked' ? '<span class="tag bad">blocked</span>' : ''}${Number(r.bill_overdue) ? `<div><span class="tag bad">Bill overdue ${peso(r.bill_overdue)}</span></div>` : ''}</td><td>${r.deliveries}<div class="small muted">${r.palihog_trips} Palihog</div></td>
        <td class="row">${r.approval !== 'approved' ? `<button class="btn sm clay" data-ra="${r.id}" data-v="approved">Approve</button>` : ''}
          ${r.approval === 'pending' ? `<button class="btn sm danger" data-ra="${r.id}" data-v="rejected">Reject</button>` : ''}
          ${r.approval === 'approved' ? `<button class="btn sm ghost" data-ra="${r.id}" data-v="pending">Suspend</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No riders yet.</td></tr>'}</tbody></table></div>`;
    $('#newCo').onclick = () => editCompany(null);
    $$('[data-coid]').forEach((el) => el.onclick = () => editCompany(companies.find((c) => Number(c.id) === Number(el.dataset.coid))));
    $$('[data-ra]').forEach((b) => b.onclick = () => busy(b, async () => { await api(`admin/riders/${b.dataset.ra}`, { body: { approval: b.dataset.v } }); toast('Rider updated'); showRiders(); }));
  }

  function editCompany(c) {
    c = c || { name: '', contact: '', active: 1 };
    const m = modal(c.id ? 'Edit rider company' : 'New rider company', `<form id="cof">
      <label class="field"><span>Company name</span><input name="name" value="${esc(c.name)}" required></label>
      <label class="field"><span>Contact (dispatcher, FB page, number)</span><input name="contact" value="${esc(c.contact || '')}"></label>
      <div class="grid2"><label class="field"><span>Starting rate (₱)</span><input name="base_rate" type="number" min="0" step="1" value="${c.base_rate !== null && c.base_rate !== undefined ? esc(String(Math.round(c.base_rate))) : ''}" placeholder="e.g. 50"></label>
      <label class="field"><span>Rate note (optional)</span><input name="rate_note" maxlength="200" value="${esc(c.rate_note || '')}" placeholder="e.g. first 3 km, +₱10 per km"></label></div>
      <p class="small muted" style="margin-top:-4px">Customers see the starting rate at checkout. Riders of this company cannot offer less than it.</p>
      <label class="row small"><input type="checkbox" name="active" ${Number(c.active) ? 'checked' : ''}> Active (riders can choose it)</label></form>`,
    { footer: '<span style="flex:1"></span><button class="btn clay" id="saveCo">Save</button>' });
    $('#saveCo', m.el).onclick = (e) => busy(e.target, async () => { const f = $('#cof', m.el); if (!f.reportValidity()) return; await api('admin/rider-companies', { body: { id: c.id || null, ...formData(f) } }); m.close(); showRiders(); });
  }

  // ---------- Palihog Riders ----------
  const ESTATUS = { finding: 'Finding rider', assigned: 'Rider assigned', picked_up: 'Picked up', delivered: 'Delivered?', completed: 'Completed', cancelled: 'Cancelled', expired: 'No rider' };
  async function showPalihog() {
    setNav('palihog');
    const [d, b] = await Promise.all([api('admin/errands'), api('admin/rider-bills')]);
    const pending = b.payments.filter((p) => p.status === 'pending');
    const overdue = b.open_bills.filter((x) => x.overdue);
    main().innerHTML = `<div class="toolbar"><h1>Palihog Riders</h1><a class="btn sm ghost" href="palihog-riders/" target="_blank" rel="noopener">Open booking page ↗</a></div>
      <p class="muted">Anyone can book your partner riders at <b class="mono">${location.origin}/palihog-riders/</b>. ${d.fee > 0 ? `Riders pay ${peso(d.fee)} per completed delivery as a daily bill.` : 'It is <b>free for riders</b> right now. To charge a fee per delivery, set it in Settings → Palihog Riders.'}</p>
      <div class="kpis">
        <div class="kpi concrete"><span class="label">Earned this month</span><b>${peso(d.month.fees)}</b><span class="small muted">${d.month.trips} completed deliveries</span></div>
        <div class="kpi"><span class="label">Collected this month</span><b>${peso(b.collected_month)}</b><span class="small muted">bills paid and verified</span></div>
        <div class="kpi"><span class="label">Today</span><b>${d.today.trips}</b><span class="small muted">deliveries · ${peso(d.today.fees)}</span></div>
        <div class="kpi"><span class="label">Overdue bills</span><b>${overdue.length}</b><span class="small muted">${peso(overdue.reduce((a, x) => a + x.amount, 0))} · riders locked</span></div>
      </div>
      <div class="panel ${pending.length ? 'shadow' : ''}"><h2>Bill payments to check ${pending.length ? `<span class="badge">${pending.length}</span>` : ''}</h2>
        ${pending.length ? pending.map((p) => `<div class="line" style="align-items:flex-start;gap:12px;flex-wrap:wrap">
          <a href="api/files/bill-proof/${p.id}" target="_blank" rel="noopener"><img src="api/files/bill-proof/${p.id}" alt="GCash receipt" style="width:110px;max-height:180px;object-fit:cover;border-radius:8px;border:0"></a>
          <div class="grow"><b>${esc(p.rider_name)}</b> · <span class="mono">${peso(p.amount)}</span><div class="small muted">${esc(p.rider_mobile)} · sent ${fmtDate(p.created_at)}${p.gcash_ref ? ' · Ref <b class="mono">' + esc(p.gcash_ref) + '</b>' : ''}</div>
            <div class="small">Open your GCash and check that <b>${peso(p.amount)}</b> arrived before approving.</div>
            <div class="row" style="margin-top:8px"><button class="btn sm clay" data-bp="${p.id}" data-ok="1">✓ Received, approve</button><button class="btn sm danger" data-bp="${p.id}" data-ok="0">Not received</button></div></div></div>`).join('')
          : '<p class="muted" style="margin:0">Nothing to check.</p>'}</div>
      <div class="grid2" style="align-items:start">
        <div class="panel"><h2>Open bills</h2>${b.open_bills.length ? `<div class="lines">${b.open_bills.map((x) => `<div class="line"><div class="grow"><b>${esc(x.rider_name)}</b> · ${esc(x.bill_date)} · ${x.trips} trip${x.trips === 1 ? '' : 's'}
            <div class="small">${x.status === 'submitted' ? '<span class="tag ok">Receipt sent</span>' : x.overdue ? '<span class="tag bad">Overdue · locked</span>' : `<span class="tag warn">Due ${fmtDate(x.due_at)}</span>`}</div></div>
            <div class="amt">${peso(x.amount)}</div>${S.user.role === 'admin' ? `<button class="btn sm ghost" data-waive="${x.id}">Waive</button>` : ''}</div>`).join('')}</div>` : '<p class="muted">No open bills.</p>'}</div>
        <div class="panel"><h2>This month by rider</h2>${d.by_rider.length ? `<div class="lines">${d.by_rider.map((r) => `<div class="line"><div class="grow"><b>${esc(r.name)}</b><div class="small muted">${r.trips} deliveries${r.owed ? ` · ${peso(r.owed)} not billed yet (today)` : ''}</div></div><div class="amt">${peso(r.fees)}</div></div>`).join('')}</div>` : '<p class="muted">No completed deliveries yet.</p>'}</div>
      </div>
      <div class="toolbar" style="margin-top:8px"><h2 style="margin:0">Bookings</h2></div>
      <div class="tablewrap"><table class="t"><thead><tr><th>Booking</th><th>Customer</th><th>Route</th><th>Rider</th><th>Status</th><th></th></tr></thead><tbody>
      ${d.errands.map((e) => `<tr><td><b class="mono">${esc(e.code)}</b><div class="small muted">${e.kind === 'pabili' ? 'Pabili' : 'Padala'} · ${fmtDate(e.created_at)}</div><div class="small">${esc(e.details)}</div></td>
        <td class="small">${esc(e.customer_name)}<div class="muted">${esc(e.customer_mobile)}</div></td>
        <td class="small">A: ${esc(e.pickup_address)}<br>B: ${esc(e.dropoff_address)}</td>
        <td class="small">${e.rider_name ? esc(e.rider_name) : '—'}${e.rider_fee !== null ? `<div class="muted">${peso(e.rider_fee)}</div>` : ''}</td>
        <td><span class="tag ${e.status === 'completed' ? 'ok' : ['cancelled', 'expired'].includes(e.status) ? '' : 'clay'}">${esc(ESTATUS[e.status] || e.status)}</span>${e.status === 'completed' ? `<div class="small muted">fee ${esc(e.fee_status)}</div>` : ''}</td>
        <td class="row">${['picked_up', 'delivered'].includes(e.status) ? `<button class="btn sm" data-es="${e.id}" data-v="completed">Complete</button>` : ''}
          ${['finding', 'assigned', 'picked_up', 'delivered'].includes(e.status) ? `<button class="btn sm danger" data-es="${e.id}" data-v="cancelled">Cancel</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No bookings yet.</td></tr>'}</tbody></table></div>`;
    $$('[data-bp]').forEach((x) => x.onclick = () => busy(x, async () => {
      const ok = x.dataset.ok === '1';
      let note = '';
      if (!ok) { note = prompt('Why was it not accepted? The rider sees this.', 'No matching GCash payment found.'); if (note === null) return; }
      await api(`admin/rider-bills/payments/${x.dataset.bp}`, { body: { approve: ok, note } });
      toast(ok ? 'Bill marked paid' : 'Payment rejected. The rider is asked to pay again.'); showPalihog();
    }));
    $$('[data-waive]').forEach((x) => x.onclick = () => { if (confirm('Waive this bill? The rider will not need to pay it.')) busy(x, async () => { await api(`admin/rider-bills/${x.dataset.waive}/waive`, { body: {} }); showPalihog(); }); });
    $$('[data-es]').forEach((x) => x.onclick = () => {
      const v = x.dataset.v;
      const note = prompt(v === 'completed' ? 'Mark as completed. Note (optional):' : 'Cancel this booking. Reason (the customer sees it):', '');
      if (note === null) return;
      busy(x, async () => { await api(`admin/errands/${x.dataset.es}/status`, { body: { status: v, note } }); toast('Booking updated'); showPalihog(); });
    });
  }

  // ---------- Reports ----------
  async function showReports() {
    setNav('reports');
    const d = await api('admin/dashboard');
    const max = Math.max(1, ...d.week.map((w) => Number(w.s)));
    main().innerHTML = `<div class="toolbar"><h1>Reports</h1>${S.user.role === 'admin' ? '<a class="btn sm clay" href="./#/pos">Open POS</a>' : ''}</div>
      ${S.user.role === 'admin' ? '<div class="panel"><h2>End of day</h2><div id="eodBox"><div class="spinner"></div></div></div>' : ''}
      <div class="kpis">
        <div class="kpi concrete"><span class="label">Sales today</span><b>${peso(d.today_sales)}</b><span class="small muted">${d.today_orders} completed orders</span></div>
        <div class="kpi"><span class="label">Open orders</span><b>${Object.values(d.open_counts).reduce((a, b) => a + b, 0)}</b></div>
        <div class="kpi"><span class="label">Riders online</span><b>${d.riders_online}</b>${d.pending_riders ? `<span class="small"><a href="admin/#/riders">${d.pending_riders} waiting approval</a></span>` : ''}</div>
      </div>
      <div class="grid2" style="align-items:start">
        <div class="panel"><h2>Last 7 days</h2>${d.week.length ? d.week.map((w) => `<div style="margin-bottom:8px"><div class="row small" style="justify-content:space-between"><span>${esc(w.d)}</span><span class="mono">${peso(w.s)} · ${w.n}</span></div>
          <div style="height:12px;border:0;margin-top:3px"><div style="height:100%;width:${(Number(w.s) / max) * 100}%;background:var(--ink)"></div></div></div>`).join('') : '<p class="muted">No completed orders yet.</p>'}</div>
        <div class="panel"><h2>Top items · 30 days</h2>${d.top_items.length ? `<div class="lines">${d.top_items.map((t, i) => `<div class="line"><div class="grow"><b>${i + 1}. ${esc(t.name)}</b></div><div class="amt">${t.q} sold</div></div>`).join('')}</div>` : '<p class="muted">No data yet.</p>'}</div>
      </div>`;
    const eb = $('#eodBox');
    if (eb && CF.pos) CF.pos.eodInto(eb).catch((e) => { eb.innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; });
  }

  // ---------- Settings ----------
  async function showSettings() {
    setNav('settings');
    const { settings: s } = await api('admin/settings');
    const isAdmin = S.user.role === 'admin';
    const f = (k, label, type = 'text', extra = '') => `<label class="field"><span>${label}</span><input name="${k}" type="${type}" value="${esc(s[k] ?? '')}" ${extra} ${isAdmin ? '' : 'disabled'}></label>`;
    const yn = (k, label) => `<label class="field"><span>${label}</span><select name="${k}" ${isAdmin ? '' : 'disabled'}><option value="1" ${s[k] === '1' ? 'selected' : ''}>Yes</option><option value="0" ${s[k] !== '1' ? 'selected' : ''}>No</option></select></label>`;
    main().innerHTML = `<div class="toolbar"><h1>Settings</h1></div>
      ${isAdmin ? '' : '<div class="notice">Only the owner (admin) can change settings.</div>'}
      <form id="sf">
      <div class="panel"><h2>Store</h2><div class="grid2">${f('store_name', 'Store name')}${f('store_hours', 'Hours shown to customers')}${f('store_address', 'Address')}${f('store_phone', 'Phone')}${f('facebook_url', 'Facebook page URL', 'url')}${f('min_prep_minutes', 'Minimum prep time (minutes)', 'number')}</div>
        <div class="label" style="margin-top:6px">Café GPS pin (lets riders see the distance to each drop-off)</div>
        <div class="grid2">${f('store_lat', 'Latitude', 'text', 'inputmode="decimal" placeholder="e.g. 14.599512"')}${f('store_lng', 'Longitude', 'text', 'inputmode="decimal" placeholder="e.g. 120.984222"')}</div>
        ${isAdmin ? '<div class="row small" style="margin-bottom:12px"><button type="button" class="btn sm ghost" id="pinCafe">📍 Use this phone\'s location</button><span class="muted">Tap this while standing at the café, then Save.</span></div>' : ''}
        ${f('banner_text', 'Moving banner text (separate messages with ·)', 'text', 'maxlength="600"')}</div>
      <div class="panel"><h2>GCash</h2><div class="grid2">${f('gcash_name', 'Account name')}${f('gcash_number', 'GCash number')}</div>
        <label class="field"><span>GCash QR image</span><div class="row" style="flex-wrap:nowrap">${f('gcash_qr', '').replace(/<label class="field"><span><\/span>|<\/label>/g, '')}${isAdmin ? '<input type="file" id="qrUp" accept="image/*" style="max-width:130px">' : ''}</div></label>
        <input type="hidden" name="gcash_qr_payload" value="${esc(s.gcash_qr_payload || '')}">
        <div class="row" style="align-items:flex-start;gap:16px">${s.gcash_qr ? `<img src="${esc(s.gcash_qr)}" alt="QR" style="max-width:160px;border:0">` : ''}
          <div class="small" id="qrState" style="flex:1;min-width:180px"></div></div>
        ${f('payment_window_minutes', 'Minutes allowed to upload GCash proof before auto-cancel', 'number', 'min="5"')}</div>
      <div class="panel"><h2>Loyalty</h2>
        <label class="field"><span>Loyalty program</span><select name="loyalty_mode" ${isAdmin ? '' : 'disabled'}><option value="stamps" ${s.loyalty_mode !== 'points' ? 'selected' : ''}>Cup Club stamp card (1 stamp per drink)</option><option value="points" ${s.loyalty_mode === 'points' ? 'selected' : ''}>Points per peso (old)</option></select></label>
        ${f('stamp_rewards', 'Stamp rewards: cup number : pesos off one cup (or "free")', 'text', 'placeholder="5:40, 10:50, 15:50, 20:free"')}
        <p class="small muted" style="margin-top:-4px">The card size is the last cup number. After it, the card starts over. Customers with old points can still use them at checkout.</p>
      </div>
      <div class="panel"><h2>Old points settings</h2><div class="grid2">
        ${f('points_per_peso', 'Points earned per ₱1 (0.02 = 2 pts per ₱100)', 'number', 'step="0.001" min="0"')}${f('peso_per_point', 'Peso value of 1 point', 'number', 'step="0.01" min="0"')}
        ${f('min_points_redeem', 'Minimum points to redeem', 'number')}${f('max_redeem_percent', 'Max % of order payable by points', 'number', 'min="0" max="100"')}</div></div>
      <div class="panel"><h2>Anti-scam rules</h2><div class="grid2">
        ${f('new_account_order_cap', 'First-order limit ₱ (0 = none)', 'number')}${f('max_open_orders', 'Max open orders per customer', 'number', 'min="1"')}
        ${yn('allow_pay_on_pickup', 'Allow pay on pickup')}${f('pay_on_pickup_min_completed', 'Completed orders needed for pay on pickup', 'number', 'min="0"')}
        ${yn('require_mobile_verification', 'Require SMS-verified mobile to order' + (s._sms_enabled ? '' : ' (needs SMS provider)'))}</div></div>
      <div class="panel"><h2>Palihog Riders</h2><div class="grid2">
        ${yn('palihog_open', 'Palihog Riders is open (off = page shows Coming soon)')}${f('palihog_fee', 'Cafresco fee per completed delivery (₱, 0 = free for riders)', 'number', 'min="0" max="100" step="0.5"')}
        ${f('palihog_bill_due_hour', 'Daily bill due at (hour, 1–23, next day)', 'number', 'min="1" max="23"')}${f('palihog_expire_minutes', 'Cancel a booking if no rider takes it in (minutes)', 'number', 'min="15" max="1440"')}</div>
        ${f('google_maps_key', 'Google Maps API key (optional)', 'text', 'autocomplete="off" placeholder="AIza…"')}
        <p class="small muted">Without a key, maps use free OpenStreetMap. With a key, the booking and tracking maps use Google Maps (Maps JavaScript API and Geocoding API). Restrict the key to ${esc(location.host)} in Google Cloud.</p></div>
      <div class="panel"><h2>Loyverse (optional)</h2>${f('loyverse_token', 'Loyverse API access token', 'password', 'autocomplete="off" placeholder="Loyverse Back Office → Integrations → Access tokens"')}
        <p class="small muted">Used only to import your items into this app (Products → Import from Loyverse).</p></div>
      ${isAdmin ? '<button class="btn clay">Save settings</button>' : ''}
      </form>
      ${isAdmin ? '<div class="panel" style="margin-top:24px"><h2>Staff accounts</h2><div id="staff"></div></div>' : ''}`;
    const qr = $('#qrUp');
    const qrState = (payload, err) => {
      const el = $('#qrState'); if (!el) return;
      el.innerHTML = err ? `<div class="notice bad small" style="margin:0">${esc(err)}</div>`
        : payload ? `<div class="notice ok small" style="margin:0">✓ Amount QR is on${CF.gcashQR.name(payload) ? ` for <b>${esc(CF.gcashQR.name(payload))}</b>` : ''}. Customers see this QR with their exact order total filled in.</div>`
        : '<div class="muted">Upload your GCash QR (GCash > Profile > My QR code, saved as an image) so customers get a QR with the amount already filled in.</div>';
    };
    qrState(s.gcash_qr_payload);
    if (qr) qr.onchange = (e) => busy(null, async () => {
      const file = e.target.files[0];
      let payload = '';
      try { payload = await CF.gcashQR.read(file); } catch (err) { qrState('', err.message); return; }
      const fd = new FormData(); fd.append('file', file); const r = await api('admin/upload', { body: fd });
      $('[name=gcash_qr]').value = r.url; $('[name=gcash_qr_payload]').value = payload;
      await api('admin/settings', { body: { gcash_qr: r.url, gcash_qr_payload: payload } });
      qrState(payload); toast('GCash QR saved');
    });
    // QR uploaded before this feature: read it once and save the code.
    if (isAdmin && s.gcash_qr && !s.gcash_qr_payload) CF.gcashQR.read(s.gcash_qr)
      .then((payload) => api('admin/settings', { body: { gcash_qr_payload: payload } }).then(() => { $('[name=gcash_qr_payload]').value = payload; qrState(payload); }))
      .catch((err) => qrState('', 'Could not read your current QR image: ' + err.message + ' Upload it again.'));
    const pc = $('#pinCafe');
    if (pc) pc.onclick = () => busy(pc, async () => {
      const g = await CF.getPosition();
      $('#sf [name=store_lat]').value = g.lat; $('#sf [name=store_lng]').value = g.lng;
      toast(`Pinned (about ${g.acc} m accuracy). Press Save to keep it.`);
    });
    $('#sf').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api('admin/settings', { body: formData(e.target) }); toast('Settings saved'); showSettings(); }); };
    if (isAdmin) renderStaff();
  }

  async function renderStaff() {
    const { staff } = await api('admin/staff');
    $('#staff').innerHTML = `<div class="lines">${staff.map((u) => `<div class="line"><div class="grow"><b>${esc(u.name)}</b> <span class="tag">${u.role}</span> ${u.status === 'blocked' ? '<span class="tag bad">blocked</span>' : ''}
      <div class="small muted">${esc(u.email)} · last login ${u.last_login_at ? fmtDate(u.last_login_at) : 'never'}</div></div>
      ${Number(u.id) !== S.user.id ? `<button class="btn sm ghost" data-sb="${u.id}" data-role="${u.role}" data-st="${u.status === 'blocked' ? 'active' : 'blocked'}">${u.status === 'blocked' ? 'Unblock' : 'Block'}</button>` : ''}</div>`).join('')}</div>
      <form id="nsf" class="grid2" style="margin-top:14px"><input name="name" placeholder="Name" required><input name="email" type="email" placeholder="Email" required>
      <input name="mobile" placeholder="Mobile" required><input name="password" type="password" placeholder="Temporary password (8+)" minlength="8" required>
      <select name="role"><option value="staff">Staff (orders, menu)</option><option value="admin">Admin (everything)</option></select><button class="btn sm clay" style="min-height:46px">Add staff</button></form>`;
    $$('[data-sb]').forEach((b) => b.onclick = () => busy(b, async () => { await api('admin/staff', { body: { id: Number(b.dataset.sb), role: b.dataset.role, status: b.dataset.st } }); renderStaff(); }));
    $('#nsf').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api('admin/staff', { body: formData(e.target) }); toast('Staff added'); renderStaff(); }); };
  }

  // ---------- Login ----------
  function showLogin(msg) {
    root.innerHTML = `<div class="wrap"><div class="auth"><div class="brand" style="margin-bottom:24px">Cafresco<small>Back office</small></div>
      ${msg ? `<div class="notice bad">${esc(msg)}</div>` : ''}
      <form id="lf" class="panel shadow"><label class="field"><span>Email or mobile</span><input name="login" required autocomplete="username"></label>
      <label class="field"><span>Password</span><input name="password" type="password" required autocomplete="current-password"></label>
      <button class="btn block">Log in</button></form></div></div>`;
    $('#lf').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { const r = await api('auth/login', { body: formData(e.target) }); start(r.user); }); };
  }

  let routeFn = () => {};
  const route = () => routeFn();
  function start(user) {
    if (!user) return showLogin();
    if (!['staff', 'admin'].includes(user.role)) return showLogin('This account is not a staff account.');
    S.user = user;
    shell();
    const wrap = (fn) => async (...a) => { try { await fn(...a); } catch (e) { main().innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; } };
    const routes = [
      [/^#\/?$/, wrap(showLive)], [/^#\/inbox\/(\d+)$/, wrap(showInbox)], [/^#\/inbox$/, wrap(() => showInbox())], [/^#\/orders/, wrap(showOrders)], [/^#\/menu$/, wrap(showMenu)], [/^#\/addons$/, wrap(showAddons)],
      [/^#\/discounts$/, wrap(showDiscounts)], [/^#\/customers/, wrap(showCustomers)], [/^#\/riders$/, wrap(showRiders)], [/^#\/palihog$/, wrap(showPalihog)],
      [/^#\/reports$/, wrap(showReports)], [/^#\/settings$/, wrap(showSettings)],
    ];
    routeFn = () => { const h = location.hash || '#/'; const r = routes.find(([re]) => re.test(h)); (r ? r[1] : routes[0][1])(); };
    router(routes, wrap(showLive));
    pollFeed();
    setInterval(pollFeed, 10000);
  }

  api('auth/me').then((r) => start(r.user)).catch((e) => showLogin(e.message));
})();
