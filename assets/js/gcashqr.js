/* GCash / QR Ph helpers: read a QR image, and redraw a QR with the exact amount filled in.
 * QR Ph is EMVCo: tag 01 "11" static / "12" dynamic, tag 54 amount, tag 63 CRC16-CCITT. */
(function () {
  'use strict';
  const V = '15';
  const loaded = {};
  function loadScript(src) {
    if (!loaded[src]) loaded[src] = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => { delete loaded[src]; rej(new Error('Could not load the QR tool. Check your connection.')); };
      document.head.appendChild(s);
    });
    return loaded[src];
  }

  function crc(s) {
    let c = 0xffff;
    for (let i = 0; i < s.length; i++) {
      c ^= s.charCodeAt(i) << 8;
      for (let b = 0; b < 8; b++) c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    }
    return c.toString(16).toUpperCase().padStart(4, '0');
  }
  function parse(s) {
    const out = [];
    let i = 0;
    while (i < s.length) {
      const tag = s.substr(i, 2), len = parseInt(s.substr(i + 2, 2), 10);
      if (!/^\d\d$/.test(tag) || isNaN(len) || i + 4 + len > s.length) return null;
      out.push([tag, s.substr(i + 4, len)]);
      i += 4 + len;
    }
    return out;
  }
  const field = (tag, v) => tag + String(v.length).padStart(2, '0') + v;
  function valid(s) {
    if (!s || !s.startsWith('000201') || s.slice(-8, -4) !== '6304') return false;
    return crc(s.slice(0, -4)) === s.slice(-4).toUpperCase() && !!parse(s);
  }
  /** The same QR with the amount filled in (pesos). */
  function withAmount(payload, amount) {
    const t = parse(payload);
    if (!t) return payload;
    const amt = Number(amount).toFixed(2);
    const kept = t.filter(([k]) => !['54', '63'].includes(k)).map(([k, v]) => [k, k === '01' ? '12' : v]);
    kept.push(['54', amt]);
    kept.sort((a, b) => Number(a[0]) - Number(b[0]));
    const body = kept.map(([k, v]) => field(k, v)).join('') + '6304';
    return body + crc(body);
  }
  const name = (payload) => { const t = parse(payload || '') || []; const n = t.find(([k]) => k === '59'); return n ? n[1] : ''; };

  /** Read the text inside a QR image (File or URL). */
  async function read(src) {
    await loadScript('assets/js/vendor/jsQR.js?v=' + V);
    const url = typeof src === 'string' ? src : URL.createObjectURL(src);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not open that image.')); i.src = url; });
    const tryScale = (max) => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height);
      return window.jsQR(d.data, c.width, c.height, { inversionAttempts: 'attemptBoth' });
    };
    const hit = tryScale(1200) || tryScale(800) || tryScale(2000);
    if (typeof src !== 'string') URL.revokeObjectURL(url);
    if (!hit) throw new Error('No QR code found in that image. Use a clear screenshot of your GCash QR.');
    const text = hit.data.trim();
    if (!valid(text)) throw new Error('That is not a GCash / QR Ph payment code. In GCash, open Profile > My QR code (or Receive money) and save the QR.');
    return text;
  }

  /** SVG markup of a QR for the given text. */
  async function svg(text) {
    await loadScript('assets/js/vendor/qrcode.js?v=' + V);
    const q = window.qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 3, scalable: true });
  }

  /** Fill every [data-gqr] element (data-gqr = payload, data-amt = pesos) with its QR. */
  async function render(root) {
    const els = (root || document).querySelectorAll('[data-gqr]');
    for (const el of els) {
      try { el.innerHTML = await svg(withAmount(el.dataset.gqr, el.dataset.amt)); } catch (e) { el.textContent = e.message; }
    }
  }

  CF.gcashQR = { read, svg, render, withAmount, valid, name, crc };
})();
