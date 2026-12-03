/* Small map wrapper for Palihog Riders.
 * Uses Google Maps when the owner has saved a Google Maps API key in Settings,
 * otherwise free OpenStreetMap tiles through Leaflet (no key, no card needed). */
(function () {
  'use strict';
  let ready = null;
  const loadJs = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.async = true; s.onload = res; s.onerror = () => rej(new Error('Could not load the map. Check your connection.')); document.head.appendChild(s); });
  const loadCss = (href) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l); };

  const COLORS = { pickup: '#2b1d16', dropoff: '#c0675b', rider: '#4c6b45' };
  const LETTER = { pickup: 'A', dropoff: 'B', rider: '🛵' };

  function load(key) {
    if (ready) return ready;
    ready = key
      ? new Promise((res, rej) => {
        window.__cfMapsReady = () => res(googleImpl());
        loadJs(`https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__cfMapsReady`).catch(rej);
        window.gm_authFailure = () => { ready = null; rej(new Error('Google Maps key was refused.')); };
      })
      : (loadCss(CF.BASE + 'assets/js/vendor/leaflet/leaflet.css?v=1.9.4'), loadJs(CF.BASE + 'assets/js/vendor/leaflet/leaflet.js?v=1.9.4').then(() => leafletImpl()));
    ready.catch(() => { ready = null; });
    return ready;
  }

  // ---------- Google Maps ----------
  function googleImpl() {
    const g = window.google.maps;
    const icon = (kind) => kind === 'rider'
      ? { path: g.SymbolPath.CIRCLE, scale: 9, fillColor: COLORS.rider, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 3 }
      : undefined;
    return {
      provider: 'google',
      create(el, { center, zoom = 15 }) {
        const map = new g.Map(el, { center, zoom, mapTypeControl: false, streetViewControl: false, fullscreenControl: false, clickableIcons: false, gestureHandling: 'greedy' });
        const marks = {}; let line = null;
        return {
          marker(key, lat, lng, { kind = key, draggable = false, onMove } = {}) {
            const pos = { lat, lng };
            if (marks[key]) { marks[key].setPosition(pos); return; }
            const m = new g.Marker({ position: pos, map, draggable, icon: icon(kind), label: kind === 'rider' ? undefined : { text: LETTER[kind] || '', color: '#fff', fontWeight: '700' }, zIndex: kind === 'rider' ? 10 : 1 });
            if (onMove) m.addListener('dragend', () => { const p = m.getPosition(); onMove(+p.lat().toFixed(6), +p.lng().toFixed(6)); });
            marks[key] = m;
          },
          remove(key) { if (marks[key]) { marks[key].setMap(null); delete marks[key]; } },
          onClick(cb) { map.addListener('click', (e) => cb(+e.latLng.lat().toFixed(6), +e.latLng.lng().toFixed(6))); },
          center(lat, lng, z) { map.setCenter({ lat, lng }); if (z) map.setZoom(z); },
          fit(points) {
            if (!points.length) return;
            if (points.length === 1) { map.setCenter(points[0]); map.setZoom(16); return; }
            const b = new g.LatLngBounds(); points.forEach((p) => b.extend(p)); map.fitBounds(b, 48);
          },
          line(points) {
            if (line) line.setMap(null);
            line = points.length > 1 ? new g.Polyline({ path: points, map, strokeColor: COLORS.dropoff, strokeOpacity: 0.7, strokeWeight: 3 }) : null;
          },
        };
      },
      /** Google place search (landmarks, shops, buildings) in a box above the map. */
      async autocomplete(box, near, onPick) {
        const lib = await g.importLibrary('places').catch(() => null);
        if (!lib || !lib.PlaceAutocompleteElement) return false;
        const opts = { includedRegionCodes: ['ph'] };
        if (near) opts.locationBias = { center: near, radius: 30000 };
        const pac = new lib.PlaceAutocompleteElement(opts);
        pac.setAttribute('placeholder', 'Search a place or landmark');
        box.innerHTML = '';
        box.appendChild(pac);
        const pick = async (place) => {
          if (!place) return;
          await place.fetchFields({ fields: ['displayName', 'formattedAddress', 'location'] });
          if (!place.location) return;
          onPick({ name: place.displayName || '', address: place.formattedAddress || '', lat: +place.location.lat().toFixed(6), lng: +place.location.lng().toFixed(6) });
        };
        pac.addEventListener('gmp-select', (ev) => pick(ev.placePrediction && ev.placePrediction.toPlace()));
        pac.addEventListener('gmp-placeselect', (ev) => pick(ev.place)); // older releases
        return true;
      },
      async geocode(q, near) {
        const geo = new g.Geocoder();
        const r = await geo.geocode({ address: q, region: 'ph', componentRestrictions: { country: 'PH' }, ...(near ? { bounds: new g.LatLngBounds({ lat: near.lat - 0.3, lng: near.lng - 0.3 }, { lat: near.lat + 0.3, lng: near.lng + 0.3 }) } : {}) }).catch(() => null);
        const loc = r && r.results && r.results[0] && r.results[0].geometry.location;
        return loc ? { lat: +loc.lat().toFixed(6), lng: +loc.lng().toFixed(6) } : null;
      },
    };
  }

  // ---------- Leaflet + OpenStreetMap ----------
  function leafletImpl() {
    const L = window.L;
    const pinIcon = (kind) => kind === 'rider'
      ? L.divIcon({ className: '', html: '<div class="rider-dot" title="Rider">🛵</div>', iconSize: [34, 34], iconAnchor: [17, 17] })
      : L.divIcon({ className: '', html: `<div style="width:30px;height:30px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${COLORS[kind]};border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);display:grid;place-items:center"><b style="transform:rotate(45deg);color:#fff;font:700 13px Archivo,sans-serif">${LETTER[kind] || ''}</b></div>`, iconSize: [30, 30], iconAnchor: [15, 30] });
    return {
      provider: 'osm',
      create(el, { center, zoom = 15 }) {
        const map = L.map(el, { zoomControl: true, attributionControl: true }).setView([center.lat, center.lng], zoom);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
        setTimeout(() => map.invalidateSize(), 50);
        const marks = {}; let line = null;
        return {
          marker(key, lat, lng, { kind = key, draggable = false, onMove } = {}) {
            if (marks[key]) { marks[key].setLatLng([lat, lng]); return; }
            const m = L.marker([lat, lng], { draggable, icon: pinIcon(kind), zIndexOffset: kind === 'rider' ? 1000 : 0 }).addTo(map);
            if (onMove) m.on('dragend', () => { const p = m.getLatLng(); onMove(+p.lat.toFixed(6), +p.lng.toFixed(6)); });
            marks[key] = m;
          },
          remove(key) { if (marks[key]) { map.removeLayer(marks[key]); delete marks[key]; } },
          onClick(cb) { map.on('click', (e) => cb(+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6))); },
          center(lat, lng, z) { map.setView([lat, lng], z || map.getZoom()); },
          fit(points) {
            if (!points.length) return;
            map.invalidateSize();
            if (points.length === 1) { map.setView([points[0].lat, points[0].lng], 16); return; }
            map.fitBounds(points.map((p) => [p.lat, p.lng]), { padding: [40, 40] });
          },
          line(points) {
            if (line) map.removeLayer(line);
            line = points.length > 1 ? L.polyline(points.map((p) => [p.lat, p.lng]), { color: COLORS.dropoff, weight: 3, opacity: 0.7, dashArray: '6 6' }).addTo(map) : null;
          },
        };
      },
      async geocode(q, near) {
        const vb = near ? `&viewbox=${near.lng - 0.3},${near.lat + 0.3},${near.lng + 0.3},${near.lat - 0.3}` : '';
        const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ph${vb}&q=${encodeURIComponent(q)}`).then((x) => x.json()).catch(() => []);
        return r && r[0] ? { lat: +(+r[0].lat).toFixed(6), lng: +(+r[0].lon).toFixed(6) } : null;
      },
    };
  }

  CF.maps = { load };
})();
