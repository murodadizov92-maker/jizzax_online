/* Yuk qabul: yuk.html uchun ulanish qatlami — yozuvlarni serverga saqlash, AI, mikrofon va ovozli javob.
   yuk.html faqat window.claude.use(nom) va window.YQ orqali ishlaydi. */
(function () {
  const Q = new URLSearchParams(location.search), DEV = Q.get('dev'), N = window.AndroidApp || null, NV = !!(N && N.listenStart);
  const LS = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { } } };
  const initData = () => { try { return (parent.Telegram && parent.Telegram.WebApp.initData) || ''; } catch (e) { return ''; } };
  const err = (code, message) => Object.assign(new Error(message || code), { code });
  async function call(path, json, ms) {
    const h = { 'X-Init-Data': initData() }, t = LS.get('app_token'); if (t) h['X-App-Token'] = t; if (DEV) h['X-Dev-User'] = DEV; if (json) h['Content-Type'] = 'application/json';
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms || 30000); let r;
    try { r = await fetch(path, { method: json ? 'POST' : 'GET', headers: h, body: json ? JSON.stringify(json) : undefined, signal: ac.signal }); } catch (e) { throw err('network', 'Internet yo\'q'); } finally { clearTimeout(tm); }
    const d = await r.json().catch(() => ({})); if (!r.ok) throw err(d.code || (r.status >= 500 ? 'network' : 'http_' + r.status), d.error || 'Xato ' + r.status); return d;
  }
  const b64 = blob => new Promise((y, n) => { const f = new FileReader(); f.onload = () => y(String(f.result).split(',')[1] || ''); f.onerror = () => n(err('image_rejected')); f.readAsDataURL(blob); });
  async function shrink(file) {
    const u = URL.createObjectURL(file);
    try {
      const im = await new Promise((y, n) => { const i = new Image(); i.onload = () => y(i); i.onerror = () => n(err('image_rejected')); i.src = u; });
      const k = Math.min(1, 2000 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height);
      return b64(await new Promise(y => c.toBlob(y, 'image/jpeg', .88)));
    } finally { URL.revokeObjectURL(u); }
  }
  const status = (async () => { for (let i = 0; i < 20; i++) { try { return await call('/api/yq/status'); } catch (e) { if (e.code !== 'network') return null; await new Promise(y => setTimeout(y, 3000)); } } return null; })();

  /* ---------------- saqlash: bir necha telefon bitta yukni birga ko'radi */
  const db = { doc: () => ({ set: rec => call('/api/yq/recs', { items: [rec] }) }),
    collection: () => ({ onSnapshot: (ok, bad) => { let seq = 0, first = true, dead = false;
      const pull = async () => { if (dead) return; let more = false; try { const d = await call('/api/yq/recs?since=' + seq); seq = d.seq; more = d.more; if (d.items.length || first) ok({ metadata: { fromCache: false }, docs: d.items.map(v => ({ data: () => v })) }); first = false; } catch (e) { if (first && bad) { bad(e); first = false; } if (e.code === 'http_401' || e.code === 'http_403') dead = true; } setTimeout(pull, more ? 0 : 3000); };
      pull(); } }) };

  const sample = {}; sample.limits = async () => ({ images: {} });
  sample.json = async (prompt, o) => { const images = []; for (const f of (o && o.images) || []) images.push(await shrink(f)); return (await call('/api/yq/ai', { prompt, images }, 150000)).value; };

  /* ---------------- mikrofon: gap tugashini o'zi sezadi, har gapni alohida serverga yuboradi */
  function makeDictation() {
    const H = {}; let st = null, ctx = null, node = null, src = null, state = 'idle', queue = [], busy = false;
    const set = (s, reason) => { state = s; H.s && H.s({ state: s, reason }); };
    const d = { native: true, onPartial: f => { H.p = f; }, onFinal: f => { H.f = f; }, onState: f => { H.s = f; }, active: () => state !== 'idle', stop: async () => end('stopped') };
    function release() { try { node && node.disconnect(); src && src.disconnect(); ctx && ctx.close(); } catch (e) { } if (st) st.getTracks().forEach(t => { t.onended = null; t.stop(); }); st = ctx = node = src = null; if (NV) N.listenStop(); }
    function end(reason) { if (state === 'idle') return; release(); set('idle', reason); }
    d.start = async () => {
      if (state !== 'idle') return; set('starting');
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw err('unavailable');
        if (NV && N.audioRoute) N.audioRoute();                                    // Bluetooth quloqchin mikrofoni
        st = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        ctx = new (window.AudioContext || window.webkitAudioContext)(); await ctx.resume();
      } catch (e) { const c = e.code && typeof e.code === 'string' ? e.code : e.name === 'NotAllowedError' ? 'not_granted' : e.name === 'NotFoundError' ? 'no_mic' : 'upstream_error'; release(); set('idle', c); throw err(c); }
      st.getTracks()[0].onended = () => end('mic_lost'); if (NV) N.listenStart();
      src = ctx.createMediaStreamSource(st); node = ctx.createScriptProcessor(4096, 1, 1); const V = vad(ctx.sampleRate, push, on => H.p && H.p({ text: on ? '…' : '' }));
      node.onaudioprocess = e => { if (!YQ.talking()) V(e.inputBuffer.getChannelData(0)); else V(null); }; src.connect(node); node.connect(ctx.destination); set('listening');
    };
    function push(wav) { queue.push(wav); if (queue.length > 200) queue.shift(); pump(); }
    async function pump() {                                                        // navbat: internet uzilsa ham gap yo'qolmaydi, tartib saqlanadi
      if (busy) return; busy = true;
      while (queue.length) {
        try { const r = await call('/api/yq/stt', { audio: queue[0], names: YQ.names ? YQ.names() : [] }, 30000); queue.shift(); YQ.problem(''); if (r.text) H.f && H.f({ text: ' ' + r.text }); else H.p && H.p({ text: '' }); }
        catch (e) { if (e.code === 'invalid_request') { queue.shift(); continue; }
          YQ.problem(e.code === 'network' ? `Internet yo'q. ${queue.length} ta gap navbatda turibdi.` : `${e.message}. ${queue.length} ta gap navbatda turibdi.`); await new Promise(y => setTimeout(y, e.code === 'network' ? 3000 : 15000)); }
      }
      busy = false;
    }
    return d;
  }
  // ovoz bor joyni ajratadi: fon shovqiniga moslashadi, 0.65 s jimlikda gapni tugatadi. null — hozir ilova gapiryapti
  function vad(rate, done, onTalk) {
    const step = rate / 16000, ms = 4096 / rate * 1000; let noise = .006, pre = [], seg = null, quiet = 0, loud = 0, hot = 0;
    const down = f => { const n = Math.floor(f.length / step), o = new Int16Array(n); for (let i = 0; i < n; i++) { let a = 0, c = 0; for (let j = Math.floor(i * step); j < Math.floor((i + 1) * step) && j < f.length; j++) { a += f[j]; c++; } const v = Math.max(-1, Math.min(1, c ? a / c : 0)); o[i] = v * 32767; } return o; };
    const reset = () => { seg = null; quiet = loud = hot = 0; };
    return f => {
      if (!f) { if (seg) { reset(); onTalk(false); } pre = []; return; }
      let e = 0; for (let i = 0; i < f.length; i++) e += f[i] * f[i]; const r = Math.sqrt(e / f.length), th = Math.max(.011, noise * 2.8), on = r > (seg ? th * .65 : th), fr = down(f);
      if (!seg) { noise += (r - noise) * (r < noise ? .3 : .04); noise = Math.min(noise, .08); pre.push(fr); if (pre.length > 5) pre.shift(); hot = on ? hot + 1 : 0; if (hot >= 2) { seg = pre.slice(); loud = hot; quiet = 0; onTalk(true); } return; }
      seg.push(fr); if (on) { loud++; quiet = 0; } else quiet++;
      if (quiet * ms >= 650 || seg.length * ms >= 14000) { const g = seg, l = loud; reset(); pre = []; if (l * ms >= 300) done(wav(g)); else onTalk(false); }
    };
  }
  function wav(chunks) {
    const n = chunks.reduce((a, c) => a + c.length, 0), b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    let o = 44; for (const c of chunks) for (const x of c) { v.setInt16(o, x, true); o += 2; }
    const u = new Uint8Array(b); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s);
  }

  /* ---------------- ovozli javob: yozganini quloqchinda qaytaradi. Shu payt mikrofon yopiq turadi (o'zini eshitib qayta yozmasin) */
  let until = 0; const synth = window.speechSynthesis;
  const YQ = window.YQ = {
    old: !!N && !NV, problem: () => { }, names: null,
    canSpeak: () => NV || !!synth, voiceOn: () => LS.get('yq_voice') !== '0', setVoice: v => LS.set('yq_voice', v ? '1' : '0'),
    talking: () => { if (NV ? N.speaking() : synth && synth.speaking) until = Date.now() + 350; return Date.now() < until; },
    speak(t) {
      if (!YQ.canSpeak() || !YQ.voiceOn()) return false; until = Date.now() + 500;
      if (NV) return N.speak(t) !== false;
      try { synth.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'ru-RU'; u.rate = 1.1; synth.speak(u); return true; } catch (e) { return false; }
    },
    back: () => { try { if (parent !== window && parent.closeYuk) return parent.closeYuk(); } catch (e) { } location.href = '/'; }
  };
  let dic;
  window.claude = { use: async name => {
    if (name === 'db') return db; const s = await status;
    if (name === 'sample') return s && s.ai ? sample : null;
    if (name === 'dictation') return s && s.stt && !YQ.old ? (dic = dic || makeDictation()) : null;
    if (name === 'downloads') return N ? null : { save: async o => { const a = document.createElement('a'); a.href = URL.createObjectURL(o.data); a.download = o.filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); } };
    return null;
  } };
})();
