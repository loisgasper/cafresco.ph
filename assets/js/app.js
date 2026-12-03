/* Cafresco customer app */
(function () {
  'use strict';
  const { api, esc, peso, $, $$, toast, modal, busy, formData, router, fmtDate, systemNotify } = CF;
  const view = $('#view');
  const S = { user: null, cfg: {}, menu: null, cat: 'all', notifSince: 0 };

  // ---------- Cart (kept on this device) ----------
  const Cart = {
    items: [],
    load() { try { this.items = JSON.parse(localStorage.getItem('cf_cart') || '[]'); } catch (e) { this.items = []; } },
    save() { try { localStorage.setItem('cf_cart', JSON.stringify(this.items)); } catch (e) { /* ignore */ } updateCartBadge(); },
    add(item) {
      const key = [item.product_id, item.variant_id || 0, (item.addon_ids || []).slice().sort().join('.'), item.note || ''].join('|');
      const ex = this.items.find((i) => i.key === key);
      if (ex) ex.qty = Math.min(50, ex.qty + item.qty); else this.items.push({ ...item, key });
      this.save();
    },
    count() { return this.items.reduce((s, i) => s + i.qty, 0); },
    total() { return this.items.reduce((s, i) => s + i.unit * i.qty, 0); },
    clear() { this.items = []; this.save(); },
  };

  function updateCartBadge() {
    const n = Cart.count();
    $$('[data-cartcount]').forEach((b) => { b.textContent = n; b.classList.toggle('hidden', n === 0); });
    $$('[data-carttotal]').forEach((b) => { b.textContent = peso(Cart.total()); });
    $('#cartFab').classList.toggle('hidden', n === 0 || /^#\/(cart|checkout|pos)/.test(location.hash));
  }

  function setNav(name) {
    $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
    updateCartBadge();
  }

  const verified = () => S.user && S.user.email_verified && (!S.cfg.require_mobile_verification || S.user.mobile_verified);

  // ---------- Menu ----------
  let rotTimer = null;
  async function showMenu() {
    setNav('menu');
    if (!S.menu) {
      view.innerHTML = '<div class="spinner"></div>';
      try { S.menu = await api('menu'); } catch (e) { view.innerHTML = `<div class="wrap"><div class="notice bad">${esc(e.message)}</div></div>`; return; }
    }
    const m = S.menu;
    // Tabs: All, real categories, then smart filters (favorites, coffee, non-coffee) when they have items.
    const smart = [
      { id: 'fav', name: '✿ Favorites', test: (p) => p.featured },
      { id: 'coffee', name: 'Coffee', test: (p) => p.drink_type === 'coffee' },
      { id: 'non_coffee', name: 'Non-Coffee', test: (p) => p.drink_type === 'non_coffee' },
    ].filter((f) => m.products.some(f.test) && !m.categories.some((c) => c.name.toLowerCase().replace(/[^a-z]/g, '') === f.id.replace('_', '')));
    const cats = [{ id: 'all', name: 'All' }, ...m.categories.filter((c) => m.products.some((p) => p.category_id === Number(c.id))), ...smart];
    if (!cats.some((c) => String(c.id) === String(S.cat))) S.cat = 'all';
    const smartSel = smart.find((f) => f.id === S.cat);
    const promo = m.promos[0];
    const bakes = CF.BAKES || [];
    const catOrder = (p) => { const i = m.categories.findIndex((c) => Number(c.id) === p.category_id); return i < 0 ? 99 : i; };
    const favs = m.products.filter((p) => p.featured).sort((x, y) => catOrder(x) - catOrder(y)).map((p) => p.name);
    const words = favs.length ? favs : ['Spanish Latte', 'Matcha', 'Biscoff', 'Cappuccino'];
    const banner = (S.cfg.banner_text || '').split('·').map((t) => t.trim()).filter(Boolean);
    if (promo) banner.unshift(`${promo.name} · ${promo.type === 'percent' ? Number(promo.value) + '% off' : peso(promo.value) + ' off'}`);
    const bannerHtml = banner.length ? `<div class="marquee" aria-label="${esc(banner.join('. '))}"><div class="track" aria-hidden="true">${[...banner, ...banner, ...banner, ...banner].map((t) => `<span>${esc(t)}</span>`).join('')}</div></div>` : '';

    // When "All" is selected, group drinks under their category headings.
    const groups = S.cat === 'all'
      ? [...m.categories.map((c) => ({ name: c.name, items: m.products.filter((p) => p.category_id === Number(c.id)) })),
         { name: 'More', items: m.products.filter((p) => !p.category_id || !m.categories.some((c) => Number(c.id) === p.category_id)) }].filter((g) => g.items.length)
      : [{ name: null, items: m.products.filter(smartSel ? smartSel.test : (p) => p.category_id === Number(S.cat)) }];

    view.innerHTML = `
      ${bannerHtml}
      <section class="hero warm${bakes.length ? ' has-car' : ''}"><div class="wrap">
        <svg class="steam" viewBox="0 0 120 150" aria-hidden="true"><path d="M30 140 C10 110 50 90 30 60 S40 20 30 5"/><path d="M60 140 C40 110 80 90 60 60 S70 20 60 5"/><path d="M90 140 C70 110 110 90 90 60 S100 20 90 5"/></svg>
        <div class="hero-text">
          <div class="label">Pickup · Takeout · Partner riders</div>
          <h1>Your <span class="rotator" id="rot">${esc(words[0])}</span><br>is a tap away.</h1>
          <p style="max-width:36ch;color:var(--ink-2)">Order ahead from our home café, pay with GCash, and grab it when it's ready. Members earn points on every online order.</p>
          ${!S.cfg.store_open ? '<div class="notice bad"><b>We are closed for online orders right now.</b> You can still browse the menu.</div>' : ''}
        </div>
        ${bakes.length ? bakeCarouselHtml() : ''}
        <div class="stamp">
          <div class="label">Open</div>
          <div style="font-weight:800;font-size:1.1rem">${esc(S.cfg.store_hours || '')}</div>
          ${S.cfg.store_address ? `<div class="small muted">${esc(S.cfg.store_address)}</div>` : ''}
          ${S.user && S.user.loyalty && stampsOn() ? `<a class="herocard" href="#/account"><span class="mono small">${esc(S.user.name.split(' ')[0])}'s card</span><b>☕ ${S.user.loyalty.on_card}/${S.user.loyalty.card_size}</b>
              <span class="small">${S.user.loyalty.rewards.length ? `🎁 ${S.user.loyalty.rewards.length} reward${S.user.loyalty.rewards.length > 1 ? 's' : ''} ready` : S.user.loyalty.next ? `${S.user.loyalty.next.cups_left} to ${esc(S.user.loyalty.next.label)}` : ''}</span></a>`
            : S.user ? `<div style="margin-top:10px" class="mono small">${esc(S.user.name.split(' ')[0])} · <b>${S.user.points}</b> pts</div>`
            : `<a class="btn sm clay" style="margin-top:12px" href="#/register">${stampsOn() ? 'Join the Cup Club' : 'Join &amp; earn points'}</a>${stampsOn() ? '<div class="small muted" style="margin-top:8px">5th cup ₱40 off · 10th &amp; 15th ₱50 off · 20th cup free</div>' : ''}`}
          <div class="sizes"><span>☕ Hot <b>8oz</b></span><span>🧊 Iced <b>16oz</b></span></div>
          <div class="small muted" style="margin-top:10px"><span style="color:var(--clay)">✿</span> = customer favorite</div>
        </div>
      </div></section>
      <div class="wrap">
        ${verifyBanner()}
        <div class="cats" role="tablist">${cats.map((c) => `<button data-cat="${c.id}" class="${String(S.cat) === String(c.id) ? 'on' : ''}">${esc(c.name)}</button>`).join('')}</div>
        ${groups.some((g) => g.items.length) ? groups.map((g) => `
          ${g.name ? `<div class="cat-title"><h2>${esc(g.name)}</h2><span class="label">${g.items.length} drinks</span></div>` : ''}
          <div class="menu-list">${g.items.map(drinkCard).join('')}</div>`).join('') : '<div class="empty" style="margin-top:20px">No items here yet.</div>'}
      </div>
      ${coffeeGuide()}
      ${footer()}`;
    $$('[data-cat]').forEach((b) => b.onclick = () => { S.cat = b.dataset.cat; showMenu(); });
    const onTab = $('.cats button.on');
    if (onTab && S.cat !== 'all') onTab.parentElement.scrollLeft = onTab.offsetLeft - 16;
    $$('[data-pid]').forEach((b) => b.onclick = () => openProduct(Number(b.dataset.pid)));
    $$('[data-resend]').forEach((b) => b.onclick = () => resendEmail(b));
    if (bakes.length) startBakeCarousel();
    clearInterval(rotTimer);
    let i = 0;
    rotTimer = setInterval(() => {
      const el = $('#rot');
      if (!el) { clearInterval(rotTimer); return; }
      i = (i + 1) % words.length;
      el.textContent = words[i];
      el.classList.toggle('swap', false);
      void el.offsetWidth;
      el.classList.toggle('swap', true);
    }, 2600);
  }

  // ---------- Loyalty stamp card ----------
  const stampsOn = () => S.cfg.loyalty_mode !== 'points';
  const CUP_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9h11v4.5A4.5 4.5 0 0 1 11.5 18h-2A4.5 4.5 0 0 1 5 13.5z" fill="currentColor"/><path d="M16 10.5h1.5a2 2 0 0 1 0 4H16" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 3.5c-.8 1 .8 1.8 0 3M11 3.5c-.8 1 .8 1.8 0 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const tilt = (i) => [-9, 6, -4, 11, -7, 3, 8, -11, 5, -3][i % 10];

  /** The Cafresco Cup Club card. L = user.loyalty (or a preview ladder for guests). */
  function loyaltyCard(L, { mini = false, guest = false } = {}) {
    const size = L.card_size || 20, on = L.on_card || 0;
    const ms = {}; (L.ladder || []).forEach((m) => { ms[m.at] = m; });
    const slots = Array.from({ length: size }, (_, i) => {
      const n = i + 1, m = ms[n], filled = n <= on, next = n === on + 1;
      return `<span class="slot${filled ? ' filled' : ''}${m ? ' ms' : ''}${next ? ' next' : ''}" style="--r:${tilt(i)}deg" title="${m ? n + (n === 1 ? 'st' : 'th') + ' cup: ' + esc(m.label) : 'Cup ' + n}">
        ${filled ? CUP_SVG : m ? `<em>${esc(m.short)}</em>` : `<i>${n}</i>`}${m && filled ? `<b class="tagm">${esc(m.short)}</b>` : ''}</span>`;
    }).join('');
    const pct = Math.round((on / size) * 100);
    const nextTxt = guest ? 'Sign up and every drink you order online gets a stamp.'
      : L.next ? `<b>${L.next.cups_left}</b> more cup${L.next.cups_left === 1 ? '' : 's'} to <b>${esc(L.next.label)}</b>` : 'Card complete!';
    return `<div class="lcard${mini ? ' mini' : ''}">
      <span class="hole" aria-hidden="true"></span>
      <div class="lcard-top">
        <div><span class="lscript">Cafresco</span><b class="ltitle">Cup Club</b></div>
        <div class="lcount"><b>${on}</b><span>/${size}</span></div>
      </div>
      <div class="stamps" style="--cols:${size % 5 === 0 ? 5 : size % 4 === 0 ? 4 : 5}">${slots}</div>
      <div class="lfoot">
        <div class="lbar"><i style="width:${pct}%"></i></div>
        <div class="lnext">☕ ${nextTxt}</div>
        ${!mini && !guest ? `<div class="ladder">${(L.ladder || []).map((m) => `<span>${m.at}${m.at === 1 ? 'st' : 'th'} cup · <b>${esc(m.label)}</b></span>`).join('')}</div>` : ''}
      </div>
    </div>`;
  }

  function rewardChips(rewards) {
    return rewards.length ? `<div class="rewards">${rewards.map((r) => `<div class="reward"><span class="rbadge">${esc(r.short)}</span><div><b>${esc(r.label)}</b><div class="small muted">Unlocked on your ${esc(r.earned_on)}</div></div></div>`).join('')}</div>` : '';
  }

  // ---------- Bakes: hero carousel ----------
  const bakeSrc = (b, thumb) => `assets/bakes/${thumb ? 'thumb/' : ''}${b.f}.webp`;
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let carTimer = null, carIdx = 0;
  function bakeCarouselHtml() {
    const b = CF.BAKES[carIdx];
    return `<div class="bakecar" id="bakecar" role="region" aria-roledescription="carousel" aria-label="Fresh bakes" tabindex="0">
      <img class="on" src="${bakeSrc(b)}" alt="${esc(b.name)}" width="600" height="750" fetchpriority="high">
      <img alt="" width="600" height="750">
      <span class="count mono" id="carCount"></span>
      <div class="cap"><span class="label">Fresh from our oven</span><b id="carName">${esc(b.name)}</b><span class="more">See all bakes →</span></div>
      <button class="arrow prev" type="button" aria-label="Previous photo">‹</button>
      <button class="arrow next" type="button" aria-label="Next photo">›</button>
      <div class="bar"><i id="carBar"></i></div>
    </div>`;
  }
  function startBakeCarousel() {
    const box = $('#bakecar');
    if (!box) return;
    const list = CF.BAKES, imgs = $$('img', box), DUR = 4200;
    let front = 0, busyFlip = false, paused = false;
    const pad = (n) => String(n).padStart(2, '0');
    const setCount = () => { $('#carCount').textContent = `${pad(carIdx + 1)} / ${list.length}`; };
    const runBar = () => {
      const bar = $('#carBar'); if (!bar) return;
      bar.classList.remove('run'); bar.style.setProperty('--dur', DUR + 'ms'); void bar.offsetWidth;
      if (!paused) bar.classList.add('run');
    };
    const go = (dir) => {
      if (busyFlip || !document.body.contains(box)) return;
      busyFlip = true;
      carIdx = (carIdx + dir + list.length) % list.length;
      const b = list[carIdx], back = imgs[1 - front], cur = imgs[front], name = $('#carName');
      const swap = () => {
        cur.classList.remove('on'); back.classList.add('on'); back.alt = b.name; cur.alt = '';
        front = 1 - front; name.classList.add('out');
        setTimeout(() => { name.textContent = b.name; name.classList.remove('out'); }, 300);
        setCount(); runBar();
        setTimeout(() => { busyFlip = false; }, 500);
        const nx = new Image(); nx.src = bakeSrc(list[(carIdx + 1) % list.length]); // warm the next one
      };
      back.onload = null;
      if (back.getAttribute('src') === bakeSrc(b) && back.complete) { swap(); return; }
      back.onload = () => { back.onload = null; (back.decode ? back.decode().catch(() => {}) : Promise.resolve()).then(swap); };
      back.onerror = () => { busyFlip = false; };
      back.src = bakeSrc(b);
    };
    const schedule = () => { clearInterval(carTimer); carTimer = setInterval(() => { if (!document.body.contains(box)) { clearInterval(carTimer); return; } if (!paused && !document.hidden) go(1); }, DUR); };
    setCount(); runBar(); schedule();
    { const nx = new Image(); nx.src = bakeSrc(list[(carIdx + 1) % list.length]); }
    box.addEventListener('mouseenter', () => { paused = true; runBar(); });
    box.addEventListener('mouseleave', () => { paused = false; runBar(); schedule(); });
    $('.arrow.prev', box).onclick = (e) => { e.stopPropagation(); go(-1); schedule(); };
    $('.arrow.next', box).onclick = (e) => { e.stopPropagation(); go(1); schedule(); };
    box.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { go(-1); schedule(); } else if (e.key === 'ArrowRight') { go(1); schedule(); } else if (e.key === 'Enter') location.hash = '#/bakes/' + carIdx;
    });
    // Swipe left/right to change photo, tap to open the gallery.
    let sx = null, sy = 0;
    box.addEventListener('pointerdown', (e) => { if (e.target.closest('.arrow')) return; sx = e.clientX; sy = e.clientY; });
    box.addEventListener('pointerup', (e) => {
      if (sx === null) return;
      const dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) { go(dx < 0 ? 1 : -1); schedule(); }
      else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) location.hash = '#/bakes/' + carIdx;
    });
    box.addEventListener('pointercancel', () => { sx = null; });
  }

  // ---------- Bakes: gallery page ----------
  let bakeGroup = 'all';
  function showBakes(openAt) {
    setNav('bakes');
    clearInterval(carTimer);
    const list = CF.BAKES || [];
    const groups = ['all', ...new Set(list.map((b) => b.group))];
    if (!groups.includes(bakeGroup)) bakeGroup = 'all';
    view.innerHTML = `
      <section class="bakes-hero"><div class="wrap">
        <div>
        <div class="label">From the oven · ${list.length} photos</div>
        <h1>Fresh bakes</h1>
        <span class="script">baked in small batches, every week</span>
        <p>Cakes, cookies, breads and little treats from our home kitchen. What comes out of the oven changes day to day, so ask what's fresh when you order.</p>
        </div>
        <div class="bakes-stack" aria-hidden="true">${['burnt-basque', 'churros2', 'korean-garlic-bun'].map((f) => list.find((b) => b.f === f)).filter(Boolean).map((b) => `<img src="${bakeSrc(b, true)}" alt="">`).join('')}</div>
      </div></section>
      <div class="wrap">
        <div class="cats" role="tablist">${groups.map((g) => `<button data-g="${esc(g)}" class="${g === bakeGroup ? 'on' : ''}">${g === 'all' ? 'All' : esc(g)}</button>`).join('')}</div>
        <div class="bakes-grid" id="bgrid"></div>
        <div class="bakes-cta"><a class="btn clay" href="#/">Pair it with a drink →</a></div>
      </div>
      ${footer()}`;
    const grid = $('#bgrid');
    let io = null;
    const render = () => {
      const items = list.map((b, i) => ({ b, i })).filter(({ b }) => bakeGroup === 'all' || b.group === bakeGroup);
      grid.innerHTML = items.map(({ b, i }, k) => `<button class="bake${k % 9 === 0 ? ' big' : ''}" data-bi="${i}" style="transition-delay:${(k % 6) * 60}ms">
        <img src="${bakeSrc(b, k % 9 !== 0)}" alt="${esc(b.name)}" loading="${k < 6 ? 'eager' : 'lazy'}" width="300" height="375">
        <span class="cap"><b>${esc(b.name)}</b><small>${esc(b.group)}</small></span></button>`).join('');
      if (io) io.disconnect();
      if ('IntersectionObserver' in window && !reduceMotion()) {
        io = new IntersectionObserver((es) => es.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } }), { rootMargin: '0px 0px -40px 0px' });
        $$('.bake', grid).forEach((t) => io.observe(t));
      } else $$('.bake', grid).forEach((t) => t.classList.add('in'));
      $$('.bake', grid).forEach((t) => t.onclick = () => openLightbox(Number(t.dataset.bi), items.map((x) => x.i)));
    };
    render();
    $$('[data-g]').forEach((btn) => btn.onclick = () => {
      if (btn.dataset.g === bakeGroup) return;
      bakeGroup = btn.dataset.g;
      $$('[data-g]').forEach((x) => x.classList.toggle('on', x === btn));
      grid.classList.add('fade');
      setTimeout(() => { render(); grid.classList.remove('fade'); }, 250);
    });
    if (openAt !== undefined && list[Number(openAt)]) openLightbox(Number(openAt), list.map((_, i) => i));
  }

  function openLightbox(start, order) {
    const list = CF.BAKES;
    let pos = Math.max(0, order.indexOf(start));
    const lb = document.createElement('div');
    lb.className = 'lightbox overlay';
    lb.setAttribute('role', 'dialog'); lb.setAttribute('aria-modal', 'true'); lb.setAttribute('aria-label', 'Bakes gallery');
    lb.innerHTML = `<button class="close" aria-label="Close">✕</button>
      <div class="frame"><img alt=""><img alt=""></div>
      <div class="meta"><b></b><span></span></div>
      <button class="lb-prev" aria-label="Previous">‹</button><button class="lb-next" aria-label="Next">›</button>`;
    document.body.appendChild(lb);
    document.body.style.overflow = 'hidden';
    const imgs = $$('.frame img', lb), title = $('.meta b', lb), sub = $('.meta span', lb);
    let front = 0, token = 0;
    const show = (first) => {
      const b = list[order[pos]], t = ++token, back = first ? imgs[0] : imgs[1 - front];
      title.textContent = b.name;
      sub.textContent = `${b.group} · ${pos + 1} / ${order.length}`;
      const flip = () => {
        if (t !== token) return;
        if (!first) { imgs[front].classList.remove('on'); front = 1 - front; }
        back.alt = b.name; back.classList.add('on');
      };
      back.onload = () => { back.onload = null; flip(); };
      back.src = bakeSrc(b);
      if (back.complete && back.naturalWidth) { back.onload = null; flip(); }
      [1, -1].forEach((d) => { const n = new Image(); n.src = bakeSrc(list[order[(pos + d + order.length) % order.length]]); });
      try { history.replaceState(null, '', '#/bakes/' + order[pos]); } catch (e) { /* ignore */ }
    };
    const step = (d) => { pos = (pos + d + order.length) % order.length; show(false); };
    const close = () => {
      document.removeEventListener('keydown', onKey);
      lb.style.transition = 'opacity .25s ease'; lb.style.opacity = '0';
      setTimeout(() => { lb.parentNode && lb.parentNode.removeChild(lb); document.body.style.overflow = ''; }, 250);
      try { history.replaceState(null, '', '#/bakes'); } catch (e) { /* ignore */ }
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowRight') step(1); else if (e.key === 'ArrowLeft') step(-1); };
    document.addEventListener('keydown', onKey);
    $('.close', lb).onclick = close;
    $('.lb-prev', lb).onclick = () => step(-1);
    $('.lb-next', lb).onclick = () => step(1);
    lb.addEventListener('click', (e) => { if (e.target === lb) close(); });
    let sx = null, sy = 0;
    lb.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; });
    lb.addEventListener('pointerup', (e) => {
      if (sx === null) return;
      const dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
      else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) close();
    });
    show(true);
    $('.close', lb).focus({ preventScroll: true });
  }

  function drinkCard(p) {
    const prices = p.variants.length
      ? p.variants.slice().sort((a, b) => a.price - b.price).map((v) => `<span><small>${esc(v.name)}</small><b>${peso(v.price).replace('.00', '')}</b></span>`).join('')
      : `<span><b>${peso(p.price).replace('.00', '')}</b></span>`;
    return `<button class="drink${p.sold_out ? ' soldout' : ''}" data-pid="${p.id}" ${p.sold_out ? 'disabled' : ''}>
      <div class="info">
        <div class="name">${p.featured ? '<span class="fav" title="Customer favorite">✿</span>' : ''}${esc(p.name)} ${p.sold_out ? '<span class="tag">Sold out</span>' : ''}</div>
        ${p.description ? `<div class="desc">${esc(p.description)}</div>` : ''}
        <div class="prices">${prices}</div>
      </div>
      ${p.sold_out ? '' : '<span class="plus" aria-hidden="true">+</span>'}
    </button>`;
  }

  function coffeeGuide() {
    const items = [
      ['Americano', 'Espresso softened with hot or iced water. Clean, bold, and quietly strong.'],
      ['Latte', 'Espresso blended with steamed or iced milk. Smooth, creamy, and comforting in every sip.'],
      ['Cappuccino', 'Espresso with steamed or iced milk and a cloud of foam. Rich, airy, and perfectly balanced.'],
      ['Flavored Lattes', 'Espresso, milk, and a touch of your chosen flavor. Familiar, comforting, and easy to enjoy.'],
    ];
    return `<section class="guide"><div class="wrap">
      <div class="row" style="justify-content:space-between;align-items:flex-end">
        <h2 class="script">A Little Coffee Guide</h2><span class="note">You can ask for sugar! ♡</span>
      </div>
      <div class="guide-grid">${items.map(([t, d]) => `<div class="guide-card"><h3>${t}</h3><p>${d}</p></div>`).join('')}</div>
    </div></section>`;
  }

  function verifyBanner() {
    if (!S.user || S.user.role !== 'customer') return '';
    if (!S.user.email_verified) return `<div class="notice clay" style="margin-top:16px"><b>Verify your email to start ordering.</b> We sent a link to ${esc(S.user.email)}. <button class="btn sm ghost" data-resend style="margin-left:6px">Resend</button></div>`;
    if (S.cfg.require_mobile_verification && !S.user.mobile_verified) return '<div class="notice clay" style="margin-top:16px"><b>Verify your mobile number to order.</b> <a href="#/account">Verify now →</a></div>';
    return '';
  }

  function footer() {
    return `<footer class="footer"><div class="wrap row" style="justify-content:space-between">
      <div><b>CAFRESCO</b><div class="muted small">${esc(S.cfg.store_address || '')}</div></div>
      <div class="row small">${S.cfg.facebook_url ? `<a href="${esc(S.cfg.facebook_url)}" target="_blank" rel="noopener">Facebook</a>` : ''}${S.cfg.palihog_open ? '<a href="palihog-riders/">Palihog Riders</a>' : ''}<a href="rider/">Rider partners</a></div>
    </div></footer>`;
  }

  function openProduct(id, onAdd) {
    const p = S.menu.products.find((x) => x.id === id);
    if (!p) return;
    let qty = 1;
    const html = `
      ${p.description ? `<p class="muted">${esc(p.description)}</p>` : ''}
      <form id="pform">
        ${p.variants.length ? `<div class="label" style="margin:8px 0">Choose one</div>
          <div style="margin-bottom:16px">${p.variants.map((v, i) => `<label class="check"><input type="radio" name="variant" value="${v.id}" ${i === 0 ? 'checked' : ''}> ${esc(v.name)} <span class="price">${peso(v.price)}</span></label>`).join('')}</div>` : ''}
        ${p.addon_groups.map((g) => `<div class="label" style="margin:8px 0">${esc(g.name)} ${g.min ? `<span class="tag">Required</span>` : ''} <span class="muted">${g.max > 1 ? `· up to ${g.max}` : ''}</span></div>
          <div style="margin-bottom:16px" data-group="${g.id}" data-min="${g.min}" data-max="${g.max}">${g.addons.map((a) => `<label class="check"><input type="${g.max === 1 ? 'radio' : 'checkbox'}" name="g${g.id}" value="${a.id}" data-price="${a.price}"> ${esc(a.name)} <span class="price">${a.price ? '+' + peso(a.price) : 'free'}</span></label>`).join('')}</div>`).join('')}
        <label class="field"><span>Note for this item (optional)</span><input name="note" maxlength="200" placeholder="e.g. less ice, less sugar"></label>
      </form>`;
    const foot = `<div class="qty"><button type="button" data-q="-1" aria-label="Less">−</button><span data-qv>1</span><button type="button" data-q="1" aria-label="More">+</button></div>
      <button class="btn clay" style="flex:1" data-add>Add · <span data-sum></span></button>`;
    const m = modal(p.name, html, { footer: foot });
    const form = $('#pform', m.el);
    const calc = () => {
      const v = p.variants.find((x) => x.id === Number(form.variant?.value));
      let unit = v ? v.price : p.price;
      $$('input[data-price]:checked', form).forEach((c) => { unit += Number(c.dataset.price); });
      $('[data-sum]', m.el).textContent = peso(unit * qty);
      return unit;
    };
    form.addEventListener('change', (e) => {
      const g = e.target.closest('[data-group]');
      if (g && e.target.type === 'checkbox') {
        const max = Number(g.dataset.max);
        if ($$('input:checked', g).length > max) { e.target.checked = false; toast(`You can pick up to ${max}.`); }
      }
      calc();
    });
    $$('[data-q]', m.el).forEach((b) => b.onclick = () => { qty = Math.max(1, Math.min(50, qty + Number(b.dataset.q))); $('[data-qv]', m.el).textContent = qty; calc(); });
    calc();
    $('[data-add]', m.el).onclick = () => {
      for (const g of $$('[data-group]', form)) {
        if ($$('input:checked', g).length < Number(g.dataset.min)) { toast('Please complete the required choices.', true); return; }
      }
      const v = p.variants.find((x) => x.id === Number(form.variant?.value));
      const addons = $$('input[data-price]:checked', form);
      const item = {
        product_id: p.id, variant_id: v ? v.id : null, addon_ids: addons.map((c) => Number(c.value)), qty,
        note: form.note.value.trim(), name: p.name, variant_name: v ? v.name : null,
        addon_names: addons.map((c) => c.closest('label').textContent.replace(/\s+/g, ' ').replace(/\+?₱[\d,.]+|free/, '').trim()), unit: calc(),
      };
      m.close();
      if (onAdd) { onAdd(item); return; }
      Cart.add(item);
      toast(`Added ${qty}× ${p.name}`);
    };
  }

  // ---------- Cart & checkout ----------
  const co = { fulfillment: 'pickup', payment: 'gcash', code: '', points: 0, quote: null, pin: null };

  function showCart() {
    setNav('cart');
    if (S.user && S.user.trusted && !co.paymentTouched) co.payment = 'pay_on_pickup';
    if (!Cart.items.length) {
      view.innerHTML = `<div class="wrap" style="padding-top:24px"><h1>Cart</h1><div class="empty"><p>Your cart is empty.</p><a class="btn" href="#/">Browse menu</a></div></div>`;
      return;
    }
    const lines = Cart.items.map((i, idx) => `<div class="line">
      <div class="grow"><b>${esc(i.name)}</b>${i.variant_name ? ` <span class="muted">· ${esc(i.variant_name)}</span>` : ''}
        ${i.addon_names?.length ? `<div class="small muted">+ ${esc(i.addon_names.join(', '))}</div>` : ''}
        ${i.note ? `<div class="small muted">“${esc(i.note)}”</div>` : ''}
        <div class="qty" style="margin-top:8px"><button data-dq="${idx}" data-d="-1" aria-label="Less">−</button><span>${i.qty}</span><button data-dq="${idx}" data-d="1" aria-label="More">+</button></div>
      </div><div class="amt">${peso(i.unit * i.qty)}</div></div>`).join('');

    const minTime = new Date(Date.now() + (S.cfg.min_prep_minutes || 15) * 60000);
    const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

    view.innerHTML = `<div class="wrap" style="padding-top:24px">
      <h1>Checkout</h1>
      <div class="grid2" style="grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);align-items:start" id="cogrid">
        <div>
          <div class="panel"><h2>Your order</h2><div class="lines">${lines}</div>
            <a href="#/" class="btn sm ghost" style="margin-top:12px">+ Add more</a></div>
          <div class="panel">
            <h2>How will you get it?</h2>
            <div class="seg" style="margin-bottom:12px">
              <button data-ff="pickup" class="${co.fulfillment === 'pickup' ? 'on' : ''}">I'll pick up</button>
              <button data-ff="own_rider" class="${co.fulfillment === 'own_rider' ? 'on' : ''}">My rider</button>
              <button data-ff="partner_rider" class="${co.fulfillment === 'partner_rider' ? 'on' : ''}">Find a rider</button>
            </div>
            <div id="ffHelp" class="small muted" style="margin-bottom:12px"></div>
            <label class="field hidden" data-show="own_rider"><span>Rider name / company / plate (optional)</span><input id="ownRider" maxlength="200" placeholder="e.g. Juan, ABC Riders, plate 123"></label>
            <div class="hidden" data-show="partner_rider">
              ${riderRatesNote()}
              <label class="field"><span>Delivery address</span><textarea id="addr" maxlength="500" placeholder="House no., street, barangay, landmark"></textarea></label>
              <div class="pinbox" id="pinBox"></div>
            </div>
            <label class="field"><span>Ready time</span>
              <select id="when"><option value="">As soon as possible (~${S.cfg.min_prep_minutes || 15} min)</option><option value="later">Schedule for later…</option></select></label>
            <input type="datetime-local" id="whenAt" class="hidden" min="${local(minTime)}" value="${local(minTime)}" style="margin:-4px 0 14px">
            <label class="field"><span>Note for the café (optional)</span><input id="note" maxlength="500"></label>
          </div>
          <div class="panel">
            <h2>Payment</h2>
            <div class="seg" style="margin-bottom:12px">
              <button data-pm="gcash" class="${co.payment === 'gcash' ? 'on' : ''}">GCash now</button>
              ${S.cfg.allow_pay_on_pickup || (S.user && S.user.trusted) ? `<button data-pm="pay_on_pickup" class="${co.payment === 'pay_on_pickup' ? 'on' : ''}">Pay on pickup</button>` : ''}
            </div>
            <div id="pmHelp" class="small muted"></div>
          </div>
        </div>
        <div style="position:sticky;top:76px">
          <div class="panel shadow">
            <h2>Summary</h2>
            <div class="row" style="flex-wrap:nowrap;margin-bottom:12px"><input id="code" placeholder="Promo code" value="${esc(co.code)}" style="text-transform:uppercase"><button class="btn ghost sm" id="applyCode" style="min-height:46px">Apply</button></div>
            ${S.user ? `<div id="rewardBox"></div><div id="pointsBox"></div>` : ''}
            <div class="totals" id="totals"><div><span>Subtotal</span><span>${peso(Cart.total())}</span></div></div>
            <div id="coMsg"></div>
            <button class="btn clay block" id="place" style="margin-top:14px">${S.user ? 'Place order' : 'Log in to order'}</button>
            <div id="feeNote" style="margin-top:12px"></div>
          </div>
        </div>
      </div></div>`;
    if (window.innerWidth < 760) $('#cogrid').style.gridTemplateColumns = '1fr';

    $$('[data-dq]').forEach((b) => b.onclick = () => {
      const it = Cart.items[Number(b.dataset.dq)];
      it.qty += Number(b.dataset.d);
      if (it.qty <= 0) Cart.items.splice(Number(b.dataset.dq), 1);
      Cart.save(); co.points = 0; showCart();
    });
    $$('[data-ff]').forEach((b) => b.onclick = () => { co.fulfillment = b.dataset.ff; $$('[data-ff]').forEach((x) => x.classList.toggle('on', x === b)); syncCheckout(); });
    $$('[data-pm]').forEach((b) => b.onclick = () => { co.payment = b.dataset.pm; co.paymentTouched = true; $$('[data-pm]').forEach((x) => x.classList.toggle('on', x === b)); syncCheckout(); });
    $('#when').onchange = () => $('#whenAt').classList.toggle('hidden', $('#when').value !== 'later');
    $('#applyCode').onclick = () => { co.code = $('#code').value.trim().toUpperCase(); refreshQuote(); };
    $('#place').onclick = (e) => placeOrder(e.currentTarget);
    syncCheckout();
    refreshQuote();
  }

  /** Always-visible reminder that Cafresco and the rider are paid separately. */
  function twoPay({ cafe = null, fee = null, own = false } = {}) {
    return `<div class="twopay" role="note">
      <div class="twopay-h">Two separate payments</div>
      <div class="twopay-row"><span><b>☕ Cafresco</b><small>Your food and drinks</small></span><b class="mono">${cafe !== null ? peso(cafe) : 'Total above'}</b></div>
      <div class="twopay-row"><span><b>🛵 Your rider</b><small>Delivery fee, paid directly to the rider</small></span><b class="mono">${fee !== null ? peso(fee) : own ? 'Your rider\'s rate' : 'Rider\'s quote'}</b></div>
      <p>${own ? 'You book your own rider, so you pay them directly.' : 'Our riders are independent third-party local delivery riders, not Cafresco staff.'} Cafresco does not collect, hold or refund delivery fees.</p>
    </div>`;
  }

  function riderRatesNote() {
    const rates = (S.cfg.rider_rates || []).filter((r) => r.base_rate !== null || r.note);
    return `<div class="notice small rates">
      <b>Rider fees are set by each rider company</b>
      ${rates.length ? `<ul>${rates.map((r) => `<li><span>${esc(r.name)}</span><b>${r.base_rate !== null ? 'from ' + peso(r.base_rate).replace('.00', '') : ''}</b>${r.note ? `<small>${esc(r.note)}</small>` : ''}</li>`).join('')}</ul>` : ''}
      <div>The rider who takes your order will send you their exact delivery fee. You can accept it, or decline and we'll look for another rider. </div>
    </div>`;
  }

  function renderPin() {
    const box = $('#pinBox');
    if (!box) return;
    box.innerHTML = co.pin
      ? `<div class="row small" style="justify-content:space-between"><span>📍 <b>Location pinned</b> (accurate to about ${co.pin.acc} m) · <a href="${CF.mapsLink(co.pin.lat, co.pin.lng)}" target="_blank" rel="noopener">check on Google Maps</a></span>
         <span class="row"><button type="button" class="btn sm ghost" id="pinAgain">Pin again</button><button type="button" class="btn sm ghost" id="pinClear">Remove</button></span></div>`
      : `<button type="button" class="btn sm ghost" id="pinMe">📍 Pin my exact location (optional)</button>
         <div class="small muted" style="margin-top:6px">Sends your phone's GPS pin to the rider, so they can find you even if your street isn't on the map. Tap it while you're at the delivery spot.</div>`;
    const pin = (b) => busy(b, async () => { co.pin = await CF.getPosition(); renderPin(); if (co.pin.acc > 150) toast('Pinned, but GPS is rough (' + co.pin.acc + ' m). Try again outdoors for a better pin.', true); });
    if ($('#pinMe')) $('#pinMe').onclick = (e) => pin(e.currentTarget);
    if ($('#pinAgain')) $('#pinAgain').onclick = (e) => pin(e.currentTarget);
    if ($('#pinClear')) $('#pinClear').onclick = () => { co.pin = null; renderPin(); };
  }

  function syncCheckout() {
    renderPin();
    $$('[data-show]').forEach((el) => el.classList.toggle('hidden', el.dataset.show !== co.fulfillment));
    $('#ffHelp').textContent = {
      pickup: 'Pick up at the café when we mark your order ready.',
      own_rider: 'Book your own rider (Grab, Move It, local riders…). Show them your order code at pickup.',
      partner_rider: 'We will alert our online partner riders. A rider will send you their delivery fee to accept or decline.',
    }[co.fulfillment];
    $('#pmHelp').innerHTML = (co.payment === 'gcash'
      ? `After placing your order, send the total to our GCash and upload the screenshot within ${S.cfg.payment_window_minutes} minutes. We start preparing once we confirm it.`
      : (S.user && S.user.trusted ? '<b>✓ Trusted customer:</b> no upfront payment needed. You or your rider pay in cash or GCash at pickup.' : 'You or your rider pay in cash or GCash when picking up. Available after your first completed GCash order.'))
      + (co.payment === 'gcash' && co.fulfillment !== 'pickup'
        ? '<div class="notice clay small" style="margin:10px 0 0"><b>Delivery fee not included.</b> Your GCash payment to Cafresco covers your food and drinks only.</div>' : '');
    const fn = $('#feeNote');
    if (fn) fn.innerHTML = co.fulfillment === 'pickup' ? '<p class="small muted" style="margin:0">No delivery fee for pickup.</p>' : twoPay({ own: co.fulfillment === 'own_rider' });
  }

  let quoteTimer = null;
  function refreshQuote() {
    clearTimeout(quoteTimer);
    if (!S.user) return;
    quoteTimer = setTimeout(async () => {
      try {
        const q = await api('cart/quote', { body: { items: cartPayload(), discount_code: co.code, points: co.points, reward_id: co.reward || null } });
        co.quote = q;
        renderTotals(q);
        $('#coMsg').innerHTML = '';
      } catch (e) {
        if (co.code && /promo|code/i.test(e.message)) { co.code = ''; toast(e.message, true); refreshQuote(); return; }
        if (co.points && /point/i.test(e.message)) { co.points = 0; toast(e.message, true); refreshQuote(); return; }
        if (co.reward && /reward|drink/i.test(e.message)) { co.reward = null; toast(e.message, true); refreshQuote(); return; }
        $('#coMsg').innerHTML = `<div class="notice bad small" style="margin-top:10px">${esc(e.message)}</div>`;
      }
    }, 150);
  }

  function askReward(q) {
    const r = q.rewards_available[0];
    const m = modal('A reward is waiting! 🎉', `<div class="rewardask">
        ${loyaltyCard(S.user.loyalty, { mini: true })}
        <p style="margin:16px 0 4px;font-size:1.05rem">You have <b>${esc(r.label)}</b> from your ${esc(r.earned_on)}.</p>
        <p class="small muted" style="margin:0">Use it on this order? It goes on your priciest drink, one cup only. You can also save it for another day.</p>
      </div>`, { footer: '<button class="btn ghost" data-later>Save for later</button><span style="flex:1"></span><button class="btn clay" data-use>Use it now</button>' });
    co.rewardAsked = true;
    $('[data-use]', m.el).onclick = () => { co.reward = r.id; m.close(); refreshQuote(); toast('Reward applied ☕'); };
    $('[data-later]', m.el).onclick = () => m.close();
  }

  function renderTotals(q) {
    const rb = $('#rewardBox');
    if (rb) {
      const list = q.rewards_available || [];
      rb.innerHTML = list.length ? `<div class="rewardpick">
          <div class="label" style="margin-bottom:6px">🎁 Your Cup Club rewards</div>
          ${list.map((r) => `<label class="check rchk"><input type="radio" name="rwd" value="${r.id}" ${co.reward === r.id ? 'checked' : ''} ${q.cups ? '' : 'disabled'}><span class="rbadge">${esc(r.short)}</span><span><b>${esc(r.label)}</b>${co.reward === r.id && q.reward ? `<span class="small muted" style="display:block">on ${esc(q.reward.cup)}</span>` : ''}</span></label>`).join('')}
          <label class="check rchk"><input type="radio" name="rwd" value="" ${!co.reward ? 'checked' : ''}><span><b>Save for later</b></span></label>
          ${q.cups ? '' : '<div class="small muted">Add a drink to use a cup reward.</div>'}
        </div>` : '';
      $$('input[name=rwd]', rb).forEach((i) => { i.onchange = () => { co.reward = i.value ? Number(i.value) : null; co.rewardAsked = true; refreshQuote(); }; });
      if (list.length && q.cups && !co.reward && !co.rewardAsked && !$('.overlay')) askReward(q);
    }
    const pb = $('#pointsBox');
    if (pb && stampsOn() && !S.user.points) pb.innerHTML = '';
    else if (pb) {
      const canUse = S.user.points >= S.cfg.min_points_redeem && q.max_points_usable >= S.cfg.min_points_redeem;
      pb.innerHTML = `<div class="notice small" style="margin-bottom:12px"><div class="row" style="justify-content:space-between">
        <span><b>${S.user.points}</b> points (${peso(S.user.points * S.cfg.peso_per_point)})</span>
        ${canUse ? `<label class="row small" style="gap:6px"><input type="checkbox" id="usePts" ${co.points ? 'checked' : ''}> Use ${q.max_points_usable} pts</label>` : `<span class="muted">min ${S.cfg.min_points_redeem} to redeem</span>`}
      </div></div>`;
      const up = $('#usePts');
      if (up) up.onchange = () => { co.points = up.checked ? q.max_points_usable : 0; refreshQuote(); };
    }
    $('#totals').innerHTML = `<div><span>Subtotal</span><span>${peso(q.subtotal)}</span></div>
      ${q.discount_total ? `<div><span>${esc(q.discount?.name || 'Discount')}</span><span>−${peso(q.discount_total)}</span></div>` : ''}
      ${q.reward ? `<div><span>🎁 ${esc(q.reward.label)}</span><span>−${peso(q.reward.value)}</span></div>` : ''}
      ${q.points_value ? `<div><span>Points (${q.points})</span><span>−${peso(q.points_value)}</span></div>` : ''}
      <div class="grand"><span>Total</span><span>${peso(q.total)}</span></div>
      <div class="small muted" style="font-family:var(--font)">${q.stamps_mode ? (q.cups ? `☕ You'll get <b>${q.cups}</b> stamp${q.cups > 1 ? 's' : ''} on your Cup Club card when this order is completed.` : 'Drinks earn stamps on your Cup Club card.') : `You'll earn ${q.points_to_earn} points when this order is completed.`}</div>`;
  }

  const cartPayload = () => Cart.items.map((i) => ({ product_id: i.product_id, variant_id: i.variant_id, addon_ids: i.addon_ids, qty: i.qty, note: i.note }));

  async function placeOrder(btn) {
    if (!S.user) { sessionStorage.setItem('cf_after_login', '#/cart'); location.hash = '#/login'; return; }
    if (!verified()) { toast('Please verify your account first (see Account).', true); location.hash = '#/account'; return; }
    const body = {
      items: cartPayload(), fulfillment: co.fulfillment, payment_method: co.payment, discount_code: co.code, points: co.points, reward_id: co.reward || null,
      note: $('#note').value, delivery_address: $('#addr').value, own_rider_info: $('#ownRider').value,
      delivery_lat: co.fulfillment === 'partner_rider' && co.pin ? co.pin.lat : null, delivery_lng: co.fulfillment === 'partner_rider' && co.pin ? co.pin.lng : null,
      pickup_time: $('#when').value === 'later' ? $('#whenAt').value : '',
    };
    await busy(btn, async () => {
      const r = await api('orders', { body });
      Cart.clear();
      co.points = 0; co.code = ''; co.reward = null; co.rewardAsked = false;
      api('auth/me').then((m) => { S.user = m.user; }).catch(() => {});
      S.user.points -= r.order.points_redeemed;
      if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
      location.hash = '#/orders/' + r.order.id;
    });
  }

  // ---------- Orders ----------
  async function showOrders() {
    setNav('orders');
    if (!S.user) return needLogin('#/orders');
    view.innerHTML = '<div class="spinner"></div>';
    const { orders } = await api('orders');
    view.innerHTML = `<div class="wrap" style="padding-top:24px"><h1>Orders</h1>
      ${orders.length ? `<div class="tablewrap"><table class="t"><thead><tr><th>Order</th><th>Status</th><th>Total</th></tr></thead><tbody>
        ${orders.map((o) => `<tr class="click" data-oid="${o.id}"><td><b class="mono">${esc(o.code)}</b><div class="small muted">${fmtDate(o.created_at)}</div></td>
          <td>${statusTag(o.status, o.status_label)}</td><td class="mono">${peso(o.total)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty"><p>No orders yet.</p><a class="btn" href="#/">Order now</a></div>'}</div>`;
    $$('[data-oid]').forEach((r) => r.onclick = () => { location.hash = '#/orders/' + r.dataset.oid; });
  }

  function statusTag(status, label) {
    const cls = { completed: 'ok', cancelled: 'bad', rejected: 'bad', pending_payment: 'clay', ready: 'dark' }[status] || '';
    return `<span class="tag ${cls}">${esc(label)}</span>`;
  }

  let orderPoll = null;
  async function showOrder(id) {
    setNav('orders');
    if (!S.user) return needLogin('#/orders/' + id);
    clearInterval(orderPoll);
    const render = async (first) => {
      let o;
      try { o = (await api('orders/' + id)).order; } catch (e) { if (first) view.innerHTML = `<div class="wrap"><div class="notice bad" style="margin-top:24px">${esc(e.message)}</div></div>`; return; }
      if (location.hash !== '#/orders/' + id) { clearInterval(orderPoll); return; }
      if (!first && $('#proofForm') && $('#proofForm').dataset.dirty) return; // don't wipe a half-filled form
      const stepIdx = { pending_payment: 0, payment_submitted: 0, pending_confirmation: 0, confirmed: 1, preparing: 1, ready: 2, out_for_delivery: 2, completed: 3 }[o.status];
      const closed = ['completed', 'cancelled', 'rejected'].includes(o.status);
      const ffLabel = { pickup: 'Pickup at café', own_rider: 'Your own rider', partner_rider: 'Cafresco partner rider' }[o.fulfillment];
      view.innerHTML = `<div class="wrap" style="padding-top:24px;max-width:760px">
        <a href="#/orders" class="small">← All orders</a>
        <div class="row" style="justify-content:space-between;margin:8px 0 16px"><h1 style="margin:0" class="mono">${esc(o.code)}</h1>${statusTag(o.status, o.status_label)}</div>
        ${stepIdx !== undefined ? `<div class="steps">${['Placed', 'Confirmed', o.fulfillment === 'partner_rider' ? 'On the way' : 'Ready', 'Done'].map((s, i) => `<div class="${i <= stepIdx ? 'on' : ''}">${s}</div>`).join('')}</div>` : ''}
        ${o.status === 'pending_payment' ? gcashPanel(o) : ''}
        ${o.status === 'payment_submitted' ? `<div class="notice"><b>Thanks! We're checking your GCash payment</b> ${o.gcash_ref ? `(ref ${esc(o.gcash_ref)})` : ''}. You'll get a notification once it's confirmed.</div>` : ''}
        ${o.status === 'pending_confirmation' ? '<div class="notice"><b>Waiting for the café to confirm your order.</b> Payment is on pickup.</div>' : ''}
        ${o.status === 'ready' && o.fulfillment !== 'partner_rider' ? `<div class="notice clay"><b>Your order is ready!</b> Show code <b class="mono">${esc(o.code)}</b> at pickup.</div>` : ''}
        ${o.rider && o.rider_quote_status === 'pending' && !closed ? `<div class="panel shadow offer">
          <div class="label">Rider offer · waiting for you</div>
          <div class="row" style="justify-content:space-between;align-items:flex-end;margin:6px 0 4px">
            <div><b style="font-size:1.1rem">${esc(o.rider.name)}</b><div class="small muted">${esc(o.rider.company)}${o.rider.vehicle ? ' · ' + esc(o.rider.vehicle) : ''}${o.rider.plate_no ? ' · Plate ' + esc(o.rider.plate_no) : ''}</div></div>
            <div style="text-align:right"><div class="label">Delivery fee</div><b class="mono" style="font-size:1.6rem">${peso(o.rider_fee)}</b></div>
          </div>
          ${twoPay({ cafe: o.total, fee: o.rider_fee })}
          <div class="row"><button class="btn clay" id="quoteYes">Accept ${peso(o.rider_fee).replace('.00', '')}</button><button class="btn ghost" id="quoteNo">Decline, find another rider</button></div>
        </div>` : ''}
        ${o.rider && o.rider_quote_status === 'accepted' ? `<div class="panel"><div class="label">Your rider</div><b>${esc(o.rider.name)}</b> · ${esc(o.rider.company)}<div class="small">${esc(o.rider.vehicle || '')} ${o.rider.plate_no ? '· Plate ' + esc(o.rider.plate_no) : ''}${o.rider.mobile ? ` · <a href="tel:${esc(o.rider.mobile)}">${esc(o.rider.mobile)}</a>` : ''}</div>
          ${o.rider_fee !== null ? twoPay({ cafe: o.total, fee: o.rider_fee }) : ''}
          ${o.rider_fee !== null && o.rider.gcash_qr && !['completed', 'cancelled', 'rejected'].includes(o.status) ? `<div class="gqr" style="margin-top:12px"><div class="label">Pay your rider by GCash</div>
            <div class="gqr-code" data-gqr="${esc(o.rider.gcash_qr)}" data-amt="${Number(o.rider_fee).toFixed(2)}" role="img" aria-label="Rider GCash QR for ${peso(o.rider_fee)}"></div>
            <div class="small">Scan to pay <b>${peso(o.rider_fee)}</b>${o.rider.gcash_name ? ` to <b>${esc(o.rider.gcash_name)}</b>` : ''}. The amount fills in by itself. You can also pay the rider in cash.</div></div>` : ''}</div>` : ''}
        ${o.fulfillment === 'partner_rider' && !o.rider && ['confirmed', 'preparing', 'ready'].includes(o.status) ? (o.declined_count
          ? twoPay({ cafe: o.total }) + '<div class="notice small"><b>Looking for another rider.</b> This may take some time, since we wait for another online rider to send their rate. We will notify you as soon as one does.</div>'
          : '<div class="notice small">Looking for an online partner rider… We will notify you when one sends their delivery fee.</div>') : ''}
        ${o.fulfillment === 'partner_rider' && !closed && o.payment_method === 'gcash' ? '<p class="small muted" style="margin:-4px 0 14px">Your GCash payment covers the order only. The delivery fee is not included.</p>' : ''}
        <div class="panel">
          <div class="label">${esc(ffLabel)}${o.pickup_time ? ' · ' + fmtDate(o.pickup_time) : ' · ASAP'} · ${o.payment_method === 'gcash' ? 'GCash' : 'Pay on pickup'}</div>
          ${o.delivery_address ? `<div class="small" style="margin-top:4px">Deliver to: ${esc(o.delivery_address)}${o.delivery_lat !== null ? ` · <a href="${CF.mapsLink(o.delivery_lat, o.delivery_lng)}" target="_blank" rel="noopener">📍 GPS pin</a>` : ''}</div>` : ''}
          <div class="lines" style="margin-top:12px">${o.items.map((i) => `<div class="line"><div class="grow"><b>${i.qty}× ${esc(i.name)}</b>${i.variant_name ? ` · ${esc(i.variant_name)}` : ''}
            ${i.addons.length ? `<div class="small muted">+ ${esc(i.addons.map((a) => a.name).join(', '))}</div>` : ''}${i.note ? `<div class="small muted">“${esc(i.note)}”</div>` : ''}</div><div class="amt">${peso(i.line_total)}</div></div>`).join('')}</div>
          <div class="totals" style="margin-top:10px"><div><span>Subtotal</span><span>${peso(o.subtotal)}</span></div>
            ${o.discount_total ? `<div><span>Discount</span><span>−${peso(o.discount_total)}</span></div>` : ''}
            ${o.reward_value ? `<div><span>🎁 ${esc(o.reward_label || 'Cup reward')}</span><span>−${peso(o.reward_value)}</span></div>` : ''}
            ${o.points_value ? `<div><span>Points (${o.points_redeemed})</span><span>−${peso(o.points_value)}</span></div>` : ''}
            <div class="grand"><span>Total</span><span>${peso(o.total)}</span></div>
            ${o.points_earned ? `<div><span>Points earned</span><span>+${o.points_earned}</span></div>` : ''}
            ${o.stamps_earned ? `<div><span>☕ Cup Club stamps</span><span>+${o.stamps_earned}</span></div>` : ''}</div>
        </div>
        <div class="panel"><div class="label" style="margin-bottom:10px">History</div><ul class="timeline">${o.events.map((e) => `<li><b>${esc(eventLabel(e.status))}</b> <span class="small muted">${fmtDate(e.created_at)}</span>${e.note ? `<div class="small muted">${esc(e.note)}</div>` : ''}</li>`).join('')}</ul></div>
        ${['pending_payment', 'pending_confirmation'].includes(o.status) ? '<button class="btn danger" id="cancelOrder">Cancel order</button>' : ''}
      </div>`;
      const pf = $('#proofForm');
      if (pf) {
        pf.addEventListener('input', () => { pf.dataset.dirty = '1'; });
        pf.onsubmit = async (e) => {
          e.preventDefault();
          await busy(pf.querySelector('button[type=submit]'), async () => {
            await api('orders/' + id + '/payment', { body: new FormData(pf) });
            toast('Payment proof sent. Thank you!');
            render(true);
          });
        };
        const pin = pf.querySelector('[name=proof]'), prev = $('#proofPrev');
        if (pin && prev) pin.onchange = () => { const f = pin.files[0]; if (f) { prev.src = URL.createObjectURL(f); prev.hidden = false; } else prev.hidden = true; };
        $$('[data-copy]').forEach((b) => b.onclick = () => { navigator.clipboard?.writeText(b.dataset.copy); toast('Copied'); });
        startCountdown(o.pay_before);
      }
      if (CF.gcashQR) CF.gcashQR.render(view);
      const qy = $('#quoteYes'), qn = $('#quoteNo');
      if (qy) qy.onclick = () => busy(qy, async () => { await api('orders/' + id + '/rider-quote', { body: { accept: true } }); toast('Rider confirmed!'); render(true); });
      if (qn) qn.onclick = () => { if (confirm('Decline this rate? We will look for another rider. This may take some time.')) busy(qn, async () => { await api('orders/' + id + '/rider-quote', { body: { accept: false } }); toast('Looking for another rider. This may take some time.'); render(true); }); };
      const cb = $('#cancelOrder');
      if (cb) cb.onclick = () => { if (confirm('Cancel this order?')) busy(cb, async () => { await api('orders/' + id + '/cancel', { body: {} }); toast('Order cancelled'); render(true); }); };
      if (['completed', 'cancelled', 'rejected'].includes(o.status)) clearInterval(orderPoll);
    };
    view.innerHTML = '<div class="spinner"></div>';
    await render(true);
    orderPoll = setInterval(() => render(false), 15000);
  }

  const eventLabel = (s) => ({ rider_assigned: 'Rider confirmed', rider_quote: 'Rider sent a delivery fee', rider_declined: 'Rider fee declined', rider_withdrew: 'Rider withdrew', pending_payment: 'Order placed · waiting for payment', pending_confirmation: 'Order placed' }[s]
    || { payment_submitted: 'Payment submitted', confirmed: 'Confirmed', preparing: 'Preparing', ready: 'Ready', out_for_delivery: 'On the way', completed: 'Completed', cancelled: 'Cancelled', rejected: 'Rejected' }[s] || s);

  function gcashPanel(o) {
    const c = S.cfg;
    return `<div class="panel shadow" style="border-color:var(--clay)">
      <div class="row" style="justify-content:space-between"><h2 style="margin:0">Pay with GCash</h2><span class="tag clay mono" id="countdown"></span></div>
      <ol class="paysteps"><li><b>Scan the QR</b> with GCash (the amount <b>${peso(o.total)}</b> is already filled in), or send to the number below.</li>
        <li><b>Screenshot</b> the GCash receipt.</li><li><b>Upload it here.</b> We start making your order as soon as we verify your payment.</li></ol>
      <p class="small muted" style="margin:0 0 8px">Unpaid orders cancel automatically when the timer runs out.</p>
      ${o.fulfillment !== 'pickup' ? `<div class="notice clay small"><b>Delivery fee not included.</b> This QR pays Cafresco for your order only.</div>${twoPay({ cafe: o.total, fee: o.rider_quote_status === 'accepted' ? o.rider_fee : null, own: o.fulfillment === 'own_rider' })}` : ''}
      <div class="grid2" style="align-items:center">
        <div>
          <div class="label">GCash name</div><div style="font-weight:800;margin-bottom:8px">${esc(c.gcash_name || 'Ask us on Facebook')}</div>
          <div class="label">GCash number</div><div class="row" style="margin-bottom:8px"><b class="mono" style="font-size:1.2rem">${esc(c.gcash_number || '—')}</b>${c.gcash_number ? `<button class="btn sm ghost" data-copy="${esc(c.gcash_number)}">Copy</button>` : ''}</div>
          <div class="label">Amount</div><div class="row"><b class="mono" style="font-size:1.2rem">${peso(o.total)}</b><button class="btn sm ghost" data-copy="${o.total.toFixed(2)}">Copy</button></div>
          <div class="small muted" style="margin-top:8px">Put <b class="mono">${esc(o.code)}</b> in the GCash message.</div>
        </div>
        ${c.gcash_qr_payload ? `<div class="gqr"><div class="gqr-code" data-gqr="${esc(c.gcash_qr_payload)}" data-amt="${o.total.toFixed(2)}" role="img" aria-label="GCash QR code for ${peso(o.total)}"></div>
          <div class="small"><b>Scan with GCash.</b> The amount <b>${peso(o.total)}</b> fills in by itself.</div>
          <div class="small muted">On this phone? Screenshot this QR, then in GCash tap QR > Upload QR.</div></div>`
          : c.gcash_qr ? `<img src="${esc(c.gcash_qr)}" alt="GCash QR code" style="border:0;max-width:220px;justify-self:center">` : ''}
      </div>
      <form id="proofForm" style="margin-top:16px;border-top:0;padding-top:16px">
        <label class="field"><span>GCash receipt screenshot</span><input name="proof" type="file" accept="image/*" required></label>
        <img id="proofPrev" alt="" hidden style="max-height:220px;border:0;border-radius:10px;margin:-4px 0 12px">
        <details class="small" style="margin-bottom:12px"><summary>Add the reference number (optional, helps us check faster)</summary>
          <label class="field" style="margin-top:10px"><span>GCash reference no.</span><input name="gcash_ref" inputmode="numeric" minlength="10" maxlength="20" placeholder="13-digit reference" class="mono"></label>
          <label class="field"><span>Sender name (as shown in GCash)</span><input name="gcash_sender" maxlength="120"></label></details>
        <button class="btn clay block" type="submit">Send payment screenshot</button>
        <p class="small muted" style="margin:10px 0 0">⚠︎ Cafresco will never ask for your GCash MPIN or OTP.</p>
      </form></div>`;
  }

  let cdTimer = null;
  function startCountdown(until) {
    clearInterval(cdTimer);
    if (!until) return;
    const end = new Date(until).getTime();
    const tick = () => {
      const el = $('#countdown');
      if (!el) { clearInterval(cdTimer); return; }
      const s = Math.max(0, Math.round((end - Date.now()) / 1000));
      el.textContent = s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left` : 'time is up';
    };
    tick();
    cdTimer = setInterval(tick, 1000);
  }

  // ---------- Auth ----------
  function needLogin(back) {
    sessionStorage.setItem('cf_after_login', back);
    location.hash = '#/login';
  }

  function afterLogin() {
    const back = sessionStorage.getItem('cf_after_login') || '#/';
    sessionStorage.removeItem('cf_after_login');
    location.hash = back;
  }

  function authShell(title, inner) {
    view.innerHTML = `<div class="wrap"><div class="auth"><h1>${title}</h1>${inner}</div></div>`;
  }

  function showLogin() {
    setNav('account');
    if (S.user) { location.hash = '#/account'; return; }
    authShell('Log in', `<form id="f" class="panel shadow">
      <label class="field"><span>Email or mobile</span><input name="login" autocomplete="username" required></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn block" type="submit">Log in</button>
      <div class="row small" style="justify-content:space-between;margin-top:14px"><a href="#/register">Create account</a><a href="#/forgot">Forgot password?</a></div>
    </form>`);
    $('#f').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { const r = await api('auth/login', { body: formData(e.target) }); await onUser(r.user); afterLogin(); }); };
  }

  function showRegister() {
    setNav('account');
    if (S.user) { location.hash = '#/account'; return; }
    authShell('Join Cafresco', `<p class="muted">Order online, track your order and earn points on every online purchase.</p>
      <form id="f" class="panel shadow">
      <label class="field"><span>Full name</span><input name="name" autocomplete="name" required maxlength="120"></label>
      <label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" required></label>
      <label class="field"><span>Mobile number</span><input name="mobile" type="tel" inputmode="tel" autocomplete="tel" placeholder="09XX XXX XXXX" required></label>
      <fieldset class="social" id="social">
        <legend>Facebook or Instagram <b>(one is required)</b></legend>
        <label class="field"><span>Facebook profile link</span><input name="facebook_url" inputmode="url" autocapitalize="off" maxlength="255" placeholder="https://www.facebook.com/yourname"></label>
        <label class="field"><span>Instagram username or link</span><input name="instagram_url" inputmode="url" autocapitalize="off" maxlength="255" placeholder="@yourname"></label>
        <small class="muted">We use this to confirm it's really you and to message you about orders. Verified regulars can pay on pickup.</small>
      </fieldset>
      <label class="field"><span>Password (8+ characters)</span><input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
      <label class="row small" style="margin-bottom:14px;flex-wrap:nowrap"><input type="checkbox" required> I agree that Cafresco stores my name, email, mobile number and social profile link to process my orders.</label>
      <button class="btn block clay" type="submit">Create account</button>
      <div class="small" style="margin-top:14px">Already a member? <a href="#/login">Log in</a></div>
    </form>`);
    $('#f').onsubmit = (e) => { e.preventDefault(); if (!e.target.facebook_url.value.trim() && !e.target.instagram_url.value.trim()) { $('#social').classList.add('need'); e.target.facebook_url.focus(); toast('Please add your Facebook or Instagram (one is enough).', true); return; } busy(e.submitter, async () => { const r = await api('auth/register', { body: formData(e.target) }); await onUser(r.user); toast('Account created! Check your email for the verification link.'); afterLogin(); }); };
  }

  function showForgot() {
    authShell('Reset password', `<form id="f" class="panel shadow"><label class="field"><span>Email</span><input name="email" type="email" required></label>
      <button class="btn block" type="submit">Send reset link</button></form>`);
    $('#f').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api('auth/forgot', { body: formData(e.target) }); toast('If that email has an account, a reset link is on its way.'); location.hash = '#/login'; }); };
  }

  function showReset(token) {
    authShell('New password', `<form id="f" class="panel shadow"><label class="field"><span>New password (8+ characters)</span><input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
      <button class="btn block" type="submit">Save password</button></form>`);
    $('#f').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api('auth/reset', { body: { token, password: e.target.password.value } }); toast('Password updated. Please log in.'); location.hash = '#/login'; }); };
  }

  async function verifyEmail(token) {
    view.innerHTML = '<div class="spinner"></div>';
    try {
      await api('auth/verify-email', { body: { token } });
      const me = await api('auth/me'); await onUser(me.user);
      authShell('Email verified ✓', `<div class="panel shadow"><p>Thanks! Your email is confirmed.</p><a class="btn block" href="#/">Start ordering</a></div>`);
    } catch (e) {
      authShell('Link expired', `<div class="notice bad">${esc(e.message)}</div><a class="btn" href="#/account">Go to account</a>`);
    }
  }

  async function resendEmail(btn) {
    await busy(btn, async () => { await api('auth/resend-email', { body: {} }); toast('Verification email sent.'); });
  }

  function pointsHistory(pts) {
    return `<div class="panel"><h2>Points history</h2>${pts.history.length ? `<div class="lines">${pts.history.map((h) => `<div class="line"><div class="grow">${esc(h.reason)}<div class="small muted">${fmtDate(h.created_at)}</div></div><div class="amt">${h.delta > 0 ? '+' : ''}${h.delta}</div></div>`).join('')}</div>` : '<p class="muted">Complete an online order to start earning.</p>'}</div>`;
  }

  async function showAccount() {
    setNav('account');
    if (!S.user) return showLogin();
    const u = S.user;
    view.innerHTML = '<div class="spinner"></div>';
    const pts = await api('points').catch(() => ({ balance: u.points, history: [] }));
    view.innerHTML = `<div class="wrap" style="padding-top:24px;max-width:760px">
      <h1>Hi, ${esc(u.name.split(' ')[0])}</h1>
      ${u.trusted ? '<div class="notice clay small"><b>✓ Trusted customer.</b> You can order and pay on pickup, no GCash needed upfront.</div>' : (!u.facebook_url && !u.instagram_url ? '<div class="notice small">Add your Facebook or Instagram below so we can confirm it\'s you. Regular customers we\'ve verified can pay on pickup instead of GCash first.</div>' : '')}
      ${stampsOn() && u.loyalty ? `<div class="clubwrap">${loyaltyCard(u.loyalty)}
        <div>${u.loyalty.rewards.length ? `<h2 style="margin-top:0">🎁 Ready to use</h2>${rewardChips(u.loyalty.rewards)}<p class="small muted">We'll ask if you want to use a reward when you check out.</p>` : `<h2 style="margin-top:0">How it works</h2><p class="small muted" style="margin-top:0">Every drink you order online gets a stamp once your order is completed. Rewards unlock as you fill the card, then it starts over.</p>`}
          ${pts.balance > 0 ? `<div class="notice small">You also have <b>${pts.balance}</b> points from before (worth ${peso(pts.balance * S.cfg.peso_per_point)}). You can still use them at checkout.</div>` : ''}</div></div>`
      : `<div class="kpis">
        <div class="kpi concrete"><span class="label">Points</span><b>${pts.balance}</b><span class="small muted">worth ${peso(pts.balance * S.cfg.peso_per_point)}</span></div>
        <div class="kpi"><span class="label">Earn rate</span><b>${Math.round(S.cfg.points_per_peso * 100)}</b><span class="small muted">points per ₱100 spent online</span></div>
      </div>`}
      <div class="panel"><h2>Verification</h2>
        <div class="line"><div class="grow"><b>Email</b><div class="small muted">${esc(u.email)}</div></div>
          ${u.email_verified ? '<span class="tag ok">Verified</span>' : '<button class="btn sm" data-resend>Resend link</button>'}</div>
        <div class="line"><div class="grow"><b>Mobile</b><div class="small muted">${esc(u.mobile)}</div></div>
          ${u.mobile_verified ? '<span class="tag ok">Verified</span>' : S.cfg.sms_enabled ? '<button class="btn sm" id="otpBtn">Send code</button>' : '<span class="tag">Verified by the café on your first order</span>'}</div>
        <form id="otpForm" class="row hidden" style="margin-top:12px;flex-wrap:nowrap"><input name="code" inputmode="numeric" maxlength="6" placeholder="6-digit code" class="mono"><button class="btn" type="submit">Verify</button></form>
      </div>
      ${stampsOn() && !pts.history.length ? '' : pointsHistory(pts)}
      <div class="panel"><h2>Profile</h2><form id="pf">
        <label class="field"><span>Name</span><input name="name" value="${esc(u.name)}" required></label>
        <div class="grid2"><label class="field"><span>Facebook profile link</span><input name="facebook_url" inputmode="url" autocapitalize="off" maxlength="255" value="${esc(u.facebook_url || '')}" placeholder="https://www.facebook.com/yourname"></label>
        <label class="field"><span>Instagram</span><input name="instagram_url" inputmode="url" autocapitalize="off" maxlength="255" value="${esc(u.instagram_url || '')}" placeholder="@yourname"></label></div>
        <div class="grid2"><label class="field"><span>Current password</span><input name="current_password" type="password" autocomplete="current-password"></label>
        <label class="field"><span>New password</span><input name="new_password" type="password" minlength="8" autocomplete="new-password"></label></div>
        <button class="btn ghost" type="submit">Save</button></form></div>
      <div class="row">${['staff', 'admin'].includes(u.role) ? '<a class="btn" href="admin/">Open admin</a>' : ''}<button class="btn danger" id="logout">Log out</button></div>
    </div>`;
    $$('[data-resend]').forEach((b) => b.onclick = () => resendEmail(b));
    const ob = $('#otpBtn');
    if (ob) ob.onclick = () => busy(ob, async () => { await api('auth/send-mobile-otp', { body: {} }); toast('Code sent by SMS.'); $('#otpForm').classList.remove('hidden'); });
    $('#otpForm').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { const r = await api('auth/verify-mobile', { body: formData(e.target) }); await onUser(r.user); toast('Mobile verified!'); showAccount(); }); };
    $('#pf').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { const r = await api('auth/profile', { body: formData(e.target) }); await onUser(r.user); toast('Saved'); }); };
    $('#logout').onclick = () => busy($('#logout'), async () => { await api('auth/logout', { body: {} }); S.user = null; if (CF.chat) CF.chat.init(null); location.hash = '#/'; });
  }

  // ---------- Notifications (polling; free, no push service needed) ----------
  let notifTimer = null;
  async function pollNotifications() {
    if (!S.user) return;
    try {
      const r = await api('notifications?since=' + S.notifSince);
      const fresh = r.items.filter((n) => n.id > S.notifSince);
      if (S.notifSince && fresh.length) {
        fresh.reverse().forEach((n) => { toast(n.title + (n.body ? ' — ' + n.body : '')); systemNotify(n.title, n.body || ''); });
        api('auth/me').then((m) => { S.user = m.user; }).catch(() => {});
      }
      if (r.items.length) S.notifSince = Math.max(S.notifSince, ...r.items.map((n) => n.id));
      else if (!S.notifSince) S.notifSince = 1;
    } catch (e) { /* offline */ }
  }

  async function onUser(u) {
    S.user = u;
    if (u && u.role === 'rider') { location.href = 'rider/'; return; }
    if (CF.chat) CF.chat.init(u, { facebookUrl: S.cfg.facebook_url, loginHref: '#/login' });
    const owner = !!(u && u.role === 'admin' && CF.pos);
    $$('.adminonly').forEach((a) => a.classList.toggle('hidden', !owner));
    $('#bottomnav').classList.toggle('six', owner);
    clearInterval(notifTimer);
    if (u) { S.notifSince = 0; await pollNotifications(); notifTimer = setInterval(pollNotifications, 20000); }
  }

  // ---------- POS (owner only) ----------
  async function showPos() {
    if (!S.user || S.user.role !== 'admin') { location.hash = '#/'; return; }
    setNav('pos');
    if (!S.menu) {
      view.innerHTML = '<div class="spinner"></div>';
      try { S.menu = await api('menu'); } catch (e) { view.innerHTML = `<div class="wrap"><div class="notice bad">${esc(e.message)}</div></div>`; return; }
    }
    CF.pos.show({ view, menu: S.menu, openProduct, cfg: S.cfg });
  }

  // ---------- Boot ----------
  async function boot() {
    Cart.load();
    try {
      const [cfg, me] = await Promise.all([api('config'), api('auth/me')]);
      S.cfg = cfg;
      await onUser(me.user);
    } catch (e) {
      view.innerHTML = `<div class="wrap"><div class="notice bad" style="margin-top:24px">${esc(e.message)}</div></div>`;
      return;
    }
    router([
      [/^#\/?$/, showMenu],
      [/^#\/bakes$/, () => showBakes()],
      [/^#\/bakes\/(\d+)$/, (i) => showBakes(i)],
      [/^#\/cart$/, showCart],
      [/^#\/pos$/, showPos],
      [/^#\/orders$/, showOrders],
      [/^#\/orders\/(\d+)$/, showOrder],
      [/^#\/account$/, showAccount],
      [/^#\/login$/, showLogin],
      [/^#\/register$/, showRegister],
      [/^#\/forgot$/, showForgot],
      [/^#\/reset\/([\w]+)$/, showReset],
      [/^#\/verify-email\/([\w]+)$/, verifyEmail],
    ], showMenu);
  }
  boot();
})();
