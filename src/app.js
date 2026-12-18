// Foglietto sushi — frontend statico, nessun login.
// Stato locale per tavolo (localStorage): participantId, hostToken (solo chi apre), bozza personale.
const API = '/api';
const POLL_MS = 2500;
const CODE_RE = /^[0-9]{1,4}[A-Z]{0,2}$/;
const QTY_MAX = 50;

const app = document.getElementById('app');
const toastEl = document.getElementById('toast');

// ---------- utilità ----------
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

function patch(el, sig, build) {
  const key = typeof sig === 'string' ? sig : JSON.stringify(sig);
  if (el.dataset.sig === key) return;
  el.dataset.sig = key;
  el.replaceChildren(...[build()].flat(Infinity).filter(Boolean));
}

let toastTimer;
function toast(msg, kind = '') {
  toastEl.textContent = msg;
  toastEl.className = kind;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), 3200);
}

const storeKey = (id) => `sushi:${id}`;
const loadLocal = (id) => {
  try { return JSON.parse(localStorage.getItem(storeKey(id))) ?? {}; } catch { return {}; }
};
const saveLocal = (id, data) => localStorage.setItem(storeKey(id), JSON.stringify(data));
// password admin: solo in sessionStorage (scheda corrente), mai in localStorage
const adminKey = (id) => `sushi:admin:${id}`;
const loadAdmin = (id) => sessionStorage.getItem(adminKey(id)) || '';
const saveAdmin = (id, pwd) => (pwd ? sessionStorage.setItem(adminKey(id), pwd) : sessionStorage.removeItem(adminKey(id)));

async function api(method, path, { body, local } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (local?.participantId) headers['X-Participant'] = local.participantId;
  if (local?.hostToken) headers['X-Host-Token'] = local.hostToken;
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Errore di rete, riprova.'), { status: res.status });
  return data;
}

const tableLink = (id) => `${location.origin}${location.pathname}#/t/${id}`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const sortItems = (items) => items.sort((a, b) => parseInt(a.code, 10) - parseInt(b.code, 10) || a.code.localeCompare(b.code));
const timeOf = (ts) => new Date(ts).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });

