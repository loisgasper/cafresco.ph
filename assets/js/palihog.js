/* Palihog Riders: book Cafresco's partner riders for any errand or delivery. */
(function () {
  'use strict';
  const { api, esc, peso, $, $$, toast, busy, formData, fmtDate } = CF;
  const view = $('#view');
  const S = { user: null, cfg: {}, poll: null, map: null, mapFor: null };
  const PH = { lat: 14.5995, lng: 120.9842 };
  const home = () => (S.cfg.store_lat !== null && S.cfg.store_lat !== undefined ? { lat: S.cfg.store_lat, lng: S.cfg.store_lng } : PH);
  const fee2 = () => peso(S.cfg.palihog_fee ?? 0).replace('.00', '');

  function nav() {
    $('#pnav').innerHTML = S.user
      ? `<a href="palihog-riders/#/">Book</a><a href="palihog-riders/#/bookings">My bookings</a><a href="#" id="lo">Log out</a>`
      : `<a href="palihog-riders/#/login">Log in</a><a href="palihog-riders/#/register">Sign up</a>`;
    const lo = $('#lo');
    if (lo) lo.onclick = async (e) => { e.preventDefault(); await api('auth/logout', { body: {} }); location.hash = '#/'; location.reload(); };
  }

  const stop = () => { clearInterval(S.poll); S.poll = null; S.map = null; S.mapFor = null; };

  // ---------- Landing + booking form ----------
  function hero() {
    return `<section class="ph-hero"><div class="label">Cafresco · Palihog Riders</div>
      <h1>Palihog, rider!</h1>
      <p class="muted" style="max-width:560px">Need something picked up, delivered or bought? Book one of our trusted local partner riders. You agree on the rate, pay the rider directly, and watch them on the map the whole way.</p>
      <div class="howto small"><div><b>1</b> Tell us what and where</div><div><b>2</b> Accept a rider's rate</div><div><b>3</b> Track live and pay the rider</div></div></section>`;
  }

  function showHome() {
    stop();
    if (!S.cfg.palihog_open) {
      view.innerHTML = `<div class="wrap">${hero()}<div class="panel shadow"><h2 style="margin-top:0">Coming soon</h2><p style="margin:0">Palihog Riders is not open yet. Please check back soon. Meanwhile, you can <a href="./">order from Cafresco</a>.</p></div></div>`;
      return;
    }
    if (!S.user) {
      view.innerHTML = `<div class="wrap">${hero()}
        <div class="panel shadow"><p style="margin-top:0">Log in or create a free Cafresco account to book a rider.</p>
          <div class="row"><a class="btn clay" href="palihog-riders/#/register">Create account</a><a class="btn ghost" href="palihog-riders/#/login">Log in</a></div></div>
        <div id="ridersBox"></div>${payNote()}${riderCta()}</div>`;
      loadRiders(null, false);
      return;
    }
    const u = S.user;
    view.innerHTML = `<div class="wrap" style="max-width:760px">${hero()}
      ${u.email_verified ? '' : '<div class="notice clay small">Please verify your email first. Check your inbox for the link. <button class="btn sm" id="resend">Resend link</button></div>'}
      <form id="bf" class="panel shadow" novalidate>
        <div class="kindseg" role="radiogroup" aria-label="Type of errand">
          <label><input type="radio" name="kind" value="padala" checked><b>Padala</b><div class="small">Pick up and deliver</div></label>
          <label><input type="radio" name="kind" value="pabili"><b>Pabili</b><div class="small">Buy it and deliver</div></label>
        </div>
        <label class="field"><span id="detLbl">What will the rider pick up?</span><textarea name="details" rows="2" maxlength="500" required placeholder="e.g. 1 box of documents, a cake, keys"></textarea></label>
        <label class="field" id="budgetBox" style="display:none"><span>Estimated item cost (₱)</span><input name="item_budget" type="number" inputmode="decimal" min="0" max="5000" step="1" placeholder="e.g. 250"><small class="muted">The rider pays for the items first and you pay them back.</small></label>

        <h3 style="margin-top:18px">📍 Pickup</h3>
        ${addrBlock('pickup')}
        <label class="field"><span>Contact at pickup (optional)</span><input name="pickup_contact" maxlength="160" placeholder="Name and number, e.g. Ms. Joy 0917…"></label>

        <h3 style="margin-top:18px">🏁 Drop-off</h3>
        ${addrBlock('dropoff')}
        <div class="grid2"><label class="field"><span>Receiver's name</span><input name="recipient_name" maxlength="120" required></label>
          <label class="field"><span>Receiver's mobile</span><input name="recipient_mobile" type="tel" inputmode="tel" required placeholder="09XX XXX XXXX"></label></div>
        <button type="button" class="btn sm ghost" id="meRecv" style="margin:-6px 0 14px">I'm the receiver</button>
        <div id="dist" class="small muted" style="margin-bottom:12px"></div>

        <label class="field"><span>When will you pay the rider?</span><select name="pay_when">
          <option value="dropoff">On drop-off, at the doorstep</option><option value="pickup">At pickup</option><option value="upfront">Before the trip</option></select></label>
        <label class="field"><span>Note for the rider (optional)</span><input name="note" maxlength="500" placeholder="Landmark, gate color, fragile…"></label>
        <h3 style="margin-top:18px">🛵 Choose your rider</h3>
        <div id="ridersBox"><div class="spinner"></div></div>
        ${payNote()}
        <button class="btn clay block" type="submit" id="bookBtn">Find a rider</button>
        <p class="small muted" style="margin:10px 0 0">Riders near you will send their rates. You choose to accept or decline.</p>
      </form>
      <div id="recent"></div>${riderCta()}</div>`;
    const f = $('#bf');
    const pins = {}, maps = {};
    const syncKind = () => { const pabili = f.kind.value === 'pabili'; $('#budgetBox').style.display = pabili ? '' : 'none'; $('#detLbl').textContent = pabili ? 'What will the rider buy?' : 'What will the rider pick up?'; f.details.placeholder = pabili ? 'e.g. 2 boxes of Biogesic from Mercury Drug' : 'e.g. 1 box of documents, a cake, keys'; };
    $$('[name=kind]', f).forEach((r) => r.onchange = syncKind);
    $('#meRecv').onclick = () => { f.recipient_name.value = u.name; f.recipient_mobile.value = (u.mobile || '').replace(/^\+63/, '0'); };
    const showDist = () => {
      if (pins.pickup && (!S.ridersAt || S.ridersAt !== pins.pickup)) { S.ridersAt = pins.pickup; loadRiders(pins.pickup, true); }
      if (pins.pickup && pins.dropoff) {
        const km = haversine(pins.pickup, pins.dropoff);
        $('#dist').innerHTML = `Distance in a straight line: <b>${km.toFixed(1)} km</b>. The road trip is usually a bit longer.`;
      }
    };
    ['pickup', 'dropoff'].forEach((k) => wireAddr(k, pins, maps, showDist));
    if ($('#resend')) $('#resend').onclick = (e) => busy(e.currentTarget, async () => { await api('auth/resend-email', { body: {} }); toast('Verification email sent.'); });
    f.onsubmit = (e) => {
      e.preventDefault();
      if (!f.reportValidity()) return;
      if (!pins.pickup || !pins.dropoff) { toast('Pin both the pickup and drop-off on the map.', true); return; }
      busy(e.submitter, async () => {
        const body = formData(f);
        Object.assign(body, { pickup_lat: pins.pickup.lat, pickup_lng: pins.pickup.lng, dropoff_lat: pins.dropoff.lat, dropoff_lng: pins.dropoff.lng });
        const pick = f.querySelector('[name=rider_id]:checked');
        body.rider_id = pick ? Number(pick.value) || 0 : 0;
        const r = await api('errands', { body });
        toast('Booked! Asking riders now.');
        location.hash = '#/b/' + r.errand.id;
      });
    };
    S.ridersAt = null;
    loadRiders(null, true);
    loadRecent();
  }

  /** Online riders, grouped by their rider company, that the customer can choose from. */
  async function loadRiders(near, selectable) {
    const box = $('#ridersBox');
    if (!box) return;
    const keep = $('[name=rider_id]:checked', box)?.value || '0';
    const q = near ? `?lat=${near.lat}&lng=${near.lng}` : '';
    let d;
    try { d = await api('errands/riders' + q); } catch (e) { box.innerHTML = `<div class="notice bad small">${esc(e.message)}</div>`; return; }
    if (!document.body.contains(box)) return;
    const groups = {};
    d.riders.forEach((r) => { (groups[r.company] = groups[r.company] || []).push(r); });
    const card = (r) => `<label class="rpick">${selectable ? `<input type="radio" name="rider_id" value="${r.id}" ${String(r.id) === keep ? 'checked' : ''}>` : ''}
        <span class="rpick-av">${esc(CF.initials(r.name))}</span>
        <span class="grow"><b>${esc(r.name)}</b><span class="small muted">${esc(r.vehicle || 'Rider')}${r.trips ? ` · ${r.trips} deliveries` : ' · New'}</span></span>
        ${r.km !== null ? `<span class="tag">${r.km} km away</span>` : '<span class="tag ok">Online</span>'}</label>`;
    const list = Object.keys(groups).map((g) => `<div class="rgroup"><div class="label">${esc(g)} · ${groups[g].length} online</div>${groups[g].map(card).join('')}</div>`).join('');
    if (!selectable) {
      box.innerHTML = `<div class="panel"><h2 style="margin-top:0">Riders available now</h2>${d.riders.length ? list : '<p class="muted small" style="margin:0">No riders are online right now. Please check back soon.</p>'}</div>`;
      return;
    }
    box.innerHTML = `<div class="rpicker">
        <label class="rpick any"><input type="radio" name="rider_id" value="0" ${keep === '0' ? 'checked' : ''}><span class="rpick-av">⚡</span>
          <span class="grow"><b>Any available rider</b><span class="small muted">Fastest. Every online rider can send you a rate.</span></span></label>
        ${d.riders.length ? list : '<div class="notice small" style="margin:8px 0 0">No riders are online right now. You can still book, and online riders will see it as soon as they log in.</div>'}
      </div>
      ${d.riders.length ? `<p class="small muted" style="margin:-4px 0 14px">If you choose a rider, only they see your booking for ${d.wait_minutes} minutes. If they don't answer, all available riders are asked.</p>` : ''}`;
  }

  function addrBlock(k) {
    return `<div class="pac" id="pac_${k}"></div>
      <label class="field"><span>${k === 'pickup' ? 'Pickup' : 'Drop-off'} address (required)</span>
      <textarea name="${k}_address" rows="2" maxlength="500" required placeholder="House no., street, barangay, city"></textarea></label>
      <div class="pin-row"><button type="button" class="btn sm" data-find="${k}">🔎 Find on map</button><button type="button" class="btn sm ghost" data-here="${k}">📍 Use my location</button></div>
      <div class="pmap" id="map_${k}" aria-label="${k} map"></div>
      <div class="small muted" id="pin_${k}" style="margin:-4px 0 12px">Tap the map to drop the pin on the exact spot. You can drag it.</div>`;
  }

  async function wireAddr(k, pins, maps, changed) {
    const el = $('#map_' + k);
    let M;
    try { M = await CF.maps.load(S.cfg.google_maps_key); } catch (e) { el.innerHTML = `<div class="notice bad small" style="margin:10px">${esc(e.message)}</div>`; return; }
    if (!document.body.contains(el)) return;
    const map = M.create(el, { center: home(), zoom: 14 });
    maps[k] = map;
    const other = k === 'pickup' ? 'dropoff' : 'pickup';
    const set = (lat, lng, recenter) => {
      pins[k] = { lat, lng };
      map.marker(k, lat, lng, { draggable: true, onMove: (a, o) => set(a, o, false) });
      if (recenter) map.center(lat, lng, 17);
      // Bring the other map to the same area until it has its own pin.
      if (!pins[other] && maps[other]) maps[other].center(lat, lng, 15);
      $('#pin_' + k).innerHTML = `✓ Pinned · <a href="${CF.mapsLink(lat, lng)}" target="_blank" rel="noopener">check on Google Maps</a>. Drag the pin to adjust.`;
      changed();
    };
    map.onClick((lat, lng) => set(lat, lng, false));
    if (M.autocomplete) {
      M.autocomplete($('#pac_' + k), pins[other] || home(), (pl) => {
        const ta = $(`[name=${k}_address]`);
        ta.value = pl.name && !pl.address.startsWith(pl.name) ? `${pl.name}, ${pl.address}` : pl.address;
        set(pl.lat, pl.lng, true);
        toast('Pinned. Add the unit, gate or room in the address if needed.');
      }).catch(() => {});
    }
    $(`[data-find=${k}]`).onclick = (e) => busy(e.currentTarget, async () => {
      const q = $(`[name=${k}_address]`).value.trim();
      if (q.length < 4) { toast('Type the address first.', true); return; }
      const near = pins[k] || pins[other] || home();
      const hit = await M.geocode(q, near) || await M.geocode(q.split(',').slice(-2).join(','), near);
      if (!hit) { toast('Could not find that on the map. Tap the map to place the pin instead.', true); return; }
      set(hit.lat, hit.lng, true);
      toast('Check the pin and drag it to the exact spot.');
    });
    $(`[data-here=${k}]`).onclick = (e) => busy(e.currentTarget, async () => { const p = await CF.getPosition(); set(p.lat, p.lng, true); });
  }

  function haversine(a, b) {
    const R = 6371, d = (x) => x * Math.PI / 180;
    const h = Math.sin(d(b.lat - a.lat) / 2) ** 2 + Math.cos(d(a.lat)) * Math.cos(d(b.lat)) * Math.sin(d(b.lng - a.lng) / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function payNote() {
    return `<div class="twopay" role="note"><div class="twopay-h">You pay the rider directly</div>
      <p style="margin-top:6px">Riders are independent third-party local riders, not Cafresco staff. Pay them by scanning their GCash QR (shown once you accept their rate) or in cash: before the trip, at pickup or on drop-off, whichever you agree on. Cafresco does not collect, hold or refund rider fees.</p></div>`;
  }

  function riderCta() {
    return `<div class="panel" style="margin-top:20px"><b>Are you a rider?</b> <span class="small">Join as a partner and get Palihog and Cafresco jobs. ${(S.cfg.palihog_fee || 0) > 0 ? `Cafresco keeps just ${fee2()} per completed Palihog delivery.` : 'The app is free for riders.'}</span>
      <div style="margin-top:10px"><a class="btn sm" href="rider/#register">Register as a rider</a></div></div>`;
  }

  async function loadRecent(full) {
    const box = $('#recent');
    if (!box) return;
    const { errands } = await api('errands').catch(() => ({ errands: [] }));
    const list = full ? errands : errands.slice(0, 5);
    if (!list.length) { box.innerHTML = full ? '<div class="empty small">No bookings yet. <a href="palihog-riders/#/">Book a rider</a></div>' : ''; return; }
    box.innerHTML = `<h2 style="margin-top:24px">${full ? 'My bookings' : 'Recent bookings'}</h2>${list.map((e) => `<a class="panel row booking" href="palihog-riders/#/b/${e.id}" style="justify-content:space-between;text-decoration:none">
      <span><b class="mono">${esc(e.code)}</b> · ${e.kind === 'pabili' ? 'Pabili' : 'Padala'}<div class="small muted">${esc(e.details)}</div><div class="small muted">${fmtDate(e.created_at)}</div></span>
      <span class="tag ${e.status === 'completed' ? 'ok' : ['cancelled', 'expired'].includes(e.status) ? '' : 'clay'}">${esc(e.status_label)}</span></a>`).join('')}`;
  }

  function showBookings() {
    stop();
    if (!S.user) return needLogin();
    view.innerHTML = '<div class="wrap" style="max-width:760px;padding-top:20px"><div id="recent"><div class="spinner"></div></div></div>';
    loadRecent(true);
  }

  // ---------- Tracking ----------
  const STEPS = ['Booked', 'Rider set', 'Picked up', 'Delivered'];
  const stepIdx = { finding: 0, assigned: 1, picked_up: 2, delivered: 3, completed: 3 };
  const payWhen = { upfront: 'before the trip', pickup: 'at pickup', dropoff: 'on drop-off' };
  const evLabel = (s) => ({ opened: 'Asked all riders', finding: 'Booked · asking riders', quote: 'Rider sent a rate', declined: 'You declined a rate', withdrew: 'Rider withdrew', assigned: 'Rider confirmed', picked_up: 'Picked up', delivered: 'Rider marked delivered', completed: 'Completed', cancelled: 'Cancelled', expired: 'No rider found' }[s] || s);

  async function showBooking(id) {
    stop();
    if (!S.user) return needLogin();
    view.innerHTML = `<div class="wrap" style="max-width:760px;padding-top:20px"><a class="small" href="palihog-riders/#/bookings">← My bookings</a>
      <div id="bhead"><div class="spinner"></div></div><div class="pmap tall" id="tmap"></div><div id="maplegend" class="small muted" style="margin:-4px 0 14px"></div><div id="bbody"></div></div>`;
    const here = location.hash;
    const render = async () => {
      if (location.hash !== here) { stop(); return; }
      let e;
      try { e = (await api('errands/' + id)).errand; } catch (err) { $('#bhead').innerHTML = `<div class="notice bad">${esc(err.message)}</div>`; stop(); return; }
      if ($('#bbody').querySelector('form[data-dirty]')) return;
      drawHead(e); drawBody(e); drawMap(e);
      if (['completed', 'cancelled', 'expired'].includes(e.status)) { clearInterval(S.poll); S.poll = null; }
    };
    await render();
    S.poll = setInterval(render, 10000);
  }

  function drawHead(e) {
    const closed = ['cancelled', 'expired'].includes(e.status);
    $('#bhead').innerHTML = `<div class="row" style="justify-content:space-between;margin:8px 0 12px"><h1 style="margin:0;font-size:2rem" class="mono">${esc(e.code)}</h1>
        <span class="tag ${e.status === 'completed' ? 'ok' : closed ? '' : 'clay'}">${esc(e.status_label)}</span></div>
      ${closed ? '' : `<div class="steps">${STEPS.map((s, i) => `<div class="${i <= stepIdx[e.status] ? 'on' : ''}">${s}</div>`).join('')}</div>`}`;
  }

  async function drawMap(e) {
    let M;
    try { M = await CF.maps.load(S.cfg.google_maps_key); } catch (err) { $('#tmap').innerHTML = `<div class="notice bad small" style="margin:10px">${esc(err.message)}</div>`; return; }
    const el = $('#tmap');
    if (!el) return;
    const first = S.mapFor !== e.id || !S.map;
    if (first) { S.map = M.create(el, { center: { lat: e.pickup_lat, lng: e.pickup_lng }, zoom: 14 }); S.mapFor = e.id; }
    const m = S.map;
    m.marker('pickup', e.pickup_lat, e.pickup_lng);
    m.marker('dropoff', e.dropoff_lat, e.dropoff_lng);
    m.line([{ lat: e.pickup_lat, lng: e.pickup_lng }, { lat: e.dropoff_lat, lng: e.dropoff_lng }]);
    const pts = [{ lat: e.pickup_lat, lng: e.pickup_lng }, { lat: e.dropoff_lat, lng: e.dropoff_lng }];
    if (e.rider_loc) { m.marker('rider', e.rider_loc.lat, e.rider_loc.lng, { kind: 'rider' }); pts.push(e.rider_loc); } else m.remove('rider');
    if (first || (e.rider_loc && !S.hadRider)) m.fit(pts);
    S.hadRider = !!e.rider_loc;
    const live = ['assigned', 'picked_up'].includes(e.status);
    $('#maplegend').innerHTML = `<b style="color:#2b1d16">A</b> Pickup · <b style="color:#c0675b">B</b> Drop-off${live ? ` · 🛵 Rider ${e.rider_loc ? `<span class="tag ok">Live · ${ago(e.rider_loc.at)}</span>` : '<span class="muted">(location shows once the rider\'s phone shares it)</span>'}` : ''}`;
  }

  const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - new Date(String(t).replace(' ', 'T')).getTime()) / 1000)); return s < 60 ? 'just now' : Math.round(s / 60) + ' min ago'; };

  function drawBody(e) {
    const r = e.rider;
    const accepted = e.quote_status === 'accepted';
    const active = ['assigned', 'picked_up', 'delivered'].includes(e.status);
    let top = '';
    if (e.status === 'finding' && r && e.quote_status === 'pending') {
      top = `<div class="panel shadow offer"><div class="label">Rider offer · waiting for you</div>
        <div class="row" style="justify-content:space-between;align-items:flex-end;margin:6px 0 10px">
          <div><b style="font-size:1.1rem">${esc(r.name)}</b><div class="small muted">${esc(r.company)}${r.vehicle ? ' · ' + esc(r.vehicle) : ''}${r.plate_no ? ' · Plate ' + esc(r.plate_no) : ''}</div>
            <div class="small">${r.trips ? `✓ ${r.trips} Palihog deliveries done` : 'New on Palihog'}</div></div>
          <div style="text-align:right"><div class="label">Rider fee</div><b class="mono" style="font-size:1.6rem">${peso(e.rider_fee)}</b></div></div>
        ${e.item_budget ? `<p class="small">Plus the item cost (about ${peso(e.item_budget)}), which the rider pays first.</p>` : ''}
        <div class="row"><button class="btn clay" id="qy">Accept ${peso(e.rider_fee).replace('.00', '')}</button><button class="btn ghost" id="qn">Decline, ask others</button></div></div>`;
    } else if (e.status === 'finding' && e.preferred) {
      const left = e.open_at ? Math.max(0, Math.ceil((new Date(String(e.open_at).replace(' ', 'T')).getTime() - Date.now()) / 60000)) : 0;
      top = `<div class="notice"><b>Waiting for ${esc(e.preferred.name)}</b> (${esc(e.preferred.company)}) to send a rate.
        ${left ? `If they don't answer in about ${left} min, we'll ask all available riders.` : 'Asking all riders shortly.'}
        <div style="margin-top:10px"><button class="btn sm" id="openAll">Ask all riders now</button></div></div>`;
    } else if (e.status === 'finding') {
      top = `<div class="notice"><b>Asking online riders…</b> ${e.declined_count ? 'We are waiting for another rider to send a rate. ' : ''}You'll get a notification when a rider sends their rate. Keep this page open.</div>`;
    } else if (e.status === 'expired') {
      top = '<div class="notice">No rider took this booking in time. <a href="palihog-riders/#/">Book again</a></div>';
    } else if (e.status === 'delivered') {
      top = `<div class="panel shadow" style="border-color:var(--clay)"><b>The rider says it was delivered.</b><p class="small" style="margin:6px 0 10px">Did you (or the receiver) get it? Confirm so the rider is marked done. If there's a problem, call the rider or message Cafresco.</p>
        <button class="btn clay block" id="got">Yes, received</button></div>`;
    } else if (e.status === 'completed') {
      top = '<div class="notice"><b>Delivered. Salamat!</b> Thanks for booking a Palihog Rider.</div>';
    }
    const code = active && e.status !== 'delivered' ? `<div class="panel"><div class="label">Drop-off code</div><div class="dropcode">${esc(e.drop_code)}</div>
      <div class="small">Give this code to the rider when you get the item. ${e.recipient_name && S.user && e.recipient_mobile !== S.user.mobile ? `Someone else receiving? Send the code to <b>${esc(e.recipient_name)}</b>.` : ''} Never share it before you have the item.</div>
      ${e.status === 'picked_up' ? '<button class="btn sm ghost" id="got" style="margin-top:10px">I already received it</button>' : ''}</div>` : '';
    const riderPanel = r && accepted ? `<div class="panel"><div class="label">Your rider</div>
      <div class="row" style="justify-content:space-between"><span><b>${esc(r.name)}</b> · ${esc(r.company)}<div class="small">${esc(r.vehicle || '')} ${r.plate_no ? '· Plate ' + esc(r.plate_no) : ''}</div></span>
        ${r.mobile && !['completed', 'cancelled'].includes(e.status) ? `<a class="btn sm" href="tel:${esc(r.mobile)}">📞 Call</a>` : ''}</div>
      <div class="twopay" style="margin-top:12px"><div class="twopay-row"><span><b>🛵 Rider fee</b><small>Paid ${esc(payWhen[e.pay_when])}, straight to the rider</small></span><b class="mono">${peso(e.rider_fee)}</b></div>
        ${e.item_budget ? `<div class="twopay-row"><span><b>🛍 Items</b><small>The actual cost on the receipt</small></span><b class="mono">≈ ${peso(e.item_budget)}</b></div>` : ''}</div>
      ${r.gcash_qr && e.status !== 'completed' ? `<div class="gqr" style="margin-top:12px"><div class="label">Pay your rider by GCash</div>
        <div class="gqr-code" data-gqr="${esc(r.gcash_qr)}" data-amt="${Number(e.rider_fee).toFixed(2)}" role="img" aria-label="Rider GCash QR for ${peso(e.rider_fee)}"></div>
        <div class="small">Scan to pay <b>${peso(e.rider_fee)}</b>${r.gcash_name ? ` to <b>${esc(r.gcash_name)}</b>` : ''}. The amount fills in by itself. Cash is fine too.</div></div>` : ''}</div>` : '';
    $('#bbody').innerHTML = `${top}${code}${riderPanel}
      <div class="panel"><div class="label">${e.kind === 'pabili' ? 'Pabili' : 'Padala'}${e.distance_km !== null ? ` · ≈ ${e.distance_km} km` : ''}</div>
        <b>${esc(e.details)}</b>${e.item_budget ? `<div class="small">Item cost about ${peso(e.item_budget)}</div>` : ''}
        <div class="route small" style="margin-top:10px"><div><span class="label">A · Pickup</span>${esc(e.pickup_address)}${e.pickup_contact ? `<br>${esc(e.pickup_contact)}` : ''}</div>
          <div><span class="label">B · Drop-off</span>${esc(e.dropoff_address)}<br>${esc(e.recipient_name)} · ${esc(e.recipient_mobile)}</div></div>
        ${e.note ? `<div class="small" style="margin-top:8px">“${esc(e.note)}”</div>` : ''}</div>
      <div class="panel"><div class="label" style="margin-bottom:10px">History</div><ul class="timeline">${e.events.map((v) => `<li><b>${esc(evLabel(v.status))}</b> <span class="small muted">${fmtDate(v.created_at)}</span>${v.note ? `<div class="small muted">${esc(v.note)}</div>` : ''}</li>`).join('')}</ul></div>
      ${['finding', 'assigned'].includes(e.status) ? '<button class="btn danger" id="cx">Cancel booking</button>' : ''}`;
    if (CF.gcashQR) CF.gcashQR.render($('#bbody'));
    const act = (sel, fn) => { const b = $(sel); if (b) b.onclick = () => busy(b, fn); };
    act('#openAll', async () => { await api(`errands/${e.id}/open`, { body: {} }); toast('Asking all available riders.'); showBooking(e.id); });
    act('#qy', async () => { await api(`errands/${e.id}/quote`, { body: { accept: true } }); toast('Rider booked! They are heading to the pickup.'); showBooking(e.id); });
    act('#qn', async () => { if (!confirm('Decline this rate? We will ask other riders.')) return; await api(`errands/${e.id}/quote`, { body: { accept: false } }); toast('Asking other riders.'); showBooking(e.id); });
    act('#got', async () => { if (!confirm('Confirm that the item was received?')) return; await api(`errands/${e.id}/confirm`, { body: {} }); toast('Thank you! Marked as received.'); showBooking(e.id); });
    act('#cx', async () => { if (!confirm(e.status === 'assigned' ? 'Cancel? Your rider may already be on the way. Please call them too.' : 'Cancel this booking?')) return; await api(`errands/${e.id}/cancel`, { body: {} }); toast('Booking cancelled'); showBooking(e.id); });
  }

  // ---------- Auth ----------
  function needLogin() { sessionStorage.setItem('ph_after', location.hash); location.hash = '#/login'; }
  function after() { const h = sessionStorage.getItem('ph_after') || '#/'; sessionStorage.removeItem('ph_after'); location.hash = h === '#/login' || h === '#/register' ? '#/' : h; }
  function shell(title, inner) { view.innerHTML = `<div class="wrap"><div class="auth"><h1>${title}</h1>${inner}</div></div>`; }

  function showLogin() {
    stop();
    if (S.user) { location.hash = '#/'; return; }
    shell('Log in', `<p class="muted">Use your Cafresco account.</p><form id="f" class="panel shadow">
      <label class="field"><span>Email or mobile</span><input name="login" autocomplete="username" required></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn block" type="submit">Log in</button>
      <div class="row small" style="justify-content:space-between;margin-top:14px"><a href="palihog-riders/#/register">Create account</a><a href="./#/forgot">Forgot password?</a></div></form>`);
    $('#f').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { const r = await api('auth/login', { body: formData(e.target) }); S.user = r.user; nav(); after(); }); };
  }

  function showRegister() {
    stop();
    if (S.user) { location.hash = '#/'; return; }
    shell('Join Palihog', `<p class="muted">One free Cafresco account works for ordering at the café and booking riders.</p>
      <form id="f" class="panel shadow">
      <label class="field"><span>Full name</span><input name="name" autocomplete="name" required maxlength="120"></label>
      <label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" required></label>
      <label class="field"><span>Mobile number</span><input name="mobile" type="tel" inputmode="tel" autocomplete="tel" placeholder="09XX XXX XXXX" required></label>
      <fieldset class="social" id="social"><legend>Facebook or Instagram <b>(one is required)</b></legend>
        <label class="field"><span>Facebook profile link</span><input name="facebook_url" inputmode="url" autocapitalize="off" maxlength="255" placeholder="https://www.facebook.com/yourname"></label>
        <label class="field"><span>Instagram username or link</span><input name="instagram_url" inputmode="url" autocapitalize="off" maxlength="255" placeholder="@yourname"></label>
        <small class="muted">Helps riders and Cafresco trust that it's really you.</small></fieldset>
      <label class="field"><span>Password (8+ characters)</span><input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
      <label class="row small" style="margin-bottom:14px;flex-wrap:nowrap"><input type="checkbox" required> I agree that Cafresco stores my details and shares my name, number and addresses with the rider I book.</label>
      <button class="btn block clay" type="submit">Create account</button>
      <div class="small" style="margin-top:14px">Already a member? <a href="palihog-riders/#/login">Log in</a></div></form>`);
    $('#f').onsubmit = (e) => {
      e.preventDefault();
      if (!e.target.facebook_url.value.trim() && !e.target.instagram_url.value.trim()) { $('#social').classList.add('need'); toast('Please add your Facebook or Instagram (one is enough).', true); return; }
      busy(e.submitter, async () => { const r = await api('auth/register', { body: formData(e.target) }); S.user = r.user; nav(); toast('Account created! Check your email for the verification link.'); after(); });
    };
  }

  async function boot() {
    try {
      const [cfg, me] = await Promise.all([api('config'), api('auth/me')]);
      S.cfg = cfg; S.user = me.user;
    } catch (e) { view.innerHTML = `<div class="wrap"><div class="notice bad">${esc(e.message)}</div></div>`; return; }
    nav();
    CF.router([
      [/^#\/b\/(\d+)$/, (id) => showBooking(+id)],
      [/^#\/bookings$/, showBookings],
      [/^#\/login$/, showLogin],
      [/^#\/register$/, showRegister],
      [/^#\/?$/, showHome],
    ], showHome);
  }
  boot();
})();
