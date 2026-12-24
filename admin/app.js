(() => {
  const TEAM_CLASS = { chaos: 'chaos', vanguard: 'vanguard', med: 'med' };
  const S = { db: null, teams: [], deleted: [], tournaments: [], payments: [], deductions: [], access: [],
              loaded: { teams: false, deleted: false, tournaments: false, payments: false, deductions: false, access: false },
              filter: 'all', canWrite: true, lastTeamForForm: null, isAdmin: false };
  const $ = (id) => document.getElementById(id);

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }

  // ---------- money ----------
  const toCents = (v) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };
  const CUR = 'د.ل';
  function numStr(c) {
    const neg = c < 0, a = Math.abs(c);
    return (neg ? '-' : '') + (a / 100).toLocaleString('en-US', { minimumFractionDigits: a % 100 ? 2 : 0, maximumFractionDigits: 2 });
  }
  const money = (c) => numStr(c) + ' ' + CUR;
  const moneyEl = (c, cls) => h('span', { class: 'money' + (cls ? ' ' + cls : '') }, h('span', { class: 'num' }, numStr(c)), h('span', { class: 'cur' }, CUR));
  const orgCut = (t) => Math.round((t.prize || 0) * (t.orgPct || 0) / 100);
  function shares(t) {
    const ids = Array.isArray(t.recipients) ? t.recipients : [];
    const net = (t.prize || 0) - orgCut(t), out = {};
    if (!ids.length) return { net, per: 0, map: out };
    const base = Math.floor(net / ids.length); let r = net - base * ids.length;
    ids.forEach((id, i) => { out[id] = base + (i < r ? 1 : 0); });
    return { net, per: base, map: out };
  }
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  // ---------- derived ----------
  function playerIndex() {
    const idx = {};
    for (const d of S.deleted) idx[d.id] = { id: d.id, name: d.name, active: false, teamId: d.teamId, deleted: true };
    for (const t of S.teams) for (const p of (t.players || [])) idx[p.id] = { ...p, teamId: t.id };
    return idx;
  }
  const teamById = (id) => S.teams.find((t) => t.id === id);
  const teamDot = (id) => h('span', { class: 'dot ' + (TEAM_CLASS[id] || ''), 'aria-hidden': 'true' });
  function balances() {
    const idx = playerIndex(), b = {};
    const get = (id, teamId) => (b[id] ||= { id, teamId: idx[id]?.teamId || teamId, owed: 0, ded: 0, paid: 0 });
    for (const t of S.tournaments) { const { map } = shares(t); for (const [id, c] of Object.entries(map)) get(id, t.teamId).owed += c; }
    for (const p of S.payments) get(p.playerId, p.teamId).paid += (p.amount || 0);
    for (const d of S.deductions) get(d.playerId, d.teamId).ded += (d.amount || 0);
    return b;
  }
  const remOf = (x) => x.owed - x.ded - x.paid;
  const hasHistory = (id) => S.tournaments.some((t) => (t.recipients || []).includes(id)) || S.payments.some((p) => p.playerId === id) || S.deductions.some((d) => d.playerId === id);
  async function deletePlayer(pid) {
    const p = playerIndex()[pid]; if (!p || p.deleted) return;
    if (hasHistory(pid)) await S.db.doc('deleted/' + pid).set({ name: p.name, teamId: p.teamId, deletedAt: Date.now() });
    const team = teamById(p.teamId);
    if (team) await S.db.doc('teams/' + team.id).update({ players: (team.players || []).filter((x) => x.id !== pid).map((x) => ({ ...x })) });
    setStatus('تحذف ' + p.name + '.');
  }
  const deleteBtn = (pid) => confirmButton('حذف', () => deletePlayer(pid),
    hasHistory(pid) ? 'حسابه القديم يبقى. متأكد؟' : 'متأكد؟ اضغط مرة ثانية');
  const allLoaded = () => Object.values(S.loaded).every(Boolean);
  const inFilter = (teamId) => S.filter === 'all' || S.filter === teamId;

  // ---------- render ----------
  function render() {
    if (!S.isAdmin) return;
    renderFilter(); renderSummary(); renderPlayers(); renderAccounts(); renderAddDest(); renderTournamentForm(); renderPlayerSelects(); renderTournaments(); renderPayments(); renderDeductions(); renderSettingsIfChanged();
    if (allLoaded()) setStatus(S.canWrite ? 'كل التغييرات تتحفظ تلقائياً' : 'عرض فقط: ما عندكش صلاحية تعديل');
    $('forms').hidden = !S.canWrite;
    if (allLoaded() && S.canWrite) scheduleSync();
  }

  // ---------- player accounts: each player's statement is encrypted with their code ----------
  const te = new TextEncoder(), td = new TextDecoder();
  const b64 = (buf) => { let s = ''; for (const x of new Uint8Array(buf)) s += String.fromCharCode(x); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const newCode = () => [...crypto.getRandomValues(new Uint32Array(8))].map((x) => ALPH[x % 32]).join('');
  const newDocId = () => [...crypto.getRandomValues(new Uint32Array(20))].map((x) => 'abcdefghijklmnopqrstuvwxyz0123456789'[x % 36]).join('');
  const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const showCode = (c) => c.slice(0, 4) + '-' + c.slice(4);
  async function deriveKey(code, salt) {
    const base = await crypto.subtle.importKey('raw', te.encode(code), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function encryptFor(code, obj) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(code, salt), te.encode(JSON.stringify(obj)));
    return { v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
  }
  async function decryptWith(code, d) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(d.iv) }, await deriveKey(code, unb64(d.salt)), unb64(d.ct));
    return JSON.parse(td.decode(pt));
  }
  const sha = async (s) => b64(await crypto.subtle.digest('SHA-256', te.encode(s)));

  function buildStatement(pid, idx) {
    const p = idx[pid], team = teamById(p.teamId);
    const tours = [];
    for (const t of S.tournaments) { const { map } = shares(t); if (map[pid] != null) tours.push({ name: t.name || 'بطولة', date: t.date || '', share: map[pid] }); }
    const deds = S.deductions.filter((d) => d.playerId === pid).map((d) => ({ date: d.date || '', amount: d.amount || 0, reason: d.reason || '' }));
    const pays = S.payments.filter((x) => x.playerId === pid).map((x) => ({ date: x.date || '', amount: x.amount || 0, note: x.note || '' }));
    const byDate = (a, b) => (b.date || '').localeCompare(a.date || '');
    tours.sort(byDate); deds.sort(byDate); pays.sort(byDate);
    const owed = tours.reduce((a, x) => a + x.share, 0), ded = deds.reduce((a, x) => a + x.amount, 0), paid = pays.reduce((a, x) => a + x.amount, 0);
    return { name: p.name, team: team ? team.name : '', teamId: p.teamId, owed, ded, paid, remaining: owed - ded - paid, deductions: deds, payments: pays };
  }
  let syncTimer = null, syncing = false, syncAgain = false;
  const sentHash = {};
  function scheduleSync() { clearTimeout(syncTimer); syncTimer = setTimeout(syncStatements, 1200); }
  async function syncStatements() {
    if (!S.db || !S.isAdmin || !S.canWrite || !allLoaded()) return;
    if (syncing) { syncAgain = true; return; }
    syncing = true;
    let changed = false;
    try {
      const idx = playerIndex();
      for (const a of S.access) {
        const p = idx[a.id];
        if (!p || p.deleted) {
          await S.db.doc('statements/' + a.statementId).delete(); await S.db.doc('access/' + a.id).delete(); changed = true; continue;
        }
        const st = buildStatement(a.id, idx);
        const hash = await sha(JSON.stringify(st) + '|' + a.code + '|' + a.statementId);
        if (hash === a.lastHash || hash === sentHash[a.id]) continue;
        await S.db.doc('statements/' + a.statementId).set(await encryptFor(a.code, { ...st, asOf: new Date().toISOString() }));
        sentHash[a.id] = hash; changed = true;
        await S.db.doc('access/' + a.id).update({ lastHash: hash });
      }
    } catch (e) { handleWriteError(e); }
    finally { syncing = false; if (changed) requestSitePush(); if (syncAgain) { syncAgain = false; scheduleSync(); } }
  }

  function requestSitePush() {}
  async function issueCode(pid, btn) {
    btn.disabled = true;
    try {
      const old = S.access.find((a) => a.id === pid);
      if (old) await S.db.doc('statements/' + old.statementId).delete();
      delete sentHash[pid];
      await S.db.doc('access/' + pid).set({ code: newCode(), statementId: newDocId(), lastHash: '', createdAt: Date.now() });
    } catch (e) { handleWriteError(e); btn.disabled = false; }
  }
  async function revokeCode(pid) {
    const a = S.access.find((x) => x.id === pid); if (!a) return;
    await S.db.doc('statements/' + a.statementId).delete(); await S.db.doc('access/' + pid).delete(); delete sentHash[pid];
    requestSitePush();
  }
  function copyText(text, btn) {
    const done = () => { const old = btn.textContent; btn.textContent = 'تنسخ ✓'; setTimeout(() => { btn.textContent = old; }, 1500); };
    try { navigator.clipboard.writeText(text).then(done, () => selectFallback()); } catch (_) { selectFallback(); }
    function selectFallback() { const el = btn.parentElement.parentElement.querySelector('.code'); if (el) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } }
  }
  function renderAccounts() {
    const body = $('acc-body'); body.replaceChildren();
    if (!S.loaded.teams || !S.loaded.access) { body.append(h('tr', null, h('td', { colspan: 4, class: 'empty' }, 'قاعد نحمّل الحسابات…'))); return; }
    const acc = Object.fromEntries(S.access.map((a) => [a.id, a]));
    let any = false;
    for (const t of S.teams) {
      if (!inFilter(t.id)) continue;
      for (const p of (t.players || [])) {
        if (p.active === false && !acc[p.id]) continue;
        any = true;
        const a = acc[p.id];
        const synced = a && (a.lastHash || sentHash[p.id]);
        const actions = !S.canWrite ? null : a
          ? h('div', { class: 'actions' },
              h('button', { class: 'btn ghost small', type: 'button', onclick: (ev) => copyText(showCode(a.code), ev.currentTarget) }, 'انسخ الكود'),
              h('button', { class: 'btn ghost small', type: 'button', onclick: (ev) => issueCode(p.id, ev.currentTarget) }, 'كود جديد'),
              confirmButton('وقّف الحساب', () => revokeCode(p.id), 'الكود يوقف. متأكد؟'))
          : h('div', { class: 'actions' }, h('button', { class: 'btn small', type: 'button', onclick: (ev) => issueCode(p.id, ev.currentTarget) }, 'أنشئ كود'));
        body.append(h('tr', null,
          h('td', null, h('span', { class: 'player' }, p.name)),
          h('td', null, h('span', { class: 'player team-name' }, teamDot(t.id), t.name)),
          h('td', null, a ? h('span', null, h('span', { class: 'code' }, showCode(a.code)), ' ', synced ? null : h('span', { class: 'hint' }, '(قاعد يتجهز…)')) : h('span', { class: 'hint' }, 'ما عندهش حساب')),
          h('td', { class: 'amt' }, actions)));
      }
    }
    if (!any) body.append(h('tr', null, h('td', { colspan: 4, class: 'empty' }, 'ما فيش لاعبين في هذا الفريق.')));
  }

  // ---------- player view ----------
  const REMEMBER = 'ledger-player-code';
  function showPlayerApp(fromAdmin) {
    $('admin-app').hidden = true; $('player-app').hidden = false; $('back-admin').hidden = !fromAdmin;
    $('subtitle').textContent = 'كشف حسابك من جوائز البطولات: مستحقاتك، وخصوماتك، وقداش استلمت، وقداش باقيلك. المبالغ بالدينار الليبي.';
    setStatus('');
  }
  async function playerLogin(code) {
    const snap = await S.db.collection('statements').get();
    for (const d of snap.docs) { try { return await decryptWith(code, d.data()); } catch (_) {} }
    return null;
  }
  function renderStatement(st, code) {
    const box = $('stmt');
    const rem = st.remaining;
    const stat = (label, el, cls) => h('div', { class: 'stat' + (cls ? ' ' + cls : '') }, h('span', { class: 'label' }, label), h('span', { class: 'value' }, el));
    const list = (title, items, row, empty) => h('section', null,
      h('div', { class: 'section-head' }, h('h2', null, title), h('span', { class: 'hint' }, items.length ? String(items.length) : '')),
      h('div', { class: 'panel list' }, items.length ? items.map(row) : h('div', { class: 'empty' }, empty)));
    box.replaceChildren(
      h('div', { class: 'stmt-head' },
        h('div', { class: 'stmt-name' }, teamDot(st.teamId), st.name, h('span', { class: 'team-name' }, st.team)),
        h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
          st.asOf ? h('span', { class: 'hint' }, 'آخر تحديث: ' + st.asOf.slice(0, 10)) : null,
          h('button', { class: 'btn ghost small', type: 'button', onclick: () => { try { localStorage.removeItem(REMEMBER); } catch (_) {} box.hidden = true; $('login-form').hidden = false; $('login-code').value = ''; } }, 'اطلع'))),
      h('div', { class: 'summary four' },
        stat('مستحقاتك من الجوائز', moneyEl(st.owed)),
        stat('الخصومات', st.ded ? moneyEl(-st.ded) : moneyEl(0), 'ded'),
        stat('اللي استلمته', moneyEl(st.paid)),
        stat('الباقي ليك', moneyEl(rem), 'key' + (rem <= 0 ? ' zero' : ''))),
      h('div', { class: 'history', style: 'grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))' },
        list('الدفعات اللي استلمتها', st.payments, (x) => h('div', { class: 'item' }, h('div', { class: 'item-top' }, h('div', { class: 'item-title' }, 'دفعة'), moneyEl(x.amount, 'remaining-zero')), h('div', { class: 'item-meta' }, h('span', { class: 'num' }, x.date), x.note ? h('span', null, x.note) : null)), 'ما استلمتش أي دفعة لحد توا.'),
        list('الخصومات', st.deductions, (x) => h('div', { class: 'item' }, h('div', { class: 'item-top' }, h('div', { class: 'item-title' }, 'خصم'), moneyEl(-x.amount, 'amount-ded')), h('div', { class: 'item-meta' }, h('span', { class: 'num' }, x.date), x.reason ? h('span', null, 'السبب: ' + x.reason) : null)), 'ما عليك حتى خصم.')));
    $('login-form').hidden = true; box.hidden = false; box.style.display = 'grid'; box.style.gap = '20px';
  }
  $('login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = $('login-msg'); msg.textContent = ''; delete msg.dataset.kind;
    const code = normCode($('login-code').value);
    if (code.length !== 8) { msg.dataset.kind = 'bad'; msg.textContent = 'الكود 8 حروف وأرقام، زي ABCD-2345.'; return; }
    if (!S.db) { msg.dataset.kind = 'bad'; msg.textContent = 'افتح الرابط من Claude وانت مسجل دخول.'; return; }
    const btn = $('login-submit'); btn.disabled = true; msg.textContent = 'قاعد نتحقق من الكود…';
    try {
      const st = await playerLogin(code);
      if (!st) { msg.dataset.kind = 'bad'; msg.textContent = 'الكود غلط أو موقوف. تأكد منه مع المدير.'; return; }
      msg.textContent = '';
      try { if ($('login-remember').checked) localStorage.setItem(REMEMBER, code); else localStorage.removeItem(REMEMBER); } catch (_) {}
      renderStatement(st, code);
    } catch (e) { msg.dataset.kind = 'bad'; msg.textContent = 'ما قدرناش نوصلوا للبيانات. جرب مرة ثانية بعد شوية.'; }
    finally { btn.disabled = false; }
  });
  $('preview-player').addEventListener('click', () => { showPlayerApp(true); $('stmt').hidden = true; $('login-form').hidden = false; $('login-code').focus(); });
  $('back-admin').addEventListener('click', () => {
    $('player-app').hidden = true; $('admin-app').hidden = false;
    $('subtitle').textContent = 'جوائز البطولات ونصيب كل لاعب، وشن استلم وشن باقيله. المبالغ بالدينار الليبي.'; render();
  });
  function setStatus(text, kind) { const el = $('status'); el.textContent = text; if (kind) el.dataset.kind = kind; else delete el.dataset.kind; }

  function renderFilter() {
    const nav = $('filter'); nav.replaceChildren();
    const mk = (id, label) => h('button', { type: 'button', 'aria-pressed': String(S.filter === id), onclick: () => { S.filter = id; render(); } },
      id !== 'all' ? teamDot(id) : null, label);
    nav.append(mk('all', 'كل الفرق'));
    for (const t of S.teams) nav.append(mk(t.id, t.name));
  }

  function renderSummary() {
    const b = Object.values(balances()).filter((x) => inFilter(x.teamId));
    const ts = S.tournaments.filter((t) => inFilter(t.teamId));
    const prizes = ts.reduce((a, t) => a + (t.prize || 0), 0);
    const org = ts.reduce((a, t) => a + orgCut(t), 0);
    const paid = b.reduce((a, x) => a + x.paid, 0);
    const ded = b.reduce((a, x) => a + x.ded, 0);
    const remaining = b.reduce((a, x) => a + Math.max(0, remOf(x)), 0);
    $('s-prizes').replaceChildren(moneyEl(prizes)); $('s-org').replaceChildren(moneyEl(org)); $('s-ded').replaceChildren(moneyEl(ded));
    $('s-paid').replaceChildren(moneyEl(paid)); $('s-remaining').replaceChildren(moneyEl(remaining));
    $('s-remaining-box').classList.toggle('zero', remaining === 0);
  }

  function statusPill(x) {
    const rem = remOf(x);
    if (x.owed === 0 && x.paid === 0 && x.ded === 0) return h('span', { class: 'pill none' }, 'ما عنده شي');
    if (rem < 0) return h('span', { class: 'pill warn' }, x.paid > 0 ? 'استلم زيادة' : 'عليه فلوس');
    if (rem === 0) return h('span', { class: 'pill good' }, 'خالص');
    if (x.paid > 0) return h('span', { class: 'pill warn' }, 'استلم جزء');
    return h('span', { class: 'pill bad' }, 'ما استلمش');
  }

  function renderPlayers() {
    const body = $('players-body'); body.replaceChildren();
    if (!S.loaded.teams) { body.append(h('tr', null, h('td', { colspan: 8, class: 'empty' }, 'قاعد نحمّل اللاعبين…'))); return; }
    const idx = playerIndex(), b = balances();
    const rows = [];
    for (const t of S.teams) {
      if (!inFilter(t.id)) continue;
      for (const p of (t.players || [])) {
        const x = b[p.id] || { id: p.id, teamId: t.id, owed: 0, ded: 0, paid: 0 };
        if (p.active === false && x.owed === 0 && x.paid === 0 && x.ded === 0) continue;
        rows.push({ p, t, x });
      }
    }
    for (const x of Object.values(b)) {
      const known = idx[x.id];
      if (known && !known.deleted) continue;
      if (!inFilter(x.teamId) || remOf(x) === 0) continue;
      rows.push({ p: { id: x.id, name: known ? known.name : 'لاعب محذوف', deleted: true }, t: teamById(x.teamId), x });
    }
    if (!rows.length) { body.append(h('tr', null, h('td', { colspan: 8, class: 'empty' }, 'ما فيش لاعبين في هذا الفريق. زيدهم من إعدادات الفرق تحت.'))); return; }
    for (const { p, t, x } of rows) {
      const rem = remOf(x);
      const remCls = rem > 0 ? 'remaining-pos' : rem < 0 ? 'remaining-neg' : 'remaining-zero';
      const active = p.active !== false && !p.deleted && idx[p.id];
      const actions = S.canWrite && !p.deleted ? h('div', { class: 'actions' },
        active && rem > 0 ? h('button', { class: 'btn ghost small', type: 'button', onclick: () => prepareForm('p', p.id, rem) }, 'دفعة') : null,
        active ? h('button', { class: 'btn ghost small ded-btn', type: 'button', onclick: () => prepareForm('d', p.id) }, 'خصم') : null,
        deleteBtn(p.id)) : null;
      body.append(h('tr', null,
        h('td', null, h('span', { class: 'player' }, p.name, p.deleted ? h('span', { class: 'hint' }, '(محذوف)') : p.active === false ? h('span', { class: 'hint' }, '(مؤرشف)') : null)),
        h('td', null, h('span', { class: 'player team-name' }, t ? teamDot(t.id) : null, t ? t.name : '—')),
        h('td', { class: 'amt' }, moneyEl(x.owed)),
        h('td', { class: 'amt' }, x.ded ? moneyEl(-x.ded, 'amount-ded') : moneyEl(0)),
        h('td', { class: 'amt' }, moneyEl(x.paid)),
        h('td', { class: 'amt' }, moneyEl(rem, remCls)),
        h('td', null, statusPill(x)),
        h('td', { class: 'amt' }, actions)));
    }
  }

  function renderAddDest() {
    if (!S.teams.length) return;
    setOptions($('a-dest'), S.teams.map((t) => [t.id, t.name]));
  }

  // ----- tournament form -----
  function setOptions(select, items, keep) {
    const prev = keep ?? select.value;
    select.replaceChildren(...items.map(([v, label]) => h('option', { value: v }, label)));
    if (items.some(([v]) => v === prev)) select.value = prev;
  }
  function renderTournamentForm() {
    const sel = $('t-team');
    const def = S.filter !== 'all' ? S.filter : undefined;
    setOptions(sel, S.teams.map((t) => [t.id, t.name]), sel.value || def);
    if (!sel.value && S.teams[0]) sel.value = S.teams[0].id;
    syncTeamInForm(false);
  }
  function syncTeamInForm(teamChanged) {
    const team = teamById($('t-team').value);
    const box = $('t-players');
    if (!team) { box.replaceChildren(); $('t-split-hint').textContent = ''; updatePreview(); return; }
    const prevChecked = new Set([...box.querySelectorAll('input:checked')].map((i) => i.value));
    const sameTeam = S.lastTeamForForm === team.id && !teamChanged;
    if (!sameTeam) $('t-org').value = String(team.orgPct || 0);
    S.lastTeamForForm = team.id;
    const all = false;
    $('t-split-hint').textContent = 'الجايزة تتقسم بالتساوي على اللاعبين اللي تعلّم عليهم بس. شيل العلامة على اللي ما لعبش.';
    const active = (team.players || []).filter((p) => p.active !== false);
    box.replaceChildren(...active.map((p) => {
      const checked = all || (sameTeam ? prevChecked.has(p.id) : true);
      return h('label', { class: 'check' }, h('input', { type: 'checkbox', value: p.id, checked, disabled: all, onchange: updatePreview }), p.name);
    }));
    updatePreview();
  }
  function selectedRecipients() {
    const team = teamById($('t-team').value); if (!team) return [];
    const active = (team.players || []).filter((p) => p.active !== false).map((p) => p.id);
    const checked = new Set([...$('t-players').querySelectorAll('input:checked')].map((i) => i.value));
    return active.filter((id) => checked.has(id));
  }
  function updatePreview() {
    const prize = toCents($('t-prize').value || 0), pct = parseFloat($('t-org').value || 0);
    const ids = selectedRecipients(), box = $('t-preview');
    if (!(prize > 0)) { box.replaceChildren(h('span', { class: 'muted' }, 'اكتب قيمة الجايزة باش تشوف نصيب كل لاعب.')); return; }
    const t = { prize, orgPct: Number.isFinite(pct) ? pct : 0, recipients: ids };
    const { net, per, map } = shares(t);
    const uneven = Object.values(map).some((c) => c !== per);
    box.replaceChildren(
      h('span', null, 'نصيب الإدارة: ', moneyEl(orgCut(t)), ' · الصافي للاعبين: ', moneyEl(net)),
      ids.length ? h('span', null, 'نصيب كل لاعب (', String(ids.length), ' لاعبين): ', h('strong', null, moneyEl(uneven ? per + 1 : per)), uneven ? h('span', { class: 'hint' }, ' (فرق سنت بين اللاعبين بسبب التقريب)') : null)
                 : h('span', { class: 'remaining-pos' }, 'علّم على لاعب واحد على الأقل.'));
  }

  // ----- payment + deduction forms ('p' and 'd' share the same player picker shape) -----
  function renderPlayerSelects() {
    const items = [];
    for (const t of S.teams) for (const p of (t.players || [])) if (p.active !== false) items.push([p.id, p.name + ' · ' + t.name]);
    for (const k of ['p', 'd']) { setOptions($(k + '-player'), items); updateBalanceHint(k); }
  }
  function updateBalanceHint(k) {
    const id = $(k + '-player').value, x = balances()[id] || { owed: 0, ded: 0, paid: 0 };
    const rem = remOf(x);
    $(k + '-balance').replaceChildren(h('span', null, 'المستحق ', moneyEl(x.owed),
      x.ded ? h('span', null, ' · خصومات ', moneyEl(-x.ded, 'amount-ded')) : null,
      ' · استلم ', moneyEl(x.paid), ' · الباقي ',
      moneyEl(rem, rem > 0 ? 'remaining-pos' : rem < 0 ? 'remaining-neg' : 'remaining-zero')));
  }
  function prepareForm(k, playerId, rem) {
    $(k + '-player').value = playerId; updateBalanceHint(k);
    if (k === 'p' && rem > 0) $('p-amount').value = (rem / 100).toFixed(rem % 100 ? 2 : 0);
    $(k + '-form').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    $(k + '-amount').focus({ preventScroll: true }); $(k + '-amount').select();
  }

  // ----- history -----
  function confirmButton(label, action, armedText) {
    let armed = false, timer;
    const btn = h('button', { class: 'btn danger', type: 'button' }, label);
    btn.addEventListener('click', async () => {
      if (!armed) { armed = true; btn.classList.add('armed'); btn.textContent = armedText || 'متأكد؟ اضغط مرة ثانية';
        timer = setTimeout(() => { armed = false; btn.classList.remove('armed'); btn.textContent = label; }, 4000); return; }
      clearTimeout(timer); btn.disabled = true; btn.textContent = 'قاعد نحذف…';
      try { await action(); } catch (e) { btn.disabled = false; btn.textContent = label; btn.classList.remove('armed'); armed = false; handleWriteError(e); }
    });
    return btn;
  }
  function renderTournaments() {
    const list = $('t-list');
    if (!S.loaded.tournaments) return;
    const idx = playerIndex();
    const ts = S.tournaments.filter((t) => inFilter(t.teamId)).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
    $('t-count').textContent = ts.length ? ts.length + ' بطولة' : '';
    if (!ts.length) { list.replaceChildren(h('div', { class: 'empty' }, 'ما فيش بطولات مسجلة. أضف أول جايزة من فورم "أضف جايزة بطولة".')); return; }
    list.replaceChildren(...ts.map((t) => {
      const team = teamById(t.teamId), { net, per, map } = shares(t);
      const names = (t.recipients || []).map((id) => idx[id]?.name || 'لاعب محذوف').join('، ');
      return h('div', { class: 'item' },
        h('div', { class: 'item-top' },
          h('div', { class: 'item-title' }, teamDot(t.teamId), t.name || 'بطولة'),
          moneyEl(t.prize || 0)),
        h('div', { class: 'item-meta' },
          h('span', null, team ? team.name : '—'), h('span', { class: 'num' }, t.date || ''),
          t.orgPct ? h('span', null, 'الإدارة ', String(t.orgPct), '% = ', moneyEl(orgCut(t))) : h('span', null, 'بدون نسبة إدارة'),
          h('span', null, 'لكل لاعب ', moneyEl(Object.values(map).some((c) => c !== per) ? per + 1 : per))),
        h('div', { class: 'item-meta' }, h('span', null, (t.split === 'all' ? 'على كل الفريق: ' : 'على اللي لعبوا: ') + names)),
        S.canWrite ? h('div', null, confirmButton('احذف البطولة', () => S.db.doc('tournaments/' + t.id).delete(), 'نصيب اللاعبين منها يتنحى. متأكد؟')) : null);
    }));
  }
  function renderPayments() {
    const list = $('p-list');
    if (!S.loaded.payments) return;
    const idx = playerIndex();
    const ps = S.payments.filter((p) => inFilter(idx[p.playerId]?.teamId || p.teamId)).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
    $('p-count').textContent = ps.length ? ps.length + ' دفعة' : '';
    if (!ps.length) { list.replaceChildren(h('div', { class: 'empty' }, 'ما فيش دفعات مسجلة. لما تعطي لاعب جزء من فلوسه، سجّلها من فورم "سجّل دفعة للاعب".')); return; }
    list.replaceChildren(...ps.map((p) => {
      const pl = idx[p.playerId], team = teamById(pl?.teamId || p.teamId);
      return h('div', { class: 'item' },
        h('div', { class: 'item-top' },
          h('div', { class: 'item-title' }, teamDot(team?.id), pl?.name || 'لاعب محذوف'),
          moneyEl(p.amount || 0, 'remaining-zero')),
        h('div', { class: 'item-meta' }, h('span', null, team ? team.name : '—'), h('span', { class: 'num' }, p.date || ''), p.note ? h('span', null, p.note) : null),
        S.canWrite ? h('div', null, confirmButton('احذف الدفعة', () => S.db.doc('payments/' + p.id).delete())) : null);
    }));
  }

  function renderDeductions() {
    const list = $('d-list');
    if (!S.loaded.deductions) return;
    const idx = playerIndex();
    const ds = S.deductions.filter((d) => inFilter(idx[d.playerId]?.teamId || d.teamId)).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
    $('d-count').textContent = ds.length ? ds.length + ' خصم' : '';
    if (!ds.length) { list.replaceChildren(h('div', { class: 'empty' }, 'ما فيش خصومات مسجلة. لما تعاقب لاعب، سجّل الخصم من فورم "سجّل خصم على لاعب".')); return; }
    list.replaceChildren(...ds.map((d) => {
      const pl = idx[d.playerId], team = teamById(pl?.teamId || d.teamId);
      return h('div', { class: 'item' },
        h('div', { class: 'item-top' },
          h('div', { class: 'item-title' }, teamDot(team?.id), pl?.name || 'لاعب محذوف'),
          moneyEl(-(d.amount || 0), 'amount-ded')),
        h('div', { class: 'item-meta' }, h('span', null, team ? team.name : '—'), h('span', { class: 'num' }, d.date || '')),
        d.reason ? h('div', { class: 'item-meta' }, h('span', null, 'السبب: ' + d.reason)) : null,
        S.canWrite ? h('div', null, confirmButton('احذف الخصم', () => S.db.doc('deductions/' + d.id).delete())) : null);
    }));
  }

  // ----- settings -----
  let lastTeamsJSON = '';
  function renderSettingsIfChanged() {
    const json = JSON.stringify(S.teams) + S.canWrite;
    if (json === lastTeamsJSON) return; lastTeamsJSON = json;
    const grid = $('teams-grid'); grid.replaceChildren();
    for (const t of S.teams) {
      const orgIn = h('input', { id: 'org-' + t.id, type: 'number', min: '0', max: '100', step: '0.5', value: String(t.orgPct || 0), disabled: !S.canWrite });
      const nameIn = h('input', { id: 'team-name-' + t.id, type: 'text', maxlength: '40', value: t.name || '', disabled: !S.canWrite });
      const msg = h('span', { id: 'team-msg-' + t.id, class: 'form-msg', role: 'status' });
      const save = h('button', { class: 'btn small', type: 'button', disabled: !S.canWrite, onclick: async () => {
        const pct = parseFloat(orgIn.value), name = nameIn.value.trim();
        if (!name) { msg.dataset.kind = 'bad'; msg.textContent = 'اكتب اسم الفريق.'; nameIn.focus(); return; }
        if (S.teams.some((x) => x.id !== t.id && (x.name || '').toLowerCase() === name.toLowerCase())) { msg.dataset.kind = 'bad'; msg.textContent = 'فيه فريق ثاني بنفس الاسم.'; return; }
        if (!(pct >= 0 && pct <= 100)) { msg.dataset.kind = 'bad'; msg.textContent = 'النسبة لازم تكون بين 0 و100.'; return; }
        save.disabled = true;
        try { await S.db.doc('teams/' + t.id).update({ name, split: 'played', orgPct: pct });
          // The live update redraws the cards, so write to the message element that is on the page now.
          const m = $('team-msg-' + t.id) || msg;
          m.dataset.kind = 'good'; m.textContent = 'تحفظت. النسبة تنطبق على البطولات الجاية بس.'; }
        catch (e) { handleWriteError(e, msg); } finally { save.disabled = false; }
      } }, 'احفظ');
      const roster = h('div', { class: 'roster' }, ...(t.players || []).map((p) => h('div', { class: 'roster-row' + (p.active === false ? ' archived' : '') },
        h('span', { class: 'rname' }, p.name),
        S.canWrite ? h('span', { class: 'actions' },
          h('button', { class: 'btn ghost small', type: 'button', onclick: () => setPlayerActive(t, p.id, p.active === false) }, p.active === false ? 'رجّعه' : 'أرشفه'),
          deleteBtn(p.id)) : null)));
      const newName = h('input', { id: 'new-' + t.id, type: 'text', maxlength: '40', placeholder: 'اسم لاعب جديد' });
      const add = h('div', { class: 'add-player' }, newName, h('button', { class: 'btn small', type: 'button', onclick: () => addPlayer(t, newName) }, 'زيد'));
      grid.append(h('div', { class: 'panel team-card' },
        h('h3', { class: 'player' }, teamDot(t.id), t.name),
        h('label', { class: 'field' }, 'اسم الفريق', nameIn),
        h('label', { class: 'field' }, 'نسبة الإدارة الافتراضية (%)', orgIn),
        h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, save, msg),
        h('div', { class: 'field' }, 'اللاعبين'), roster,
        S.canWrite ? add : null,
        h('span', { class: 'hint' }, 'اللاعب المؤرشف ما ياخذش نصيب من البطولات الجاية، لكن حسابه القديم يبقى.')));
    }
    if (!S.teams.length) grid.append(h('div', { class: 'panel empty' }, 'ما فيش فرق محفوظة بعد.'));
  }
  async function setPlayerActive(team, pid, active) {
    const players = (team.players || []).map((p) => p.id === pid ? { ...p, active } : { ...p });
    try { await S.db.doc('teams/' + team.id).update({ players }); } catch (e) { handleWriteError(e); }
  }
  async function addPlayer(team, input) {
    const name = input.value.trim(); if (!name) { input.focus(); return; }
    const id = team.id + '-' + Math.random().toString(36).slice(2, 8);
    const players = [...(team.players || []).map((p) => ({ ...p })), { id, name, active: true }];
    try { await S.db.doc('teams/' + team.id).update({ players }); input.value = ''; } catch (e) { handleWriteError(e); }
  }

  // ---------- writes ----------
  function handleWriteError(e, msgEl) {
    const code = e && e.code;
    let text = 'ما تحفظش. جرب مرة ثانية.';
    if (code === 'invalid_argument' || code === 'permission-denied') { text = 'ما عندكش صلاحية تعدل في هذي البيانات.'; S.canWrite = false; render(); }
    else if (code === 'quota_exceeded') text = 'المساحة امتلت. احذف بطولات أو دفعات قديمة.';
    else if (code === 'resource_exhausted') text = 'طلبات كثيرة بسرعة. استنى شوية وعاود.';
    if (msgEl) { msgEl.dataset.kind = 'bad'; msgEl.textContent = text; } else setStatus(text, 'bad');
  }
  $('t-team').addEventListener('change', () => syncTeamInForm(true));
  $('t-prize').addEventListener('input', updatePreview);
  $('t-org').addEventListener('input', updatePreview);
  $('p-player').addEventListener('change', () => updateBalanceHint('p'));
  $('d-player').addEventListener('change', () => updateBalanceHint('d'));
  $('t-date').value = today(); $('p-date').value = today(); $('d-date').value = today();

  document.querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', () => {
    const el = $(b.dataset.jump); if (!el) return;
    if (el.tagName === 'DETAILS') el.open = true;
    el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }));

  $('a-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = $('a-msg'); msg.textContent = ''; delete msg.dataset.kind;
    const fail = (t) => { msg.dataset.kind = 'bad'; msg.textContent = t; };
    const name = $('a-name').value.trim(), dest = $('a-dest').value;
    if (!S.db) return fail('الحفظ مش متاح هنا.');
    if (!name) { $('a-name').focus(); return fail('اكتب اسم اللاعب.'); }
    const taken = Object.values(playerIndex()).find((p) => p.active !== false && p.name.toLowerCase() === name.toLowerCase());
    if (taken) return fail('فيه لاعب بنفس الاسم في ' + (teamById(taken.teamId)?.name || 'القائمة') + '.');
    const btn = $('a-submit'); btn.disabled = true;
    try {
      const team = teamById(dest); if (!team) { btn.disabled = false; return fail('اختار الفريق.'); }
      const id = team.id + '-' + Math.random().toString(36).slice(2, 8);
      await S.db.doc('teams/' + team.id).update({ players: [...(team.players || []).map((p) => ({ ...p })), { id, name, active: true }] });
      msg.dataset.kind = 'good'; msg.textContent = 'تزاد ' + name + ' لفريق ' + team.name + '.';
      $('a-name').value = '';
    } catch (e) { handleWriteError(e, msg); } finally { btn.disabled = false; }
  });

  $('d-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = $('d-msg'); msg.textContent = ''; delete msg.dataset.kind;
    const fail = (t) => { msg.dataset.kind = 'bad'; msg.textContent = t; };
    const playerId = $('d-player').value, amount = toCents($('d-amount').value), date = $('d-date').value, reason = $('d-reason').value.trim();
    const pl = playerIndex()[playerId];
    if (!S.db) return fail('الحفظ مش متاح هنا.');
    if (!pl) return fail('اختار اللاعب.');
    if (!(amount > 0)) { $('d-amount').focus(); return fail('اكتب قيمة الخصم.'); }
    if (!date) return fail('اختار التاريخ.');
    if (!reason) { $('d-reason').focus(); return fail('اكتب سبب الخصم.'); }
    const btn = $('d-submit'); btn.disabled = true;
    try {
      await S.db.collection('deductions').add({ playerId, teamId: pl.teamId, amount, date, reason, createdAt: Date.now() });
      msg.dataset.kind = 'good'; msg.textContent = 'تسجل خصم ' + money(amount) + ' على ' + pl.name;
      $('d-amount').value = ''; $('d-reason').value = '';
    } catch (e) { handleWriteError(e, msg); } finally { btn.disabled = false; }
  });

  $('t-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = $('t-msg'); msg.textContent = ''; delete msg.dataset.kind;
    const team = teamById($('t-team').value), name = $('t-name').value.trim(), date = $('t-date').value;
    const prize = toCents($('t-prize').value), pct = parseFloat($('t-org').value || 0), recipients = selectedRecipients();
    const fail = (t) => { msg.dataset.kind = 'bad'; msg.textContent = t; };
    if (!S.db) return fail('الحفظ مش متاح هنا.');
    if (!team) return fail('اختار الفريق.');
    if (!name) { $('t-name').focus(); return fail('اكتب اسم البطولة.'); }
    if (!date) return fail('اختار التاريخ.');
    if (!(prize > 0)) { $('t-prize').focus(); return fail('اكتب قيمة الجايزة بالدولار.'); }
    if (!(pct >= 0 && pct <= 100)) return fail('نسبة الإدارة لازم تكون بين 0 و100.');
    if (!recipients.length) return fail('علّم على لاعب واحد على الأقل.');
    const btn = $('t-submit'); btn.disabled = true;
    try {
      await S.db.collection('tournaments').add({ teamId: team.id, name, date, prize, orgPct: pct, split: 'played', recipients, createdAt: Date.now() });
      msg.dataset.kind = 'good'; msg.textContent = 'تحفظت البطولة: ' + money(prize);
      $('t-name').value = ''; $('t-prize').value = ''; updatePreview();
    } catch (e) { handleWriteError(e, msg); } finally { btn.disabled = false; }
  });

  $('p-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = $('p-msg'); msg.textContent = ''; delete msg.dataset.kind;
    const fail = (t) => { msg.dataset.kind = 'bad'; msg.textContent = t; };
    const playerId = $('p-player').value, amount = toCents($('p-amount').value), date = $('p-date').value, note = $('p-note').value.trim();
    const pl = playerIndex()[playerId];
    if (!S.db) return fail('الحفظ مش متاح هنا.');
    if (!pl) return fail('اختار اللاعب.');
    if (!(amount > 0)) { $('p-amount').focus(); return fail('اكتب المبلغ اللي دفعته.'); }
    if (!date) return fail('اختار التاريخ.');
    const btn = $('p-submit'); btn.disabled = true;
    try {
      await S.db.collection('payments').add({ playerId, teamId: pl.teamId, amount, date, note, createdAt: Date.now() });
      msg.dataset.kind = 'good'; msg.textContent = 'تسجلت دفعة ' + money(amount) + ' لـ' + pl.name;
      $('p-amount').value = ''; $('p-note').value = '';
    } catch (e) { handleWriteError(e, msg); } finally { btn.disabled = false; }
  });

  // ---------- boot (Firebase) ----------
  const FB = window.__fb;
  const showSignin = (msg) => { $('admin-app').hidden = true; $('player-app').hidden = true; $('signin').hidden = false; setStatus(''); if (msg) { $('signin-msg').dataset.kind = 'bad'; $('signin-msg').textContent = msg; } };
  $('google-signin').addEventListener('click', async () => {
    $('signin-msg').textContent = ''; delete $('signin-msg').dataset.kind;
    try { await FB.signIn(); } catch (e) {
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) { try { await FB.signInRedirect(); return; } catch (_) {} }
      $('signin-msg').dataset.kind = 'bad'; $('signin-msg').textContent = 'ما قدرناش ندخلوا. جرب مرة ثانية. (' + ((e && e.code) || 'error') + ')';
    }
  });
  $('sign-out').addEventListener('click', () => FB.signOut().then(() => location.reload()));
  let started = false;
  FB.onUser((u) => {
    if (!u) { showSignin(); return; }
    if (started) return; started = true;
    $('signin').hidden = true;
    const db = FB.db; S.db = db; S.isAdmin = true; S.canWrite = true;
    $('admin-app').hidden = false;
    render();
    const timer = setTimeout(() => {
      if (!allLoaded()) setStatus('ما قدرناش نوصلوا للبيانات توا. تأكد من النت.', 'bad');
    }, 10000);
    let denied = false;
    const sub = (name, sortKey) => db.collection(name).onSnapshot((snap) => {
      S[name] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (sortKey) S[name].sort((a, b) => (a[sortKey] ?? 0) - (b[sortKey] ?? 0));
      S.loaded[name] = true;
      if (allLoaded()) clearTimeout(timer);
      render();
    }, (e) => {
      S.loaded[name] = true; clearTimeout(timer);
      if (e && e.code === 'permission-denied') {
        if (!denied) { denied = true; FB.signOut(); started = false; showSignin('الحساب ' + (u.email || '') + ' ما عندهش صلاحية على المنظومة. ادخل بحساب الإدارة.'); }
        return;
      }
      setStatus('انقطع الاتصال بالبيانات. حدّث الصفحة بعد شوية.', 'bad'); render();
    });
    sub('teams', 'order'); sub('deleted'); sub('tournaments'); sub('payments'); sub('deductions'); sub('access');
  });

  // ---------- one-time import of the Claude export ----------
  $('import-run').addEventListener('click', async () => {
    const msg = $('import-msg'); msg.textContent = ''; delete msg.dataset.kind;
    const f = $('import-file').files && $('import-file').files[0];
    if (!f) { msg.dataset.kind = 'bad'; msg.textContent = 'اختار الملف أول.'; return; }
    let data;
    try { data = JSON.parse(await f.text()); } catch (_) { msg.dataset.kind = 'bad'; msg.textContent = 'الملف مش JSON صحيح.'; return; }
    if (!data || data.format !== 'med-knights-ledger-export-v1' || !data.collections) { msg.dataset.kind = 'bad'; msg.textContent = 'هذا مش ملف بيانات المنظومة.'; return; }
    const allowed = ['teams', 'tournaments', 'payments', 'deductions', 'deleted', 'access', 'statements'];
    let n = 0;
    try {
      for (const coll of allowed) {
        for (const item of (data.collections[coll] || [])) {
          if (!item || typeof item.id !== 'string' || !/^[A-Za-z0-9_\-.~:@+]{1,200}$/.test(item.id) || typeof item.data !== 'object') continue;
          await S.db.doc(coll + '/' + item.id).set(item.data); n++;
          msg.textContent = 'قاعد نستورد… ' + n;
        }
      }
      msg.dataset.kind = 'good'; msg.textContent = 'تم استيراد ' + n + ' سجل.';
    } catch (e) { handleWriteError(e, msg); }
  });
})();
