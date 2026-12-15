/* MeatCity — agent bo'limlari (2026-12): marshrut, vizit (GPS + foto + Perfect Store), mijoz kartasi, plan va KPI,
   tavsiya zakas, aksiya yorlig'i, tovar band qilish, qarz limiti va muddati, srok, raqobatchi narxi, va'da, pul topshirish,
   reyting/bonus, offline zakas navbati va rahbar sozlamalari. app.js dan keyin yuklanadi va uning yordamchilaridan foydalanadi. */
(function () {
  const AP = window.AP = {};
  const today = () => { const d = new Date(Date.now() + (300 + new Date().getTimezoneOffset()) * 60000); return d.toISOString().slice(0, 10); };
  const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dmy = s => s ? s.split('-').reverse().join('.') : '';
  const tm = t => new Date(t * 1000).toLocaleString('uz', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const pct = v => v == null ? '—' : v + '%';
  const AGE = { g: ['🟢', '7 kungacha'], y: ['🟡', '7–14 kun'], o: ['🟠', '15–30 kun'], r: ['🔴', '30 kundan ko\'p'], unk: ['⚪', 'muddati noma\'lum'] };
  const RES = { order: '✅ Zakas bo\'ldi', noorder: '⭕ Zakas bo\'lmadi', closed: '🚪 Do\'kon yopiq' };
  const NOORD = ['Tovar hali bor', 'Puli yo\'q', 'Narx qimmat', 'Egasi yo\'q', 'Raqobatchidan oldi', 'Boshqa'];
  const isAgent = () => S.me && S.me.role === 'agent';
  const back = fn => { clearTimer(); setBack(fn); setDock(null); updateCartBar(false); };
  const err = e => `<div class="card mut">${esc(e.message)}</div>`;
  const ring = (p, label, sub) => { const v = Math.max(0, Math.min(100, p || 0)); return `<div class="apring" style="--p:${v}"><b>${p == null ? '—' : p + '%'}</b><small>${label}</small>${sub ? `<em>${sub}</em>` : ''}</div>`; };
  const photoUrl = pid => '/api/ap/photo/' + pid + '.jpg';
  AP.cache = { promos: null, promoT: 0 };

  /* ------------------------------------------------------------ GPS */
  AP.gps = () => new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('Bu telefonda GPS ishlamayapti'));
    navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }),
      e => rej(new Error(e.code === 1 ? 'Joylashuvga ruxsat berilmadi. Telefon sozlamalarida ilovaga joylashuv (GPS) ruxsatini yoqing' : 'Joylashuv aniqlanmadi. GPS yoqilganini tekshirib, qayta urining')),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 15000 });
  });

  /* ------------------------------------------------------------ xarita (Leaflet + OpenStreetMap) */
  let leaf = null;
  const loadLeaflet = () => leaf || (leaf = new Promise((res, rej) => {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(l);
    const s = document.createElement('script'); s.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'; s.onload = () => res(window.L); s.onerror = () => { leaf = null; rej(new Error('Xarita yuklanmadi')); }; document.head.appendChild(s);
  }));
  AP.map = async (el, pts) => {
    pts = pts.filter(p => p.lat != null && p.lon != null);
    if (!pts.length) { el.innerHTML = '<div class="mut apmap0">📍 Hali joylashuvi saqlangan do\'kon yo\'q. Birinchi vizitda do\'kon joylashuvi o\'zi saqlanadi.</div>'; return; }
    try {
      const L = await loadLeaflet(); el.innerHTML = '';
      const m = L.map(el, { zoomControl: false, attributionControl: false });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(m);
      const ll = pts.map(p => [p.lat, p.lon]);
      pts.forEach((p, i) => L.marker([p.lat, p.lon], { icon: L.divIcon({ className: 'appin ' + (p.cls || ''), html: `<b>${p.n || i + 1}</b>`, iconSize: [28, 28] }) }).addTo(m).bindPopup(esc(p.name)));
      if (ll.length > 1) L.polyline(ll, { color: '#F26B2A', weight: 3, dashArray: '6 6' }).addTo(m);
      ll.length > 1 ? m.fitBounds(ll, { padding: [24, 24] }) : m.setView(ll[0], 16);
    } catch (e) { el.innerHTML = `<div class="mut apmap0">${esc(e.message)}</div>`; }
  };

  /* ------------------------------------------------------------ offline zakas navbati */
  const QK = 'ap_queue';
  const qGet = () => { try { return JSON.parse(LS.get(QK) || '[]'); } catch (e) { return []; } };
  const qSet = q => LS.set(QK, q.length ? JSON.stringify(q) : null);
  AP.queue = (json, client, total) => { const q = qGet(); if (!q.some(x => x.json.req_id === json.req_id)) q.push({ json, client: client.name, total, t: Date.now() }); qSet(q); };
  let flushing = false;
  AP.flush = async (loud) => {
    if (flushing || navigator.onLine === false) return; const q = qGet(); if (!q.length) return;
    flushing = true; let sent = 0;
    for (const it of q.slice()) {
      try { await api('/api/orders', { method: 'POST', retry: 1, json: it.json }); sent++; qSet(qGet().filter(x => x.json.req_id !== it.json.req_id)); }
      catch (e) { if (e.network) break; it.error = e.message; it.limit = e.data && e.data.code === 'limit' ? e.data : null; qSet(qGet().map(x => x.json.req_id === it.json.req_id ? it : x)); }
    }
    flushing = false;
    if (sent) { toast(`📤 Navbatdagi ${sent} ta zakas yuborildi ✅`); buzz('medium'); }
    else if (loud) toast('Internet hali yo\'q — zakaslar navbatda turibdi');
    const b = document.getElementById('apQ'); if (b) drawQueue(b);
  };
  addEventListener('online', () => setTimeout(() => AP.flush(), 1200));
  setInterval(() => AP.flush(), 60000);
  function drawQueue(box) {
    const q = qGet(); box.hidden = !q.length; if (!q.length) return;
    box.innerHTML = `<b>📥 Yuborilmagan zakaslar: ${q.length} ta</b><span>${q.map(x => `${esc(x.client)} · ${money(x.total)}${x.error ? ' — ⚠️ ' + esc(x.error) : ''}`).join('<br>')}</span><em>Internet qaytishi bilan o'zi yuboriladi · Hozir yuborish →</em>`;
    box.onclick = () => AP.flush(true);
  }

  /* ------------------------------------------------------------ bosh sahifa: plan, marshrut, KPI, ogohlantirishlar */
  AP.homeHtml = () => isAgent() ? `<div class="remind apq" id="apQ" data-a hidden></div><div id="apHome" data-a><div class="sk" style="height:150px"></div></div>
    <div class="aq ap6" data-a>
      <button data-ap="route"><i>🗺️</i><b>Marshrut</b><small>Bugungi vizitlar</small></button>
      <button data-ap="clients"><i>🏪</i><b>Mijozlar</b><small>Karta · xarita</small></button>
      <button data-ap="money"><i>💵</i><b>Pul · va'da</b><small>Kassaga topshirish</small></button>
      <button data-ap="rating"><i>🏆</i><b>Reyting</b><small>KPI · bonus</small></button>
      <button data-ap="shelf"><i>⏰</i><b>Srok · raqobat</b><small>Polka nazorati</small></button>
      <button data-ap="plan"><i>🎯</i><b>Plan</b><small>Oy bajarilishi</small></button></div>` : '';
  AP.home = async () => {
    if (!isAgent()) return;
    const q = $('#apQ'); if (q) { drawQueue(q); AP.flush(); }
    $$('[data-ap]').forEach(b => b.onclick = () => { buzz(); ({ route: AP.route, clients: AP.clients, money: AP.money, rating: AP.rating, shelf: AP.shelf, plan: AP.plan })[b.dataset.ap](); });
    const box = $('#apHome'); if (!box) return;
    try {
      const h = await api('/api/ap/home'); if (!document.body.contains(box)) return;
      const behind = h.plan && h.plan_pct < h.elapsed - 5;
      const al = [];
      if (h.cash > 0) al.push(['💵', `Qo'lingizda ${money(h.cash)} so'm (${h.cash_n} ta mijozdan) — kassaga topshiring`, 'money']);
      if (h.handover_pending) al.push(['⏳', `${h.handover_pending} ta topshiriq kassir tasdig'ini kutmoqda`, 'money']);
      if (h.promises_due) al.push(['🤝', `Bugun yoki undan oldin to'lanishi kerak bo'lgan ${h.promises_due} ta va'da`, 'money']);
      if (h.debt_red) al.push(['🔴', `${h.debt_red} ta mijozning qarzi 30 kundan oshgan`, 'bal']);
      if (h.expiry_soon) al.push(['⏰', `${h.expiry_soon} ta mahsulotning muddati 7 kun ichida tugaydi`, 'shelf']);
      box.innerHTML = `<div class="card apdash">
        <div class="row"><b>🎯 Oy plani</b><span class="mut">${h.plan ? money(h.fact) + ' / ' + money(h.plan) : 'Plan hali qo\'yilmagan'}</span></div>
        <div class="bar apbar ${behind ? 'lag' : ''}"><i style="width:${Math.min(100, h.plan_pct || 0)}%"></i><s style="left:${h.elapsed}%"></s></div>
        <div class="mut" style="margin-top:4px">${h.plan ? `${h.plan_pct}% bajarildi · oyning ${h.elapsed}% o'tdi${behind ? ' · ⚠️ orqada' : ''}` : 'Rahbar plan qo\'ygach shu yerda ko\'rinadi'}</div>
        <div class="aprings">${ring(h.route_total ? Math.round(100 * h.route_done / h.route_total) : null, 'Marshrut', h.route_total ? h.route_done + '/' + h.route_total : 'tuzilmagan')}${ring(h.akb_pct, 'AKB', h.akb + '/' + h.clients)}${ring(h.visits ? h.strike : null, 'Strike rate', h.with_order + '/' + h.visits + ' vizit')}</div></div>
        ${al.map(a => `<div class="remind apal" data-go="${a[2]}"><b>${a[0]}</b><span>${a[1]}</span><em>→</em></div>`).join('')}`;
      $$('[data-go]', box).forEach(b => b.onclick = () => { buzz(); ({ money: AP.money, bal: balView, shelf: AP.shelf })[b.dataset.go](); });
    } catch (e) { box.innerHTML = ''; }
  };

  /* ------------------------------------------------------------ plan va KPI */
  AP.plan = async () => {
    back(home);
    render(`<h2 class="vt" data-a>🎯 Plan va bajarilishi</h2><div id="apP"><div class="sk"></div></div>`);
    try {
      const h = await api('/api/ap/home');
      $('#apP').innerHTML = `<div class="card balsum"><small>${h.month} oy plani</small><b>${h.plan ? money(h.plan) + ' so\'m' : 'Qo\'yilmagan'}</b><span>Sotildi: ${money(h.fact)} so'm${h.plan ? ' · qoldi ' + money(Math.max(0, h.plan - h.fact)) : ''}</span></div>
        <div class="card"><div class="bar apbar"><i style="width:${Math.min(100, h.plan_pct || 0)}%"></i><s style="left:${h.elapsed}%"></s></div>
          <div class="mut" style="margin-top:6px">${h.plan ? h.plan_pct + '% bajarildi' : ''} · oyning ${h.elapsed}% o'tdi</div>
          ${h.plan && h.elapsed < 100 ? `<div style="margin-top:8px">Kunlik kerak: <b>${money(Math.max(0, h.plan - h.fact) / Math.max(1, Math.round((100 - h.elapsed) / 100 * 30)))} so'm</b></div>` : ''}</div>
        <div class="card apkpi">
          <div><small>AKB (zakas bergan mijoz)</small><b>${h.akb} / ${h.clients}</b><em>${pct(h.akb_pct)}</em></div>
          <div><small>Strike rate (zakasli vizit)</small><b>${h.with_order} / ${h.visits}</b><em>${pct(h.visits ? h.strike : null)}</em></div>
          <div><small>Perfect Store o'rtacha</small><b>${h.ps == null ? '—' : h.ps + '%'}</b><em>polka bahosi</em></div>
          <div><small>Reyting bali</small><b>${h.points}</b><em>100 dan</em></div></div>
        ${h.bonus != null ? `<div class="card"><b>🎁 Bonus: ${money(h.bonus)} so'm</b><div class="mut">${esc(h.bonus_note || 'Rahbar belgilagan')}</div></div>` : ''}
        <div class="mut" style="padding:4px 6px 20px">Savdo summasi Sales Doctor (Jarvis) ma'lumoti va ilovadagi zakaslardan olinadi.</div>`;
    } catch (e) { $('#apP').innerHTML = err(e); }
  };

  /* ------------------------------------------------------------ reyting */
  AP.rating = async (mk) => {
    back(S.me.admin && !isAgent() ? AP.admin : home);
    render(`<h2 class="vt" data-a>🏆 Agentlar reytingi</h2><div class="chips" id="apMo" data-a></div><div id="apR"><div class="sk"></div><div class="sk"></div></div>
      <div class="mut" style="padding:6px 6px 20px">Ball: plan 40 · AKB 25 · strike rate 20 · Perfect Store 15. Bonusni rahbar qo'lda yozadi.</div>`);
    const m0 = today().slice(0, 7), prev = addDays(m0 + '-01', -1).slice(0, 7); mk = mk || m0;
    $('#apMo').innerHTML = [[m0, 'Shu oy'], [prev, 'O\'tgan oy']].map(([k, t]) => `<div class="chip ${k === mk ? 'on' : ''}" data-m="${k}">${t}</div>`).join('');
    $$('#apMo .chip').forEach(c => c.onclick = () => AP.rating(c.dataset.m));
    try {
      const r = await api('/api/ap/rating?month=' + mk);
      $('#apR').innerHTML = r.items.map(a => `<div class="card aprank ${a.agent === r.me ? 'me' : ''}">
        <div class="row"><b>${a.place <= 3 ? ['🥇', '🥈', '🥉'][a.place - 1] : a.place + '.'} ${esc(a.agent)}</b><span class="appts">${a.points} ball</span></div>
        <div class="apmini"><span>Plan <b>${pct(a.plan_pct)}</b></span><span>AKB <b>${pct(a.akb_pct)}</b></span><span>Strike <b>${pct(a.visits ? a.strike : null)}</b></span><span>Polka <b>${pct(a.ps)}</b></span></div>
        ${a.bonus != null ? `<div class="apbonus">🎁 ${money(a.bonus)} so'm${a.bonus_note ? ' · ' + esc(a.bonus_note) : ''}</div>` : ''}</div>`).join('') || '<div class="mut" style="padding:20px;text-align:center">Ma\'lumot yo\'q</div>';
    } catch (e) { $('#apR').innerHTML = err(e); }
  };

  /* ------------------------------------------------------------ marshrut */
  AP.route = async () => {
    back(home);
    render(`<h2 class="vt" data-a>🗺️ Bugungi marshrut</h2><div class="apmap" id="apMap" data-a></div><div id="apRt"><div class="sk"></div><div class="sk"></div></div>
      <button class="btn sec" id="apEd" data-a>✏️ Marshrutni tuzish</button>`);
    $('#apEd').onclick = () => AP.routeEdit();
    try {
      const r = await api('/api/ap/route');
      AP.map($('#apMap'), r.items.map((c, i) => ({ ...c, n: i + 1, cls: c.visit ? (c.visit.order_id || c.visit.result === 'order' ? 'ok' : 'done') : '' })));
      const done = r.items.filter(c => c.visit).length;
      $('#apRt').innerHTML = r.items.length ? `<div class="mut" style="margin:2px 4px 6px">${done} / ${r.items.length} ta do'kon ko'rildi</div>` + r.items.map((c, i) => `<div class="card aprt ${c.visit ? 'vis' : ''}" data-id="${c.id}">
        <div class="apn">${c.visit ? '✓' : i + 1}</div><div style="flex:1;min-width:0"><b>${esc(c.name)}</b><div class="mut">${esc(c.region || '')}${c.address ? ' · ' + esc(c.address) : ''}</div>
        ${c.visit ? `<div class="apst">${RES[c.visit.result] || '🟠 Vizit ochiq'}${c.visit.score >= 0 ? ' · polka ' + c.visit.score + '%' : ''}</div>` : ''}</div>
        <button class="btn small" data-v="${c.id}">${c.visit ? 'Ochish' : '📍 Vizit'}</button></div>`).join('')
        : '<div class="card" style="text-align:center">Bugun uchun marshrut tuzilmagan.<div class="mut" style="margin-top:6px">«Marshrutni tuzish» tugmasini bosing — uzoq vaqt zakas bermagan mijozlar birinchi taklif qilinadi.</div></div>';
      $$('#apRt [data-v]').forEach(b => b.onclick = e => { e.stopPropagation(); const c = r.items.find(x => x.id == b.dataset.v); AP.visitStart(c, AP.route); });
      $$('#apRt .aprt').forEach(el => el.onclick = () => AP.card(+el.dataset.id, AP.route));
    } catch (e) { $('#apRt').innerHTML = err(e); }
  };
  AP.routeEdit = async () => {
    back(AP.route);
    render(`<h2 class="vt" data-a>✏️ Marshrut tuzish</h2><div class="mut" data-a style="margin:0 4px 8px">Tartib bo'yicha: ↑ ↓ bilan suring. Pastdan mijoz qo'shing.</div>
      <div id="apSel"></div><input id="apRq" placeholder="🔍 Mijoz qidirish" data-a><div id="apSg"><div class="sk"></div></div>
      <button class="btn" id="apSv" data-a style="position:sticky;bottom:90px;margin-top:12px">💾 Saqlash</button>`);
    let sel = [], sug = [];
    try { sel = (await api('/api/ap/route')).items; sug = (await api('/api/ap/route/suggest')).items; } catch (e) { $('#apSg').innerHTML = err(e); return; }
    const drawSel = () => {
      $('#apSel').innerHTML = sel.map((c, i) => `<div class="card aprt"><div class="apn">${i + 1}</div><b style="flex:1">${esc(c.name)}</b>
        <button class="back" data-u="${i}">↑</button><button class="back" data-d="${i}">↓</button><button class="back" data-x="${i}">✕</button></div>`).join('') || '<div class="mut" style="margin:0 4px 8px">Hali mijoz tanlanmagan</div>';
      $$('#apSel [data-u]').forEach(b => b.onclick = () => { const i = +b.dataset.u; if (i) [sel[i - 1], sel[i]] = [sel[i], sel[i - 1]]; drawSel(); });
      $$('#apSel [data-d]').forEach(b => b.onclick = () => { const i = +b.dataset.d; if (i < sel.length - 1) [sel[i + 1], sel[i]] = [sel[i], sel[i + 1]]; drawSel(); });
      $$('#apSel [data-x]').forEach(b => b.onclick = () => { sel.splice(+b.dataset.x, 1); drawSel(); drawSug(); });
    };
    const drawSug = (list) => {
      list = (list || sug).filter(c => !sel.some(s => s.id === c.id));
      $('#apSg').innerHTML = `<div class="nchead">${list === sug ? '💡 Uzoq vaqt zakas bermaganlar' : 'Topilganlar'}</div>` + list.slice(0, 30).map(c => `<div class="client" data-a2="${c.id}"><b>${esc(c.name)}</b><div class="mut">${esc(c.region || '')} · ${c.last ? 'oxirgi zakas ' + new Date(c.last * 1000).toLocaleDateString('uz') : 'ilovada zakas yo\'q'}</div></div>`).join('');
      $$('#apSg [data-a2]').forEach(el => el.onclick = () => { buzz(); sel.push(list.find(c => c.id == el.dataset.a2)); drawSel(); drawSug(); });
    };
    let t; $('#apRq').oninput = () => { clearTimeout(t); t = setTimeout(async () => { const q = $('#apRq').value.trim(); if (!q) return drawSug(); try { drawSug((await api('/api/clients?q=' + encodeURIComponent(q))).items); } catch (e) {} }, 200); };
    $('#apSv').onclick = async () => { try { await api('/api/ap/route', { method: 'POST', json: { ids: sel.map(c => c.id) } }); toast('✅ Marshrut saqlandi'); buzz('medium'); AP.route(); } catch (e) { toast(e.message); } };
    drawSel(); drawSug();
  };

  /* ------------------------------------------------------------ mijozlar ro'yxati va kartasi */
  AP.clients = async () => {
    back(home);
    render(`<h2 class="vt" data-a>🏪 Mijozlarim</h2><input id="apCq" placeholder="🔍 Mijoz qidirish" data-a><div id="apCl"><div class="sk"></div><div class="sk"></div></div>`);
    let t; const load = async () => { try { const { items } = await api('/api/clients?q=' + encodeURIComponent($('#apCq').value)); $('#apCl').innerHTML = items.map(c => `<div class="client" data-id="${c.id}"><b>${esc(c.name)}</b><div class="mut">${esc(c.region || '')} ${esc(c.phone || '')}${c.balance < 0 ? ' · <span class="bal neg">−' + money(-c.balance) + '</span>' : ''}</div></div>`).join('') || '<div class="mut" style="padding:20px;text-align:center">Topilmadi</div>'; $$('#apCl .client').forEach(el => el.onclick = () => AP.card(+el.dataset.id, AP.clients)); } catch (e) { $('#apCl').innerHTML = err(e); } };
    $('#apCq').oninput = () => { clearTimeout(t); t = setTimeout(load, 150); }; load();
  };
  AP.card = async (id, from) => {
    back(from || home);
    render(`<div id="apCard"><div class="sk" style="height:160px"></div><div class="sk"></div></div>`);
    let r; try { r = await api('/api/ap/client/' + id); } catch (e) { $('#apCard').innerHTML = err(e); return; }
    const c = r.client, lv = AGE[r.level] || null;
    const lim = r.limit > 0 ? Math.min(100, Math.round(100 * r.debt / r.limit)) : null;
    $('#apCard').innerHTML = `
      <div class="card apcl" data-a><b style="font-size:19px">${esc(c.name)}</b><div class="mut">${esc(c.region || '')}${c.address ? ' · ' + esc(c.address) : ''}</div>
        ${c.phone ? `<a class="btn sec small" href="tel:${esc(c.phone)}" style="margin-top:8px">📞 ${esc(c.phone)}</a>` : ''}</div>
      <div class="card apdebt ${r.level || ''}" data-a><div class="row"><span>Qarz</span><b>${r.debt ? money(r.debt) + ' so\'m' : 'Qarz yo\'q ✅'}</b></div>
        ${r.debt ? `<div class="mut">${lv[0]} ${r.age > 0 ? 'Eng eski qarz ~' + r.age + ' kun (taxminan)' : lv[1]}</div>` : ''}
        ${lim != null ? `<div class="bar apbar ${lim >= 100 ? 'lag' : ''}" style="margin-top:8px"><i style="width:${lim}%"></i></div><div class="mut">Limit: ${money(r.limit)} so'm · ${lim}% ishlatilgan</div>` : ''}</div>
      <div class="apacts" data-a>
        ${isAgent() ? '<button data-x="visit"><i>📍</i>Vizit</button>' : ''}<button data-x="order"><i>🛒</i>Zakas</button>
        ${isAgent() ? '<button data-x="cash"><i>💵</i>Pul oldim</button><button data-x="prom"><i>🤝</i>Va\'da</button>' : ''}</div>
      <div class="apmap sm" id="apCm" data-a></div>
      ${!c.lat && isAgent() ? '<button class="btn sec small" id="apLoc" data-a>📍 Do\'kon joylashuvini saqlash (hozir shu yerdaman)</button>' : ''}
      ${S.me.admin && c.lat ? '<button class="btn sec small" id="apLocX" data-a>🗑 Joylashuvni o\'chirish (qayta saqlash uchun)</button>' : ''}
      ${r.promises.length ? `<h3 class="vt2" data-a>🤝 To'lov va'dalari</h3>` + r.promises.map(p => `<div class="card row" data-a><span>${dmy(p.due)}${p.note ? ' · ' + esc(p.note) : ''}</span><b>${money(p.amount)}</b></div>`).join('') : ''}
      <h3 class="vt2" data-a>🧾 Oxirgi zakaslar</h3>
      ${r.orders.map(o => `<div class="card" data-a><div class="row"><b>#${o.id} · ${new Date(o.created * 1000).toLocaleDateString('uz')}</b><b>${money(o.total)}</b></div>
        <div class="mut">${o.items.slice(0, 4).map(i => esc(i.name) + ' × ' + fq(i.qty)).join(', ')}${o.items.length > 4 ? ' …' : ''}</div>
        <button class="btn sec small" data-rep="${o.id}" style="margin-top:8px">🔁 Takrorlash</button></div>`).join('') || '<div class="mut" style="margin:0 6px">Ilovada zakas yo\'q</div>'}
      ${r.visits.length ? `<h3 class="vt2" data-a>📍 Oxirgi vizitlar</h3>` + r.visits.map(v => `<div class="card row" data-a><span>${tm(v.opened)}</span><span>${RES[v.result] || '🟠 ochiq'}${v.score >= 0 ? ' · ' + v.score + '%' : ''}</span></div>`).join('') : ''}
      <div style="height:20px"></div>`;
    AP.map($('#apCm'), c.lat ? [{ lat: c.lat, lon: c.lon, name: c.name, n: '🏪' }] : []);
    const toOrder = (cart) => { S.client = { id: c.id, name: c.name, agent: c.agent, region: c.region, phone: c.phone }; if (cart) { S.cart = cart; S.notes = {}; S.runit = {}; saveCart(); } pickProducts(); };
    $$('[data-x]', $('#apCard')).forEach(b => b.onclick = () => { buzz(); ({ visit: () => AP.visitStart(c, () => AP.card(id, from)), order: () => toOrder(), cash: () => AP.cashForm(c, () => AP.card(id, from)), prom: () => AP.promForm(c, () => AP.card(id, from)) })[b.dataset.x](); });
    $$('[data-rep]').forEach(b => b.onclick = () => {
      const o = r.orders.find(x => x.id == b.dataset.rep), cart = {}; let miss = 0;
      o.items.forEach(i => { if (!S.products.length || S.products.some(p => p.id === String(i.id))) { cart[i.id] = i.qty; if (i.unit) S.runit[i.id] = i.unit; } else miss++; });
      toast(miss ? `🔁 Savatga qo'shildi (${miss} ta mahsulot hozir yo'q)` : '🔁 Oldingi zakas savatga qo\'shildi'); toOrder(cart);
    });
    const lb = $('#apLoc'); if (lb) lb.onclick = async () => { lb.disabled = true; try { const g = await AP.gps(); await api(`/api/ap/client/${id}/loc`, { method: 'POST', json: g }); toast('📍 Joylashuv saqlandi'); AP.card(id, from); } catch (e) { toast(e.message); lb.disabled = false; } };
    const lx = $('#apLocX'); if (lx) lx.onclick = async () => { if (!confirm('Do\'kon joylashuvini o\'chirasizmi? Keyingi vizitda qayta saqlanadi.')) return; try { await api(`/api/ap/client/${id}/loc`, { method: 'POST', json: { reset: 1 } }); AP.card(id, from); } catch (e) { toast(e.message); } };
  };

  /* ------------------------------------------------------------ vizit */
  AP.visitStart = async (c, from) => {
    const ov = document.createElement('div'); ov.className = 'apov'; ov.innerHTML = '<div><i class="appulse"></i><b>📍 Joylashuv aniqlanmoqda…</b><span>Do\'kon yonida turganingizni tekshiramiz</span></div>'; document.body.appendChild(ov);
    try {
      const g = await AP.gps();
      const r = await api('/api/ap/visit', { method: 'POST', json: { client_id: c.id, ...g } });
      ov.remove(); buzz('medium');
      if (r.first_loc) toast('📍 Do\'kon joylashuvi birinchi marta saqlandi');
      AP.visit(r.visit, c, from);
    } catch (e) {
      ov.innerHTML = `<div><b>${e.data && e.data.code === 'far' ? '🚫 Siz do\'kondan uzoqdasiz' : '⚠️ Vizit ochilmadi'}</b><span>${esc(e.message)}</span><button class="btn small" style="margin-top:12px">Yopish</button></div>`;
      $('button', ov).onclick = () => ov.remove(); buzz('heavy');
    }
  };
  AP.visit = (v, c, from) => {
    back(from || AP.route);
    const st = { ps: {}, photos: [], result: v.order_id ? 'order' : '', reason: '' };
    const draw = () => {
      render(`<div class="card apvhead" data-a><small>📍 Vizit · ${tm(v.opened)}</small><b>${esc(c.name)}</b><span>${v.dist != null ? 'Do\'kondan ' + Math.round(v.dist) + ' m' : 'Do\'kon joylashuvi saqlandi'}</span></div>
        <div class="apacts" data-a><button data-x="order"><i>🛒</i>Zakas</button><button data-x="cash"><i>💵</i>Pul</button><button data-x="prom"><i>🤝</i>Va'da</button><button data-x="card"><i>🏪</i>Karta</button></div>
        <div class="card" data-a><b>📸 Polka fotosi</b><div class="mut">Mahsulotlarimiz turgan polka yoki muzlatkichni rasmga oling</div>
          <div class="apph">${st.photos.map((p, i) => `<div><img src="${p}"><button data-rm="${i}">✕</button></div>`).join('')}<button id="apShot">＋</button></div></div>
        <div class="card" data-a><b>⭐ Perfect Store</b><div class="mut">Polkada nimalar bor — belgilang</div>
          ${(AP.psItems || []).map((k, i) => `<label class="apchk"><input type="checkbox" data-ps="${i}" ${st.ps[k] ? 'checked' : ''}><span>${esc(k)}</span></label>`).join('')}
          <div class="apscore">Baho: <b id="apSc">${psScore()}%</b></div></div>
        <div class="apacts two" data-a><button data-x="exp"><i>⏰</i>Srok yozish</button><button data-x="comp"><i>🏷️</i>Raqobatchi narxi</button></div>
        <div class="card" data-a><b>Vizit natijasi</b><div class="chips" style="flex-wrap:wrap;margin-top:8px">${Object.entries(RES).map(([k, t]) => `<div class="chip ${st.result === k ? 'on' : ''}" data-r="${k}">${t}</div>`).join('')}</div>
          ${st.result === 'noorder' ? `<div class="chips" style="flex-wrap:wrap;margin-top:8px">${NOORD.map(t => `<div class="chip ${st.reason === t ? 'on' : ''}" data-why="${esc(t)}">${esc(t)}</div>`).join('')}</div>` : ''}
          <textarea id="apNt" rows="2" placeholder="💬 Izoh (ixtiyoriy)" style="margin-top:8px">${esc(st.note || '')}</textarea></div>
        <button class="btn" id="apEnd" data-a>✅ Vizitni yakunlash</button><div style="height:24px"></div>`);
      $$('[data-x]').forEach(b => b.onclick = () => { buzz(); st.note = $('#apNt').value; ({
        order: () => { S.client = { id: c.id, name: c.name, agent: c.agent || S.me.agent, region: c.region, phone: c.phone }; AP.after = () => AP.visit(v, c, from); pickProducts(); },
        cash: () => AP.cashForm(c, draw), prom: () => AP.promForm(c, draw), card: () => AP.card(c.id, draw),
        exp: () => AP.expForm(c, draw), comp: () => AP.compForm(c, draw) })[b.dataset.x](); });
      $('#apShot').onclick = () => openCamera(img => { if (st.photos.length >= 4) return toast('Ko\'pi bilan 4 ta rasm'); st.photos.push(img); st.note = $('#apNt').value; draw(); });
      $$('[data-rm]').forEach(b => b.onclick = () => { st.photos.splice(+b.dataset.rm, 1); st.note = $('#apNt').value; draw(); });
      $$('[data-ps]').forEach(i => i.onchange = () => { st.ps[AP.psItems[+i.dataset.ps]] = i.checked; $('#apSc').textContent = psScore() + '%'; buzz(); });
      $$('[data-r]').forEach(x => x.onclick = () => { st.result = x.dataset.r; st.note = $('#apNt').value; buzz(); draw(); });
      $$('[data-why]').forEach(x => x.onclick = () => { st.reason = x.dataset.why; st.note = $('#apNt').value; buzz(); draw(); });
      $('#apEnd').onclick = async () => {
        if (!st.result) return toast('Vizit natijasini tanlang');
        const b = $('#apEnd'); b.disabled = true; b.textContent = '⏳ Saqlanmoqda…';
        const ps = {}; (AP.psItems || []).forEach(k => ps[k] = !!st.ps[k]);
        try { const r = await api(`/api/ap/visit/${v.id}/close`, { method: 'POST', retry: 2, json: { result: st.result, reason: st.reason, note: $('#apNt').value, photos: st.photos, ps } });
          toast('✅ Vizit yakunlandi' + (r.score >= 0 ? ' · polka ' + r.score + '%' : '')); buzz('heavy'); AP.route();
        } catch (e) { toast(e.message); b.disabled = false; b.textContent = '✅ Vizitni yakunlash'; }
      };
    };
    const psScore = () => { const L = AP.psItems || []; return L.length ? Math.round(100 * L.filter(k => st.ps[k]).length / L.length) : 0; };
    if (AP.psItems) draw(); else api('/api/ap/visits').then(r => { AP.psItems = r.ps_items; draw(); }).catch(() => { AP.psItems = []; draw(); });
  };

  /* ------------------------------------------------------------ kichik formalar (pastdan chiqadigan oyna) */
  function sheet(html, onOk, okText = '✅ Saqlash') {
    const ov = document.createElement('div'); ov.className = 'apsheet';
    ov.innerHTML = `<div class="apsh"><i class="apgrip"></i>${html}<div class="row" style="gap:8px;margin-top:12px"><button class="btn sec" data-c>Bekor</button><button class="btn" data-ok>${okText}</button></div></div>`;
    document.body.appendChild(ov); requestAnimationFrame(() => ov.classList.add('on'));
    const prev = backFn, close = () => { ov.classList.remove('on'); setTimeout(() => ov.remove(), 250); setBack(prev); };
    setBack(close); ov.onclick = e => { if (e.target === ov) close(); }; $('[data-c]', ov).onclick = close;
    $('[data-ok]', ov).onclick = async () => { const b = $('[data-ok]', ov); b.disabled = true; try { await onOk(ov); close(); } catch (e) { toast(e.message); b.disabled = false; } };
    const f = $('input', ov); f && setTimeout(() => f.focus(), 300);
    return ov;
  }
  const val = (ov, s) => $(s, ov).value.trim();
  AP.cashForm = (c, done) => sheet(`<b>💵 ${esc(c.name)} — pul oldim</b><div class="mut">Pul kassaga topshirilgach kassir tasdiqlaydi. Mijoz qarzi o'zgarmaydi — buxgalteriya kiritadi.</div>
      <input id="f1" inputmode="numeric" placeholder="Summa (so'm)" style="margin-top:10px"><input id="f2" placeholder="Izoh (ixtiyoriy)" style="margin-top:6px">`,
    async ov => { await api('/api/ap/cash', { method: 'POST', json: { client_id: c.id, amount: val(ov, '#f1'), note: val(ov, '#f2') } }); toast('✅ Yozildi · kassaga topshirishni unutmang'); buzz('medium'); done && done(); });
  AP.promForm = (c, done) => sheet(`<b>🤝 ${esc(c.name)} — to'lov va'dasi</b>
      <input id="f1" inputmode="numeric" placeholder="Summa (so'm)" style="margin-top:10px"><input id="f2" type="date" value="${addDays(today(), 3)}" style="margin-top:6px"><input id="f3" placeholder="Izoh (ixtiyoriy)" style="margin-top:6px">`,
    async ov => { await api('/api/ap/promises', { method: 'POST', json: { client_id: c.id, amount: val(ov, '#f1'), due: val(ov, '#f2'), note: val(ov, '#f3') } }); toast('✅ Va\'da yozildi'); buzz('medium'); done && done(); });
  AP.expForm = (c, done) => sheet(`<b>⏰ Muddati yaqin mahsulot</b><div class="mut">${esc(c.name)}</div>
      <input id="f1" list="apPl" placeholder="Mahsulot nomi" style="margin-top:10px"><datalist id="apPl">${S.products.slice(0, 400).map(p => `<option value="${esc(p.name)}">`).join('')}</datalist>
      <div class="row" style="gap:6px;margin-top:6px"><input id="f2" inputmode="decimal" placeholder="Miqdori"><select id="f3"><option>dona</option><option>kg</option><option>blok</option></select></div>
      <input id="f4" type="date" style="margin-top:6px"><div class="mut">Muddat tugash sanasi</div>`,
    async ov => { await api('/api/ap/expiry', { method: 'POST', json: { client_id: c.id, product: val(ov, '#f1'), qty: val(ov, '#f2'), unit: val(ov, '#f3'), exp_date: val(ov, '#f4') } }); toast('✅ Srok yozildi'); done && done(); });
  AP.compForm = (c, done) => { let ph = null; const ov = sheet(`<b>🏷️ Raqobatchi narxi</b><div class="mut">${esc(c.name)}</div>
      <input id="f1" list="apPl2" placeholder="Bizning mahsulot" style="margin-top:10px"><datalist id="apPl2">${S.products.slice(0, 400).map(p => `<option value="${esc(p.name)}">`).join('')}</datalist>
      <input id="f2" placeholder="Raqobatchi (firma nomi)" style="margin-top:6px"><div class="row" style="gap:6px;margin-top:6px"><input id="f3" inputmode="numeric" placeholder="Ularning narxi"><input id="f4" inputmode="numeric" placeholder="Bizning narx"></div>
      <button class="btn sec small" id="f5" style="margin-top:8px">📸 Narx yorlig'ini rasmga olish</button>`,
    async ov => { await api('/api/ap/comp', { method: 'POST', json: { client_id: c.id, product: val(ov, '#f1'), comp_name: val(ov, '#f2'), comp_price: val(ov, '#f3'), our_price: val(ov, '#f4'), photos: ph ? [ph] : [] } }); toast('✅ Raqobatchi narxi yozildi'); done && done(); });
    $('#f1', ov).onchange = () => { const p = S.products.find(x => x.name === val(ov, '#f1')); if (p && !val(ov, '#f4')) $('#f4', ov).value = Math.round(p.price); };
    $('#f5', ov).onclick = () => openCamera(img => { ph = img; $('#f5', ov).textContent = '✅ Rasm olindi'; }); };

  /* ------------------------------------------------------------ pul, kassaga topshirish, va'dalar */
  AP.money = async () => {
    back(home);
    render(`<h2 class="vt" data-a>💵 Pul va va'dalar</h2><div class="tabs" data-a><i class="pill"></i><div class="tab on" data-t="cash">Qo'limdagi pul</div><div class="tab" data-t="prom">Va'dalar</div></div><div id="apM"><div class="sk"></div></div>`);
    setTimeout(paintTabsPill, 30); let tab = 'cash';
    const draw = async () => {
      try {
        if (tab === 'cash') {
          const r = await api('/api/ap/cash'), hand = r.items.filter(x => !x.handover_id), HS = { pending: '⏳ Kassir tasdig\'i kutilmoqda', ok: '✅ Kassir qabul qildi', no: '❌ Summa mos emas' };
          $('#apM').innerHTML = `<div class="card balsum"><small>Qo'lingizdagi pul</small><b>${money(r.on_hand)} so'm</b><span>${hand.length} ta mijozdan</span></div>
            ${hand.map(x => `<div class="card row"><div><b>${esc(x.client_name)}</b><div class="mut">${tm(x.created)}${x.note ? ' · ' + esc(x.note) : ''}</div></div><b>${money(x.amount)}</b></div>`).join('')}
            ${hand.length ? `<button class="btn" id="apHo">🏦 Kassaga topshirish · ${money(r.on_hand)} so'm</button><div class="mut" style="margin:6px 4px">Kassir Telegram'da tasdiqlaydi. Mijozlar qarzi avtomatik o'zgarmaydi.</div>` : '<div class="mut" style="padding:10px;text-align:center">Topshiriladigan pul yo\'q</div>'}
            ${r.handovers.length ? '<h3 class="vt2">🧾 Topshirilganlar</h3>' + r.handovers.map(h => `<div class="card row"><div><b>${money(h.amount)} so'm</b><div class="mut">${tm(h.created)} · ${h.n} ta mijoz${h.cashier ? ' · ' + esc(h.cashier) : ''}</div></div><span class="apho ${h.status}">${HS[h.status]}</span></div>`).join('') : ''}`;
          const b = $('#apHo'); if (b) b.onclick = async () => { if (!confirm(`${money(r.on_hand)} so'mni kassaga topshirasizmi?`)) return; b.disabled = true; try { await api('/api/ap/handover', { method: 'POST' }); toast('✅ Kassirga yuborildi'); buzz('medium'); draw(); } catch (e) { toast(e.message); b.disabled = false; } };
        } else {
          const r = await api('/api/ap/promises'), PS = { open: '⏳', broken: '🔴 Bajarilmadi', kept: '✅ To\'landi', cancel: '✕' };
          $('#apM').innerHTML = r.items.map(p => `<div class="card approm ${p.status} ${p.status === 'open' && p.due <= r.today ? 'due' : ''}"><div class="row"><b>${esc(p.client_name)}</b><b>${money(p.amount)}</b></div>
            <div class="mut">${dmy(p.due)} ${PS[p.status]}${p.note ? ' · ' + esc(p.note) : ''}</div>
            ${p.status === 'open' || p.status === 'broken' ? `<div class="row" style="gap:6px;margin-top:8px"><button class="btn sec small" data-k="${p.id}">✅ To'ladi</button><button class="btn sec small" data-b="${p.id}">🔴 To'lamadi</button></div>` : ''}</div>`).join('') || '<div class="mut" style="padding:20px;text-align:center">Va\'dalar yo\'q. Mijoz kartasidan yoki vizitdan qo\'shiladi.</div>';
          $$('[data-k],[data-b]').forEach(b => b.onclick = async () => { try { await api('/api/ap/promises/' + (b.dataset.k || b.dataset.b), { method: 'POST', json: { status: b.dataset.k ? 'kept' : 'broken' } }); buzz(); draw(); } catch (e) { toast(e.message); } });
        }
      } catch (e) { $('#apM').innerHTML = err(e); }
    };
    $$('.tab').forEach(t => t.onclick = () => { tab = t.dataset.t; $$('.tab').forEach(x => x.classList.toggle('on', x === t)); paintTabsPill(); buzz(); draw(); });
    draw();
  };

  /* ------------------------------------------------------------ srok va raqobatchi */
  AP.shelf = async () => {
    back(home);
    render(`<h2 class="vt" data-a>⏰ Srok va raqobat</h2><div class="tabs" data-a><i class="pill"></i><div class="tab on" data-t="exp">Muddati yaqin</div><div class="tab" data-t="comp">Raqobatchi narxi</div></div>
      <div class="mut" data-a style="margin:6px 4px">Yangi yozuv vizit ichidan qo'shiladi.</div><div id="apS"><div class="sk"></div></div>`);
    setTimeout(paintTabsPill, 30); let tab = 'exp';
    const draw = async () => {
      try {
        if (tab === 'exp') {
          const r = await api('/api/ap/expiry'), t0 = today();
          $('#apS').innerHTML = r.items.map(x => { const d = Math.round((new Date(x.exp_date) - new Date(t0)) / 864e5); return `<div class="card apexp ${d < 0 ? 'r' : d <= 3 ? 'o' : d <= 7 ? 'y' : 'g'}"><div class="row"><b>${esc(x.product)}</b><span>${d < 0 ? 'o\'tgan' : d + ' kun'}</span></div>
            <div class="mut">${esc(x.client_name)} · ${fq(x.qty)} ${esc(x.unit)} · ${dmy(x.exp_date)}</div><button class="btn sec small" data-d="${x.id}" style="margin-top:8px">✓ Hal qilindi</button></div>`; }).join('') || '<div class="mut" style="padding:20px;text-align:center">Yozuv yo\'q</div>';
          $$('[data-d]').forEach(b => b.onclick = async () => { try { await api(`/api/ap/expiry/${b.dataset.d}/done`, { method: 'POST' }); draw(); } catch (e) { toast(e.message); } });
        } else {
          const r = await api('/api/ap/comp');
          $('#apS').innerHTML = r.items.map(x => { const df = x.our_price ? Math.round(100 * (x.comp_price - x.our_price) / x.our_price) : null; return `<div class="card"><div class="row"><b>${esc(x.product)}</b>${df != null ? `<span class="${df < 0 ? 'bal neg' : 'bal pos'}">${df > 0 ? '+' : ''}${df}%</span>` : ''}</div>
            <div class="mut">${esc(x.comp_name)}: <b>${money(x.comp_price)}</b>${x.our_price ? ' · biz: ' + money(x.our_price) : ''}</div><div class="mut">${esc(x.client_name)} · ${tm(x.created)}</div>
            ${JSON.parse(x.photos || '[]').map(p => `<img class="apthumb" src="${photoUrl(p)}" loading="lazy">`).join('')}</div>`; }).join('') || '<div class="mut" style="padding:20px;text-align:center">Yozuv yo\'q</div>';
        }
      } catch (e) { $('#apS').innerHTML = err(e); }
    };
    $$('.tab').forEach(t => t.onclick = () => { tab = t.dataset.t; $$('.tab').forEach(x => x.classList.toggle('on', x === t)); paintTabsPill(); buzz(); draw(); });
    draw();
  };

  /* ------------------------------------------------------------ zakas oqimiga ulanishlar: aksiya, tavsiya, band qilish */
  AP.loadPromos = async () => { if (AP.cache.promos && Date.now() - AP.cache.promoT < 120000) return AP.cache.promos; try { AP.cache.promos = (await api('/api/ap/promos')).items; AP.cache.promoT = Date.now(); } catch (e) { AP.cache.promos = AP.cache.promos || {}; } return AP.cache.promos; };
  AP.promoTag = p => { const x = AP.cache.promos && AP.cache.promos[p.id]; return x ? `<span class="aptag">🔥 ${esc(x.label)}</span>` : ''; };
  const resT = {};
  AP.reserve = (pid, qty) => { if (!isAgent()) return; clearTimeout(resT[pid]); resT[pid] = setTimeout(() => api('/api/ap/reserve', { method: 'POST', json: { pid, qty } }).catch(() => {}), 700); };
  AP.suggestStrip = async () => {
    if (!S.client || !S.client.id) return; const grid = $('#grid'); if (!grid) return;
    const box = document.createElement('div'); box.className = 'apsug'; grid.parentNode.insertBefore(box, grid);
    try {
      const { items } = await api('/api/ap/suggest?client_id=' + S.client.id);
      const L = items.map(i => ({ ...i, p: S.products.find(p => p.id === String(i.id)) })).filter(i => i.p);
      if (!L.length) { box.remove(); return; }
      box.innerHTML = `<b>💡 Tavsiya: bu mijoz odatda oladi</b><div class="apsugl">${L.map(i => `<button data-s="${esc(i.p.id)}" class="${S.cart[i.p.id] ? 'on' : ''}"><span>${esc(i.p.name)}</span><small>${i.times} marta · oxirgi ${fq(i.qty)}</small></button>`).join('')}</div>
        <button class="btn sec small" id="apAllS">➕ Hammasini oxirgi miqdorda qo'shish</button>`;
      const add = i => { if (!S.cart[i.p.id]) S.cart[i.p.id] = +i.qty || 1; AP.reserve(i.p.id, S.cart[i.p.id]); };
      $$('[data-s]', box).forEach(b => b.onclick = () => { const i = L.find(x => x.p.id === b.dataset.s); add(i); saveCart(); b.classList.add('on'); updateCartBar(true); buzz(); const c = $(`.prod[data-id="${CSS.escape(i.p.id)}"]`); if (c) { c.classList.add('sel'); $('input', c).value = S.cart[i.p.id]; } });
      $('#apAllS', box).onclick = () => { L.forEach(add); saveCart(); updateCartBar(true); buzz('medium'); toast(`✅ ${L.length} ta mahsulot savatga qo'shildi`); pickProducts(); };
    } catch (e) { box.remove(); }
  };

  /* ------------------------------------------------------------ qarz limiti oshganda: rahbardan ruxsat */
  AP.limitBlock = (d, resend) => {
    let poll = null;
    const ov = sheet(`<b>🛑 ${esc(d.client_name)}: ${d.why === 'limit' ? 'qarz limiti oshgan' : 'qarz muddati o\'tgan'}</b>
      <div class="card apdebt r" style="margin:10px 0"><div class="row"><span>Hozirgi qarz</span><b>${money(d.debt)}</b></div>
      ${d.limit ? `<div class="row"><span>Limit</span><b>${money(d.limit)}</b></div>` : ''}<div class="row"><span>Yangi zakas</span><b>${money(d.total)}</b></div>
      ${d.age > 0 ? `<div class="mut">Eng eski qarz ~${d.age} kun${d.max_days ? ' (ruxsat ' + d.max_days + ' kun)' : ''}</div>` : ''}</div>
      <div class="mut">Zakas yozilishi uchun rahbar ruxsati kerak. So'rov Telegram orqali boradi.</div>
      <input id="f1" placeholder="Sabab (masalan: ertaga to'lov qiladi)" style="margin-top:8px"><div id="apOs" class="mut" style="margin-top:8px"></div>`,
    async o => {
      const r = await api('/api/ap/override', { method: 'POST', json: { client_id: d.client_id, amount: d.total, why: val(o, '#f1') } });
      toast('📨 Rahbarga yuborildi. Javobni shu yerda kutamiz'); S.ovWait = { id: r.id, client_id: d.client_id };
      watchOverride(r.id, resend);
    }, '📨 Ruxsat so\'rash');
    return ov;
  };
  function watchOverride(id, resend) {
    clearInterval(AP.ovT); let n = 0;
    AP.ovT = setInterval(async () => {
      if (++n > 120) return clearInterval(AP.ovT);
      try { const { item } = await api('/api/ap/override/' + id);
        if (item.status === 'ok') { clearInterval(AP.ovT); buzz('heavy'); toast('✅ Rahbar ruxsat berdi — zakas yuborilmoqda'); S.overrideId = id; resend && resend(); }
        else if (item.status === 'no') { clearInterval(AP.ovT); buzz('heavy'); toast('❌ Rahbar ruxsat bermadi'); }
      } catch (e) {}
    }, 5000);
  }

  /* ------------------------------------------------------------ balanslar: qarz muddati rangi */
  AP.ages = async () => { try { return (await api('/api/ap/debt_ages')).items; } catch (e) { return {}; } };
  AP.ageDot = a => a ? `<i class="apdot ${a.level}" title="${AGE[a.level][1]}">${a.age > 0 ? a.age + 'k' : ''}</i>` : '';
  AP.ageLegend = () => `<div class="aplegend">${['g', 'y', 'o', 'r'].map(k => `<span><i class="apdot ${k}"></i>${AGE[k][1]}</span>`).join('')}</div>`;

  /* ------------------------------------------------------------ RAHBAR: agentlar boshqaruvi */
  AP.admin = async (tab) => {
    back(adminView); tab = tab || 'kpi';
    const T = [['kpi', '📊 Agentlar'], ['ok', '✅ Tasdiqlar'], ['set', '⚙️ Sozlama'], ['promo', '🔥 Aksiya'], ['lim', '💳 Limitlar'], ['log', '🧾 Jurnal']];
    render(`<h2 class="vt" data-a>📋 Agentlar boshqaruvi</h2><div class="chips" id="apAt" data-a style="flex-wrap:wrap">${T.map(([k, t]) => `<div class="chip ${k === tab ? 'on' : ''}" data-t="${k}">${t}</div>`).join('')}</div><div id="apA"><div class="sk"></div></div>`);
    $$('#apAt .chip').forEach(c => c.onclick = () => AP.admin(c.dataset.t));
    const box = $('#apA');
    try {
      if (tab === 'kpi') {
        const r = await api('/api/ap/admin');
        box.innerHTML = `<div class="mut" style="margin:0 4px 8px">${r.month} · plan va bonusni shu yerda yozasiz. Bonus avtomatik hisoblanmaydi.</div>` + r.agents.map(a => `<div class="card"><div class="row"><b>🧑‍💼 ${esc(a.agent)}</b><span class="appts">${a.points} ball</span></div>
          <div class="apmini"><span>Plan <b>${pct(a.plan_pct)}</b></span><span>AKB <b>${a.akb}/${a.clients}</b></span><span>Strike <b>${pct(a.visits ? a.strike : null)}</b></span><span>Polka <b>${pct(a.ps)}</b></span></div>
          <div class="mut">Sotildi: ${money(a.fact)} so'm</div>
          <div class="row" style="gap:6px;margin-top:8px"><input inputmode="numeric" data-plan="${esc(a.agent)}" value="${a.plan || ''}" placeholder="Oy plani"><input inputmode="numeric" data-bon="${esc(a.agent)}" value="${a.bonus ?? ''}" placeholder="Bonus"></div>
          <input data-bnote="${esc(a.agent)}" value="${esc(a.bonus_note || '')}" placeholder="Bonus izohi" style="margin-top:6px"></div>`).join('') + `<button class="btn" id="apSvP">💾 Plan va bonusni saqlash</button><button class="btn sec" id="apRk" style="margin-top:8px">🏆 Reytingni ko'rish</button><div style="height:20px"></div>`;
        $('#apRk').onclick = () => AP.rating();
        $('#apSvP').onclick = async () => {
          const plans = $$('[data-plan]').map(i => ({ agent: i.dataset.plan, amount: i.value, month: r.month }));
          const bonus = $$('[data-bon]').map(i => ({ agent: i.dataset.bon, amount: i.value, note: $(`[data-bnote="${CSS.escape(i.dataset.bon)}"]`).value, month: r.month }));
          try { await api('/api/ap/admin', { method: 'POST', json: { plans, bonus } }); toast('✅ Saqlandi'); buzz('medium'); } catch (e) { toast(e.message); }
        };
      } else if (tab === 'ok') {
        const [ov, ho] = await Promise.all([api('/api/ap/override'), api('/api/ap/handover')]);
        const pov = ov.items.filter(x => x.status === 'pending'), pho = ho.items.filter(x => x.status === 'pending');
        box.innerHTML = `<h3 class="vt2">🛑 Limitdan oshgan zakaslar</h3>` + (pov.map(x => `<div class="card"><div class="row"><b>${esc(x.client_name)}</b><b>${money(x.amount)}</b></div>
          <div class="mut">🧑‍💼 ${esc(x.agent)} · qarz ${money(x.debt)}${x.lim ? ' / limit ' + money(x.lim) : ''}${x.age > 0 ? ' · ~' + x.age + ' kun' : ''}${x.why ? '<br>💬 ' + esc(x.why) : ''}</div>
          <div class="row" style="gap:6px;margin-top:8px"><button class="btn small" data-ov="${x.id}" data-ok="1">✅ Ruxsat</button><button class="btn sec small" data-ov="${x.id}" data-ok="">❌ Rad</button></div></div>`).join('') || '<div class="mut" style="margin:0 6px">Kutilayotgan so\'rov yo\'q</div>')
          + `<h3 class="vt2">🏦 Pul topshirish (kassir)</h3>` + (pho.map(h => `<div class="card"><div class="row"><b>🧑‍💼 ${esc(h.agent)}</b><b>${money(h.amount)}</b></div>
          <div class="mut">${tm(h.created)} · ${h.cash.map(c => esc(c.client_name) + ' ' + money(c.amount)).join(', ')}</div>
          <div class="row" style="gap:6px;margin-top:8px"><button class="btn small" data-ho="${h.id}" data-ok="1">✅ Qabul qildim</button><button class="btn sec small" data-ho="${h.id}" data-ok="">❌ Mos emas</button></div></div>`).join('') || '<div class="mut" style="margin:0 6px">Kutilayotgan topshiriq yo\'q</div>');
        $$('[data-ov],[data-ho]').forEach(b => b.onclick = async () => { b.disabled = true; try { await api(b.dataset.ov ? `/api/ap/override/${b.dataset.ov}/decide` : `/api/ap/handover/${b.dataset.ho}/decide`, { method: 'POST', json: { ok: !!b.dataset.ok } }); buzz('medium'); AP.admin('ok'); } catch (e) { toast(e.message); b.disabled = false; } });
      } else if (tab === 'set') {
        const r = await api('/api/ap/admin');
        box.innerHTML = `<div class="card"><b>📍 Soxta vizitdan himoya</b><div class="mut">Agent do'kondan shu masofadan uzoq bo'lsa vizit ochilmaydi va sizga signal keladi</div><input id="s1" inputmode="numeric" value="${r.radius}" style="margin-top:8px"><div class="mut">metr</div></div>
          <div class="card"><b>💳 Qarz limiti (umumiy)</b><div class="mut">Har bir mijoz uchun alohida limit «Limitlar» bo'limida. 0 — limit yo'q</div><input id="s2" inputmode="numeric" value="${r.limit_default || 0}" style="margin-top:8px"><div class="mut">so'm</div></div>
          <div class="card"><b>⏳ Qarz muddati chegarasi</b><div class="mut">Eng eski qarz shu kundan oshsa yangi zakas uchun ruxsat kerak bo'ladi. 0 — tekshirilmaydi</div><input id="s3" inputmode="numeric" value="${r.max_days || 0}" style="margin-top:8px"><div class="mut">kun</div></div>
          <div class="card"><b>🔔 Signal bot</b><div class="mut">${r.signal === 'group' ? '✅ Signallar guruh topigiga tushyapti' : 'Hozir signallar adminlarga shaxsiy keladi. Guruhdagi kerakli topikka /signal deb yozsangiz, shu topikka tushadi.'}</div></div>
          <button class="btn" id="apSvS">💾 Saqlash</button><div style="height:20px"></div>`;
        $('#apSvS').onclick = async () => { try { await api('/api/ap/admin', { method: 'POST', json: { radius: $('#s1').value, limit_default: $('#s2').value, max_days: $('#s3').value } }); toast('✅ Saqlandi'); } catch (e) { toast(e.message); } };
      } else if (tab === 'promo') {
        const pr = await api('/api/ap/promos'); if (!S.products.length) { try { S.products = (await api('/api/products')).items; } catch (e) {} }
        box.innerHTML = `<div class="mut" style="margin:0 4px 8px">Aksiya faqat yorliq: zakasda mahsulot ustida ko'rinadi. Narx avtomatik o'zgarmaydi.</div>
          ${Object.entries(pr.items).map(([pid, x]) => { const p = S.products.find(q => q.id === pid); return `<div class="card row"><div><b>🔥 ${esc(x.label)}</b><div class="mut">${esc(p ? p.name : pid)}${x.until ? ' · ' + dmy(x.until) + ' gacha' : ''}</div></div><button class="back" data-del="${esc(pid)}">✕</button></div>`; }).join('')}
          <div class="card"><b>➕ Yangi aksiya</b><input id="p1" list="apPl3" placeholder="Mahsulot" style="margin-top:8px"><datalist id="apPl3">${S.products.map(p => `<option value="${esc(p.name)}">`).join('')}</datalist>
          <input id="p2" placeholder="Yorliq (masalan: 10+1 yoki −5%)" maxlength="40" style="margin-top:6px"><input id="p3" type="date" style="margin-top:6px"><div class="mut">Tugash sanasi (ixtiyoriy)</div>
          <button class="btn small" id="apPs" style="margin-top:8px">✅ Qo'shish</button></div>`;
        $$('[data-del]').forEach(b => b.onclick = async () => { try { await api('/api/ap/promos', { method: 'POST', json: { pid: b.dataset.del, label: '' } }); AP.cache.promos = null; AP.admin('promo'); } catch (e) { toast(e.message); } });
        $('#apPs').onclick = async () => { const p = S.products.find(q => q.name === $('#p1').value.trim()); if (!p) return toast('Mahsulotni ro\'yxatdan tanlang'); try { await api('/api/ap/promos', { method: 'POST', json: { pid: p.id, label: $('#p2').value, until: $('#p3').value } }); AP.cache.promos = null; toast('✅ Aksiya qo\'shildi'); AP.admin('promo'); } catch (e) { toast(e.message); } };
      } else if (tab === 'lim') {
        box.innerHTML = `<input id="l1" placeholder="🔍 Mijoz qidirish"><div class="mut" style="margin:6px 4px">Bo'sh qoldirilsa umumiy limit ishlaydi</div><div id="l2"><div class="sk"></div></div>`;
        const load = async () => { try { const { items } = await api('/api/ap/admin/clients?q=' + encodeURIComponent($('#l1').value)); $('#l2').innerHTML = items.map(c => `<div class="card"><div class="row"><b>${esc(c.name)}</b><span class="bal ${c.balance < 0 ? 'neg' : ''}">${c.balance == null ? '—' : money(c.balance)}</span></div>
          <div class="mut">🧑‍💼 ${esc(c.agent || '')}${c.lat ? ' · 📍 joylashuv bor' : ''}</div><div class="row" style="gap:6px;margin-top:6px"><input inputmode="numeric" value="${c.credit_limit ?? ''}" placeholder="Limit (so'm)" data-l="${c.id}"><button class="btn sec small" data-ls="${c.id}">💾</button></div></div>`).join('') || '<div class="mut">Topilmadi</div>';
          $$('[data-ls]').forEach(b => b.onclick = async () => { try { await api(`/api/ap/client/${b.dataset.ls}/limit`, { method: 'POST', json: { limit: $(`[data-l="${b.dataset.ls}"]`).value } }); toast('✅ Limit saqlandi'); } catch (e) { toast(e.message); } }); } catch (e) { $('#l2').innerHTML = err(e); } };
        let t; $('#l1').oninput = () => { clearTimeout(t); t = setTimeout(load, 200); }; load();
      } else if (tab === 'log') {
        const [r, ex, cp] = await Promise.all([api('/api/ap/admin'), api('/api/ap/expiry'), api('/api/ap/comp')]);
        box.innerHTML = `<h3 class="vt2">🚫 Soxta vizit urinishlari</h3>` + (r.fake.map(f => `<div class="card"><b>${esc(f.agent)}</b> · ${esc(f.client_name)}<div class="mut">${tm(f.created)} · do'kondan ${Math.round(f.dist)} m</div></div>`).join('') || '<div class="mut" style="margin:0 6px">Yo\'q</div>')
          + `<h3 class="vt2">⏰ Muddati yaqin mahsulotlar</h3>` + (ex.items.slice(0, 40).map(x => `<div class="card"><b>${esc(x.product)}</b> · ${dmy(x.exp_date)}<div class="mut">${esc(x.client_name)} · ${esc(x.agent)} · ${fq(x.qty)} ${esc(x.unit)}</div></div>`).join('') || '<div class="mut" style="margin:0 6px">Yo\'q</div>')
          + `<h3 class="vt2">🏷️ Raqobatchi narxlari</h3>` + (cp.items.slice(0, 40).map(x => `<div class="card"><b>${esc(x.product)}</b> · ${esc(x.comp_name)} ${money(x.comp_price)}${x.our_price ? ' (biz ' + money(x.our_price) + ')' : ''}<div class="mut">${esc(x.client_name)} · ${esc(x.agent)} · ${tm(x.created)}</div>${JSON.parse(x.photos || '[]').map(p => `<img class="apthumb" src="${photoUrl(p)}" loading="lazy">`).join('')}</div>`).join('') || '<div class="mut" style="margin:0 6px">Yo\'q</div>') + '<div style="height:20px"></div>';
      }
    } catch (e) { box.innerHTML = err(e); }
  };
})();
