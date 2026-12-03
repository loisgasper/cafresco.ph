/* Cafresco rider partner portal */
(function () {
  'use strict';
  const { api, esc, peso, $, $$, toast, busy, formData, beep, systemNotify, fmtDate } = CF;
  const view = $('#view');
  const S = { user: null, known: new Set(), timer: null, first: true };

  function nav() {
    $('#rnav').innerHTML = S.user ? '<a href="#" id="lo">Log out</a>' : '<a href="rider/#login">Log in</a>';
    const lo = $('#lo');
    if (lo) lo.onclick = async (e) => { e.preventDefault(); await api('auth/logout', { body: {} }); location.reload(); };
  }

  function showLogin() {
    view.innerHTML = `<div class="wrap"><div class="auth"><h1>Rider log in</h1>
      <form id="lf" class="panel shadow"><label class="field"><span>Email or mobile</span><input name="login" required autocomplete="username"></label>
      <label class="field"><span>Password</span><input name="password" type="password" required autocomplete="current-password"></label>
      <button class="btn block">Log in</button><p class="small" style="margin:14px 0 0">New partner? <a href="rider/#register">Register here</a></p></form></div></div>`;
    $('#lf').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { const r = await api('auth/login', { body: formData(e.target) }); start(r.user); }); };
  }

  async function showRegister() {
    const { companies } = await api('rider/companies');
    view.innerHTML = `<div class="wrap"><div class="auth"><h1>Become a partner rider</h1>
      <p class="muted">Register under your rider company. Once Cafresco approves you, go online to receive pickup jobs.</p>
      <form id="rf" class="panel shadow">
        <label class="field"><span>Rider company</span><select name="company_id" required><option value="">Choose…</option>${companies.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
        ${companies.length ? '' : '<div class="notice small">No companies are listed yet. Ask Cafresco to add yours.</div>'}
        <label class="field"><span>Full name</span><input name="name" required></label>
        <label class="field"><span>Mobile</span><input name="mobile" type="tel" required placeholder="09XX XXX XXXX"></label>
        <label class="field"><span>Email</span><input name="email" type="email" required></label>
        <label class="field"><span>Facebook profile link (optional)</span><input name="facebook_url" type="url" inputmode="url" maxlength="255" placeholder="https://www.facebook.com/yourname"><small class="muted">Helps Cafresco confirm your identity and reach you about jobs.</small></label>
        <div class="grid2"><label class="field"><span>Vehicle</span><input name="vehicle" placeholder="Motorcycle"></label>
        <label class="field"><span>Plate no.</span><input name="plate_no" style="text-transform:uppercase"></label></div>
        <label class="field"><span>Your GCash QR (required)</span><input type="file" id="gq" accept="image/*"><input type="hidden" name="gcash_qr">
          <small class="muted" id="gqMsg">Customers pay your delivery fee with it. In GCash, open Profile &gt; My QR code and save it as an image, then choose it here.</small></label>
        <label class="field"><span>Password (8+)</span><input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
        <button class="btn block clay">Register</button>
        <p class="small" style="margin:14px 0 0">Already registered? <a href="rider/#login">Log in</a></p>
      </form></div></div>`;
    gcashPicker($('#gq'), $('#gqMsg'), (payload) => { $('#rf [name=gcash_qr]').value = payload; });
    $('#rf').onsubmit = (e) => { e.preventDefault(); if (!$('#rf [name=gcash_qr]').value) { toast('Please add your GCash QR code.', true); return; } busy(e.submitter, async () => { const r = await api('rider/register', { body: formData(e.target) }); toast('Registered! Waiting for approval.'); start(r.user); }); };
  }

  /** File input that reads a GCash QR image and hands back the code inside it. */
  function gcashPicker(input, msg, done) {
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      msg.textContent = 'Reading your QR…';
      try {
        const payload = await CF.gcashQR.read(file);
        const nm = CF.gcashQR.name(payload);
        msg.innerHTML = `✓ GCash QR read${nm ? ` for <b>${esc(nm)}</b>` : ''}.`;
        await done(payload);
      } catch (e) { msg.innerHTML = `<span style="color:var(--clay)">${esc(e.message)}</span>`; input.value = ''; }
    };
  }

  function showPending() {
    const r = S.user.rider;
    view.innerHTML = `<div class="wrap"><div class="auth"><h1>${r && r.approval === 'rejected' ? 'Application declined' : 'Waiting for approval'}</h1>
      <div class="panel shadow"><p>Hi ${esc(S.user.name)}! ${r && r.approval === 'rejected' ? 'Cafresco did not approve this rider account. Please message the café on Facebook.' : `Cafresco will review your registration under <b>${esc(r?.company_name || '')}</b>. This page refreshes automatically.`}</p>
      ${S.user.email_verified ? '' : '<p class="small muted">Tip: verify your email using the link we sent you.</p>'}</div></div></div>`;
    clearInterval(S.timer);
    S.timer = setInterval(async () => { const m = await api('auth/me').catch(() => null); if (m?.user?.rider?.approval === 'approved') start(m.user); }, 20000);
  }

  async function showJobs() {
    let d;
    try { d = await api('rider/jobs'); } catch (e) { if (e.status === 403) { const m = await api('auth/me'); S.user = m.user; return showPending(); } toast(e.message, true); return; }
    const fresh = d.available.filter((j) => !S.known.has(j.id));
    const freshE = d.errands_available.filter((j) => !S.known.has('e' + j.id));
    if (!S.first && (fresh.length || freshE.length) && !d.bill.locked) {
      beep();
      fresh.forEach((j) => systemNotify('New Cafresco pickup', `${j.code} · ${j.items.length} item(s)`));
      freshE.forEach((j) => systemNotify('New Palihog job', `${j.code} · ${j.distance_km !== null ? j.distance_km + ' km' : ''}`));
    }
    d.available.forEach((j) => S.known.add(j.id));
    d.errands_available.forEach((j) => S.known.add('e' + j.id));
    S.bill = d.bill;
    trackLocation(d.errands_mine.some((j) => ['assigned', 'picked_up'].includes(j.status)));
    const locked = d.bill.locked;
    const avail = d.available.length + d.errands_available.length;
    S.first = false;
    const r = S.user.rider;
    view.innerHTML = `<div class="wrap" style="padding-top:20px;max-width:720px">
      <div class="panel shadow ${d.online ? '' : 'concrete'}">
        <div class="row" style="justify-content:space-between">
          <div><div class="label">${esc(r.company_name)}</div><b style="font-size:1.2rem">${esc(S.user.name)}</b><div class="small muted">${esc(r.vehicle || '')} ${esc(r.plate_no || '')}</div></div>
          <button class="btn ${d.online ? 'clay' : ''}" id="tog">${d.online ? '● Online' : 'Go online'}</button>
        </div>
        <p class="small muted" style="margin:10px 0 0">${d.online ? 'You will get alerts while this page is open. Keep it open (or installed) on your phone.' : 'You are offline. Go online to see and accept jobs.'}</p>
        ${'Notification' in window && Notification.permission !== 'granted' ? '<button class="btn sm ghost" id="notif" style="margin-top:10px">Enable sound &amp; alerts</button>' : ''}
      </div>
      ${r.gcash_ready ? `<div class="row small" style="justify-content:space-between;margin-bottom:12px"><span>GCash QR: <b>${esc(r.gcash_name || 'on file')}</b> ✓</span>
          <label class="btn sm ghost" style="cursor:pointer">Change<input type="file" id="gq" accept="image/*" hidden></label></div><div class="small muted" id="gqMsg"></div>`
        : `<div class="panel shadow" style="border-color:var(--clay)"><h2 style="margin-top:0">Add your GCash QR</h2>
          <p class="small">Customers pay your delivery fee straight to your GCash with it, with the amount filled in. You need it before you can send rates.</p>
          <p class="small muted">In GCash, open Profile &gt; My QR code and save it as an image.</p>
          <label class="btn clay" style="cursor:pointer">Choose QR image<input type="file" id="gq" accept="image/*" hidden></label>
          <div class="small" id="gqMsg" style="margin-top:8px"></div></div>`}
      ${d.base_rate !== null || d.rate_note ? `<div class="notice small">Your company starting rate: <b>${d.base_rate !== null ? peso(d.base_rate) : '—'}</b>${d.rate_note ? ' · ' + esc(d.rate_note) : ''}. Customers see this at checkout.</div>` : ''}
      ${billPanel(d.bill)}
      <h2>My jobs</h2>
      ${S.locWatch ? `<div class="notice small live-on">📡 <b>Sharing your live location</b> with your Palihog customer while the trip is running.${S.locErr ? ` <span style="color:var(--bad)">${esc(S.locErr)}</span>` : ''}</div>` : ''}
      ${d.mine.length || d.errands_mine.length ? d.errands_mine.map((j) => errandCard(j, true)).join('') + d.mine.map((j) => jobCard(j, true)).join('') : '<div class="empty small" style="margin-bottom:18px">No active jobs.</div>'}
      <h2 style="margin-top:20px">Available jobs</h2>
      ${!d.online ? '<div class="empty small">Go online to see jobs.</div>'
        : locked ? `<div class="empty small locked-jobs">🔒 ${avail ? `<b>${avail} job${avail > 1 ? 's' : ''} waiting.</b> ` : ''}Pay your Palihog bill to see and accept jobs again.</div>`
        : avail ? d.errands_available.map((j) => errandCard(j, false, d.base_rate)).join('') + d.available.map((j) => jobCard(j, false, d.base_rate)).join('') : '<div class="empty small">No jobs right now. We will alert you.</div>'}
    </div>`;
    gcashPicker($('#gq'), $('#gqMsg'), async (payload) => { const res = await api('rider/gcash', { body: { gcash_qr: payload } }); S.user = res.user; toast('GCash QR saved'); showJobs(); });
    $('#tog').onclick = (e) => busy(e.target, async () => { await api('rider/online', { body: { online: !d.online } }); showJobs(); });
    const n = $('#notif');
    if (n) n.onclick = async () => { await Notification.requestPermission(); beep(); showJobs(); };
    $$('[data-pay]').forEach((b) => b.onclick = () => openPay());
    $$('[data-eact]').forEach((b) => b.onclick = () => busy(b, async () => {
      const id = b.dataset.id, act = b.dataset.eact, body = {};
      if (act === 'accept') { const inp = $(`#efee${id}`); if (!inp.reportValidity()) return; body.fee = inp.value; }
      if (act === 'withdraw' && !confirm('Withdraw your offer? The job goes back to other riders.')) return;
      if (act === 'pass' && !confirm('Pass on this job? All other riders will be asked.')) return;
      if (act === 'deliver') {
        const c = $(`#ecode${id}`).value.trim();
        if (c && !/^\d{4}$/.test(c)) { toast('The drop-off code is 4 digits.', true); return; }
        if (!c && !confirm('Mark as delivered without the code? The customer will be asked to confirm.')) return;
        body.code = c;
      }
      await api(`rider/errands/${id}/${act}`, { body });
      toast({ accept: 'Rate sent! Waiting for the customer to accept.', withdraw: 'Offer withdrawn', pass: 'Passed. Other riders were asked.', pickup: 'Picked up. Your live location is now shared with the customer.', deliver: body.code ? 'Delivered and confirmed. Salamat!' : 'Marked delivered. Waiting for the customer to confirm.' }[act]);
      showJobs();
    }));
    $$('[data-act]').forEach((b) => b.onclick = () => busy(b, async () => {
      const body = {};
      if (b.dataset.act === 'accept') {
        const inp = $(`#fee${b.dataset.id}`);
        if (!inp.reportValidity()) return;
        body.fee = inp.value;
      }
      if (b.dataset.act === 'withdraw' && !confirm('Withdraw your offer? The job goes back to other riders.')) return;
      await api(`rider/jobs/${b.dataset.id}/${b.dataset.act}`, { body });
      toast({ accept: 'Rate sent! Waiting for the customer to accept.', withdraw: 'Offer withdrawn', pickup: 'Marked as picked up', deliver: 'Delivered. Thank you!' }[b.dataset.act]);
      showJobs();
    }));
    // Keep a half-typed rate from being wiped by the 15-second refresh.
    $$('.fee-in').forEach((i) => { i.oninput = () => { S.typing = Date.now(); }; });
  }

  const when = (s) => new Date(String(s).replace(' ', 'T')).toLocaleString('en-PH', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const dayName = (d) => new Date(d + 'T00:00').toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });

  /** Today's running Palihog fee, any bill due, and the locked state. */
  function billPanel(b) {
    if (!b) return '';
    if (!(b.fee > 0) && !(b.due_amount > 0) && !b.pending && !(b.today_amount > 0)) return '';
    const running = `<div class="bill-today"><span><span class="label">Today so far</span><b>${b.today_trips} Palihog trip${b.today_trips === 1 ? '' : 's'} × ${peso(b.fee).replace('.00', '')}</b></span><b class="mono">${peso(b.today_amount)}</b></div>
      <div class="small muted">Billed at midnight. Pay by ${b.due_hour === 12 ? '12 noon' : b.due_hour + ':00'} the next day to keep receiving jobs.</div>`;
    if (b.pending) return `<div class="panel bill pending"><div class="row" style="justify-content:space-between"><h3 style="margin:0">Bill payment sent</h3><span class="tag ok">Checking</span></div>
      <p class="small" style="margin:6px 0 12px">Cafresco is checking your ${peso(b.pending.amount)} GCash payment. You can keep taking jobs.</p>${running}</div>`;
    if (b.locked) return `<div class="panel bill locked" role="alert">
      <div class="row" style="justify-content:space-between"><h3 style="margin:0">🔒 Jobs paused</h3><span class="tag bad">Overdue</span></div>
      <p style="margin:8px 0 4px">Your Palihog bill of <b class="mono">${peso(b.due_amount)}</b> was due ${when(b.due_at)}.</p>
      <p class="small" style="margin:0 0 12px">Pay it by GCash and upload the receipt. Jobs open again as soon as you send it. You can still finish the jobs you already have.</p>
      ${b.rejected_note ? `<div class="notice bad small" style="margin:0 0 12px">Last payment not accepted: ${esc(b.rejected_note)}</div>` : ''}
      <button class="btn clay block" data-pay>Pay ${peso(b.due_amount)} now</button></div>`;
    if (b.due_amount > 0) return `<div class="panel bill due">
      <div class="row" style="justify-content:space-between"><h3 style="margin:0">Palihog bill</h3><span class="tag warn">Due ${when(b.due_at)}</span></div>
      <div class="bill-amt"><b class="mono">${peso(b.due_amount)}</b><span class="small muted">${b.bills.map((x) => `${dayName(x.date)}: ${x.trips} trip${x.trips === 1 ? '' : 's'}`).join(' · ')}</span></div>
      ${b.rejected_note ? `<div class="notice bad small" style="margin:0 0 12px">Last payment not accepted: ${esc(b.rejected_note)}</div>` : ''}
      <button class="btn clay block" data-pay>Pay by GCash</button>
      <div style="margin-top:14px">${running}</div></div>`;
    return `<div class="panel bill">${running}</div>`;
  }

  function openPay() {
    const b = S.bill;
    if (!b || !(b.due_amount > 0)) return;
    const m = CF.modal('Pay your Palihog bill', `
      <div class="bill-amt" style="margin-top:0"><b class="mono">${peso(b.due_amount)}</b><span class="small muted">${b.bills.map((x) => `${dayName(x.date)} · ${x.trips} trip${x.trips === 1 ? '' : 's'} · ${peso(x.amount)}`).join('<br>')}</span></div>
      <ol class="paysteps"><li><b>Scan the QR</b> with GCash. The amount is already filled in.</li><li><b>Screenshot</b> the GCash receipt.</li><li><b>Upload it here.</b> Jobs unlock right away while Cafresco checks it.</li></ol>
      ${b.gcash_qr_payload ? `<div class="gqr" style="margin:0 auto 12px;max-width:240px"><div class="gqr-code" data-gqr="${esc(b.gcash_qr_payload)}" data-amt="${b.due_amount.toFixed(2)}" role="img" aria-label="Cafresco GCash QR for ${peso(b.due_amount)}"></div>
        <div class="small" style="text-align:center">Pay <b>${peso(b.due_amount)}</b> to <b>${esc(b.gcash_name || 'Cafresco')}</b></div></div>` : ''}
      ${b.gcash_number ? `<div class="small" style="text-align:center;margin-bottom:12px">or send to <b class="mono">${esc(b.gcash_number)}</b></div>` : ''}
      <form id="billForm">
        <label class="field"><span>GCash receipt screenshot (required)</span><input name="proof" type="file" accept="image/*" required></label>
        <img id="billPrev" alt="" hidden style="max-height:200px;border:0;border-radius:10px;margin:-4px 0 12px">
        <label class="field"><span>Reference no. (optional)</span><input name="gcash_ref" inputmode="numeric" maxlength="20" class="mono" placeholder="13-digit reference"></label>
        <button class="btn clay block" type="submit">Send receipt</button>
        <p class="small muted" style="margin:10px 0 0">A fake or reused receipt is rejected and your jobs lock again.</p>
      </form>`);
    if (CF.gcashQR) CF.gcashQR.render(m.el);
    const f = $('#billForm', m.el), inp = f.querySelector('[name=proof]'), prev = $('#billPrev', m.el);
    inp.onchange = () => { const x = inp.files[0]; if (x) { prev.src = URL.createObjectURL(x); prev.hidden = false; } };
    f.onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api('rider/bill/pay', { body: new FormData(f) }); m.close(); toast('Receipt sent. Thank you!'); showJobs(); }); };
  }

  const payWhenLabel = { upfront: 'Customer pays you before the trip', pickup: 'Customer pays you at pickup', dropoff: 'Customer pays you on drop-off' };

  function errandCard(j, mine, baseRate) {
    const min = baseRate !== null && baseRate !== undefined ? baseRate : 1;
    const accepted = mine && j.quote_status === 'accepted';
    const quote = `<div class="row" style="flex-wrap:nowrap;align-items:flex-end">
        <label class="field" style="flex:1;margin:0"><span>Your rate (₱)</span><input id="efee${j.id}" class="fee-in mono" type="number" inputmode="decimal" required min="${min}" max="3000" step="1" placeholder="${baseRate ? Math.round(baseRate) : 'e.g. 80'}"></label>
        <button class="btn clay" data-eact="accept" data-id="${j.id}" style="min-height:46px">Send rate</button></div>
        <div class="small muted" style="margin-top:6px">You see the exact pins, names and numbers once the customer accepts.</div>`;
    const action = !mine ? quote + (j.chosen ? `<button class="btn sm ghost" data-eact="pass" data-id="${j.id}" style="margin-top:8px">Pass, I can't take it</button>` : '')
      : j.quote_status === 'pending' ? `<div class="notice small" style="margin:0 0 8px">Rate sent: <b>${peso(j.rider_fee)}</b>. Waiting for the customer.</div><button class="btn sm ghost" data-eact="withdraw" data-id="${j.id}">Withdraw offer</button>`
      : j.status === 'assigned' ? `<button class="btn clay block" data-eact="pickup" data-id="${j.id}">I picked it up</button>`
      : j.status === 'picked_up' ? `<div class="row" style="flex-wrap:nowrap;align-items:flex-end"><label class="field" style="flex:1;margin:0"><span>Drop-off code from receiver</span><input id="ecode${j.id}" class="fee-in mono" inputmode="numeric" maxlength="4" placeholder="4 digits"></label>
          <button class="btn" data-eact="deliver" data-id="${j.id}" style="min-height:46px">Delivered</button></div><div class="small muted" style="margin-top:6px">Ask the receiver for the 4-digit code in their booking. No code? Leave it blank and the customer confirms.</div>`
      : j.status === 'delivered' ? '<div class="notice small" style="margin:0">Waiting for the customer to confirm.</div>' : '';
    const pin = (lat, lng, label) => lat !== null ? `<a class="btn sm" href="${CF.dirLink(lat, lng)}" target="_blank" rel="noopener">📍 ${label}</a>` : '';
    return `<div class="panel errand ${mine ? 'shadow' : ''}">
      ${j.chosen ? '<div class="notice clay small" style="margin:-4px 0 10px">⭐ <b>The customer chose you.</b> Send your rate, or pass so other riders can take it.</div>' : ''}
      <div class="row" style="justify-content:space-between"><span><span class="tag clay">Palihog · ${j.kind === 'pabili' ? 'Pabili' : 'Padala'}</span> <b class="mono">${esc(j.code)}</b></span><span class="tag ${j.status === 'completed' ? 'ok' : ''}">${esc(j.status_label)}</span></div>
      <div style="margin:8px 0"><b>${esc(j.details)}</b>${j.item_budget ? `<div class="small">Item cost about <b>${peso(j.item_budget)}</b> (you pay first, customer pays you back)</div>` : ''}</div>
      <div class="route small"><div><span class="label">Pickup</span>${esc(j.pickup_address)}${accepted && j.pickup_contact ? `<br>Contact: ${esc(j.pickup_contact)}` : ''}</div>
        <div><span class="label">Drop-off</span>${esc(j.dropoff_address)}${accepted ? `<br><b>${esc(j.recipient_name)}</b> · <a href="tel:${esc(j.recipient_mobile)}">${esc(j.recipient_mobile)}</a>` : ''}</div></div>
      <div class="row small" style="justify-content:space-between;margin:8px 0 10px">${j.distance_km !== null ? `<span class="tag">≈ ${j.distance_km} km</span>` : '<span></span>'}<span class="muted">${esc(payWhenLabel[j.pay_when] || '')}</span></div>
      ${accepted ? `<div class="notice small">Customer: <b>${esc(j.customer_name)}</b> · <a href="tel:${esc(j.customer_mobile)}">${esc(j.customer_mobile)}</a>${j.note ? `<br>“${esc(j.note)}”` : ''}
        <div style="margin-top:6px">Agreed rate: <b>${peso(j.rider_fee)}</b> · customer pays you by your GCash QR or cash</div>
        <div class="row" style="margin-top:8px">${pin(j.pickup_lat, j.pickup_lng, 'Pickup')}${pin(j.dropoff_lat, j.dropoff_lng, 'Drop-off')}</div></div>` : ''}
      ${['completed', 'cancelled', 'expired'].includes(j.status) ? '' : action}</div>`;
  }

  /** Share the rider's position every ~15 s while a Palihog trip is running. */
  function trackLocation(on) {
    if (on && !S.locWatch && navigator.geolocation) {
      let last = 0;
      S.locErr = '';
      S.locWatch = navigator.geolocation.watchPosition((p) => {
        S.locErr = '';
        if (Date.now() - last < 15000) return;
        last = Date.now();
        api('rider/location', { body: { lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6) } }).catch(() => {});
      }, (e) => { S.locErr = e.code === 1 ? 'Location is blocked. Allow location for this site so the customer can track you.' : 'Turn on GPS so the customer can track you.'; }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
    } else if (!on && S.locWatch) {
      navigator.geolocation.clearWatch(S.locWatch);
      S.locWatch = null;
    }
  }

  function jobCard(j, mine, baseRate) {
    const min = baseRate !== null && baseRate !== undefined ? baseRate : 1;
    const quote = `<div class="row" style="flex-wrap:nowrap;align-items:flex-end">
        <label class="field" style="flex:1;margin:0"><span>Your delivery fee (₱)</span><input id="fee${j.id}" class="fee-in mono" type="number" inputmode="decimal" required min="${min}" max="3000" step="1" placeholder="${baseRate ? Math.round(baseRate) : 'e.g. 60'}"></label>
        <button class="btn clay" data-act="accept" data-id="${j.id}" style="min-height:46px">Send rate</button></div>
        <div class="small muted" style="margin-top:6px">The customer accepts or declines your rate. You get their name and number once they accept.</div>`;
    const action = !mine ? quote
      : j.quote_status === 'pending' ? `<div class="notice small" style="margin:0 0 8px">Rate sent: <b>${peso(j.rider_fee)}</b>. Waiting for the customer to accept.</div><button class="btn sm ghost" data-act="withdraw" data-id="${j.id}">Withdraw offer</button>`
      : j.status === 'ready' ? `<button class="btn clay block" data-act="pickup" data-id="${j.id}">I picked it up</button>`
      : j.status === 'out_for_delivery' ? `<button class="btn block" data-act="deliver" data-id="${j.id}">Delivered</button>`
      : ['confirmed', 'preparing'].includes(j.status) ? '<div class="notice small" style="margin:0">Being prepared. We will notify you when it is ready.</div>' : '';
    return `<div class="panel ${mine ? 'shadow' : ''}">
      <div class="row" style="justify-content:space-between"><b class="mono">${esc(j.code)}</b><span class="tag ${j.status === 'ready' ? 'dark' : j.status === 'completed' ? 'ok' : ''}">${esc(j.status_label)}</span></div>
      <div class="small" style="margin:6px 0">${j.items.map((i) => `${i.qty}× ${esc(i.name)}${i.variant_name ? ' (' + esc(i.variant_name) + ')' : ''}`).join(', ')}</div>
      <div class="row small" style="justify-content:space-between;margin-bottom:10px">
        <span>${j.collect_from_customer ? `<span class="tag clay">Pay café ${peso(j.total)} at pickup</span>` : '<span class="tag ok">Prepaid via GCash</span>'}</span>
        <span class="muted">${j.pickup_time ? 'Ready at ' + fmtDate(j.pickup_time) : 'ASAP'}</span></div>
      ${mine && j.customer_name ? `<div class="notice small"><b>${esc(j.customer_name)}</b> · <a href="tel:${esc(j.customer_mobile)}">${esc(j.customer_mobile)}</a><br>${esc(j.delivery_address || '')}${j.note ? `<br>“${esc(j.note)}”` : ''}
        ${j.delivery_lat !== null ? `<div style="margin-top:8px"><a class="btn sm" href="${CF.dirLink(j.delivery_lat, j.delivery_lng)}" target="_blank" rel="noopener">📍 Directions to GPS pin</a></div>` : ''}
        ${j.rider_fee !== null ? `<div style="margin-top:6px">Agreed delivery fee: <b>${peso(j.rider_fee)}</b> (collect from customer)</div>` : ''}</div>` : ''}
      ${!j.customer_name && j.delivery_address ? `<div class="small" style="margin-bottom:10px"><span class="label">Drop-off</span><br>${esc(j.delivery_address)}${j.distance_km !== null ? ` <span class="tag">≈ ${j.distance_km} km from café</span>` : ''}</div>` : ''}
      ${['completed', 'cancelled', 'rejected'].includes(j.status) ? '' : action}</div>`;
  }

  function start(user) {
    S.user = user;
    nav();
    if (CF.chat) CF.chat.init(user && user.role === 'rider' ? user : null, { loginHref: 'rider/#login' });
    clearInterval(S.timer);
    if (!user) return location.hash === '#register' ? showRegister() : showLogin();
    if (user.role !== 'rider') {
      view.innerHTML = `<div class="wrap"><div class="auth"><div class="notice">You are logged in as a ${esc(user.role)}. Rider partners need a separate rider account.</div><a class="btn" href="./">Back to shop</a></div></div>`;
      return;
    }
    if (!user.rider || user.rider.approval !== 'approved') return showPending();
    showJobs();
    S.timer = setInterval(() => { if (Date.now() - (S.typing || 0) > 20000 || !$('.fee-in')) showJobs(); }, 15000);
  }

  window.addEventListener('hashchange', () => { if (!S.user) start(null); });
  api('auth/me').then((r) => start(r.user)).catch((e) => { view.innerHTML = `<div class="wrap"><div class="notice bad">${esc(e.message)}</div></div>`; });
})();
