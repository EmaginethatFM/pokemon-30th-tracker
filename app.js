/* 30th Celebration Collection Tracker — front end.
   Collection data lives in this device's browser storage (localStorage, with persistent-storage requested).
   Prices are read from data/*.json, which the scheduled GitHub Action rewrites every morning at 07:00 UK time. */
(() => {
  'use strict';
  const STORE_KEY = 'poke30.collection.v1';
  const $ = (s, r = document) => r.querySelector(s);
  const gbp = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
  // Display currency: prices are stored in GBP and converted with the day's ECB rates from the price update.
  const CURRENCIES = { GBP: '£ Pound', USD: '$ US dollar', EUR: '€ Euro', JPY: '¥ Japanese yen', CAD: 'C$ Canadian dollar',
    AUD: 'A$ Australian dollar', NZD: 'NZ$ NZ dollar', CHF: 'CHF Swiss franc', KRW: '₩ Korean won', CNY: '¥ Chinese yuan' };
  let currency = (() => { try { return localStorage.getItem('poke30.currency') || 'GBP'; } catch { return 'GBP'; } })();
  const fmts = {};
  const fxRate = () => (currency === 'GBP' ? 1 : PRICES.fx?.GBP_TO?.[currency] || null);
  const money = (v) => {
    if (typeof v !== 'number') return '—';
    const r = fxRate(), cur = r ? currency : 'GBP';
    return (fmts[cur] ||= new Intl.NumberFormat('en-GB', { style: 'currency', currency: cur, currencyDisplay: ['USD', 'JPY', 'EUR', 'GBP', 'KRW'].includes(cur) ? 'narrowSymbol' : 'symbol' })).format(v * (r || 1));
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const londonDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(d);
  const niceDate = (iso, withTime) => {
    if (!iso) return '—';
    const d = iso.length === 10 ? new Date(iso + 'T12:00:00Z') : new Date(iso);
    return d.toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });
  };

  let CATS = [], CARDS = [], SETS = [], BYID = {}, PRICES = { cards: {} }, HISTORY = {}, STATUS = {};
  const CFG = window.TRACKER_CONFIG || {};
  const ACCOUNTS = !!(CFG.supabaseUrl && CFG.supabaseKey);
  const SESSION_KEY = 'poke30.session.v1';
  let session = loadSession();
  let col = loadCollection();
  const ui = { q: '', own: 'all', lang: 'all', cat: 'all', rarity: 'all', sort: 'number', set: (() => { try { return localStorage.getItem('poke30.set') || '30th'; } catch { return '30th'; } })() };
  // Remember sort and filters, so a reload (e.g. Safari freeing memory) keeps your place.
  try { const v = JSON.parse(localStorage.getItem('poke30.view') || '{}'); for (const k of ['own', 'lang', 'cat', 'rarity', 'sort']) if (typeof v[k] === 'string') ui[k] = v[k]; } catch {}
  // View-only lock (per device). The PIN is stored only as a SHA-256 hash on this device.
  const LOCK_KEY = 'poke30.lock';
  const isLocked = () => { try { return !!localStorage.getItem(LOCK_KEY); } catch { return false; } };
  const sha = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('poke30:' + t)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const blockedIfLocked = () => { if (!isLocked()) return false; toast('View only — tap 🔒 at the top to unlock'); return true; };
  const saveView = () => { try { localStorage.setItem('poke30.view', JSON.stringify({ own: ui.own, lang: ui.lang, cat: ui.cat, rarity: ui.rarity, sort: ui.sort })); } catch {} };
  const inScope = (c) => (ui.set === 'all' || c.set === ui.set) && (ui.lang === 'all' || c.language === ui.lang);
  const scopeCards = () => CARDS.filter(inScope);
  const catLang = (k) => (k.id.startsWith('jp-') ? 'JP' : k.id.startsWith('kr-') ? 'KR' : CARDS.find((c) => c.category === k.id)?.language || 'EN');
  const scopeCats = () => CATS.filter((k) => (ui.set === 'all' || k.set === ui.set) && (ui.lang === 'all' || catLang(k) === ui.lang));
  const setName = (id) => SETS.find((x) => x.id === id)?.name || id;

  // ---------- storage ----------
  function emptyCollection() { return { version: 1, qty: {}, paid: {}, snapshots: [], updatedAt: null }; }
  function loadSession() { try { return JSON.parse(localStorage.getItem(SESSION_KEY)) || null; } catch { return null; } }
  function setSession(v) { session = v; serverLoaded = false; dirty = false; clearTimeout(syncTimer); try { v ? localStorage.setItem(SESSION_KEY, JSON.stringify(v)) : localStorage.removeItem(SESSION_KEY); } catch {} }
  function storeKey() { return session?.username ? `${STORE_KEY}.${session.username}` : STORE_KEY; }
  function readStored(key) {
    try { const c = JSON.parse(localStorage.getItem(key)); if (c && typeof c.qty === 'object') return { ...emptyCollection(), ...c }; } catch {}
    return emptyCollection();
  }
  function loadCollection() { return readStored(storeKey()); }
  function saveCollection(opts = {}) {
    col.updatedAt = new Date().toISOString();
    try { localStorage.setItem(storeKey(), JSON.stringify(col)); }
    catch (e) { toast('Could not save on this device — storage is full or blocked.'); }
    if (session?.token && !opts.localOnly && serverLoaded) scheduleSync();
  }

  // ---------- accounts & sync (Supabase) ----------
  async function rpc(fn, args) {
    const r = await fetch(`${CFG.supabaseUrl}/rest/v1/rpc/${fn}`, {
      method: 'POST', headers: { apikey: CFG.supabaseKey, 'Content-Type': 'application/json' }, body: JSON.stringify(args),
    });
    const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
    if (!r.ok) { const e = new Error(j?.message || `Server error ${r.status}`); e.signedOut = j?.code === 'P0002'; throw e; }
    if (j && typeof j === 'object' && j.error) throw new Error(j.error);
    return j;
  }
  let syncTimer, syncing = false, dirty = false, serverLoaded = false;
  const pendingKey = () => storeKey() + '.pending';
  function setSync(state) {
    const el = $('#syncState'); if (!el) return;
    el.dataset.state = state;
    el.textContent = { saved: '✓ Saved to your account', saving: 'Saving…', offline: 'Offline — will save when back online', local: 'Saved on this device only' }[state] || '';
  }
  function scheduleSync() { dirty = true; try { localStorage.setItem(pendingKey(), '1'); } catch {} setSync('saving'); clearTimeout(syncTimer); syncTimer = setTimeout(pushSync, 700); }
  async function pushSync() {
    if (!session?.token || syncing) return;
    syncing = true; dirty = false;
    try { await rpc('tracker_save_collection', { p_token: session.token, p_data: col }); if (!dirty) { setSync('saved'); try { localStorage.removeItem(pendingKey()); } catch {} } }
    catch (e) { if (e.signedOut) { syncing = false; return signedOut(); } dirty = true; setSync('offline'); }
    finally { syncing = false; if (dirty && navigator.onLine !== false && $('#syncState')?.dataset.state !== 'offline') scheduleSync(); }
  }
  async function pullFromServer({ offerMigration } = {}) {
    if (!session?.token) return;
    // Unsent changes from an earlier visit (e.g. made offline) win: send them instead of overwriting.
    if (localStorage.getItem(pendingKey())) { serverLoaded = true; return pushSync(); }
    if (serverLoaded && dirty) return;
    try {
      const r = await rpc('tracker_get_collection', { p_token: session.token });
      const server = r?.data && typeof r.data.qty === 'object' ? { ...emptyCollection(), ...r.data } : emptyCollection();
      const legacy = readStored(STORE_KEY);
      const legacyCount = Object.keys(legacy.qty).length;
      serverLoaded = true;
      if (offerMigration && !Object.keys(server.qty).length && legacyCount && localStorage.getItem(STORE_KEY + '.movedTo') == null &&
          confirm(`This device has ${legacyCount} card${legacyCount > 1 ? 's' : ''} saved from before you signed in. Add them to ${session.username}'s collection?`)) {
        col = legacy; localStorage.setItem(STORE_KEY + '.movedTo', session.username);
        saveCollection(); toast(`Moved ${legacyCount} cards into ${session.username}'s collection`);
      } else { col = server; saveCollection({ localOnly: true }); setSync('saved'); }
      renderGrid(); renderDashboard();
    } catch (e) { if (e.signedOut) return signedOut(); setSync('offline'); }
  }
  function signedOut() { setSession(null); col = emptyCollection(); renderWho(); renderGrid(); renderDashboard(); showAuth('Please sign in again.'); }

  function renderWho() {
    const w = $('#who'); if (!w) return;
    if (!ACCOUNTS) { w.hidden = true; return; }
    w.hidden = false;
    w.innerHTML = session?.username
      ? `<details class="who-menu"><summary><span class="avatar">${esc(session.username[0].toUpperCase())}</span><span>${esc(session.username)}</span></summary>
          <div class="who-pop"><p id="syncState" class="fine"></p>
          <button class="btn" data-act="pw">Change password</button><button class="btn" data-act="switch">Switch collector</button><button class="btn danger" data-act="out">Sign out</button></div></details>`
      : `<button class="btn gold-btn" data-act="signin">Sign in</button><span class="fine" id="syncState"></span>`;
    if (session?.username) setSync(dirty ? 'saving' : 'saved'); else setSync('local');
    $('#backupText').textContent = session?.username
      ? `Signed in as ${session.username}: your collection saves to your account and appears on any device where you sign in. You can still export a backup copy.`
      : 'Your collection is saved on this device only. Sign in to keep it in your account and use it on all your devices, or export a backup.';
  }
  let authMode = 'in';
  function showAuth(msg) {
    const a = $('#auth'); a.hidden = false; document.body.classList.add('locked');
    setAuthMode(authMode); $('#authErr').textContent = msg || '';
    setTimeout(() => $('#aUser').focus(), 50);
  }
  function hideAuth() { $('#auth').hidden = true; document.body.classList.remove('locked'); }
  function setAuthMode(m) {
    authMode = m;
    document.querySelectorAll('#auth .seg button').forEach((b) => b.classList.toggle('on', b.dataset.m === m));
    $('#aCodeRow').hidden = m !== 'up';
    $('#aPass').autocomplete = m === 'up' ? 'new-password' : 'current-password';
    $('#aSubmit').textContent = m === 'up' ? 'Create account' : 'Sign in';
  }
  async function submitAuth(e) {
    e.preventDefault();
    const btn = $('#aSubmit'), err = $('#authErr'); err.textContent = ''; btn.disabled = true;
    const u = $('#aUser').value.trim().toLowerCase(), pw = $('#aPass').value;
    try {
      const r = authMode === 'up'
        ? await rpc('tracker_sign_up', { p_username: u, p_password: pw, p_family_code: $('#aCode').value.trim() })
        : await rpc('tracker_sign_in', { p_username: u, p_password: pw });
      setSession({ token: r.token, username: r.username });
      $('#aPass').value = ''; $('#aCode').value = '';
      col = loadCollection(); hideAuth(); renderWho(); renderGrid(); renderDashboard();
      toast(authMode === 'up' ? `Welcome, ${r.username}! Your collection saves to your account.` : `Welcome back, ${r.username}`);
      await pullFromServer({ offerMigration: true });
    } catch (ex) { err.textContent = ex.message === 'Failed to fetch' ? 'Can’t reach the server — check your connection.' : ex.message; }
    finally { btn.disabled = false; }
  }
  async function whoAction(act) {
    if (blockedIfLocked()) return;
    if (act === 'signin') return showAuth();
    if (act === 'out' || act === 'switch') {
      if (dirty) await pushSync();
      try { await rpc('tracker_sign_out', { p_token: session.token }); } catch {}
      setSession(null); col = emptyCollection(); renderWho(); renderGrid(); renderDashboard();
      authMode = 'in'; showAuth(act === 'switch' ? 'Sign in as the other collector.' : 'Signed out.');
      return;
    }
    if (act === 'pw') {
      const old = prompt('Current password'); if (old == null) return;
      const nw = prompt('New password (at least 6 characters)'); if (nw == null) return;
      try { await rpc('tracker_change_password', { p_token: session.token, p_old: old, p_new: nw }); toast('Password changed'); }
      catch (e) { if (e.signedOut) return signedOut(); toast(e.message); }
    }
  }

  async function requestPersistence() {
    const note = $('#storageNote');
    try {
      if (navigator.storage?.persist) {
        const ok = (await navigator.storage.persisted()) || (await navigator.storage.persist());
        note.textContent = ok ? 'Persistent storage is on for this device — the browser won’t clear your collection automatically.'
          : 'Tip: on iPhone/iPad, tap Share → “Add to Home Screen” and open the tracker from there so your collection is kept permanently. Export a backup from time to time.';
      }
    } catch {}
  }

  // ---------- data ----------
  async function getJSON(path) {
    const r = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return r.json();
  }
  async function load() {
    const [cards, prices, history, status] = await Promise.all([
      getJSON('data/cards.json'), getJSON('data/prices.json').catch(() => ({ cards: {} })),
      getJSON('data/history.json').catch(() => ({})), getJSON('data/status.json').catch(() => ({})),
    ]);
    const merge = (x) => (x === 'kr30' ? '30th' : x); // Korean 30th Celebration lives in the main 30th Celebration tab
    CATS = cards.categories.map((k) => ({ set: '30th', ...k })).map((k) => ({ ...k, set: merge(k.set) }));
    CARDS = cards.cards.map((c) => ({ set: '30th', ...c })).map((c) => ({ ...c, set: merge(c.set) }));
    SETS = (cards.sets || [{ id: '30th', name: '30th Celebration' }]).filter((x) => x.id !== 'kr30');
    if (ui.set !== 'all' && !SETS.some((x) => x.id === ui.set)) ui.set = '30th';
    PRICES = prices; HISTORY = history; STATUS = status; BYID = {};
    CARDS.forEach((c, i) => { c.idx = i; c.cat = CATS.find((k) => k.id === c.category); BYID[c.id] = c; });
  }
  const price = (c) => {
    const p = PRICES.cards?.[c.id]; if (!p) return {};
    if (p.productId && !p.imageSmall) { // pictures and links are worked out from the TCGplayer product number
      p.imageSmall = `https://tcgplayer-cdn.tcgplayer.com/product/${p.productId}_200w.jpg`;
      p.image = `https://tcgplayer-cdn.tcgplayer.com/product/${p.productId}_in_1000x1000.jpg`;
      p.url ||= `https://www.tcgplayer.com/product/${p.productId}`;
    }
    if (p.updated == null && PRICES.londonDate) p.updated = PRICES.londonDate;
    if (p.source === 'cardmarket' && !p.cardmarketUrl) p.cardmarketUrl = `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${encodeURIComponent(c.name)}`;
    return p;
  };
  const rawCur = (c) => (typeof price(c).current === 'number' ? price(c).current : null);
  // Chinese cards (guide: true) are priced from the matching Japanese card, so they count as a guide, never a real value.
  const cur = (c) => (c.guide ? null : rawCur(c));
  const change = (c) => { const p = price(c); return typeof p.current === 'number' && typeof p.previous === 'number' ? p.current - p.previous : null; };
  const qty = (c) => col.qty[c.id] || 0;
  const RH = '#rh';
  const rqty = (c) => col.qty[c.id + RH] || 0;
  const hasRev = (c) => !!price(c).hasReverse;
  const rcur = (c) => (typeof price(c).reverse?.current === 'number' ? price(c).reverse.current : null);
  const ownedAny = (c) => qty(c) > 0 || rqty(c) > 0;
  // Korean cards have no market price; their guide is the identical Japanese card's real price (labelled, never in the main total).
  const est = (c) => (c.guide ? rawCur(c) : c.language === 'KR' && c.imageFrom && BYID[c.imageFrom] ? cur(BYID[c.imageFrom]) : null);
  const guideWord = (n) => (n === 'ZH' ? 'Chinese' : 'Korean');
  const valueFor = (c) => cur(c) ?? est(c);
  // Resale estimate. Selling privately in the UK: eBay charges private sellers no selling fee, so ≈ market value (minus postage).
  // Selling to a shop/dealer: typical offers are a share of market value — bulk (under 50p) pennies, 50–60% up to £20, 60–70% above.
  // What I paid (each), stored in GBP per card (key id, or id#rh for reverse holos).
  const paidFor = (key) => (col.paid && typeof col.paid[key] === 'number' ? col.paid[key] : null);
  const paidSummary = (scope) => {
    let paid = 0, worth = 0, n = 0;
    for (const c of scope) for (const [key, q, v] of [[c.id, qty(c), cur(c) ?? est(c)], [c.id + RH, hasRev(c) ? rqty(c) : 0, rcur(c)]]) {
      const pd = paidFor(key); if (pd == null || !q) continue;
      paid += pd * q; n += q; if (v != null) worth += v * q;
    }
    return { paid, worth, n };
  };
  const shopOffer = (v) => (v < 0.5 ? [0, Math.min(v, 0.05)] : v < 20 ? [v * 0.5, v * 0.6] : [v * 0.6, v * 0.7]);
  const numKey = (c) => { if (c.category === 'classic' && c.order != null) return c.order; const n = parseInt(c.number, 10); if (Number.isFinite(n)) return n; const d = String(c.number).match(/\d+/); return d ? Number(d[0]) : 1000 + 'RGB'.indexOf(String(c.number)[0]); };

  // ---------- stats ----------
  function computeStats(scope = scopeCards()) {
    let value = 0, prevValue = 0, comparable = false, owned = 0, copies = 0, mvp = null, full = 0, fullMissing = 0, ownedNoPrice = 0, revTotal = 0, revOwned = 0, estValue = 0, estCards = 0, estFull = 0, shopLo = 0, shopHi = 0, askTotal = 0, askCards = 0;
    const cats = Object.fromEntries(CATS.map((k) => [k.id, { total: 0, owned: 0, value: 0 }]));
    for (const c of scope) {
      const q = qty(c), p = cur(c), pv = price(c).previous;
      const rq = hasRev(c) ? rqty(c) : 0, rp = rcur(c), rpv = price(c).reverse?.previous;
      cats[c.category].total++;
      const e = est(c);
      if (p != null) full += p; else if (e != null) estFull += e; else fullMissing++;
      if (e != null && q) { estValue += e * q; estCards++; }
      if (hasRev(c)) { revTotal++; if (rq) revOwned++; }
      if (q > 0 || rq > 0) { owned++; cats[c.category].owned++; }
      for (const [n, v, pvv, isRev] of [[q, p, pv, false], [rq, rp, rpv, true]]) {
        if (!n) continue;
        copies += n;
        if (v == null) { if (!(isRev === false && e != null)) ownedNoPrice++; continue; }
        value += v * n; cats[c.category].value += v * n;
        const so = shopOffer(v); shopLo += so[0] * n; shopHi += so[1] * n;
        const am = isRev ? price(c).reverse?.askMid : price(c).ask?.mid; if (am > 0) { askTotal += am * n; askCards += n; }
        prevValue += (typeof pvv === 'number' ? pvv : v) * n; if (typeof pvv === 'number') comparable = true;
        if (!mvp || v > mvp.v) mvp = { c, v, isRev };
      }
    }
    return { value, prevValue, comparable, owned, copies, mvp, full, fullMissing, ownedNoPrice, cats, revTotal, revOwned, estValue, estCards, estFull, shopLo, shopHi, askTotal, askCards, total: scope.length, needed: scope.length - owned };
  }

  function recordSnapshot(stats) {
    if (!PRICES.lastSuccessfulUpdate) return;
    const today = londonDate();
    const v = Math.round(stats.value * 100) / 100;
    const s = col.snapshots, last = s[s.length - 1];
    if (last && last[0] === today) { if (last[1] === v && last[2] === stats.copies) return; last[1] = v; last[2] = stats.copies; }
    else s.push([today, v, stats.copies]);
    saveCollection();
  }

  // ---------- render: dashboard ----------
  function renderDashboard() {
    const st = computeStats();
    $('#sValue').textContent = money(st.value);
    const d = st.value - st.prevValue, el = $('#sDelta');
    if (st.comparable && Math.abs(d) >= 0.005) {
      const pct = st.prevValue ? (d / st.prevValue) * 100 : 0;
      el.className = 'delta ' + (d > 0 ? 'up' : 'down');
      el.textContent = `${d > 0 ? '▲' : '▼'} ${money(Math.abs(d))} (${pct > 0 ? '+' : ''}${pct.toFixed(1)}%) since previous price update`;
    } else { el.className = 'delta'; el.textContent = st.comparable ? 'No change since the last update' : 'Daily change shows from tomorrow'; }
    if (st.ownedNoPrice) el.textContent += ` · ${st.ownedNoPrice} owned card${st.ownedNoPrice > 1 ? 's' : ''} without a price`;
    $('#rSelf').textContent = money(st.value);
    $('#rShop').textContent = st.value ? `${money(st.shopLo)} – ${money(st.shopHi)}` : money(0);
    $('#rAsk').textContent = st.askCards ? money(st.askTotal) : '—';
    $('#rAskHint').textContent = st.askCards && st.askCards < st.copies ? `typical asking price · ${st.askCards} of ${st.copies} cards listed` : 'typical asking price right now';
    const ps = paidSummary(scopeCards()), pl = $('#sPaid');
    if (ps.n) { const d = ps.worth - ps.paid; pl.hidden = false; pl.className = 'hint paid-line ' + (d > 0.005 ? 'up' : d < -0.005 ? 'down' : '');
      pl.textContent = `You paid ${money(ps.paid)} for ${ps.n} card${ps.n > 1 ? 's' : ''} · now worth ${money(ps.worth)} (${d >= 0 ? '+' : '−'}${money(Math.abs(d))})`; } else pl.hidden = true;
    const se = $('#sEst');
    if (st.estCards) { se.hidden = false; se.textContent = `≈ ${money(st.value + st.estValue)} including ${st.estCards} Korean/Chinese card${st.estCards > 1 ? 's' : ''} (Japanese-equivalent guide)`; } else se.hidden = true;
    $('#sOwned').textContent = `${st.owned} / ${st.total}`;
    $('#sOwnedHint').textContent = (st.copies > st.owned ? `${st.copies} copies in total` : 'unique cards') + (st.revTotal ? ` · ${st.revOwned}/${st.revTotal} reverse holos` : '');
    $('#sNeeded').textContent = st.needed;
    const pct = st.total ? (st.owned / st.total) * 100 : 0;
    $('#sPct').textContent = `${pct.toFixed(pct > 0 && pct < 10 ? 1 : 0)}%`;
    $('#sPctBar').style.width = pct + '%';
    $('#sMvp').textContent = st.mvp ? `${st.mvp.c.name} · ${st.mvp.c.number}${st.mvp.isRev ? ' (reverse holo)' : ''}` : '—';
    $('#sMvpVal').textContent = st.mvp ? `${money(st.mvp.v)} · ${st.mvp.c.cat.short}` : 'Tick a priced card to see it here';
    $('#sFull').textContent = !PRICES.lastSuccessfulUpdate ? '—' : st.full || !st.estFull ? money(st.full) : `≈ ${money(st.estFull)}`;
    $('#sFullHint').textContent = !PRICES.lastSuccessfulUpdate ? 'after first price update' : !st.full && st.estFull ? 'Japanese-equivalent guide' : st.estFull ? `+ ≈ ${money(st.estFull)} Korean/Chinese guide` : st.fullMissing ? `excludes ${st.fullMissing} card${st.fullMissing > 1 ? 's' : ''} with no price` : 'one of every card';

    const row = ({ attr, label, owned, total, value, color, on }) => {
      const p = total ? (owned / total) * 100 : 0;
      return `<button class="cat ${owned === total && total ? 'done' : ''} ${on ? 'on' : ''}" style="--c:${color}" ${attr}>
        <span class="cat-name">${esc(label)}</span><b class="cat-n">${owned}/${total}</b>
        <span class="bar"><i style="width:${p}%"></i></span>
        <span class="cat-sub">${Math.round(p)}%${value ? ' · ' + money(value) : ''}</span></button>`;
    };
    if (ui.set === 'all') {
      // One row per set — tap to open that set.
      $('#cats').innerHTML = SETS.map((x, i) => {
        const cards = CARDS.filter((c) => c.set === x.id), s2 = computeStats(cards);
        const flag = { JP: ' 🇯🇵', KR: ' 🇰🇷', ZH: ' 🇨🇳' }[x.language] || '';
        return row({ attr: `data-set="${x.id}"`, label: x.name + flag, owned: s2.owned, total: s2.total, value: s2.value,
          color: CATS.find((k) => k.set === x.id)?.color || '#e8c15a' });
      }).join('');
    } else {
      const sn = setName(ui.set);
      $('#cats').innerHTML = scopeCats().map((k) => {
        const c = st.cats[k.id];
        let label = k.label.replace(new RegExp('^' + sn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s*\\(\\w+\\))?\\s*—\\s*', 'i'), '');
        label = label.charAt(0).toUpperCase() + label.slice(1);
        return row({ attr: `data-cat="${k.id}" aria-pressed="${ui.cat === k.id}"`, label, owned: c.owned, total: c.total, value: c.value, color: k.color, on: ui.cat === k.id });
      }).join('');
    }
    recordSnapshot(computeStats(CARDS)); // value history covers every set you collect
    renderSetTabs();
    renderValueChart();
    return st;
  }

  function renderValueChart() {
    const s = col.snapshots, box = $('#valueChart');
    $('#histHint').textContent = s.length ? `${s.length} day${s.length > 1 ? 's' : ''} recorded · first ${niceDate(s[0][0])}` : '';
    if (s.length < 2) { box.innerHTML = `<div class="empty">${s.length ? `Today: ${money(s[0][1])}. ` : ''}Your value history builds up day by day — open the tracker regularly and the chart will fill in.</div>`; return; }
    box.innerHTML = lineChart(s.map((x) => [x[0], x[1]]), '#e8c15a');
  }

  function lineChart(points, color) {
    // The line stretches to fit; labels and the end dot are plain HTML so they never distort.
    const W = 600, H = 100;
    const ys = points.map((p) => p[1]), min = Math.min(...ys), max = Math.max(...ys), flat = max - min < 0.005;
    const x = (i) => (i * W) / Math.max(points.length - 1, 1);
    const y = (v) => (flat ? H / 2 : 6 + (H - 12) * (1 - (v - min) / (max - min)));
    const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
    const id = 'g' + Math.random().toString(36).slice(2, 7), last = points[points.length - 1];
    return `<div class="lc" style="--c:${color}">
      <div class="lc-top">${flat ? `steady at ${esc(money(max))}` : `high ${esc(money(max))} · low ${esc(money(min))}`}</div>
      <div class="lc-plot">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Value from ${esc(niceDate(points[0][0]))} to ${esc(niceDate(last[0]))}">
          <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".3"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
          <path d="${d}L${W},${H}L0,${H}Z" fill="url(#${id})"/>
          <path d="${d}" fill="none" stroke="${color}" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
        </svg>
        <span class="lc-dot" style="top:${(y(last[1]) / H) * 100}%"></span>
      </div>
      <div class="lc-axis"><span>${esc(niceDate(points[0][0]))}</span><span>${esc(niceDate(last[0]))}</span></div>
    </div>`;
  }


  // ---------- render: grid ----------
  function passes(c, q = ui.q.trim().toLowerCase()) {
      if (!inScope(c)) return false;
      if (ui.own === 'owned' && !ownedAny(c)) return false;
      if (ui.own === 'missing' && ownedAny(c)) return false;
      if (ui.lang !== 'all' && c.language !== ui.lang) return false;
      if (ui.cat !== 'all' && c.category !== ui.cat) return false;
      if (ui.rarity !== 'all' && c.rarity !== ui.rarity) return false;
      if (q && !`${c.name} ${c.number} ${c.originalSet || ''} ${c.rarity}`.toLowerCase().includes(q)) return false;
      return true;
  }
  function visibleCards() {
    const q = ui.q.trim().toLowerCase();
    let list = scopeCards().filter((c) => passes(c, q));
    const nullsLast = (f, dir) => (a, b) => { const A = f(a), B = f(b); if (A == null && B == null) return a.idx - b.idx; if (A == null) return 1; if (B == null) return -1; return dir * (A - B) || a.idx - b.idx; };
    const sorters = {
      number: (a, b) => SETS.findIndex((x) => x.id === a.set) - SETS.findIndex((x) => x.id === b.set) || CATS.indexOf(a.cat) - CATS.indexOf(b.cat) || numKey(a) - numKey(b),
      high: nullsLast(valueFor, -1), low: nullsLast(valueFor, 1), up: nullsLast(change, -1), down: nullsLast(change, 1),
      name: (a, b) => a.name.localeCompare(b.name) || a.idx - b.idx,
    };
    return list.sort(sorters[ui.sort]);
  }

  function changeHTML(c) {
    const ch = change(c), p = price(c);
    if (ch == null) return '<span class="chg">—</span>';
    if (Math.abs(ch) < 0.005) return '<span class="chg">no change</span>';
    const pct = p.previous ? ` ${((ch / p.previous) * 100).toFixed(1)}%` : '';
    return `<span class="chg ${ch > 0 ? 'up' : 'down'}">${ch > 0 ? '▲' : '▼'} ${money(Math.abs(ch))}${pct}</span>`;
  }

  const FLAG = { EN: '🇬🇧 EN', JP: '🇯🇵 JP', KR: '🇰🇷 KR', ZH: '🇨🇳 ZH' }, LANG = { EN: 'English', JP: 'Japanese', KR: 'Korean', ZH: 'Simplified Chinese' };
  // Official Korean card pictures (pokemoncard.co.kr), linked not copied. Falls back to the Japanese picture.
  const krNum = (c) => { const n = String(c.number).split('/')[0]; return /^\d+$/.test(n) ? n.padStart(3, '0') : null; };
  const krImage = (c, big) => (c.language === 'KR' && krNum(c) ? `https://pokemoncard.co.kr/public-assets/home/data/cards.image_www/data/wmimages/MEGA/M6a/M6a_${krNum(c)}.webp?w=${big ? 800 : 400}` : null);
  const cnPriceLink = (c) => `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(`pokemon chinese ${c.code || ''} ${c.name} ${parseInt(c.number, 10) || ''}`.replace(/\s+/g, ' ').trim())}`;
  const krPriceLink = (c) => `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(`pokemon korean 30th celebration ${c.name} ${parseInt(c.number, 10) || ''}`.trim())}`;
  window.__krFallback = (img, src) => { img.onerror = null; img.src = src; img.insertAdjacentHTML('beforebegin', '<span class="borrowed">JP picture</span>'); };
  function artHTML(c, big) {
    const kr = krImage(c, big);
    if (kr) {
      const jp = BYID[c.imageFrom] ? price(BYID[c.imageFrom]) : {};
      const jpSrc = big ? jp.image || jp.imageSmall : jp.imageSmall ? jp.imageSmall.replace(/_200w\.jpg$/, '_400w.jpg') : '';
      return `<img src="${esc(kr)}" alt="${esc(c.name)} ${esc(c.number)} Korean card" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="${jpSrc ? `__krFallback(this, '${esc(jpSrc)}')` : 'this.remove()'}">`;
    }
    const borrowed = c.imageFrom && BYID[c.imageFrom];
    const p = borrowed ? price(BYID[c.imageFrom]) : price(c);
    const src = big ? p.image || p.imageSmall : p.imageSmall ? p.imageSmall.replace(/_200w\.jpg$/, '_400w.jpg') : null;
    const ph = `<div class="ph">${esc(c.name)}<small>${esc(c.number)} · ${esc(c.cat.short)}<br>Image arrives with the first price update</small></div>`;
    if (!src) return ph;
    const fallback = p.imageSmall ? `this.onerror=null;this.src='${esc(p.imageSmall)}'` : `this.replaceWith(Object.assign(document.createElement('div'),{className:'ph',textContent:${JSON.stringify(c.name)}}))`;
    return `${borrowed || c.guide ? '<span class="borrowed">JP picture</span>' : ''}<img src="${esc(src)}" alt="${esc(c.name)} ${esc(c.number)} ${esc(c.rarity)} card" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="${fallback}">`;
  }

  function tileHTML(c) {
    const q = qty(c), p = price(c), v = cur(c);
    const e = est(c);
    const priceLine = v != null ? `<b>${money(v)}</b>${changeHTML(c)}` : e != null ? `<b class="est">≈ ${money(e)}</b><span class="chg">JP equivalent</span>` : `<span class="na">${p.noSource ? `No ${guideWord(c.language)} price source` : PRICES.lastSuccessfulUpdate ? 'Price unavailable' : 'Awaiting first price update'}</span>`;
    const prevLine = v != null ? (typeof p.previous === 'number' ? `Previous ${money(p.previous)} · ${niceDate(p.previousDate)}` : `${sourceTag(p) || 'Updated'} · ${niceDate(p.updated)}`)
      : e != null ? `Guide only — ${guideWord(c.language)} copies usually sell for less` : p.lastKnown != null ? `Last known ${money(p.lastKnown)} · ${niceDate(p.lastKnownDate)}` : '';
    const rq = rqty(c), rv = rcur(c), rp = p.reverse || {};
    const revRow = hasRev(c) ? `<div class="rev ${rq ? 'on' : ''}"><span class="rev-l">✦ Reverse holo<b>${rv != null ? money(rv) : 'no price'}</b></span>
        <div class="qtyc sm"><button data-minus data-v="rh" aria-label="Remove a reverse holo copy" ${rq ? '' : 'disabled'}>−</button><span aria-label="Reverse holo copies">${rq}</span><button data-plus data-v="rh" aria-label="Add a reverse holo copy">+</button></div></div>` : '';
    return `<article class="tile ${q || rq ? 'owned' : 'missing'}" data-id="${c.id}" style="--c:${c.cat.color}">
      <span class="tick" aria-hidden="true">✓</span>
      <div class="chips"><span class="chip">${FLAG[c.language] || c.language}</span>${q > 1 ? `<span class="chip qty">×${q}</span>` : ''}${rq ? `<span class="chip rh">✦ RH${rq > 1 ? ' ×' + rq : ''}</span>` : ''}</div>
      <button class="art" data-open aria-label="View ${esc(c.name)} details">${artHTML(c)}</button>
      <div class="meta">
        <h3 class="name">${esc(c.name)}</h3>
        <div class="line"><span>${esc(c.number)}</span>${/^(none|unknown)$/i.test(c.rarity) ? '' : `·<span class="rar">${esc(c.rarity)}</span>`}</div>
        ${c.originalSet ? `<div class="line">${esc(c.originalSet)} reprint</div>` : ''}
        <div class="price">${priceLine}</div>
        <div class="prev">${prevLine}</div>
        ${(() => { const pd = paidFor(c.id), vv = cur(c) ?? est(c); if (pd == null || !q) return '';
          const d = vv != null ? vv - pd : null;
          return `<div class="prev paid">Paid ${money(pd)}${d != null ? ` · <span class="${d > 0.005 ? 'up' : d < -0.005 ? 'down' : ''}">${d >= 0 ? '▲' : '▼'} ${money(Math.abs(d))}</span>` : ''}</div>`; })()}
      </div>
      <div class="ctl">
        <label class="own"><input type="checkbox" data-own ${q ? 'checked' : ''} aria-label="Owned: ${esc(c.name)} ${esc(c.number)}"><span>Owned</span></label>
        <div class="qtyc"><button data-minus aria-label="Remove one copy" ${q ? '' : 'disabled'}>−</button><span aria-label="Copies">${q}</span><button data-plus aria-label="Add a copy">+</button></div>
      </div>${revRow}</article>`;
  }

  // Cards are drawn in batches of 60 and more are added as you scroll, so big collections stay quick.
  const PAGE = 60;
  let gridList = [], gridStart = 0, gridShown = 0, gridObserver = null, imgObserver = null;
  function renderGrid(startAt = 0) {
    saveView();
    gridList = visibleCards();
    gridStart = Math.max(0, Math.min(startAt, gridList.length)); gridShown = gridStart;
    $('#grid').innerHTML = gridList.length ? '' : '<p class="count">No cards match these filters.</p>';
    $('#count').textContent = `${gridList.length.toLocaleString('en-GB')} card${gridList.length === 1 ? '' : 's'}${gridList.length !== scopeCards().length ? ` of ${scopeCards().length.toLocaleString('en-GB')}` : ''}`;
    if (gridStart > 0) $('#grid').insertAdjacentHTML('afterbegin', `<button id="gridLess" class="btn grid-more">↑ Show earlier cards (${gridStart.toLocaleString('en-GB')})</button>`);
    appendTiles();
    renderJump();
  }
  function watchImages(root) {
    // Unload pictures far off-screen so long lists don't run the iPad out of memory; reload them when they come back.
    imgObserver ||= new IntersectionObserver((es) => {
      for (const e of es) {
        const img = e.target;
        if (e.isIntersecting) { if (img.dataset.off) { img.src = img.dataset.off; delete img.dataset.off; } }
        else if (img.getAttribute('src') && !img.src.startsWith('data:')) { img.dataset.off = img.src; img.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='; }
      }
    }, { rootMargin: '2500px 0px' });
    root.querySelectorAll?.('.tile .art img').forEach((i) => imgObserver.observe(i));
  }
  function appendTiles() {
    $('#gridMore')?.remove();
    const next = gridList.slice(gridShown, gridShown + PAGE);
    gridShown += next.length;
    const frag = document.createElement('template'); frag.innerHTML = next.map(tileHTML).join('');
    watchImages(frag.content);
    $('#grid').appendChild(frag.content);
    if (gridShown < gridList.length) {
      $('#grid').insertAdjacentHTML('beforeend', `<button id="gridMore" class="btn grid-more">Show more (${(gridList.length - gridShown).toLocaleString('en-GB')} left)</button>`);
      gridObserver ||= new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) appendTiles(); }, { rootMargin: '800px 0px' });
      gridObserver.observe($('#gridMore'));
    }
  }
  function prependTiles() {
    const from = Math.max(0, gridStart - PAGE), prev = gridList.slice(from, gridStart);
    const btn = $('#gridLess'), anchor = btn?.nextElementSibling, top = anchor?.getBoundingClientRect().top;
    const frag = document.createElement('template'); frag.innerHTML = prev.map(tileHTML).join('');
    watchImages(frag.content);
    btn.after(frag.content); gridStart = from;
    if (gridStart === 0) btn.remove(); else btn.textContent = `↑ Show earlier cards (${gridStart.toLocaleString('en-GB')})`;
    if (anchor) window.scrollBy(0, anchor.getBoundingClientRect().top - top); // keep your place
  }

  // Quick-jump index, matching the current sort: letters, card numbers or price bands.
  function jumpGroups() {
    const L = gridList, out = [];
    if (L.length < 30) return out;
    if (ui.sort === 'name') {
      L.forEach((c, i) => { const ch = (c.name[0] || '#').toUpperCase(), k = /[A-Z]/.test(ch) ? ch : '#'; if (!out.length || out[out.length - 1].label !== k) out.push({ label: k, i }); });
    } else if (ui.sort === 'high' || ui.sort === 'low') {
      const bands = [[500, '£500+'], [100, '£100+'], [50, '£50+'], [20, '£20+'], [10, '£10+'], [5, '£5+'], [1, '£1+'], [0, '<£1']];
      const band = (v) => (v == null ? 'No price' : bands.find(([b]) => v >= b)[1]);
      L.forEach((c, i) => { const k = band(valueFor(c)); if (!out.some((g) => g.label === k)) out.push({ label: k, i }); });
      const r = fxRate(); if (currency !== 'GBP' && r) out.forEach((g) => { const m = g.label.match(/^(<)?£(\d+)(\+)?$/); if (m) g.label = `${m[1] || ''}${money(Number(m[2]) / r).replace(/\.00$/, '')}${m[3] || ''}`; });
    } else if (ui.sort === 'number' && ui.set === 'all') {
      L.forEach((c, i) => { if (!out.length || L[i - 1].set !== c.set) out.push({ label: (SETS.find((x) => x.id === c.set)?.name || c.set).replace(/^(\S+\s\S+).*$/, '$1'), i }); });
      return out;
    } else {
      // Card number (or price change): evenly spaced marks, starting each set/category afresh.
      const step = Math.max(1, Math.ceil(L.length / 14));
      L.forEach((c, i) => {
        const prev = L[i - 1], newGroup = !prev || prev.set !== c.set || (ui.set !== 'all' && prev.category !== c.category);
        if (newGroup || i % step === 0) {
          const label = ui.sort === 'number' ? (ui.set === 'all' && newGroup ? (SETS.find((x) => x.id === c.set)?.name || c.set).split(' ')[0].slice(0, 6) : String(c.number).split('/')[0].replace(/^0+(?=\d)/, '')) : (ui.sort === 'up' || ui.sort === 'down' ? (change(c) == null ? '—' : (change(c) >= 0 ? '+' : '−') + money(Math.abs(change(c))).replace(/\.\d+$/, '')) : c.name[0]);
          if (!out.length || out[out.length - 1].i !== i) out.push({ label, i });
        }
      });
      // thin out to ~16 marks
    }
    if (ui.sort !== 'name' && out.length > 16) { const k = out.length / 16; return Array.from({ length: 16 }, (_, j) => out[Math.floor(j * k)]); }
    return out;
  }
  function renderJump() {
    const g = jumpGroups(), el = $('#jump');
    el.innerHTML = g.map((x) => `<button data-i="${x.i}" title="Jump to ${esc(x.label)}">${esc(x.label)}</button>`).join('');
    el.classList.toggle('few', g.length > 0 && g.length < 10);
    el.dataset.has = g.length ? '1' : '';
  }
  function jumpTo(i) {
    if (i >= gridStart && i < gridShown) {
      document.querySelectorAll('#grid .tile')[i - gridStart]?.scrollIntoView({ block: 'start' });
    } else {
      renderGrid(i);
      $('#grid .tile')?.scrollIntoView({ block: 'start' });
    }
    window.scrollBy(0, -70);
  }

  function refreshTile(id) {
    const old = document.querySelector(`.tile[data-id="${id}"]`);
    if (!old) return;
    const visible = passes(BYID[id]);
    if (!visible) { old.remove(); gridList = gridList.filter((c) => c.id !== id); gridShown = Math.max(0, gridShown - 1); $('#count').textContent = `${gridList.length.toLocaleString('en-GB')} cards`; return; }
    const t = document.createElement('div'); t.innerHTML = tileHTML(BYID[id]);
    const fresh = t.firstElementChild;
    const oldImg = old.querySelector('.art img'), newImg = fresh.querySelector('.art img');
    if (oldImg && newImg && oldImg.src === newImg.src) newImg.replaceWith(oldImg); // avoid image flash
    old.replaceWith(fresh);
  }

  // ---------- collection changes ----------
  function setQty(id, n, variant) {
    if (blockedIfLocked()) { refreshTile(id); return; }
    const c = BYID[id], before = categoryComplete(c.category), key = variant === 'rh' ? id + RH : id;
    n = Math.max(0, Math.min(99, n));
    if (n) col.qty[key] = n; else delete col.qty[key];
    saveCollection();
    refreshTile(id);
    renderDashboard();
    if ($('#modal').open && $('#modal').dataset.id === id) openModal(id);
    if (!before && categoryComplete(c.category)) celebrate(c.cat);
  }
  const categoryComplete = (cat) => CARDS.filter((c) => c.category === cat).every(ownedAny);

  // ---------- modal ----------
  function openModal(id) {
    const c = BYID[id], p = price(c), q = qty(c), h = HISTORY[id] || [];
    const m = $('#modal'); m.dataset.id = id;
    $('#modalBody').innerHTML = `
      <div class="art" style="--c:${c.cat.color}">${artHTML(c, true)}</div>
      <div>
        <p class="eyebrow" style="color:${c.cat.color}">${esc(c.cat.label)}</p>
        <h3>${esc(c.name)}</h3>
        <div class="line">${esc(c.number)} · ${esc(c.rarity)} · ${LANG[c.language] || c.language}${c.originalSet ? ` · originally ${esc(c.originalSet)}` : ''}</div>
        <div class="kv">
          <div><span>${est(c) != null ? 'Guide (JP equivalent)' : 'Current value'}</span><b>${cur(c) != null ? money(cur(c)) : est(c) != null ? '≈ ' + money(est(c)) : 'Unavailable'}</b></div>
          <div><span>Previous value</span><b>${typeof p.previous === 'number' ? money(p.previous) : '—'}</b><span>${p.previousDate ? niceDate(p.previousDate) : ''}</span></div>
          <div><span>Change</span><b>${changeHTML(c)}</b></div>
          <div><span>Last updated</span><b style="font-size:15px">${niceDate(p.updated)}</b></div>
          <div><span>Copies owned</span><b>${q}</b></div>
          <div><span>Your copies worth</span><b>${cur(c) != null ? money(cur(c) * q) : '—'}</b></div>
        </div>
        ${cur(c) != null ? (() => { const so = shopOffer(cur(c)); return `<div class="resale-card"><b>Buying and selling this card</b>
          <span>Market value (recent sales): ≈ <strong>${money(cur(c))}</strong></span>
          <span>Selling it yourself (e.g. eBay UK): ≈ <strong>${money(cur(c))}</strong> before postage</span>
          ${(() => { const a = price(c).ask || {}; const bits = [];
            if (a.mid) bits.push(`typical <strong>${money(a.mid)}</strong>`); if (a.low) bits.push(`from <strong>${money(a.low)}</strong>`);
            const t = bits.length ? `<span>Sellers' asking prices: ${bits.join(' · ')} <small>(TCGplayer listings)</small></span>` : '';
            return t + (a.cmLow ? `<span>Cheapest copy on Cardmarket (Europe): <strong>${money(a.cmLow)}</strong></span>` : ''); })()}
          <span>Selling to a shop or dealer: ≈ <strong>${so[1] ? `${money(so[0])} – ${money(so[1])}` : money(0)}</strong>${cur(c) < 0.5 ? ' (bulk — usually bought in bundles)' : ''}</span></div>`; })() : ''}
        ${c.language === 'KR' ? `<p><a class="btn" href="${esc(krPriceLink(c))}" target="_blank" rel="noopener">🇰🇷 Korean sold prices on PriceCharting ↗</a></p>` : ''}
        ${c.language === 'ZH' ? `<p><a class="btn" href="${esc(cnPriceLink(c))}" target="_blank" rel="noopener">🇨🇳 Chinese sold prices on PriceCharting ↗</a></p>` : ''}
        ${est(c) != null ? `<p class="fine">No shop or marketplace we use prices ${guideWord(c.language)} cards, so this is the ${c.guide ? `matching Japanese card's (${esc(c.guideFrom || '')})` : 'identical Japanese card\'s'} current market value as a rough guide. ${guideWord(c.language)} copies can sell for more or less. It isn't included in your main collection value.</p>` : ''}
        ${p.status === 'unavailable' && est(c) == null ? `<p class="fine">${esc(p.reason || 'No market price available')}.${p.lastKnown != null ? ` Last known value ${money(p.lastKnown)} on ${niceDate(p.lastKnownDate)}.` : ''}</p>` : ''}
        ${hasRev(c) ? (() => { const r = p.reverse || {}, rq = rqty(c), rv = rcur(c), ch = typeof r.current === 'number' && typeof r.previous === 'number' ? r.current - r.previous : null;
          return `<div class="rev-box"><h2>✦ Reverse holo</h2><div class="kv">
            <div><span>Current value</span><b>${rv != null ? money(rv) : 'Unavailable'}</b></div>
            <div><span>Previous value</span><b>${typeof r.previous === 'number' ? money(r.previous) : '—'}</b><span>${r.previousDate ? niceDate(r.previousDate) : ''}</span></div>
            <div><span>Change</span><b>${ch == null ? '—' : Math.abs(ch) < 0.005 ? 'no change' : `<span class="${ch > 0 ? 'up' : 'down'}">${ch > 0 ? '▲' : '▼'} ${money(Math.abs(ch))}</span>`}</b></div>
            <div><span>Copies owned</span><b>${rq}</b></div></div>
            <div class="qtyc" style="display:inline-flex"><button data-minus data-v="rh" data-id="${id}" ${rq ? '' : 'disabled'} aria-label="Remove a reverse holo copy">−</button><span>${rq}</span><button data-plus data-v="rh" data-id="${id}" aria-label="Add a reverse holo copy">+</button></div>
            <p class="fine">${r.source === 'cardmarket' ? `Cardmarket reverse holo average sale price €${r.native.toFixed(2)}` : r.source === 'tcgplayer' ? `TCGplayer reverse holo market price $${r.native.toFixed(2)}` : esc(r.reason || '')}</p>
            ${(HISTORY[id + '#rh'] || []).length >= 2 ? `<div class="chart">${lineChart(HISTORY[id + '#rh'], '#9ef0ff')}</div>` : ''}</div>`; })() : ''}
        <div class="paid-box">
          <label>What I paid (each)
            <span class="paid-input"><b>${esc(new Intl.NumberFormat('en-GB', { style: 'currency', currency: fxRate() ? currency : 'GBP' }).formatToParts(0).find((x) => x.type === 'currency').value)}</b>
            <input type="number" inputmode="decimal" min="0" step="0.01" data-paid="${id}" value="${paidFor(id) != null ? (paidFor(id) * (fxRate() || 1)).toFixed(2) : ''}" placeholder="0.00"></span></label>
          ${hasRev(c) ? `<label>Reverse holo (each)<span class="paid-input"><b>${esc(new Intl.NumberFormat('en-GB', { style: 'currency', currency: fxRate() ? currency : 'GBP' }).formatToParts(0).find((x) => x.type === 'currency').value)}</b>
            <input type="number" inputmode="decimal" min="0" step="0.01" data-paid="${id}#rh" value="${paidFor(id + '#rh') != null ? (paidFor(id + '#rh') * (fxRate() || 1)).toFixed(2) : ''}" placeholder="0.00"></span></label>` : ''}
          ${(() => { const pd = paidFor(id), vv = cur(c) ?? est(c); if (pd == null || vv == null) return '<p class="fine">Enter what you paid to see if it has gone up or down. Leave blank if it came from a pack.</p>';
            const d = vv - pd, pct = pd ? (d / pd) * 100 : 0;
            return `<p class="paid-result ${d > 0.005 ? 'up' : d < -0.005 ? 'down' : ''}">${d >= 0 ? '▲ Up' : '▼ Down'} ${money(Math.abs(d))}${pd ? ` (${pct >= 0 ? '+' : ''}${pct.toFixed(0)}%)` : ''} since you bought it</p>`; })()}
        </div>
        <h2 style="margin-top:8px">Price history</h2>
        <div class="chart">${h.length >= 2 ? lineChart(h, c.cat.color) : `<div class="empty">${h.length ? `One data point so far (${money(h[0][1])} on ${niceDate(h[0][0])}). ` : ''}History grows with each daily update.</div>`}</div>
        <div class="ctl" style="justify-content:flex-start;gap:14px;margin-top:12px">
          <label class="own"><input type="checkbox" data-own data-id="${id}" ${q ? 'checked' : ''}> Owned</label>
          <div class="qtyc"><button data-minus data-id="${id}" ${q ? '' : 'disabled'} aria-label="Remove one copy">−</button><span>${q}</span><button data-plus data-id="${id}" aria-label="Add a copy">+</button></div>
        </div>
        <p class="fine">${sourceLine(p, c)}${p.cardmarketUrl ? ` <a href="${esc(p.cardmarketUrl)}" target="_blank" rel="noopener">Find on Cardmarket ↗</a> ·` : ''} ${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">View on TCGplayer ↗</a>` : ''}</p>
      </div>`;
    if (!m.open) m.showModal();
  }

  function sourceLine(p, c) {
    const basis = { avg7: '7-day average sale price', avg30: '30-day average sale price', trend: 'trend price' };
    if (p.source === 'cardmarket') return `Cardmarket ${basis[p.basis] || 'price'} €${p.native.toFixed(2)} × ${PRICES.fx?.EUR_GBP?.toFixed(4)} EUR→GBP.`;
    if (p.source === 'tcgplayer' || p.usd) return `TCGplayer market price $${(p.native ?? p.usd).toFixed(2)} × ${PRICES.fx?.USD_GBP?.toFixed(4)} USD→GBP${c?.language === 'EN' ? ' (no Cardmarket sales price available)' : ''}.`;
    return '';
  }
  const sourceTag = (p) => (p.source === 'cardmarket' ? 'Cardmarket' : p.source === 'tcgplayer' ? 'TCGplayer' : '');

  // ---------- backup ----------
  function exportBackup() {
    const data = { app: 'poke30-tracker', version: 1, exportedAt: new Date().toISOString(), collection: col,
      cards: CARDS.filter(ownedAny).map((c) => ({ id: c.id, set: setName(c.set), name: c.name, number: c.number, language: c.language, qty: qty(c), reverseHoloQty: rqty(c), valueGBP: cur(c), reverseHoloValueGBP: rcur(c) })) };
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `30th-celebration-${session?.username || 'collection'}-${londonDate()}.json` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Backup downloaded');
  }
  async function importBackup(file) {
    try {
      const data = JSON.parse(await file.text());
      const c = data.collection || data;
      if (!c || typeof c.qty !== 'object') throw new Error('not a tracker backup');
      const qtyClean = {};
      for (const [id, n] of Object.entries(c.qty)) if (BYID[id.replace(/#rh$/, '')] && Number.isInteger(n) && n > 0) qtyClean[id] = Math.min(n, 99);
      const ownedNow = Object.keys(col.qty).length;
      if (ownedNow && !confirm(`Replace your current collection (${ownedNow} cards) with this backup (${Object.keys(qtyClean).length} cards)?`)) return;
      const paidClean = {}; for (const [k, v] of Object.entries(c.paid || {})) if (BYID[k.replace(/#rh$/, '')] && typeof v === 'number' && v >= 0) paidClean[k] = v;
      col = { ...emptyCollection(), qty: qtyClean, paid: paidClean, snapshots: Array.isArray(c.snapshots) ? c.snapshots.filter((s) => Array.isArray(s) && typeof s[0] === 'string') : [] };
      saveCollection(); renderGrid(); renderDashboard();
      toast(`Restored ${Object.keys(qtyClean).length} cards`);
    } catch (e) { toast('That file isn’t a valid tracker backup'); }
  }

  // ---------- confetti ----------
  function celebrate(cat) {
    toast(`🎉 ${cat.label} complete!`, 4000);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const cv = $('#confetti'), ctx = cv.getContext('2d'), dpr = devicePixelRatio || 1;
    cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; ctx.scale(dpr, dpr);
    const colors = ['#fff1b8', '#e8c15a', '#b8862a', cat.color, '#3ee08f', '#ff5a5f', '#3fd0ff', '#ffffff'];
    const parts = Array.from({ length: 220 }, (_, i) => ({
      x: innerWidth / 2 + (Math.random() - .5) * 120, y: innerHeight * .35, vx: (Math.random() - .5) * 16, vy: -Math.random() * 15 - 4,
      w: 6 + Math.random() * 7, h: 8 + Math.random() * 10, r: Math.random() * 6, vr: (Math.random() - .5) * .35, c: colors[i % colors.length], star: i % 7 === 0,
    }));
    const t0 = performance.now();
    (function frame(t) {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      const life = (t - t0) / 1000;
      for (const p of parts) {
        p.vy += .38; p.vx *= .992; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.globalAlpha = Math.max(0, 1 - life / 4); ctx.fillStyle = p.c;
        if (p.star) { ctx.beginPath(); for (let k = 0; k < 10; k++) { const rad = k % 2 ? 4 : 9, a = (k * Math.PI) / 5; ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad); } ctx.fill(); }
        else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)));
        ctx.restore();
      }
      if (life < 4.2) requestAnimationFrame(frame); else ctx.clearRect(0, 0, innerWidth, innerHeight);
    })(t0);
  }

  let toastTimer;
  function toast(msg, ms = 2600) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
  }

  // ---------- header status ----------
  function renderStatus() {
    const stamp = $('#priceStamp'), b = $('#banner');
    if (PRICES.lastSuccessfulUpdate) {
      stamp.textContent = `Prices updated ${niceDate(PRICES.lastSuccessfulUpdate, true)} · next update 07:00 UK time`;
    } else stamp.textContent = 'Prices: waiting for the first scheduled update';
    b.hidden = true; b.className = 'banner';
    if (!PRICES.lastSuccessfulUpdate) {
      b.hidden = false; b.textContent = 'No prices have been fetched yet. They appear automatically after the first update runs (it starts as soon as the app is set up, then every morning at 07:00 UK time). Until then every value shows as unavailable — nothing is estimated.';
    } else if (STATUS.ok === false) {
      b.hidden = false; b.classList.add('warn');
      b.textContent = `The latest price update (${niceDate(STATUS.lastRun, true)}) failed: ${STATUS.message}. Showing the last successful prices from ${niceDate(PRICES.lastSuccessfulUpdate, true)}.`;
    } else if (londonDate() > PRICES.londonDate && new Date().getUTCHours() >= 9) {
      b.hidden = false; b.classList.add('warn');
      b.textContent = `Today’s price update hasn’t arrived yet — showing prices from ${niceDate(PRICES.lastSuccessfulUpdate, true)}.`;
    }
    const cs = $('#currency');
    if (cs) {
      const avail = ['GBP', ...Object.keys(CURRENCIES).filter((k) => k !== 'GBP' && PRICES.fx?.GBP_TO?.[k])];
      cs.innerHTML = avail.map((k) => `<option value="${k}">${CURRENCIES[k]}</option>`).join('');
      cs.value = avail.includes(currency) ? currency : 'GBP'; cs.hidden = avail.length < 2;
    }
    if (PRICES.fx) $('#sourceNote').textContent = (currency !== 'GBP' && fxRate() ? `Showing ${currency} at £1 = ${new Intl.NumberFormat('en-GB', { style: 'currency', currency, maximumFractionDigits: 4 }).format(fxRate())} (ECB, ${PRICES.fx.displayDate || PRICES.fx.date}). ` : '') + `Prices: ${PRICES.source}. Converted to pounds at €1 = £${(PRICES.fx.EUR_GBP ?? 0).toFixed(4)} and $1 = £${PRICES.fx.USD_GBP.toFixed(4)} (${PRICES.fx.source}). If an English card has no Cardmarket sales price, its TCGplayer price is used and labelled. Unavailable prices are never estimated.`;
  }

  // ---------- sets ----------
  function fillFilters() {
    const rarities = [...new Set(scopeCards().map((c) => c.rarity))];
    $('#fRarity').innerHTML = '<option value="all">All rarities</option>' + rarities.map((r) => `<option>${esc(r)}</option>`).join('');
    $('#fCat').innerHTML = '<option value="all">All categories</option>' + scopeCats().map((k) => `<option value="${k.id}">${esc(k.label)}</option>`).join('');
    if (![...$('#fRarity').options].some((o) => o.value === ui.rarity)) ui.rarity = 'all';
    if (![...$('#fCat').options].some((o) => o.value === ui.cat)) ui.cat = 'all';
    $('#fRarity').value = ui.rarity; $('#fCat').value = ui.cat;
  }
  function renderSetTabs() {
    const tabs = [...SETS.map((x) => [x.id, x.name + ({ JP: ' 🇯🇵', KR: ' 🇰🇷', ZH: ' 🇨🇳' }[x.language] || '')]), ['all', 'All sets']];
    $('#setTabs').innerHTML = tabs.map(([id, name]) => {
      const n = CARDS.filter((c) => (id === 'all' || c.set === id) && ownedAny(c)).length, t = CARDS.filter((c) => id === 'all' || c.set === id).length;
      return `<button class="settab ${ui.set === id ? 'on' : ''}" data-set="${id}"><b>${esc(name)}</b><small>${n}/${t}</small></button>`;
    }).join('') + '<button class="settab add" data-addset><b>＋ Add a set</b><small>any set</small></button>';
    const langs = [...new Set(CARDS.filter((c) => ui.set === 'all' || c.set === ui.set).map((c) => c.language))];
    const LBL = { EN: '🇬🇧 English', JP: '🇯🇵 Japanese', KR: '🇰🇷 Korean', ZH: '🇨🇳 Chinese' };
    $('#langTabs').hidden = langs.length < 2;
    $('#langTabs').innerHTML = langs.length < 2 ? '' : ['all', ...['EN', 'JP', 'KR', 'ZH'].filter((l) => langs.includes(l))].map((l) =>
      `<button class="${ui.lang === l ? 'on' : ''}" data-lang="${l}">${l === 'all' ? 'All languages' : LBL[l]}</button>`).join('');
    $('#setEyebrow').textContent = ui.set === 'all' ? 'Pokémon TCG · All my sets' : `Pokémon TCG · ${setName(ui.set)}`;
  }
  function setLang(l) {
    ui.lang = l;
    document.querySelectorAll('.seg[data-filter=lang] button').forEach((x) => x.classList.toggle('on', x.dataset.v === l));
    fillFilters();
    $('#fSort').value = ui.sort;
    document.querySelectorAll('.seg').forEach((seg) => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === ui[seg.dataset.filter]))); renderGrid(); renderDashboard();
  }
  function chooseSet(id) {
    ui.set = id; ui.cat = 'all';
    if (ui.lang !== 'all' && !CARDS.some((c) => (id === 'all' || c.set === id) && c.language === ui.lang)) ui.lang = 'all';
    document.querySelectorAll('.seg[data-filter=lang] button').forEach((x) => x.classList.toggle('on', x.dataset.v === ui.lang)); try { localStorage.setItem('poke30.set', id); } catch {}
    fillFilters();
    $('#fSort').value = ui.sort;
    document.querySelectorAll('.seg').forEach((seg) => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === ui[seg.dataset.filter]))); renderGrid(); renderDashboard();
  }
  let AVAILABLE = null, REQUESTED = [];
  async function openAddSet() {
    const d = $('#addSet'); d.showModal(); $('#setQ').value = ''; $('#setList').innerHTML = '<p class="fine">Loading sets…</p>';
    try {
      AVAILABLE ||= await getJSON('data/available-sets.json');
      REQUESTED = ACCOUNTS ? (await rpc('tracker_requested_sets', {}).catch(() => [])) : [];
    } catch { $('#setList').innerHTML = '<p class="fine">Couldn’t load the list of sets. Try again later.</p>'; return; }
    renderSetList(); setTimeout(() => $('#setQ').focus(), 50);
  }
  function renderSetList() {
    const q = $('#setQ').value.trim().toLowerCase(), lang = $('#setLang').value;
    const tracked = new Set(CARDS.map((c) => c.tcgGroupId)), asked = new Set(REQUESTED.map((r) => r.group_id));
    const list = AVAILABLE.filter((x) => (lang === 'all' || String(x.c) === lang) && (!q || `${x.n} ${x.a}`.toLowerCase().includes(q))).slice(0, 80);
    $('#setList').innerHTML = list.length ? list.map((x) => {
      const state = tracked.has(x.g) ? '<span class="tag ok">Tracking</span>' : asked.has(x.g) ? '<span class="tag">Building…</span>' : '<span class="tag add">Add</span>';
      return `<button class="setrow" data-g="${x.g}" data-c="${x.c}" ${tracked.has(x.g) || asked.has(x.g) ? 'disabled' : ''}>
        <span><b>${esc(x.n)}</b><small>${x.c === 85 ? 'Japanese' : 'English'}${x.a ? ' · ' + esc(x.a) : ''}${x.d ? ' · ' + esc(niceDate(x.d)) : ''}</small></span>${state}</button>`;
    }).join('') : '<p class="fine">No sets match that search.</p>';
  }
  async function requestSet(g, c) {
    if (blockedIfLocked()) return;
    const x = AVAILABLE.find((s) => s.g === g);
    if (!session?.token) { toast('Sign in to add a set'); $('#addSet').close(); return showAuth(); }
    if (!confirm(`Add “${x.n}” (${c === 85 ? 'Japanese' : 'English'}) to the tracker? Every card in the set will be added for everyone signed in.`)) return;
    try {
      await rpc('tracker_request_set', { p_token: session.token, p_group: g, p_category: c, p_name: x.n });
      REQUESTED.push({ group_id: g }); renderSetList();
      // Ask the server to build it now (falls back to the hourly check if that isn't possible).
      fetch(`${CFG.supabaseUrl}/functions/v1/dispatch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ job: 'catalogue', source: 'app' }) })
        .then((r) => r.json()).then((j) => toast(j.ok ? `Added! ${x.n} will appear with pictures and prices in a few minutes.` : `Added! ${x.n} will appear within about an hour.`, 5000))
        .catch(() => toast(`Added! ${x.n} will appear within about an hour.`, 5000));
    } catch (e) { if (e.signedOut) return signedOut(); toast(e.message); }
  }

  // ---------- view-only lock ----------
  function applyLock() {
    const on = isLocked();
    document.body.classList.toggle('view-only', on);
    $('#lockBtn').textContent = on ? '🔒 View only' : '🔓';
    $('#lockBtn').setAttribute('aria-label', on ? 'Unlock editing' : 'Lock editing (view only)');
    document.querySelectorAll('#grid input, #modalBody input').forEach((i) => (i.disabled = on));
  }
  function openLock() {
    const d = $('#lockDlg'), on = isLocked();
    $('#lockTitle').textContent = on ? 'Unlock editing' : 'Make this device view only';
    $('#lockHelp').textContent = on ? 'Enter the 4-digit PIN to allow changes again.' : 'Choose a 4-digit PIN. Anyone using this device can look at cards but can’t change anything until the PIN is entered.';
    $('#lockPin').value = ''; $('#lockErr').textContent = '';
    $('#lockForgot').hidden = !on || !session?.username;
    $('#lockGo').textContent = on ? 'Unlock' : 'Lock';
    d.showModal(); setTimeout(() => $('#lockPin').focus(), 50);
  }
  async function submitLock(e) {
    e.preventDefault();
    const pin = $('#lockPin').value.trim();
    if (!/^\d{4}$/.test(pin)) { $('#lockErr').textContent = 'Please enter 4 digits.'; return; }
    if (!isLocked()) { localStorage.setItem(LOCK_KEY, await sha(pin)); $('#lockDlg').close(); applyLock(); renderGrid(); toast('View only is on 🔒'); return; }
    if ((await sha(pin)) === localStorage.getItem(LOCK_KEY)) { localStorage.removeItem(LOCK_KEY); $('#lockDlg').close(); applyLock(); renderGrid(); toast('Editing unlocked 🔓'); }
    else { $('#lockErr').textContent = 'That PIN isn’t right.'; $('#lockPin').value = ''; }
  }
  async function forgotLock() {
    const pw = prompt(`Forgotten the PIN? Enter ${session.username}'s account password to unlock.`); if (pw == null) return;
    try { const r = await rpc('tracker_sign_in', { p_username: session.username, p_password: pw });
      if (r?.token) { localStorage.removeItem(LOCK_KEY); $('#lockDlg').close(); applyLock(); renderGrid(); toast('Editing unlocked 🔓'); } }
    catch (ex) { $('#lockErr').textContent = ex.message; }
  }

  // ---------- events ----------
  function bind() {
    fillFilters();
    $('#fSort').value = ui.sort;
    document.querySelectorAll('.seg').forEach((seg) => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === ui[seg.dataset.filter])));
    let qt; $('#q').addEventListener('input', (e) => { clearTimeout(qt); qt = setTimeout(() => { ui.q = e.target.value; renderGrid(); }, 120); });
    document.querySelectorAll('.seg').forEach((seg) => seg.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      ui[seg.dataset.filter] = b.dataset.v;
      if (seg.dataset.filter === 'lang') return setLang(b.dataset.v);
      seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      renderGrid();
    }));
    $('#fCat').addEventListener('change', (e) => { ui.cat = e.target.value; renderGrid(); renderDashboard(); });
    $('#fRarity').addEventListener('change', (e) => { ui.rarity = e.target.value; renderGrid(); });
    $('#fSort').addEventListener('change', (e) => { ui.sort = e.target.value; renderGrid(); });
    $('#cats').addEventListener('click', (e) => {
      const b = e.target.closest('.cat'); if (!b) return;
      if (b.dataset.set) { chooseSet(b.dataset.set); return $('#setTabs').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      ui.cat = ui.cat === b.dataset.cat ? 'all' : b.dataset.cat; $('#fCat').value = ui.cat;
      renderGrid(); renderDashboard();
      $('.toolbar').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const handle = (e) => {
      const el = e.target.closest('[data-own],[data-plus],[data-minus],[data-open]'); if (!el) return;
      const id = el.dataset.id || el.closest('.tile')?.dataset.id; if (!id) return;
      if (el.matches('[data-open]')) return openModal(id);
      const v = el.dataset.v, q = v === 'rh' ? rqty(BYID[id]) : qty(BYID[id]);
      if (el.matches('[data-own]')) return setQty(id, el.checked ? Math.max(1, q) : 0, v);
      if (el.matches('[data-plus]')) return setQty(id, q + 1, v);
      if (el.matches('[data-minus]')) return setQty(id, q - 1, v);
    };
    $('#grid').addEventListener('click', (e) => { if (!e.target.matches('[data-own]')) handle(e); });
    $('#grid').addEventListener('change', handle);
    $('#grid').addEventListener('click', (e) => { if (e.target.id === 'gridMore') appendTiles(); if (e.target.id === 'gridLess') prependTiles(); });
    $('#jump').addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) jumpTo(Number(b.dataset.i)); });
    new IntersectionObserver((es) => $('#jump').classList.toggle('show', es.some((x) => x.isIntersecting)), { rootMargin: '-120px 0px -40% 0px' }).observe($('#grid'));
    $('#modalBody').addEventListener('click', (e) => { if (!e.target.matches('[data-own]')) handle(e); });
    $('#modalBody').addEventListener('change', (e) => {
      const inp = e.target.closest('[data-paid]');
      if (inp && blockedIfLocked()) { openModal(inp.dataset.paid.replace(/#rh$/, '')); return; }
      if (!inp) return handle(e);
      const key = inp.dataset.paid, raw = inp.value.trim(), v = Number(raw);
      col.paid ||= {};
      if (raw === '' || !Number.isFinite(v) || v < 0) delete col.paid[key];
      else col.paid[key] = Math.round((v / (fxRate() || 1)) * 100) / 100; // stored in GBP
      saveCollection(); const id = key.replace(/#rh$/, '');
      refreshTile(id); renderDashboard(); openModal(id);
    });
    $('#modalClose').addEventListener('click', () => $('#modal').close());
    $('#modal').addEventListener('click', (e) => { if (e.target === $('#modal')) $('#modal').close(); });
    $('#btnExport').addEventListener('click', exportBackup);
    $('#fileImport').addEventListener('change', (e) => { if (blockedIfLocked()) { e.target.value = ''; return; } if (e.target.files[0]) importBackup(e.target.files[0]); e.target.value = ''; });
    $('#btnReset').addEventListener('click', () => {
      if (blockedIfLocked()) return;
      if (!Object.keys(col.qty).length) return toast('Your collection is already empty');
      if (confirm(session?.username ? `Clear ${session.username}'s whole collection? Export a backup first if you might want it back.` : 'Clear your whole collection on this device? Export a backup first if you might want it back.')) { col = emptyCollection(); saveCollection(); renderGrid(); renderDashboard(); }
    });
    addEventListener('storage', (e) => { if (e.key === storeKey()) { col = loadCollection(); renderGrid(); renderDashboard(); } });
    $('#currency').addEventListener('change', (e) => {
      currency = e.target.value; try { localStorage.setItem('poke30.currency', currency); } catch {}
      renderStatus(); renderGrid(); renderDashboard();
      if ($('#modal').open) openModal($('#modal').dataset.id);
    });
    $('#lockBtn').addEventListener('click', openLock);
    $('#lockForm').addEventListener('submit', submitLock);
    $('#lockForgot').addEventListener('click', forgotLock);
    $('#lockCancel').addEventListener('click', () => $('#lockDlg').close());
    $('#langTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-lang]'); if (b) setLang(b.dataset.lang); });
    $('#setTabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.addset != null) openAddSet(); else chooseSet(b.dataset.set); });
    $('#setQ').addEventListener('input', renderSetList); $('#setLang').addEventListener('change', renderSetList);
    $('#setList').addEventListener('click', (e) => { const b = e.target.closest('.setrow'); if (b && !b.disabled) requestSet(Number(b.dataset.g), Number(b.dataset.c)); });
    $('#addSetClose').addEventListener('click', () => $('#addSet').close());
    $('#who').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b) { e.preventDefault(); b.closest('details')?.removeAttribute('open'); whoAction(b.dataset.act); } });
    $('#authForm').addEventListener('submit', submitAuth);
    document.querySelectorAll('#auth .seg button').forEach((b) => b.addEventListener('click', () => setAuthMode(b.dataset.m)));
    $('#aGuest').addEventListener('click', () => { setSession({ guest: true }); col = loadCollection(); hideAuth(); renderWho(); renderGrid(); renderDashboard(); });
    addEventListener('online', () => { if (dirty) scheduleSync(); });
    // Pick up the morning update if the app was left open.
    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState !== 'visible') return;
      if (session?.token && serverLoaded && !dirty) pullFromServer();
      try { const p = await getJSON('data/prices.json'); if (p.lastSuccessfulUpdate !== PRICES.lastSuccessfulUpdate) { await load(); renderStatus(); renderGrid(); renderDashboard(); } } catch {}
    });
  }

  load().then(() => {
    bind(); applyLock(); renderStatus(); renderWho(); renderGrid(); renderDashboard(); requestPersistence();
    if (ACCOUNTS && session?.token) pullFromServer();
    else if (ACCOUNTS && !session) showAuth();
  })
    .catch((e) => { $('#banner').hidden = false; $('#banner').className = 'banner warn'; $('#banner').textContent = 'Could not load the card list: ' + e.message; });
})();
