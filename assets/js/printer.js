/* Cafresco order printing: receipts for 58 mm / 80 mm thermal printers.
 * Three ways to print, chosen per device:
 *  - bluetooth: Chrome on Android talks straight to a Bluetooth printer (Web Bluetooth). Silent, like Loyverse.
 *  - rawbt:     hands the receipt to the RawBT app on Android, which prints to any Bluetooth printer.
 *  - browser:   the normal print dialog (PC, or Chrome started with --kiosk-printing for silent printing).
 */
(function () {
  'use strict';
  const KEY = 'cf_printer';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { return {}; } };
  const P = Object.assign({ method: 'bluetooth', width: 58, auto: false, trigger: 'placed', copies: 1, size: 'medium' }, load());
  // Devices set up before the Medium size existed move to it once (Small was too small on paper).
  if (!P.v2) { if (P.size === 'small') P.size = 'medium'; P.v2 = true; try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (e) { /* ignore */ } }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (e) { /* private mode */ } };

  // Common service ids used by cheap ESC/POS Bluetooth printers (PT-210, Goojprt, Xprinter, MTP, etc.)
  const SERVICES = [
    '000018f0-0000-1000-8000-00805f9b34fb', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '49535343-fe7d-4ae5-8fa9-9fafd205e455',
    '0000ff00-0000-1000-8000-00805f9b34fb', '0000ffe0-0000-1000-8000-00805f9b34fb', '0000fee7-0000-1000-8000-00805f9b34fb',
    '0000ae30-0000-1000-8000-00805f9b34fb', '0000af30-0000-1000-8000-00805f9b34fb',
  ];
  const BT = { device: null, ch: null };
  const listeners = [];
  const changed = () => listeners.forEach((f) => { try { f(); } catch (e) { /* ignore */ } });

  // ---------- Receipt text ----------
  // Sizes: small = printer Font B (42 / 64 characters a line), normal = Font A (32 / 48),
  // medium = drawn as an image so the text can sit between the two (34 / 52), with a smaller TOTAL.
  const wide = () => Number(P.width) === 80;
  const medium = () => P.size === 'medium';
  const small = () => P.size === 'small' || medium();
  const colsA = () => (medium() ? (wide() ? 32 : 21) : wide() ? 48 : 32);
  const cols = () => (medium() ? (wide() ? 52 : 34) : P.size === 'small' ? (wide() ? 64 : 42) : colsA());
  const ascii = (s) => String(s ?? '').replace(/₱/g, 'P').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[–—−]/g, '-').replace(/·/g, '-')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e\n]/g, '');
  const money = (n) => 'P' + Number(n || 0).toFixed(2);
  function wrap(text, width, indent = '') {
    const out = [];
    ascii(text).split('\n').forEach((para) => {
      let line = '';
      para.split(/\s+/).filter(Boolean).forEach((w) => {
        while (w.length > width) { if (line) { out.push(line); line = ''; } out.push(w.slice(0, width)); w = w.slice(width); }
        const next = line ? line + ' ' + w : w;
        if (next.length > width) { out.push(line); line = indent + w; } else line = next;
      });
      if (line) out.push(line);
    });
    return out;
  }
  const lr = (l, r, w = cols()) => { l = ascii(l); r = ascii(r); const room = w - r.length - 1; return (l.length > room ? l.slice(0, room) : l).padEnd(w - r.length) + r; };
  const when = (s) => { if (!s) return ''; const d = new Date(String(s).replace(' ', 'T')); return isNaN(d) ? s : d.toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  const FF = { pickup: 'PICKUP', own_rider: 'OWN RIDER', partner_rider: 'DELIVERY (rider)' };

  /** Receipt as a list of [style, text] rows. style: 'big' | 'bold' | 'center' | 'bigc' | '' */
  function head(R, store, w) {
    R.push(['headc', store.name || 'Cafresco']);
    if (store.address) wrap(store.address, w).forEach((t) => R.push(['center', t]));
    if (store.phone) R.push(['center', store.phone]);
    R.push(['', '-'.repeat(w)]);
  }
  function itemRows(R, items, w) {
    (items || []).forEach((i) => {
      const wrapped = wrap(`${i.qty}x ${i.name}`, w - 11, '   ');
      wrapped.forEach((t, k) => R.push(['bold', k === 0 ? lr(t, money(i.line_total)) : t]));
      if (i.variant_name) wrap(i.variant_name, w - 3).forEach((t) => R.push(['bold', '   ' + t]));
      if (i.addons && i.addons.length) wrap('+ ' + i.addons.map((a) => a.name).join(', '), w - 3).forEach((t) => R.push(['', '   ' + t]));
      if (i.note) wrap('"' + i.note + '"', w - 3).forEach((t) => R.push(['', '   ' + t]));
    });
  }
  /** In-store POS sale receipt. */
  function posRows(s, store) {
    const w = cols(), R = [], line = '-'.repeat(w);
    head(R, store, w);
    R.push(['bigc', s.code]);
    R.push(['boldc', s.order_type === 'dine_in' ? 'DINE IN' : 'TAKE OUT']);
    R.push(['center', when(s.created_at) + (s.staff_name ? ' - ' + ascii(s.staff_name.split(' ')[0]) : '')]);
    if (s.status === 'voided') R.push(['bigc', '** VOIDED **']);
    if (s.customer_name) R.push(['center', 'Customer: ' + ascii(s.customer_name)]);
    R.push(['', line]);
    itemRows(R, s.items, w);
    R.push(['', line]);
    if (s.discount) { R.push(['', lr('Subtotal', money(s.subtotal))]); R.push(['', lr('Discount', '-' + money(s.discount))]); }
    R.push(['big', lr('TOTAL', money(s.total), colsA())]);
    if (s.payment_method === 'cash') { R.push(['', lr('Cash', money(s.tendered))]); R.push(['bold', lr('Change', money(s.change_due))]); }
    else R.push(['', lr('GCash' + (s.gcash_ref ? ' ref ' + s.gcash_ref : ''), money(s.total))]);
    if (s.stamps_earned) R.push(['center', `Cup Club: +${s.stamps_earned} stamp${s.stamps_earned > 1 ? 's' : ''}`]);
    if (s.note) wrap('Note: ' + s.note, w).forEach((t) => R.push(['', t]));
    R.push(['', line]);
    R.push(['center', 'Not an official receipt']);
    R.push(['center', 'Thank you! @cafresco.ph']);
    return R;
  }
  /** End-of-day summary. */
  function eodRows(r, store) {
    const w = cols(), R = [], line = '-'.repeat(w);
    head(R, store, w);
    R.push(['bigc', 'END OF DAY']);
    R.push(['boldc', new Date(r.date + 'T12:00:00').toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })]);
    R.push(['center', 'Printed ' + when(new Date().toISOString())]);
    R.push(['', line]);
    R.push(['big', lr('TOTAL SALES', money(r.total.net), colsA())]);
    R.push(['', lr(`Transactions`, String(r.total.count))]);
    R.push(['', line]);
    R.push(['bold', 'IN-STORE (POS)']);
    R.push(['', lr(`Sales (${r.pos.count})`, money(r.pos.gross))]);
    if (r.pos.discount) R.push(['', lr('Discounts', '-' + money(r.pos.discount))]);
    R.push(['', lr(`Cash (${r.pos.cash_count})`, money(r.pos.cash))]);
    R.push(['', lr(`GCash (${r.pos.gcash_count})`, money(r.pos.gcash))]);
    R.push(['', lr('Dine in / Take out', `${r.pos.dine_in} / ${r.pos.take_out}`)]);
    if (r.pos.voids) R.push(['', lr(`Voided (${r.pos.voids})`, money(r.pos.void_amount))]);
    R.push(['', line]);
    R.push(['bold', 'ONLINE ORDERS (completed)']);
    R.push(['', lr(`Orders (${r.online.count})`, money(r.online.net))]);
    R.push(['', lr(`GCash (${r.online.gcash_count})`, money(r.online.gcash))]);
    R.push(['', lr(`Pay on pickup (${r.online.pickup_count})`, money(r.online.pickup))]);
    if (r.online.cancelled) R.push(['', lr('Cancelled / rejected', String(r.online.cancelled))]);
    R.push(['', line]);
    R.push(['bold', lr('CASH IN DRAWER (POS)', money(r.total.cash))]);
    R.push(['', lr('All GCash', money(r.total.gcash))]);
    R.push(['', line]);
    R.push(['bold', 'ITEMS SOLD']);
    (r.items || []).forEach((i) => R.push(['', lr(`${i.qty}x ${i.name}`, money(i.amount))]));
    if (!(r.items || []).length) R.push(['', 'No sales yet']);
    R.push(['', line]);
    R.push(['center', 'Cafresco']);
    return R;
  }

  function rows(o, store) {
    if (o.eod) return eodRows(o, store);
    if (o.pos === true) return posRows(o, store);
    const w = cols(), R = [], line = '-'.repeat(w);
    R.push(['headc', store.name || 'Cafresco']);
    if (store.address) wrap(store.address, w).forEach((t) => R.push(['center', t]));
    if (store.phone) R.push(['center', store.phone]);
    R.push(['', line]);
    R.push(['bigc', o.code]);
    R.push(['boldc', (FF[o.fulfillment] || o.fulfillment) + ' - ' + (o.pickup_time ? 'for ' + when(o.pickup_time) : 'ASAP')]);
    R.push(['center', 'Ordered ' + when(o.created_at)]);
    R.push(['', line]);
    R.push(['bold', ascii(o.customer_name)]);
    if (o.customer_mobile) R.push(['', ascii(o.customer_mobile)]);
    if (o.delivery_address) wrap(o.delivery_address, w).forEach((t) => R.push(['', t]));
    if (o.own_rider_info) wrap('Rider: ' + o.own_rider_info, w).forEach((t) => R.push(['', t]));
    if (o.rider) R.push(['', ascii(`Rider: ${o.rider.name} (${o.rider.company})`)]);
    R.push(['', line]);
    (o.items || []).forEach((i) => {
      const wrapped = wrap(`${i.qty}x ${i.name}`, w - 11, '   ');
      wrapped.forEach((t, k) => R.push(['bold', k === 0 ? lr(t, money(i.line_total)) : t]));
      if (i.variant_name) wrap(i.variant_name, w - 3).forEach((t) => R.push(['bold', '   ' + t]));
      if (i.addons && i.addons.length) wrap('+ ' + i.addons.map((a) => a.name).join(', '), w - 3).forEach((t) => R.push(['', '   ' + t]));
      if (i.note) wrap('"' + i.note + '"', w - 3).forEach((t) => R.push(['', '   ' + t]));
    });
    R.push(['', line]);
    R.push(['', lr('Subtotal', money(o.subtotal))]);
    if (o.discount_total) R.push(['', lr('Discount', '-' + money(o.discount_total))]);
    if (o.reward_value) R.push(['', lr('Cup Club: ' + (o.reward_label || 'reward'), '-' + money(o.reward_value))]);
    if (o.points_value) R.push(['', lr(`Points (${o.points_redeemed})`, '-' + money(o.points_value))]);
    R.push(['big', lr('TOTAL', money(o.total), colsA())]);
    const pay = o.payment_method === 'gcash' ? ('GCash' + (o.gcash_ref ? ' ref ' + o.gcash_ref : ' - not paid yet')) : 'Pay on pickup - collect ' + money(o.total);
    wrap(pay, w).forEach((t) => R.push(['', t]));
    if (o.rider_fee !== null && o.rider_fee !== undefined) R.push(['', lr('Rider fee (pay rider)', money(o.rider_fee))]);
    if (o.customer_note) { R.push(['', line]); wrap('Note: ' + o.customer_note, w).forEach((t) => R.push(['bold', t])); }
    R.push(['', line]);
    R.push(['center', 'Thank you!']);
    return R;
  }

  // ---------- ESC/POS bytes ----------
  // ---------- Image (raster) printing for the Medium size ----------
  function raster(o, store) {
    const W = wide() ? 576 : 384;
    const list = rows(o, store);
    const spec = (st) => st.startsWith('big') ? { px: 30, lh: 36, w: 800 } : st.startsWith('head') ? { px: 23, lh: 28, w: 800 } : { px: 18, lh: 22, w: st.startsWith('bold') ? 700 : 500 };
    const H = list.reduce((h, [st]) => h + spec(st).lh, 0) + 8;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#000'; g.textBaseline = 'top';
    let y = 2;
    list.forEach(([st, t]) => {
      const sp = spec(st);
      const center = st.endsWith('c') || st === 'center';
      let px = sp.px;
      g.font = `${sp.w} ${px}px "Courier New", "Droid Sans Mono", monospace`;
      while (g.measureText(t).width > W && px > 10) { px -= 1; g.font = `${sp.w} ${px}px "Courier New", "Droid Sans Mono", monospace`; }
      const tw = g.measureText(t).width;
      g.fillText(t, center ? Math.max(0, (W - tw) / 2) : 0, y + (sp.lh - px) / 2);
      y += sp.lh;
    });
    const img = g.getImageData(0, 0, W, H).data;
    const bw = W / 8;
    const out = [0x1b, 0x40];
    const STRIP = 200; // rows per image command; some printers have a small buffer
    for (let y0 = 0; y0 < H; y0 += STRIP) {
      const h = Math.min(STRIP, H - y0);
      out.push(0x1d, 0x76, 0x30, 0x00, bw & 0xff, (bw >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff);
      for (let yy = y0; yy < y0 + h; yy++) {
        for (let xb = 0; xb < bw; xb++) {
          let byte = 0;
          for (let bit = 0; bit < 8; bit++) {
            const i = (yy * W + xb * 8 + bit) * 4;
            if (img[i] * 0.3 + img[i + 1] * 0.59 + img[i + 2] * 0.11 < 150) byte |= 0x80 >> bit;
          }
          out.push(byte);
        }
      }
    }
    out.push(0x1b, 0x4a, 64);
    return new Uint8Array(out);
  }

  function escpos(o, store) {
    if (medium() && typeof document !== 'undefined') return raster(o, store);
    const b = [0x1b, 0x40, 0x1b, 0x33, small() ? 20 : 26]; // init + tighter line spacing
    const push = (arr) => { for (const x of arr) b.push(x); };
    const text = (s) => { for (let k = 0; k < s.length; k++) b.push(s.charCodeAt(k) & 0x7f); b.push(0x0a); };
    rows(o, store).forEach(([st, t]) => {
      const center = st.endsWith('c') || st === 'center';
      const big = st.startsWith('big'), head = st.startsWith('head');
      const bold = big || head || st.startsWith('bold');
      push([0x1b, 0x61, center ? 1 : 0]);
      push([0x1b, 0x4d, small() && !big && !head ? 1 : 0]); // font B for normal lines
      push([0x1b, 0x45, bold ? 1 : 0]);
      push([0x1d, 0x21, big ? 0x01 : 0x00]); // double height only
      push([0x1b, 0x33, big ? 34 : small() ? 20 : 26]);
      text(t);
    });
    push([0x1b, 0x45, 0, 0x1d, 0x21, 0, 0x1b, 0x61, 0, 0x1b, 0x4d, 0, 0x1b, 0x32]);
    push([0x1b, 0x4a, 64]); // short feed so the last line clears the tear bar
    return new Uint8Array(b);
  }

  // ---------- HTML (browser print) ----------
  function html(o, store) {
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const mm = Number(P.width) === 80 ? 80 : 58;
    const body = rows(o, store).map(([st, t]) => {
      const center = st.endsWith('c') || st === 'center';
      const big = st.startsWith('big'), head = st.startsWith('head'), bold = big || head || st.startsWith('bold');
      const scale = small() ? (big ? 'font-size:1.3em;transform:scaleY(1.5);margin:.2em 0;' : head ? 'font-size:1.3em;' : '') : (big ? 'transform:scaleY(1.6);margin:.25em 0;' : '');
      return `<div style="${center ? 'text-align:center;' : ''}${bold ? 'font-weight:700;' : ''}${scale}">${esc(t) || '&nbsp;'}</div>`;
    }).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(o.code)}</title><style>
      @page{size:${mm}mm auto;margin:0}html,body{margin:0;padding:0}
      body{width:${mm - 4}mm;padding:2mm;font:${medium() ? (mm === 80 ? 10 : 9.6) : small() ? (mm === 80 ? 9.2 : 8.4) : (mm === 80 ? 12 : 10.5)}px/1.2 "Courier New",monospace;color:#000;white-space:pre}
    </style></head><body>${body}</body></html>`;
  }

  function browserPrint(o, store) {
    return new Promise((resolve) => {
      const f = document.createElement('iframe');
      f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
      document.body.appendChild(f);
      const d = f.contentWindow.document;
      d.open(); d.write(html(o, store)); d.close();
      setTimeout(() => {
        try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { /* ignore */ }
        setTimeout(() => { f.remove(); resolve(); }, 1500);
      }, 250);
    });
  }

  // ---------- Bluetooth ----------
  const btSupported = () => !!(navigator.bluetooth && navigator.bluetooth.requestDevice);
  async function findChar(server) {
    const services = await server.getPrimaryServices();
    for (const s of services) {
      let chars = [];
      try { chars = await s.getCharacteristics(); } catch (e) { continue; }
      const c = chars.find((x) => x.properties.writeWithoutResponse) || chars.find((x) => x.properties.write);
      if (c) return c;
    }
    throw new Error('This Bluetooth device has no printer channel. Pick the printer (e.g. PT-210) from the list.');
  }
  async function btOpen(device) {
    const server = device.gatt.connected ? device.gatt : await device.gatt.connect();
    BT.ch = await findChar(server);
    BT.device = device;
    P.btName = device.name || 'Printer';
    save();
    changed();
  }
  async function btConnect() {
    if (!btSupported()) throw new Error('Bluetooth printing needs Chrome on Android (or a PC with Bluetooth). Try the RawBT option instead.');
    const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: SERVICES });
    device.addEventListener('gattserverdisconnected', () => { BT.ch = null; changed(); });
    await btOpen(device);
  }
  /** Reconnect without a tap, where Chrome allows it (remembered devices). */
  async function btReconnect() {
    if (BT.ch) return true;
    try {
      if (BT.device) { await btOpen(BT.device); return true; }
      if (navigator.bluetooth && navigator.bluetooth.getDevices) {
        const list = await navigator.bluetooth.getDevices();
        const d = list.find((x) => x.name === P.btName) || list[0];
        if (d) { d.addEventListener('gattserverdisconnected', () => { BT.ch = null; changed(); }); await btOpen(d); return true; }
      }
    } catch (e) { /* needs a tap */ }
    return false;
  }
  async function btWrite(bytes) {
    if (!BT.ch && !(await btReconnect())) throw new Error('Printer not connected. Tap "Connect printer".');
    const size = 180;
    for (let k = 0; k < bytes.length; k += size) {
      const chunk = bytes.slice(k, k + size);
      if (BT.ch.properties.writeWithoutResponse && BT.ch.writeValueWithoutResponse) { await BT.ch.writeValueWithoutResponse(chunk); await new Promise((r) => setTimeout(r, 30)); }
      else await BT.ch.writeValue(chunk);
    }
  }

  // ---------- RawBT ----------
  function rawbt(bytes) {
    let s = '';
    for (let k = 0; k < bytes.length; k++) s += String.fromCharCode(bytes[k]);
    const b64 = btoa(s);
    // Try the RawBT local socket first (no app switch); fall back to the app link.
    return new Promise((resolve) => {
      let done = false;
      const viaIntent = () => { if (done) return; done = true; location.href = 'intent:base64,' + b64 + '#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;'; resolve(); };
      try {
        const ws = new WebSocket('ws://127.0.0.1:40213/');
        ws.binaryType = 'arraybuffer';
        const t = setTimeout(() => { try { ws.close(); } catch (e) { /* ignore */ } viaIntent(); }, 1200);
        ws.onopen = () => { clearTimeout(t); ws.send(bytes); setTimeout(() => ws.close(1000), 300); done = true; resolve(); };
        ws.onerror = () => { clearTimeout(t); viaIntent(); };
      } catch (e) { viaIntent(); }
    });
  }

  // ---------- Public ----------
  let store = null;
  async function storeInfo() {
    if (store) return store;
    try { const c = await CF.api('config'); store = { name: c.store_name, address: c.store_address, phone: c.store_phone }; } catch (e) { store = { name: 'Cafresco' }; }
    return store;
  }
  async function print(o) {
    const st = await storeInfo();
    const copies = Math.max(1, Math.min(3, Number(P.copies) || 1));
    for (let n = 0; n < copies; n++) {
      if (P.method === 'browser') await browserPrint(o, st);
      else if (P.method === 'rawbt') await rawbt(escpos(o, st));
      else await btWrite(escpos(o, st));
    }
  }
  const sample = () => ({
    code: 'TEST-001', created_at: new Date().toISOString(), fulfillment: 'pickup', customer_name: 'Test print', customer_mobile: '0917 000 0000',
    items: [{ qty: 1, name: 'Spanish Latte', variant_name: 'Iced 16oz', line_total: 150, addons: [{ name: 'Extra shot' }], note: 'Less ice' }, { qty: 2, name: 'Ube Cheese Pandesal', line_total: 120, addons: [] }],
    subtotal: 270, total: 270, payment_method: 'pay_on_pickup', customer_note: 'Printer works!',
  });

  CF.printer = {
    settings: P, save, rows, escpos, html, print, onChange: (f) => listeners.push(f),
    testPrint: () => print(sample()),
    btSupported, btConnect, btReconnect,
    connected: () => P.method !== 'bluetooth' || !!BT.ch,
    statusText: () => P.method === 'browser' ? 'Print dialog' : P.method === 'rawbt' ? 'RawBT app' : (BT.ch ? 'Connected to ' + (P.btName || 'printer') : 'Not connected'),
  };
})();