function parseTableId(input) {
  const s = String(input ?? '').trim();
  const m = s.match(/#\/t\/([A-Za-z0-9_-]{16,64})/) || s.match(/^([A-Za-z0-9_-]{16,64})$/);
  return m ? m[1] : null;
}

async function shareLink(id) {
  const url = tableLink(id);
  if (navigator.share) {
    try { await navigator.share({ title: 'Foglietto sushi', text: 'Entra nel nostro tavolo e compila il tuo foglietto:', url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); toast('Link copiato: mandalo agli amici 🍣', 'ok'); }
  catch { prompt('Copia il link del tavolo:', url); }
}

// ---------- routing ----------
let stopCurrent = () => {};
function route() {
  stopCurrent();
  stopCurrent = () => {};
  const m = location.hash.match(/^#\/t\/([A-Za-z0-9_-]{16,64})$/);
  if (m) tableRoute(m[1]);
  else homeScreen();
}
window.addEventListener('hashchange', route);

// ---------- home ----------
function homeScreen() {
  const nameInput = h('input', { id: 'host-name', autocomplete: 'nickname', maxlength: 24, placeholder: 'Es. Alice', required: true, value: localStorage.getItem('sushi:lastName') ?? '' });
  const pwdInput = h('input', { id: 'admin-pwd', type: 'password', autocomplete: 'new-password', autocapitalize: 'off', minlength: 4, maxlength: 64, placeholder: 'Almeno 4 caratteri', required: true });
  const joinInput = h('input', { id: 'join-code', placeholder: 'Incolla il link del tavolo', autocomplete: 'off' });
  const createBtn = h('button', { class: 'btn primary block', type: 'submit' }, 'Apri un tavolo');

  const createForm = h('form', {
    class: 'card stack',
    onsubmit: async (e) => {
      e.preventDefault();
      createBtn.disabled = true;
      try {
        const name = nameInput.value.trim();
        const adminPassword = pwdInput.value.trim();
        const res = await api('POST', '/tables', { body: { name, adminPassword } });
        localStorage.setItem('sushi:lastName', name);
        saveLocal(res.tableId, { participantId: res.participantId, hostToken: res.hostToken, name, draft: { round: 1, items: [] } });
        saveAdmin(res.tableId, adminPassword);
        location.hash = `#/t/${res.tableId}`;
      } catch (err) { toast(err.message, 'err'); createBtn.disabled = false; }
    },
  },
    h('label', { for: 'host-name' }, 'Come ti chiami?'),
    nameInput,
    h('label', { for: 'admin-pwd' }, 'Password admin'),
    pwdInput,
    createBtn,
    h('p', { class: 'hint' }, 'Diventi tu il “capotavola”. La password admin serve per le azioni riservate: correggere o togliere piatti, togliere persone, avviare un nuovo ordine, chiudere il tavolo. Gli amici non ne hanno bisogno.'),
  );

  const joinForm = h('form', {
    class: 'card stack subtle',
    onsubmit: (e) => {
      e.preventDefault();
      const id = parseTableId(joinInput.value);
      if (!id) return toast('Link non valido.', 'err');
      location.hash = `#/t/${id}`;
    },
  },
    h('label', { for: 'join-code' }, 'Ti hanno mandato un link?'),
    h('div', { class: 'row' }, joinInput, h('button', { class: 'btn', type: 'submit' }, 'Entra')),
  );

  app.replaceChildren(
    h('header', { class: 'hero' },
      h('div', { class: 'logo', 'aria-hidden': 'true' }, '🍣'),
      h('h1', {}, 'Foglietto sushi'),
      h('p', {}, 'Ognuno compila il suo ordine dal telefono, tu vedi il foglietto del tavolo già sommato, pronto da ricopiare.'),
    ),
    createForm,
    joinForm,
    h('ol', { class: 'steps' },
      h('li', {}, h('b', {}, 'Apri il tavolo'), ' e condividi il link.'),
      h('li', {}, h('b', {}, 'Ognuno scrive'), ' codice piatto e quantità, poi invia.'),
      h('li', {}, h('b', {}, 'Il foglietto si completa'), ' e vedi chi ha finito: è l’Ordine 1.'),
      h('li', {}, h('b', {}, 'Nuovo ordine'), ' (Ordine 2, 3…) per aggiungere piatti: parte vuoto.'),
    ),
  );
  nameInput.focus();
}

// ---------- tavolo ----------
async function tableRoute(tableId) {
  app.replaceChildren(h('div', { class: 'loading' }, 'Apro il tavolo…'));
  const local = loadLocal(tableId);
  let state;
  try { state = await api('GET', `/tables/${tableId}`, { local }); }
  catch (err) { return notFoundScreen(err.message); }
  if (!state.me) return joinScreen(tableId, state, local);
  tableScreen(tableId, state);
}

function notFoundScreen(msg) {
  app.replaceChildren(h('section', { class: 'card stack center' },
    h('div', { class: 'logo' }, '🥢'),
    h('h2', {}, 'Tavolo non disponibile'),
    h('p', {}, msg || 'Il link potrebbe essere sbagliato o il tavolo è scaduto.'),
    h('a', { class: 'btn primary', href: '#/' }, 'Apri un nuovo tavolo'),
  ));
}

function joinScreen(tableId, state, local) {
  const nameInput = h('input', { id: 'join-name', autocomplete: 'nickname', maxlength: 24, placeholder: 'Il tuo nome', required: true, value: localStorage.getItem('sushi:lastName') ?? '' });
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Entra nel tavolo');
  app.replaceChildren(
    h('header', { class: 'hero small' },
      h('div', { class: 'logo' }, '🍣'),
      h('h1', {}, `Tavolo di ${state.hostName}`),
      h('p', {}, `${plural(state.counts.joined, 'persona', 'persone')} al tavolo · Ordine ${state.round.n}`),
    ),
    h('form', {
      class: 'card stack',
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        try {
          const name = nameInput.value.trim();
          const res = await api('POST', `/tables/${tableId}/participants`, { body: { name, participantId: local.participantId }, local });
          localStorage.setItem('sushi:lastName', name);
          saveLocal(tableId, { ...local, participantId: res.participantId, name, draft: { round: res.state.round.n, items: [] } });
          tableScreen(tableId, res.state);
        } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
      },
    },
      h('label', { for: 'join-name' }, 'Come ti chiami?'),
      nameInput,
      btn,
      h('p', { class: 'hint' }, 'Nessun account: il tuo nome serve solo agli altri per sapere chi ha già finito.'),
    ),
  );
  nameInput.focus();
}

function tableScreen(tableId, initial) {
  let state = initial;
  let local = loadLocal(tableId);
  let tab = 'mine';
  let busy = false;
  let adminPwd = loadAdmin(tableId);

  if (!local.draft || local.draft.round !== state.round.n) {
    local.draft = { round: state.round.n, items: [] };
    saveLocal(tableId, local);
  }
  const draft = () => local.draft.items;
  const persist = () => saveLocal(tableId, local);

  // --- header ---
  const roundPill = h('span', { class: 'pill' });
  const status = h('div', { class: 'status' });
  const header = h('header', { class: 'topbar' },
    h('div', { class: 'topbar-row' },
      h('a', { class: 'brand', href: '#/', title: 'Home' }, '🍣'),
      h('div', { class: 'title' }, h('h1', {}, `Tavolo di ${state.hostName}`), roundPill),
      h('button', { class: 'btn small', type: 'button', onclick: () => shareLink(tableId) }, 'Invita'),
    ),
    status,
  );

  // --- tabs ---
  const tabMine = h('button', { class: 'tab', role: 'tab', type: 'button', onclick: () => setTab('mine') }, 'Il mio ordine');
  const tabSheetCount = h('span', { class: 'count' });
  const tabSheet = h('button', { class: 'tab', role: 'tab', type: 'button', onclick: () => setTab('sheet') }, 'Foglietto tavolo ', tabSheetCount);
  const tabs = h('nav', { class: 'tabs', role: 'tablist' }, tabMine, tabSheet);

  // --- pannello "il mio ordine" ---
  const codeInput = h('input', { id: 'code', inputmode: 'numeric', autocomplete: 'off', autocapitalize: 'characters', enterkeyhint: 'next', maxlength: 6, placeholder: 'Es. 42', 'aria-label': 'Codice piatto' });
  let qty = 1;
  const qtyOut = h('output', { class: 'qty-val', 'aria-live': 'polite' }, '1');
  const setQty = (n) => { qty = Math.max(1, Math.min(QTY_MAX, n)); qtyOut.textContent = String(qty); };
  const entryForm = h('form', {
    class: 'card entry',
    onsubmit: (e) => {
      e.preventDefault();
      const code = codeInput.value.trim().toUpperCase();
      if (!CODE_RE.test(code)) { toast('Scrivi un codice valido (es. 42 o 105B).', 'err'); codeInput.focus(); return; }
      const line = draft().find((l) => l.code === code);
      if (line) line.qty = Math.min(QTY_MAX, line.qty + qty);
      else draft().push({ code, qty });
      sortItems(draft());
      persist();
      codeInput.value = '';
      setQty(1);
      codeInput.focus();
      refresh();
    },
  },
    h('div', { class: 'entry-grid' },
      h('div', { class: 'field' }, h('label', { for: 'code' }, 'Codice piatto'), codeInput),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Quantità'),
        h('div', { class: 'stepper' },
          h('button', { type: 'button', class: 'step', 'aria-label': 'Meno', onclick: () => setQty(qty - 1) }, '−'),
          qtyOut,
          h('button', { type: 'button', class: 'step', 'aria-label': 'Più', onclick: () => setQty(qty + 1) }, '+'),
        ),
      ),
    ),
    h('button', { class: 'btn primary block', type: 'submit' }, 'Aggiungi al foglietto'),
  );
  const draftList = h('section', { class: 'card lines' });
  const submittedCard = h('section', { class: 'card done' });
  const sendBtn = h('button', { class: 'btn primary block big', type: 'button', onclick: send });
  const sendBar = h('div', { class: 'sendbar' }, sendBtn);
  const closedCard = h('section', { class: 'card stack center' }, h('div', { class: 'logo' }, '🙏'), h('h2', {}, 'Tavolo chiuso'), h('p', { class: 'muted' }, 'Non si possono più inviare ordini. Il foglietto resta consultabile.'));
  const panelMine = h('section', { class: 'panel', role: 'tabpanel' }, closedCard, entryForm, draftList, submittedCard, sendBar);

  // --- pannello "foglietto tavolo" ---
  const sheet = h('section', { class: 'sheet' });
  const hostBox = h('section', { class: 'card stack admin' });
  const people = h('section', { class: 'card' });
  const history = h('section', { class: 'history' });
  const panelSheet = h('section', { class: 'panel', role: 'tabpanel' }, sheet, hostBox, people, history);

  app.replaceChildren(header, tabs, panelMine, panelSheet);

  function setTab(t) {
    tab = t;
    tabMine.setAttribute('aria-selected', String(t === 'mine'));
    tabSheet.setAttribute('aria-selected', String(t === 'sheet'));
    panelMine.hidden = t !== 'mine';
    panelSheet.hidden = t !== 'sheet';
    if (t === 'mine' && !state.me.submission) codeInput.focus({ preventScroll: true });
  }

  async function send() {
    if (busy || !draft().length) return;
    busy = true;
    sendBtn.disabled = true;
    try {
      state = await api('PUT', `/tables/${tableId}/submission`, { body: { round: local.draft.round, items: draft() }, local });
      toast('Ordine inviato! ✅', 'ok');
      refresh();
    } catch (err) {
      toast(err.message, 'err');
      if (err.status === 409) poll();
    } finally { busy = false; sendBtn.disabled = false; }
  }

  async function editSubmission() {
    if (busy) return;
    busy = true;
    try {
      const items = state.me.submission.items.map((i) => ({ ...i }));
      state = await api('DELETE', `/tables/${tableId}/submission`, { body: { round: state.round.n }, local });
      local.draft = { round: state.round.n, items };
      persist();
      refresh();
      codeInput.focus();
    } catch (err) { toast(err.message, 'err'); }
    finally { busy = false; }
  }

  // --- azioni admin: la password viaggia nel body e la verifica l'API ---
  async function adminCall(op, body = {}) {
    if (busy) return false;
    busy = true;
    try {
      state = await api('POST', `/tables/${tableId}/admin/${op}`, { body: { ...body, password: adminPwd }, local });
      refresh();
      return true;
    } catch (err) {
      if (err.status === 403 || err.status === 429) { adminPwd = ''; saveAdmin(tableId, ''); refresh(); }
      toast(err.message, 'err');
      return false;
    } finally { busy = false; }
  }

  async function unlock(pwd) {
    adminPwd = pwd.trim();
    if (!adminPwd) return;
    if (await adminCall('verify')) { saveAdmin(tableId, adminPwd); toast('Modalità admin attiva 🔓', 'ok'); }
  }

  function lock() {
    adminPwd = '';
    saveAdmin(tableId, '');
    refresh();
  }

  async function startRound() {
    const missing = state.counts.joined - state.counts.submitted;
    const next = state.round.n + 1;
    const msg = missing > 0
      ? `${plural(missing, 'persona non ha', 'persone non hanno')} ancora inviato. Chiudere comunque l’Ordine ${state.round.n} e iniziare l’Ordine ${next}?`
      : `Chiudere l’Ordine ${state.round.n} e iniziare l’Ordine ${next}? Si riparte da un foglietto vuoto.`;
    if (!confirm(msg)) return;
    if (await adminCall('rounds')) {
      toast(`Ordine ${state.round.n} iniziato 🍱`, 'ok');
      setTab('mine');
    }
  }

  async function closeTableAction() {
    if (!confirm('Chiudere il tavolo? Nessuno potrà più inviare o modificare ordini.')) return;
    if (await adminCall('close')) toast('Tavolo chiuso', 'ok');
  }

  async function adminSetLine(by, code, qty) {
    if (qty === 0 && !confirm(`Togliere il piatto ${code} di ${by.name}?`)) return;
    if (await adminCall('line', { round: state.round.n, participant: by.id, code, qty })) toast('Foglietto corretto', 'ok');
  }

  async function removePerson(p) {
    if (!confirm(`Togliere ${p.name} dal tavolo? Il suo ordine in corso viene cancellato.`)) return;
    if (await adminCall('remove-participant', { participant: p.id })) toast(`${p.name} è stato tolto dal tavolo`, 'ok');
  }

  async function copySheet() {
    const lines = state.round.items.map((i) => `${i.code} × ${i.qty}`);
    const text = `Tavolo di ${state.hostName} — Ordine ${state.round.n}\n${lines.join('\n')}\nTotale piatti: ${state.round.totalDishes}`;
    try { await navigator.clipboard.writeText(text); toast('Foglietto copiato', 'ok'); }
    catch { prompt('Copia il foglietto:', text); }
  }

  function changeLine(code, delta) {
    const line = draft().find((l) => l.code === code);
    if (!line) return;
    line.qty = Math.min(QTY_MAX, line.qty + delta);
    if (line.qty <= 0) local.draft.items = draft().filter((l) => l !== line);
    persist();
    refresh();
  }

  function itemsTable(items, { withNames = false, editable = false } = {}) {
    return h('ul', { class: 'items' }, items.map((i) => h('li', {},
      h('span', { class: 'code' }, i.code),
      editable && i.by
        ? h('div', { class: 'by admin-by' }, i.by.map((b) => h('div', { class: 'who' },
            h('span', {}, b.name),
            h('div', { class: 'stepper small' },
              h('button', { type: 'button', class: 'step', 'aria-label': `Togli un ${i.code} a ${b.name}`, onclick: () => adminSetLine(b, i.code, b.qty - 1) }, b.qty === 1 ? '🗑' : '−'),
              h('span', { class: 'qty-val' }, String(b.qty)),
              h('button', { type: 'button', class: 'step', 'aria-label': `Aggiungi un ${i.code} a ${b.name}`, onclick: () => adminSetLine(b, i.code, b.qty + 1) }, '+'),
            ),
          )))
        : withNames && i.by ? h('span', { class: 'by' }, i.by.map((b) => `${b.name}${b.qty > 1 ? ` ×${b.qty}` : ''}`).join(', ')) : h('span', { class: 'by' }),
      h('span', { class: 'qty' }, `× ${i.qty}`),
    )));
  }

  function refresh() {
    // nuovo giro: la bozza riparte vuota, niente trascinamento di piatti fra giri
    if (local.draft.round !== state.round.n) {
      const hadDraft = draft().length > 0;
      local.draft = { round: state.round.n, items: [] };
      persist();
      if (hadDraft || state.round.n > 1) toast(`È iniziato l’Ordine ${state.round.n}: foglietto nuovo e vuoto.`);
    }
    const me = state.me;
    const submitted = !!me.submission;
    const c = state.counts;
    const closed = state.closed;
    const admin = !!adminPwd;
    const complete = c.joined > 0 && c.submitted === c.joined;

    roundPill.textContent = closed ? `Ordine ${state.round.n} · chiuso` : `Ordine ${state.round.n}`;
    patch(status, c, () => [
      h('span', { class: 'chip' }, h('i', { class: 'dot live' }), `${c.present} ${c.present === 1 ? 'presente' : 'presenti'}`),
      h('span', { class: `chip ${c.submitted === c.joined ? 'all' : ''}` }, `✅ ${c.submitted}/${c.joined} ${c.submitted === 1 ? 'ha' : 'hanno'} inviato`),
    ]);
    tabSheetCount.textContent = state.round.totalDishes ? String(state.round.totalDishes) : '';

    // il mio ordine
    closedCard.hidden = !closed;
    entryForm.hidden = submitted || closed;
    draftList.hidden = submitted || closed;
    sendBar.hidden = submitted || closed;
    submittedCard.hidden = !submitted;
    const n = draft().reduce((s, l) => s + l.qty, 0);
    sendBtn.textContent = n ? `Invia ${plural(n, 'piatto', 'piatti')}` : 'Aggiungi almeno un piatto';
    sendBtn.disabled = !n;
    patch(draftList, ['d', draft()], () => draft().length
      ? [
          h('div', { class: 'card-head' }, h('h2', {}, 'La tua bozza'), h('span', { class: 'muted' }, 'visibile solo a te')),
          h('ul', { class: 'items editable' }, draft().map((l) => h('li', {},
            h('span', { class: 'code' }, l.code),
            h('span', { class: 'by' }),
            h('div', { class: 'stepper small' },
              h('button', { type: 'button', class: 'step', 'aria-label': `Togli un ${l.code}`, onclick: () => changeLine(l.code, -1) }, l.qty === 1 ? '🗑' : '−'),
              h('span', { class: 'qty-val' }, String(l.qty)),
              h('button', { type: 'button', class: 'step', 'aria-label': `Aggiungi un ${l.code}`, onclick: () => changeLine(l.code, 1) }, '+'),
            ),
          ))),
        ]
      : h('p', { class: 'empty' }, 'Il tuo foglietto è vuoto. Scrivi il codice del piatto e quanti ne vuoi.'));
    patch(submittedCard, ['s', me.submission, state.round.n, closed], () => submitted && [
      h('div', { class: 'done-head' }, h('div', { class: 'big-check' }, '✓'), h('div', {}, h('h2', {}, 'Ordine inviato'), h('p', { class: 'muted' }, `Ordine ${state.round.n} · alle ${timeOf(me.submission.submittedAt)}`))),
      itemsTable(me.submission.items),
      h('div', { class: 'row' },
        !closed && h('button', { class: 'btn', type: 'button', onclick: editSubmission }, 'Modifica'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => setTab('sheet') }, 'Vedi foglietto'),
      ),
    ]);

    // foglietto tavolo = ordine corrente, numerato
    patch(sheet, ['sh', state.round, admin, closed, complete], () => [
      h('div', { class: 'sheet-head' },
        h('div', {}, h('h2', {}, `Ordine ${state.round.n}`), h('p', { class: 'muted' }, admin && !closed ? 'Modalità admin: correggi le quantità con − / +' : 'Foglietto del tavolo · solo ordini inviati')),
        h('div', { class: 'total' }, h('b', {}, String(state.round.totalDishes)), h('span', {}, 'piatti')),
      ),
      complete && state.round.items.length ? h('p', { class: 'complete' }, `✅ Ordine ${state.round.n} completo: hanno inviato tutti`) : null,
      state.round.items.length
        ? h('div', { class: 'sheet-grid' },
            h('div', { class: 'sheet-cols' }, h('span', {}, 'Codice'), h('span', {}, 'Chi'), h('span', {}, 'Q.tà')),
            itemsTable(state.round.items, { withNames: true, editable: admin && !closed }),
            h('button', { class: 'btn block copy', type: 'button', onclick: copySheet }, `Copia Ordine ${state.round.n}`))
        : h('p', { class: 'empty' }, `Ancora nessun piatto inviato nell’Ordine ${state.round.n}.`),
    ]);
    patch(hostBox, admin ? ['a', true, closed, state.round.n, c] : ['a', false], () => admin
      ? [
          h('div', { class: 'card-head' }, h('h2', {}, 'Area admin'), h('span', { class: 'badge' }, '🔓')),
          closed
            ? h('p', { class: 'muted' }, 'Il tavolo è chiuso.')
            : h('p', { class: 'muted' }, complete ? `Hanno inviato tutti: l’Ordine ${state.round.n} è pronto da ricopiare.` : `Mancano ${c.joined - c.submitted} su ${c.joined}.`),
          !closed && h('button', { class: 'btn primary block', type: 'button', onclick: startRound }, `Nuovo ordine (Ordine ${state.round.n + 1})`),
          h('div', { class: 'row' },
            !closed && h('button', { class: 'btn', type: 'button', onclick: closeTableAction }, 'Chiudi tavolo'),
            h('button', { class: 'btn', type: 'button', onclick: lock }, 'Esci da admin'),
          ),
        ]
      : (() => {
          const pwd = h('input', { id: 'admin-unlock', type: 'password', autocomplete: 'current-password', autocapitalize: 'off', maxlength: 64, placeholder: 'Password admin', required: true });
          return [
            h('div', { class: 'card-head' }, h('h2', {}, 'Area admin'), h('span', { class: 'badge' }, '🔒')),
            h('p', { class: 'muted' }, 'Correggere o togliere piatti, togliere persone, iniziare un nuovo ordine o chiudere il tavolo richiede la password admin scelta da chi ha aperto il tavolo.'),
            h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); unlock(pwd.value); } },
              pwd, h('button', { class: 'btn', type: 'submit' }, 'Sblocca')),
          ];
        })());
    patch(people, ['p', state.participants, me.id, admin && !closed], () => [
      h('div', { class: 'card-head' }, h('h2', {}, 'Al tavolo'), h('span', { class: 'muted' }, plural(c.joined, 'persona', 'persone'))),
      h('ul', { class: 'people' }, state.participants.map((p) => h('li', {},
        h('i', { class: `dot ${p.present ? 'live' : ''}`, title: p.present ? 'Connesso' : 'Non connesso' }),
        h('span', { class: 'pname' }, p.name, p.isHost ? ' 👑' : '', p.id === me.id ? h('span', { class: 'muted' }, ' (tu)') : ''),
        admin && !closed && !p.isHost
          ? h('button', { class: 'btn small', type: 'button', 'aria-label': `Togli ${p.name}`, onclick: () => removePerson(p) }, 'Togli')
          : h('span', { class: `state ${p.submitted ? 'ok' : ''}` }, p.submitted ? 'Inviato' : p.present ? 'Sta scegliendo…' : 'Non connesso'),
      ))),
    ]);
    patch(history, ['hi', state.history.map((r) => r.n)], () => state.history.length && [
      h('h2', { class: 'section-title' }, 'Ordini precedenti'),
      state.history.map((r) => h('details', { class: 'card' },
        h('summary', {}, h('b', {}, `Ordine ${r.n}`), h('span', { class: 'muted' }, ` · ${plural(r.totalDishes, 'piatto', 'piatti')} · ${timeOf(r.openedAt)}–${timeOf(r.closedAt)}`)),
        r.items.length ? itemsTable(r.items, { withNames: true }) : h('p', { class: 'empty' }, 'Nessun ordine inviato.'),
      )),
    ]);
  }

  let timer;
  let stopped = false;
  async function poll() {
    clearTimeout(timer);
    if (stopped) return;
    if (!document.hidden && !busy) {
      try {
        const next = await api('GET', `/tables/${tableId}`, { local });
        if (stopped) return;
        if (!next.me) { stopCurrent(); return joinScreen(tableId, next, local); }
        state = next;
        refresh();
      } catch (err) {
        if (err.status === 404) { stopped = true; return notFoundScreen(err.message); }
      }
    }
    timer = setTimeout(poll, POLL_MS);
  }
  const onVisible = () => { if (!document.hidden) poll(); };
  document.addEventListener('visibilitychange', onVisible);
  stopCurrent = () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };

  refresh();
  setTab(state.me.submission ? 'sheet' : tab);
  timer = setTimeout(poll, POLL_MS);
}

route();
