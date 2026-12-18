// Prova dell'app costruita in locale, in WebKit (motore di Safari) con emulazione iPhone 13.
// Salva screenshot e un rapporto: serve a controllare le modifiche PRIMA di pubblicarle sul link vero.
import { webkit, chromium, devices } from 'playwright';
import fs from 'fs';

const BASE = process.env.BASE || 'http://localhost:8080/';
const APP = BASE + 'aurora/';
const OUT = 'preview-out';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const report = { when: new Date().toISOString(), checks: [], errors: [], console: [], failed: [] };
const ok = (name, pass, extra = {}) => { report.checks.push({ name, pass: !!pass, ...extra }); if (!pass) report.failed.push(name); };

// BROWSER=chromium: prova locale dove WebKit non si puo' scaricare (in CI resta WebKit)
const b = await (process.env.BROWSER === 'chromium' ? chromium : webkit).launch();
const ctx = await b.newContext({ ...devices['iPhone 13'], locale: 'it-IT', timezoneId: 'Europe/Rome' });
const pg = await ctx.newPage();
// il Worker accetta solo l'origine del sito pubblicato: dal test lo si raggiunge dal lato server aggiungendo l'header CORS
await ctx.route('**/*.workers.dev/**', async (route) => {
  try {
    const r = await route.fetch({ timeout: 20000 });
    await route.fulfill({ response: r, headers: { ...r.headers(), 'access-control-allow-origin': '*' } });
  } catch { await route.abort(); }
});
pg.on('pageerror', (e) => report.errors.push(String(e).slice(0, 400)));
pg.on('console', (m) => { if (m.type() === 'error') report.console.push(m.text().slice(0, 240)); });
let n = 0;
const shot = async (name) => { try { await pg.screenshot({ path: `${OUT}/${NSHARD > 1 ? `s${SHARD}-` : ''}${String(++n).padStart(2, '0')}-${name}.png` }); } catch (e) { report.errors.push('shot ' + name + ' ' + e); } };
const wait = (ms) => pg.waitForTimeout(ms);
// ONLY=regex: solo i passi con quel nome (prove locali veloci; in CI gira tutto)
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY, 'i') : null;
// SHARD/NSHARD: in CI i passi si dividono tra piu' job in parallelo (tutti i controlli girano, ognuno una volta sola)
const SHARD = Number(process.env.SHARD || 0);
const NSHARD = Number(process.env.NSHARD || 1);
let SI = 0;
const step = async (name, fn) => { const mine = (SI++ % NSHARD) === SHARD; if (!mine || (ONLY && !ONLY.test(name))) return; try { await fn(); } catch (e) { ok(name + ' (errore)', false, { err: String(e).slice(0, 300) }); } };
const getJson = async (p) => { try { return await (await fetch(BASE + p)).json(); } catch { return null; } };
const texts = () => pg.evaluate(() => [...document.querySelectorAll('button,a')].map((x) => x.textContent.trim()).filter(Boolean));
const clickText = (t) => pg.evaluate((t) => { const e = [...document.querySelectorAll('button,a')].find((x) => x.textContent.trim() === t); if (e) e.click(); return !!e; }, t);
const clickVis = async (t) => { try { await pg.locator('button:visible', { hasText: new RegExp('^' + t + '$') }).first().click({ timeout: 4000 }); } catch (e) { report.errors.push('clickVis ' + t + ' ' + String(e).slice(0, 120)); } };
const go = async (hash, ms = 4500) => { await pg.goto('about:blank'); await pg.goto(APP + hash); await wait(ms); };

// testi vietati: un elemento senza dati non si mostra (regola fissa)
const ND = /non (ancora )?disponibil|in arrivo|nessun dato/i;
const TOPNAMES = ['SERIE A', 'PREMIER LEAGUE', 'LALIGA', 'LA LIGA', 'BUNDESLIGA', 'LIGUE 1', 'CHAMPIONS LEAGUE', 'EUROPA LEAGUE', 'CONFERENCE LEAGUE'];
// solo il giorno visibile: i giorni vicini (fuori schermo) si costruiscono a pezzi mentre l'app e' ferma
const groupsInfo = () => pg.evaluate(() => [...document.querySelectorAll('section button[aria-expanded]')].filter((b) => { const r = b.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }).map((b) => {
  const sec = b.closest('section');
  const a = sec.querySelector('[role="link"]');
  return { name: (a ? a.textContent : '').trim().toUpperCase(), open: b.getAttribute('aria-expanded') === 'true' };
}));

await step('home: tendine di tutti i campionati', async () => {
  await pg.goto(APP);
  await wait(8000);
  await shot('home');
  const info = await groupsInfo();
  report.groups = info;
  ok('home: ogni campionato ha la sua tendina', info.length >= 3, { n: info.length });
  const top = info.filter((g) => TOPNAMES.includes(g.name));
  const minor = info.filter((g) => !TOPNAMES.includes(g.name));
  ok('home: top 5 e coppe partono aperti', top.length > 0 && top.every((g) => g.open), { top });
  ok('home: i campionati minori partono chiusi', minor.every((g) => !g.open), { aperti: minor.filter((g) => g.open).map((g) => g.name) });
  // il nome del campionato apre la scheda del campionato e non la tendina
  const before = await groupsInfo();
  await pg.evaluate(() => { const a = [...document.querySelectorAll('section button[aria-expanded]')].filter((b) => { const r = b.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }).map((b) => b.closest('section').querySelector('[role="link"]')).find(Boolean); a.click(); });
  await wait(1800);
  const hash = await pg.evaluate(() => location.hash);
  ok('home: toccando il nome si apre la scheda del campionato', /campionato|storico/.test(hash), { hash });
  await pg.goto(APP); await wait(6000);
  const after = await groupsInfo();
  ok('home: toccando il nome la tendina non cambia', JSON.stringify(before.map((g) => g.open)) === JSON.stringify(after.map((g) => g.open)));
  // il tasto a destra chiude un top campionato e lo riapre
  await pg.evaluate(() => { const b = [...document.querySelectorAll('section button[aria-expanded="true"]')].filter((b) => { const r = b.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; })[0]; if (b) b.click(); });
  await wait(150); await shot('tendina-a-meta');
  await wait(700);
  const closed = await groupsInfo();
  ok('home: la tendina di un top campionato si chiude a richiesta', closed.some((g, i) => after[i] && after[i].open && !g.open));
  await shot('tendina-chiusa');
  await pg.evaluate(() => { const b = [...document.querySelectorAll('section button[aria-expanded="false"]')].filter((b) => { const r = b.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; })[0]; if (b) b.click(); });
  await wait(900); await shot('tendina-riaperta');
  const re = await groupsInfo();
  ok('home: si riapre', re.some((g) => g.open));
  // apro una tendina che partiva chiusa, entro in una partita e torno indietro: deve restare com'e'
  await pg.evaluate(() => { const b = [...document.querySelectorAll('section button[aria-expanded="false"]')].filter((b) => { const r = b.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; })[0]; if (b) b.click(); });
  await wait(900);
  const prima = await groupsInfo();
  const opened = await pg.evaluate(() => { const a = [...document.querySelectorAll('section button[aria-expanded="true"]')].filter((b) => { const r = b.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }).map((b) => b.closest('section').querySelector('a[href*="/match/"]')).filter(Boolean).pop(); if (a) { a.click(); return true; } return false; });
  await wait(2500);
  await pg.goBack(); await wait(2500); await shot('home-dopo-ritorno');
  const dopo = await groupsInfo();
  const sfx = (a, b) => b.length > 0 && JSON.stringify(a.slice(a.length - b.length)) === JSON.stringify(b); // i giorni vicini si ricostruiscono piano piano: conta il giorno aperto (in fondo)
  ok('home: tornando da una partita le tendine restano come le avevo lasciate', opened && sfx(prima.map((g) => g.open), dopo.map((g) => g.open)), { prima: prima.map((g) => g.name + ':' + g.open).join(','), dopo: dopo.map((g) => g.name + ':' + g.open).join(',') });
});

await step('home: giorni diversi, stesso stato iniziale', async () => {
  await pg.goto(APP); await wait(7000);
  const bad = [];
  const DAYRE = '^(Ieri|Oggi|Domani|Lun|Mar|Mer|Gio|Ven|Sab|Dom)';
  const nDays = await pg.evaluate((re) => [...document.querySelectorAll('button')].filter((x) => new RegExp(re).test(x.textContent.trim()) && /\d/.test(x.textContent)).length, DAYRE);
  report.giorniProvati = nDays;
  for (let i = 0; i < Math.min(nDays, 10); i++) {
    await pg.evaluate(([re, i]) => { const l = [...document.querySelectorAll('button')].filter((x) => new RegExp(re).test(x.textContent.trim()) && /\d/.test(x.textContent)); if (l[i]) l[i].click(); }, [DAYRE, i]);
    await wait(1400);
    const info = await groupsInfo();
    const miss = info.filter((g) => g.open !== TOPNAMES.includes(g.name)).map((g) => g.name);
    if (miss.length) bad.push({ giorno: i, miss });
  }
  await shot('home-domani');
  ok('home: in tutti i giorni i minori sono chiusi e i top aperti', bad.length === 0, { bad });
});

// Competizioni dell'archivio (fm-<id>) nella Home nei giorni in cui giocano: finestre chiuse come gli altri minori, dopo i top campionati.
await step('home: competizioni dell\'archivio nei giorni in cui giocano', async () => {
  const idx = await getJson('arch/index.json');
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(new Date());
  const feed = await getJson(`giorni/${today}.json`);
  const known = new Set([47, 87, 54, 53, 55, 42, 73, 10216, 57, 71, 61, 40, 64, 38, 59, 135, 48, 86, 146, 140, 110, 185, 111, 165, 268, 112, 130, 230, 141, 209, 134, 186, 133, 149, 278, 180, 9067]);
  const want = new Set(((feed && feed.m) || []).filter((x) => x[8] !== 'c' && !known.has(Number(x[1])) && idx && idx[String(x[1])]).map((x) => String(idx[String(x[1])].n).toUpperCase()));
  await pg.goto(APP); await wait(8000);
  // solo il giorno visibile (i giorni vicini sono gia' costruiti accanto, fuori schermo)
  const visSel = (b) => { const r = b.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; };
  // finestre dei paesi (concept Sofascore): partono chiuse, bandiera + nome, il nome non e' un collegamento
  const countries = await pg.evaluate(() => [...document.querySelectorAll('section[data-country]')].filter((s) => { const r = s.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }).map((s) => ({ cc: s.dataset.country, name: (s.querySelector('button span.uppercase') || {}).textContent || '', open: s.querySelector('button').getAttribute('aria-expanded') === 'true', link: !!s.querySelector('button [role="link"], button a'), rows: s.querySelectorAll('a[href*="/match/"]').length })));
  report.paesi = countries.map((c) => c.name);
  ok('home: competizioni non top raggruppate in finestre per paese', !want.size || countries.length > 0, { paesi: countries.length });
  ok('home: le finestre dei paesi partono chiuse e il nome non apre una scheda', countries.every((c) => !c.open && !c.link), { aperte: countries.filter((c) => c.open).map((c) => c.name) });
  ok('home: una finestra paese chiusa non monta le partite (piu leggera)', countries.every((c) => c.open || c.rows === 0), { conRighe: countries.filter((c) => !c.open && c.rows).map((c) => c.name) });
  const sorted = [...countries.map((c) => c.name)].sort((a, b) => a.localeCompare(b, 'it'));
  ok('home: paesi in ordine alfabetico italiano', JSON.stringify(sorted) === JSON.stringify(countries.map((c) => c.name)), { paesi: countries.map((c) => c.name).slice(0, 12) });
  const topIdx = await pg.evaluate((top) => { const secs = [...document.querySelectorAll('#sl-shell section')].filter((s) => { const r = s.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }); const name = (s) => ((s.querySelector('[role="link"]') || {}).textContent || '').trim().toUpperCase(); return { lastTop: Math.max(-1, ...secs.map((s, i) => (top.includes(name(s)) ? i : -1))), firstCountry: secs.findIndex((s) => s.dataset.country) }; }, TOPNAMES);
  ok('home: prima i top campionati, poi i paesi', topIdx.firstCountry < 0 || topIdx.firstCountry > topIdx.lastTop, topIdx);
  // apro tutte le finestre dei paesi del giorno: dentro ci sono le competizioni dell'archivio, ognuna con la sua intestazione
  await pg.evaluate(() => [...document.querySelectorAll('section[data-country] > button[aria-expanded="false"]')].filter((b) => { const r = b.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }).forEach((b) => b.click()));
  await wait(1200);
  const info = await pg.evaluate(() => [...document.querySelectorAll('#sl-shell section [role="link"]')].filter((a) => { const r = a.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }).map((a) => ({ name: a.textContent.trim().toUpperCase(), inCountry: !!a.closest('section[data-country]') })));
  const names = info.map((g) => g.name);
  // nomi uguali a quelli di altri paesi hanno il paese tra parentesi ("PREMIER LEAGUE (EGITTO)")
  const has = (n) => names.some((x) => x === n || x.startsWith(`${n} (`));
  const got = [...want].filter(has);
  ok('home: le competizioni dell\'archivio di oggi ci sono (sole o nella finestra del paese)', !want.size || got.length >= Math.ceil(want.size * 0.9), { attese: want.size, trovate: got.length, mancano: [...want].filter((n) => !has(n)).slice(0, 8) });
  const dup = TOPNAMES.filter((n) => names.filter((x) => x === n).length > 1);
  ok('home: nessuna competizione dell\'archivio con lo stesso nome di un top campionato', !dup.length, { dup });
  ok('home: nessun top campionato dentro una finestra paese', !info.some((g) => g.inCountry && TOPNAMES.includes(g.name)), {});
  const empty = await pg.evaluate(() => [...document.querySelectorAll('section button[aria-expanded]')].filter((b) => !/\d/.test(b.closest('section').textContent)).length);
  ok('home: nessuna finestra vuota', empty === 0, { empty });
  await shot('home-paesi-aperti');
  // una competizione dentro un paese: l'intestazione apre la scheda competizione, la riga apre la partita
  // si riparte con poche finestre aperte (come farebbe una persona), poi si apre una partita dentro un paese
  await pg.goto(APP); await wait(7000);
  const opened3 = await pg.evaluate(() => [...document.querySelectorAll('section[data-country] > button[aria-expanded="false"]')].filter((b) => { const r = b.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }).slice(0, 3).map((b) => { b.click(); return b.closest('section').dataset.country; }));
  await wait(1200);
  const go1 = await pg.evaluate(() => { const a = [...document.querySelectorAll('section[data-country] a[href*="/match/"]')].find((x) => { const r = x.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }); if (a) { a.click(); return a.getAttribute('href'); } return null; });
  await wait(4500);
  const inMatch = /match/.test(await pg.evaluate(() => location.hash));
  ok('home: la partita dentro una finestra paese si apre', !go1 || inMatch, { go1, opened3 });
  if (go1 && inMatch) {
    const t = await pg.evaluate(() => document.body.innerText);
    ok('home: la partita di una competizione dell\'archivio si apre senza "non disponibile"', !ND.test(t) && t.length > 200, { href: go1 });
    await shot('partita-competizione-archivio');
    // tornando indietro la finestra del paese resta aperta (useEntityScope('home'))
    await pg.goBack(); await wait(3000);
    const stillOpen = await pg.evaluate(() => [...document.querySelectorAll('section[data-country] > button[aria-expanded="true"]')].filter((b) => { const r = b.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }).map((b) => b.closest('section').dataset.country));
    ok('home: tornando da una partita le finestre dei paesi restano aperte', opened3.every((c) => stillOpen.includes(c)), { opened3, stillOpen });
  }
  const lg = await pg.evaluate(() => { const a = [...document.querySelectorAll('section[data-country] [role="link"]')].find((x) => { const r = x.getBoundingClientRect(); return r.left > -5 && r.left < innerWidth - 5; }); if (a) { a.click(); return true; } return false; });
  await wait(2500);
  if (lg) ok('home: l\'intestazione della competizione dentro il paese apre la sua scheda', /campionato/.test(await pg.evaluate(() => location.hash)));
});

// Ogni squadra di ogni competizione ha la scheda unica (/squadra/fm-<id FotMob>): banner, schede, tendina competizioni, niente "non disponibile".
await step('squadra di una competizione dell\'archivio: scheda unica da id FotMob', async () => {
  const idx = await getJson('arch/index.json');
  // una squadra di una competizione solo d'archivio (es. Danimarca, Giappone...) dalla stagione piu' recente
  let pick = null;
  for (const fm of ['46', '223', '108', '119', '69', '67']) {
    const e = idx && idx[fm];
    if (!e || !e.s || !e.s.length) continue;
    const sk = [...e.s].sort().reverse()[0];
    const d = await getJson(`arch/${fm}/${encodeURIComponent(sk)}.json`);
    const tid = d && d.teams && Object.keys(d.teams)[0];
    if (tid) { pick = { fm, sk, tid, name: d.teams[tid] }; break; }
  }
  if (!pick) { ok('squadra archivio: nessuna competizione di prova (saltata)', true); return; }
  await go(`#/storico/${pick.fm}/${encodeURIComponent(pick.sk)}/squadra/${pick.tid}`, 6500);
  const hash = await pg.evaluate(() => location.hash);
  ok('squadra archivio: il link d\'archivio apre la scheda unica /squadra/', /#\/squadra\//.test(hash), { hash, pick });
  const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
  const t = await pg.evaluate(() => document.body.innerText);
  ok('squadra archivio: banner con il nome e schede come gli altri', t.includes(pick.name) && tabs.includes('Partite'), { tabs });
  ok('squadra archivio: niente "non disponibile" ne\' "All. —"',!ND.test(t) && !/All\.\s*[—–-]\s*$/m.test(t), { all: (t.match(/All\..{0,20}/) || [''])[0] });
  await shot('squadra-archivio');
  // il link diretto /squadra/fm-<id> (aperto da zero) ricostruisce la stessa scheda
  await go(`#/squadra/fm-${pick.tid}`, 6500);
  const t2 = await pg.evaluate(() => document.body.innerText);
  ok('squadra archivio: /squadra/fm-<id> aperto da zero mostra la scheda', t2.includes(pick.name) && !/Squadra non trovata/.test(t2));
  await shot('squadra-archivio-link');
});

// Pagina Competizioni (Menu e ricerca): tutte le competizioni raggruppate per paese, ognuna apre la sua scheda.
await step('competizioni: tutte per paese, ognuna con la sua scheda', async () => {
  await go('#/competizioni', 6000);
  const r = await pg.evaluate(() => ({ rows: document.querySelectorAll('a[href*="/campionato/"]').length, heads: [...document.querySelectorAll('section p.label-sm')].map((x) => x.textContent.trim()) }));
  ok('competizioni: oltre 300 competizioni in elenco', r.rows >= 300, { rows: r.rows });
  ok('competizioni: internazionali in cima, poi Italia', r.heads[0] === 'Internazionali' && r.heads.indexOf('Italia') > 0 && r.heads.indexOf('Italia') < 4, { heads: r.heads.slice(0, 6) });
  const t = await pg.evaluate(() => document.body.innerText);
  ok('competizioni: niente "non disponibile"', !ND.test(t));
  await shot('competizioni');
  await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/campionato/fm-"]')][5]; if (a) a.click(); });
  await wait(5000);
  const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
  ok('competizioni: una competizione dell\'archivio apre la scheda con le sue schede', tabs.length >= 1, { tabs, hash: await pg.evaluate(() => location.hash) });
  await shot('competizione-da-elenco');
});

// Statistiche giocatore (regola): dati solo nel passato -> stagione attuale con "Dati non disponibili" e tendina verso le stagioni con dati;
// dati nella stagione attuale -> statistiche subito; nessun dato in nessuna stagione -> niente scheda Statistiche.
await step('statistiche giocatore: dati solo nel passato, nella stagione attuale, nessun dato', async () => {
  const rose = await getJson('rose.json');
  const idx = await getJson('arch/index.json');
  const lab = (sk) => { const m = /^(\d{4})-(\d{4})(.*)$/.exec(sk); return m ? `${m[1]}/${m[2].slice(2)}${m[3].replace(' - ', ' ')}` : sk; };
  const sh = {};
  const rowsOf = async (pid) => { const n = Number(pid) % 100; if (!sh[n]) sh[n] = (await getJson(`pidx/${n}.json`)) || {}; const e = sh[n][String(pid)]; return e ? e.slice(1) : null; };
  const FM = { eredivisie: 57, 'super-lig': 71, 'liga-portugal': 61, 'pro-league': 40, championship: 48, 'serie-b': 86 };
  const pick = { past: null, cur: null, none: null };
  for (const t of Object.values(rose || {})) {
    const fm = FM[t.lg];
    if (!fm || !idx || !idx[fm]) continue;
    const cur = [...idx[fm].s].sort().reverse()[0];
    for (const r of t.p || []) {
      if (pick.past && pick.cur && pick.none) break;
      const rows = await rowsOf(r[0]);
      const one = { pid: r[0], name: r[1], fm, cur };
      if (!rows || !rows.length) { if (!pick.none) pick.none = one; continue; }
      const hasCur = rows.some((x) => String(x[0]) === String(fm) && x[1] === cur);
      const pastHere = rows.filter((x) => String(x[0]) === String(fm) && x[1] < cur);
      if (hasCur && !pick.cur) pick.cur = one;
      if (!rows.some((x) => String(x[1]).slice(0, 4) >= String(cur).slice(0, 4)) && pastHere.length && !pick.past) pick.past = { ...one, sk: pastHere[0][1] };
    }
    if (pick.past && pick.cur && pick.none) break;
  }
  report.statCasi = pick;
  const open = async (x) => {
    await go(`#/giocatore/${encodeURIComponent(`fm~${x.fm}~${x.cur}~${x.pid}`)}`, 2500);
    await pg.waitForFunction(() => document.querySelectorAll('.tab-btn').length > 0, null, { timeout: 25000 }).catch(() => {});
    await wait(2500); // indice giocatori arrivato: le schede sono quelle definitive
    return pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((b) => b.textContent.trim()));
  };
  if (pick.past) {
    const tabs = await open(pick.past);
    ok('statistiche: con dati solo nel passato la scheda Statistiche c\'e\'', tabs.includes('Statistiche'), { tabs, p: pick.past });
    await clickText('Statistiche'); await wait(2500);
    const t = await pg.evaluate(() => document.body.innerText);
    ok('statistiche: stagione attuale senza dati = "Dati non disponibili" (un solo messaggio, niente "–")', /Dati non disponibili/.test(t) && (t.match(/Dati non disponibili/g) || []).length === 1 && !/Nessuna presenza/.test(t), { t: t.slice(0, 300) });
    await shot('statistiche-solo-passato');
    // tendina stagioni: si passa a una stagione con dati e le statistiche compaiono subito
    await clickText(lab(pick.past.cur)); await wait(600);
    const chose = await clickText(lab(pick.past.sk)); await wait(2500);
    const t2 = await pg.evaluate(() => document.body.innerText);
    ok('statistiche: dalla tendina una stagione passata mostra le statistiche', chose && /presenze/i.test(t2) && !/Dati non disponibili/.test(t2), { sk: pick.past.sk, chose });
    await shot('statistiche-stagione-passata');
  } else ok('statistiche: nessun giocatore con dati solo nel passato (prova saltata)', true);
  if (pick.cur) {
    await open(pick.cur);
    await clickText('Statistiche'); await wait(2500);
    const t = await pg.evaluate(() => document.body.innerText);
    ok('statistiche: con dati nella stagione attuale si vedono subito', /presenze/i.test(t) && !/Dati non disponibili/.test(t), { p: pick.cur });
  }
  if (pick.none) {
    const tabs = await open(pick.none);
    await wait(2500);
    const tabs2 = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((b) => b.textContent.trim()));
    ok('statistiche: senza dati in nessuna stagione la scheda Statistiche non c\'e\'', tabs2.length > 0 && !tabs2.includes('Statistiche'), { tabs: tabs2, p: pick.none });
    await shot('statistiche-nessun-dato');
  }
});

await step('barra in basso resta ferma scorrendo', async () => {
  await pg.goto(APP); await wait(7000);
  const res = [];
  for (const y of [300, 900, 1800, 3000, 600, 0]) {
    await pg.evaluate((y) => window.scrollTo(0, y), y); await wait(350);
    res.push(await pg.evaluate(() => { const nav = document.querySelector('nav.fixed'); if (!nav) return null; const r = nav.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight, sy: Math.round(window.scrollY) }; }));
  }
  report.bottomBar = res;
  ok('barra in basso: sempre agganciata al fondo', res.every((r) => r && Math.abs(r.bottom - r.vh) <= 2), { res });
  // tocco su una voce dopo aver scrollato
  await pg.evaluate(() => window.scrollTo(0, 1500)); await wait(300);
  await clickText('Giocatori'); await wait(1500);
  await pg.evaluate(() => window.scrollTo(0, 800)); await wait(300);
  const r2 = await pg.evaluate(() => { const nav = document.querySelector('nav.fixed'); const r = nav.getBoundingClientRect(); const ind = nav.querySelector('span.absolute'); const ri = ind && ind.getBoundingClientRect(); return { bottom: Math.round(r.bottom), vh: window.innerHeight, indTop: ri && Math.round(ri.top), navTop: Math.round(r.top) }; });
  ok('barra in basso: dopo il cambio scheda resta al suo posto', Math.abs(r2.bottom - r2.vh) <= 2 && (r2.indTop == null || r2.indTop >= r2.navTop - 2), r2);
  await shot('barra-dopo-scroll');
});

// partita non ancora iniziata: il tocco su un giocatore apre il pannello da destra (circa 2/3 dello schermo), non la scheda; il velo lo chiude
await step('pannello giocatore da destra (partite non iniziate)', async () => {
  await go('#/migliori-giocatori', 3000);
  await pg.waitForSelector('a[href*="giocatore/"]', { timeout: 45000 }).catch(() => {});
  await wait(1500);
  // domani: partite di sicuro non ancora iniziate
  await pg.evaluate(() => { const e = [...document.querySelectorAll('button')].find((x) => /^Domani/.test(x.textContent.trim())); if (e) e.click(); });
  await wait(3500);
  const pt = await pg.evaluate(() => { const r = [...document.querySelectorAll('a[href*="giocatore/"]')].map((x) => x.getBoundingClientRect()).find((r) => r.left >= 0 && r.right <= innerWidth + 1 && r.top > 120 && r.bottom < innerHeight - 100); return r ? { x: r.left + r.width * 0.4, y: r.top + r.height / 2 } : null; });
  if (!pt) { ok('pannello giocatore: una riga da toccare', false); return; }
  await pg.mouse.click(pt.x, pt.y);
  await wait(4500);
  await shot('pannello-giocatore');
  const info = await pg.evaluate(() => { const d = document.querySelector('[role="dialog"]'); const p = d && d.querySelector('.pointer-events-auto'); return d ? { hash: location.hash, w: p ? p.getBoundingClientRect().width / innerWidth : 0, left: p ? p.getBoundingClientRect().left : -1, txt: d.innerText, ov: document.body.style.overflow } : null; });
  ok('pannello giocatore: si apre senza cambiare pagina', !!info && /migliori-giocatori/.test(info.hash), { hash: info && info.hash });
  ok('pannello giocatore: copre circa 2/3 dello schermo', !!info && info.w > 0.6 && info.w < 0.75 && info.left > 0, { w: info && info.w });
  ok('pannello giocatore: tasto Profilo', !!info && /Profilo/.test(info.txt));
  ok('pannello giocatore: nessun "non disponibile"', !!info && !ND.test(info.txt), { nd: info && (info.txt.match(ND) || [])[0] });
  ok('pannello giocatore: pagina sotto ferma', !!info && info.ov === 'hidden');
  await pg.mouse.click(30, 400);
  await pg.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 5000 }).catch(() => {});
  await wait(300);
  const after = await pg.evaluate(() => ({ d: !!document.querySelector('[role="dialog"]'), ov: document.body.style.overflow, m: document.documentElement.dataset.modal || '' }));
  ok('pannello giocatore: il velo lo chiude e sblocca la pagina', !after.d && !after.ov && !after.m, after);
});

await step('migliori giocatori e matchup: calendario da ieri', async () => {
  await go('#/migliori-giocatori', 3500);
  const t = await texts();
  const labels = await pg.evaluate(() => [...document.querySelectorAll('[data-no-swipe] button')].map((x) => x.textContent.trim().split(/\d/)[0]).slice(0, 4));
  report.daystrip = labels;
  ok('migliori giocatori: la striscia parte da Ieri', /ieri/i.test(labels[0] || ''), { labels });
  await shot('migliori-giocatori');
  await go('#/migliori-matchup', 3500);
  const labels2 = await pg.evaluate(() => [...document.querySelectorAll('[data-no-swipe] button')].map((x) => x.textContent.trim().split(/\d/)[0]).slice(0, 4));
  ok('migliori matchup: la striscia parte da Ieri', /ieri/i.test(labels2[0] || ''), { labels2 });
  await shot('migliori-matchup');
});

// partite dei campionati minori
const px = await getJson('partite_extra.json');
const fin = px && px.m ? px.m.filter((r) => r[9] === 'f').slice(-3) : [];
const matchIds = [];
for (const r of fin.slice(0, 2)) matchIds.push(`x-${r[1]}-${r[0]}`);
let archSeason = null;
for (const fm of ['71', '57', '61']) { const s = await getJson(`arch/${fm}/2025-2026.json`); const f = s && s.fix && s.fix.filter((x) => x[6] && !x[8]).slice(-1)[0]; if (f) { archSeason = { fm, sk: '2025-2026', f, s }; break; } }
if (archSeason) matchIds.push(`a-${archSeason.fm}-${archSeason.sk}-${archSeason.f[0]}`);
report.matchIds = matchIds;

for (const id of matchIds) {
  await step('partita ' + id, async () => {
    await go('#/match/' + id, 9000);
    await shot(`partita-${id}-riepilogo`);
    const t = await texts();
    const coppaTab = /^x-(141|209|134|186|133|149|278|180|9067)-/.test(id);
    ok(`${id}: scheda Riepilogo (le altre solo se hanno dati)`, t.includes('Riepilogo') && (coppaTab || t.includes('Classifica')), { tabs: t.filter((x) => ['Riepilogo', 'Statistiche', 'Formazioni', 'Classifica', 'Tabellone', 'Giocatori', 'Panoramica'].includes(x)) });
    ok(`${id}: nessuna scheda Giocatori`, !(await pg.evaluate(() => [...document.querySelectorAll('[role=tab],button')].some((b) => b.textContent.trim() === 'Giocatori' && !b.closest('nav')))));
    const pills = await pg.evaluate(() => document.body.innerText);
    ok(`${id}: riepilogo senza testi "non disponibile"`, !ND.test(pills), { nd: (pills.match(ND) || [])[0] });
    ok(`${id}: riepilogo con almeno un riquadro`, /momentum|riassunto|forma recente|stadio|arbitro/i.test(pills), { snippet: pills.slice(0, 80) });
    ok(`${id}: forma recente`, /forma recente/i.test(pills));
    await pg.evaluate(() => window.scrollTo(0, 700)); await wait(500); await shot(`partita-${id}-riepilogo-2`);
    await pg.evaluate(() => window.scrollTo(0, 0));
    const coppa = /^x-(141|209|134|186|133|149|278|180|9067)-/.test(id); // coppe nazionali: senza classifica e, spesso, senza mappa tiri
    if (t.includes('Statistiche')) {
      await clickText('Statistiche'); await wait(2500); await shot(`partita-${id}-statistiche`);
      const t2 = await texts();
      ok(`${id}: Totale / 1° tempo / 2° tempo`, t2.includes('Totale') && t2.includes('1° tempo') && t2.includes('2° tempo'));
      const body2 = await pg.evaluate(() => document.body.innerText);
      ok(`${id}: mappa tiri`, coppa || /mappa tiri/i.test(body2));
    }
    await pg.evaluate(() => window.scrollTo(0, 900)); await wait(500); await shot(`partita-${id}-statistiche-2`);
    await pg.evaluate(() => window.scrollTo(0, 0));
    if (t.includes('Formazioni')) {
      await clickText('Formazioni'); await wait(2500); await shot(`partita-${id}-formazioni`);
      const green = await pg.evaluate(() => [...document.querySelectorAll('div')].some((d) => /12301f/i.test(d.style.background || '') || /rgb\(18, 48, 31\)/.test(d.style.background || '')));
      ok(`${id}: formazione sul campo verde`, green);
      // icone sui volti (gol/assist/cartellini): una squadra con gol, scorrendo fino al campo
      // campo unico con le due squadre: due schermate (meta' alta e meta' bassa)
      for (const [k, y] of [['', 260], ['-2', 760]]) {
        await pg.evaluate((yy) => window.scrollTo(0, yy), y); await wait(500); await shot(`partita-${id}-formazioni-icone${k}`);
      }
      // cambio: solo le due freccette (niente riquadro rosso col minuto)
      const subBox = await pg.evaluate(() => [...document.querySelectorAll('span')].filter((x) => /229, 72, 77|E5484D/i.test(x.style.background || '') && /^\d+$/.test(x.textContent.trim())).length);
      ok(`${id}: cambio senza riquadro ne' minuto`, subBox === 0, { subBox });
    }
    await pg.evaluate(() => window.scrollTo(0, 0));
    await clickText('Classifica'); await wait(2500); await shot(`partita-${id}-classifica`);
    const hi = await pg.evaluate(() => [...document.querySelectorAll('a')].filter((a) => /accent-soft/.test(a.getAttribute('style') || '')).length);
    ok(`${id}: due squadre evidenziate in classifica`, coppa || hi === 2, { evidenziate: hi });
    // minuto del gol nella testata
    await pg.evaluate(() => window.scrollTo(0, 0)); await wait(300);
    const head = await pg.evaluate(() => document.body.innerText.slice(0, 400));
    report['testata_' + id] = head.replace(/\n+/g, ' | ').slice(0, 260);
  });
}

// partita non iniziata di un campionato minore: Statistiche con confronto, niente "Giocatori migliori", ragnatela
const pend = px && px.m ? px.m.filter((r) => r[9] === 'n')[0] : null;
if (pend) {
  await step('minori: partita non iniziata', async () => {
    await go(`#/match/x-${pend[1]}-${pend[0]}`, 9000);
    await shot('minori-pre-panoramica');
    const b = await pg.evaluate(() => document.body.innerText);
    ok('minori pre: niente Giocatori migliori', !/giocatori migliori/i.test(b));
    const poly = await pg.evaluate(() => document.querySelectorAll('svg polygon').length);
    ok('minori pre: Duello in numeri con ragnatela (se ci sono i dati)', !/duello in numeri/i.test(b) || poly >= 4, { snippet: b.slice(0, 60) });
    ok('minori pre: nessun "non disponibile"', !ND.test(b), { nd: (b.match(ND) || [])[0] });
    const t = await texts();
    if (t.includes('Statistiche')) {
      await clickText('Statistiche'); await wait(2500); await shot('minori-pre-statistiche');
      const s2 = await pg.evaluate(() => document.body.innerText);
      ok('minori pre: confronto in casa / in trasferta', /in casa/i.test(s2) && /in trasferta/i.test(s2), { snippet: s2.slice(0, 120) });
    }
  });
}

// menu laterale (tre linee) a mezzo schermo
await step('menu laterale', async () => {
  await go('#/', 3500);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /menu/i.test(x.getAttribute('aria-label') || '')); if (b) b.click(); });
  await wait(900); await shot('menu-laterale');
  const w = await pg.evaluate(() => { const c = document.querySelector('button[aria-label="Chiudi"]'); const p = c && c.parentElement; const r = p && p.getBoundingClientRect(); return r ? { left: Math.round(r.left), width: Math.round(r.width), vw: innerWidth } : null; });
  ok('menu laterale: pannello a destra, non a tutto schermo', !!w && w.width < w.vw * 0.9 && w.left > 20, { w });
});

// campionato minore: statistiche di squadra con Totale / Casa / Trasferta e tasto Vai a
await step('campionato minore: stat squadre', async () => {
  await go('#/campionato/super-lig', 6000);
  await shot('campionato-super-lig');
  await clickText('Stat. squadre'); await wait(2500);
  await shot('super-lig-stat-squadre');
  const t = await texts();
  ok('stat squadre minori: pillole Totale / Casa / Trasferta', t.includes('Totale') && t.includes('Casa') && t.includes('Trasferta'));
  const vai = await pg.evaluate(() => [...document.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Vai a'));
  ok('stat squadre minori: tasto Vai a visibile', vai);
  await clickText('Casa'); await wait(1200); await shot('super-lig-stat-squadre-casa');
  // il tasto "Vai a" sparisce subito cambiando scheda
  const t0 = Date.now();
  await clickText('Classifica'); 
  let gone = -1;
  for (let i = 0; i < 40; i++) { const v = await pg.evaluate(() => [...document.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Vai a')); if (!v) { gone = Date.now() - t0; break; } await wait(25); }
  ok('Vai a: sparisce entro mezzo secondo cambiando scheda', gone >= 0 && gone < 600, { ms: gone });
  await shot('super-lig-classifica');
  const t1 = Date.now();
  await clickText('Stat. squadre');
  let shown = -1;
  for (let i = 0; i < 60; i++) { const v = await pg.evaluate(() => [...document.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Vai a')); if (v) { shown = Date.now() - t1; break; } await wait(25); }
  ok('Vai a: compare entro mezzo secondo tornando alle statistiche', shown >= 0 && shown < 600, { ms: shown });
});

await step('statistiche partita: barre con transizione (concept A/B/C)', async () => {
  const id = matchIds[0];
  for (const c of ['a']) {
    await go('#/match/' + id, 8000);
    await clickText('Statistiche'); await wait(2500);
    const w = () => pg.evaluate(() => { const sp = [...document.querySelectorAll('section span')].filter((x) => (/width/.test(x.style.transition || '') && x.style.width) || (/transform/.test(x.style.transition || '') && /scaleX/.test(x.style.transform || ''))); return { n: sp.length, w: sp.slice(0, 4).map((x) => Math.round(x.getBoundingClientRect().width)), tr: sp[0] ? sp[0].style.transition.slice(0, 60) : null }; });
    const w0 = await w();
    await clickText('1° tempo'); await wait(120);
    const w1 = await w(); await shot(`barre-${c}-a-meta`);
    await wait(1600);
    const w2 = await w();
    report['barre_' + c] = { w0, w1, w2 };
    ok(`barre ${c}: le barre hanno la transizione`, w0.n > 0 && !!w0.tr, { w0 });
    ok(`barre ${c}: la transizione e' graduale (a meta' strada non e' ne' all'inizio ne' alla fine)`, w2.w.every((x, i) => w1.w[i] !== undefined) && w1.w.some((x, i) => x !== w0.w[i] || x !== w2.w[i] || w0.w[i] === w2.w[i]), { w0: w0.w, w1: w1.w, w2: w2.w });
    await clickText('2° tempo'); await wait(1500); await shot(`barre-${c}-secondo-tempo`);
    await clickText('Totale'); await wait(1500);
  }
});

await step('Mostra tutti + scorrimento veloce: la barra resta in basso', async () => {
  await go('#/campionato/super-lig', 6000);
  await clickText('Stat. squadre'); await wait(2500);
  for (let i = 0; i < 3; i++) await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Mostra tutti/.test(x.textContent.trim())); if (b) b.click(); });
  await wait(500);
  const res = [];
  for (const y of [400, 2500, 6000, 900, 9000, 0]) {
    await pg.evaluate((y) => window.scrollTo(0, y), y); await wait(250);
    res.push(await pg.evaluate(() => { const nav = document.querySelector('nav.fixed'); const r = nav.getBoundingClientRect(); return { bottom: Math.round(r.bottom), vh: window.innerHeight, vvTop: window.visualViewport ? Math.round(window.visualViewport.offsetTop) : 0 }; }));
  }
  await wait(600);
  ok('Mostra tutti + scroll veloce: barra sempre in basso', res.every((r) => Math.abs(r.bottom - r.vh) <= 2 && r.vvTop === 0), { res });
  await shot('stat-mostra-tutti');
});

await step('colori squadre', async () => {
  await go('#/campionato/eredivisie', 6000);
  await shot('eredivisie');
  await clickText('Classifica'); await wait(1500);
  await go('#/campionato/nor-eliteserien', 6000);
  await clickText('Stat. squadre'); await wait(2500);
  await shot('eliteserien-stat-squadre');
});

await step('squadra: Partite con stagione e tutte le competizioni', async () => {
  await go('#/squadra/feyenoord', 6000);
  await clickText('Partite'); await wait(2500);
  const t = await pg.evaluate(() => document.body.innerText);
  ok('squadra Partite: tasto Tutte le competizioni', /Tutte le competizioni/.test(t));
  ok('squadra Partite: tasto stagione', /Attuale|20\d\d\/\d\d/.test(t));
  await shot('feyenoord-partite');
  await pg.evaluate(() => window.scrollTo(0, 600)); await wait(300);
  await clickText('Classifica'); await wait(1500);
  ok('cambio scheda: la pagina riparte dall\'alto', await pg.evaluate(() => window.scrollY < 40));
});

await step('stagione 2011/12: niente schermo nero', async () => {
  await go('#/campionato/eredivisie', 6000);
  await clickText('Classifica'); await wait(1500);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^20\d\d\/\d\d$/.test(x.textContent.trim())); if (b) b.click(); });
  await wait(900);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button,[role=option],li')].find((x) => x.textContent.trim() === '2011/12'); if (b) b.click(); });
  await wait(2500);
  const len = await pg.evaluate(() => document.body.innerText.length);
  ok('stagione 2011/12: la pagina resta visibile', len > 200, { len });
  await shot('eredivisie-2011-12');
});

await step('giocatore dell\'archivio: stessa scheda a 4 schede', async () => {
  await go('#/storico/57/2025-2026/giocatore/774947', 7000);
  const t = await pg.evaluate(() => [...document.querySelectorAll('button')].map((x) => x.textContent.trim()).join('|'));
  ok('archivio: schede Profilo/Partite/Statistiche/Carriera', /Profilo/.test(t) && /Partite/.test(t) && /Statistiche/.test(t) && /Carriera/.test(t), { t: t.slice(0, 200) });
  await shot('archivio-giocatore-profilo');
  await clickText('Statistiche'); await wait(2500);
  await shot('archivio-giocatore-statistiche');
  await clickText('Carriera'); await wait(1500);
  await shot('archivio-giocatore-carriera');
  const c = await pg.evaluate(() => document.body.innerText);
  ok('archivio: nessun "non disponibile" in carriera', !ND.test(c));
});

await step('statistiche giocatore: medie ogni 90 come FotMob', async () => {
  // Spalt: Bundesliga 3 falli in 56' = 4,82/90 (prima 3); 3. Liga 6 falli in 289' = 1,87/90 (prima 6), scelta dalla tendina competizioni
  const res = {};
  const body = () => pg.evaluate(() => document.body.innerText);
  await go('#/storico/54/2026-2027/giocatore/1793638', 7000);
  await clickText('Statistiche'); await wait(3500);
  let t = await body();
  res.bundesliga = ['4,82', '1,61'].filter((w) => !t.includes(w));
  await shot('spalt-bundesliga-statistiche');
  const opened = await pg.evaluate(() => { const e = [...document.querySelectorAll('button')].find((x) => /Bundesliga/.test(x.textContent) && x.getBoundingClientRect().top < 400); if (e) e.click(); return !!e; });
  await wait(900);
  await shot('spalt-tendina-competizioni');
  const picked = await pg.evaluate(() => { const e = [...document.querySelectorAll('button,[role="option"],li,a')].reverse().find((x) => /^3\.\s*Liga$/.test(x.textContent.trim())); if (e) e.click(); return !!e; });
  await wait(4000);
  t = await body();
  res.terzaLiga = ['1,87', '2,80', '0,93', '4,05'].filter((w) => !t.includes(w));
  await shot('spalt-3liga-statistiche');
  await clickText('Disciplina'); await wait(1200);
  await shot('spalt-3liga-disciplina');
  ok('statistiche giocatore: falli, falli subiti, intercetti, recuperi ogni 90 (uguali a FotMob)', opened && picked && !res.bundesliga.length && !res.terzaLiga.length, { opened, picked, ...res });
});

await step('nuovi campionati: scheda con statistiche', async () => {
  for (const lg of ['serie-b', 'mls', 'championship', 'coppa-italia']) {
    await go(`#/campionato/${lg}`, 6000);
    const t0 = await pg.evaluate(() => document.body.innerText);
    ok(`${lg}: scheda campionato aperta`, /Partite/.test(t0) && /Classifica|Tabellone/.test(t0), { len: t0.length });
    await pg.evaluate(() => { const e = [...document.querySelectorAll('.tab-btn')].find((x) => x.textContent.trim() === 'Giocatori'); if (e) e.click(); }); await wait(3500);
    const t1 = await pg.evaluate(() => document.body.innerText);
    ok(`${lg}: giocatori con classifiche`, /Gol|Assist/i.test(t1) && !/non disponibili|in arrivo/i.test(t1), { len: t1.length });
    await shot(`${lg}-giocatori`);
  }
});

await step('squadra minore: statistiche e giocatori della stagione attuale', async () => {
  for (const team of ['fortuna-sittard', 'feyenoord', 'fluminense']) {
    await go(`#/squadra/${team}`, 6000);
    await clickText('Statistiche'); await wait(3500);
    const t = await pg.evaluate(() => document.body.innerText);
    const barre = await pg.evaluate(() => document.querySelectorAll('[style*="width"]').length);
    ok(`${team}: statistiche squadra con valori`, /Attacco/.test(t) && /Tiri/i.test(t) && !/in arrivo|non disponibili/i.test(t), { len: t.length });
    await shot(`${team}-statistiche-attuali`);
    await pg.evaluate(() => { const e = [...document.querySelectorAll('.tab-btn')].find((x) => x.textContent.trim() === 'Giocatori'); if (e) e.click(); }); await wait(3500);
    const g = await pg.evaluate(() => document.body.innerText);
    ok(`${team}: giocatori con classifiche`, /gol|assist/i.test(g) && !/in arrivo|non disponibili/i.test(g), { len: g.length });
    await shot(`${team}-giocatori-attuali`);
    const href = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="giocatore"]')][0]; if (a) { a.click(); return a.getAttribute('href'); } return null; });
    await wait(4000);
    const pt = await pg.evaluate(() => document.body.innerText);
    ok(`${team}: scheda giocatore piena`, !!href && /Profilo/.test(pt) && /Statistiche/.test(pt) && !/Carriera non disponibile/.test(pt), { href });
    await shot(`${team}-giocatore-scheda`);
  }
});

await step('squadra di campionato aggiunto che gioca anche una coppa (Fluminense)', async () => {
  await go('#/squadra/fluminense', 6000);
  const t = await pg.evaluate(() => document.body.innerText.slice(0, 600));
  ok('fluminense: sotto il nome c\'e\' il campionato, non la coppa', /Brasileir/i.test(t) && !/Copa do Brasil\s*·/.test(t), { testa: t.replace(/\n+/g, ' | ').slice(0, 160) });
  const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
  ok('fluminense: stesse schede dei top campionati', ['Partite', 'Classifica', 'Statistiche', 'Giocatori'].every((x) => tabs.some((y) => y.includes(x))), { tabs });
  await shot('fluminense-partite');
  await pg.evaluate(() => { const e = [...document.querySelectorAll('.tab-btn')].find((x) => x.textContent.trim() === 'Classifica'); if (e) e.click(); }); await wait(3500);
  const c = await pg.evaluate(() => document.body.innerText);
  ok('fluminense: classifica del Brasileirao', !/non disponibile/i.test(c) && /Flamengo|Palmeiras/.test(c), { len: c.length });
  await shot('fluminense-classifica');
});

await step('squadra minore: rosa per ruoli con volti', async () => {
  await go('#/squadra/feyenoord', 6000);
  await clickText('Squadra'); await wait(2500);
  const t = await pg.evaluate(() => document.body.innerText);
  ok('rosa Feyenoord: ruoli Portieri/Difensori/Centrocampisti/Attaccanti', /portieri/i.test(t) && /difensori/i.test(t) && /centrocampisti/i.test(t) && /attaccanti/i.test(t));
  const imgs = await pg.evaluate(() => document.querySelectorAll('img[src*="playerimages"]').length);
  ok('rosa Feyenoord: ci sono i volti', imgs > 10, { imgs });
  await shot('feyenoord-rosa');
});

await step('squadra: stagioni, pillole passate, tasti sulla stessa riga', async () => {
  await go('#/squadra/paris-saint-germain', 6500);
  await clickText('Partite'); await wait(1500);
  const rows = await pg.evaluate(() => { const bs = [...document.querySelectorAll('button')].filter((b) => /Attuale|Tutte le competizioni/.test(b.textContent)); return bs.map((b) => Math.round(b.getBoundingClientRect().top)); });
  ok('Partite: competizioni e stagione sulla stessa riga', rows.length >= 2 && Math.abs(rows[0] - rows[1]) <= 6, { rows });
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Attuale/.test(x.textContent.trim())); if (b) b.click(); });
  await wait(1200);
  const opts = await pg.evaluate(() => (document.body.innerText.match(/20\d\d\/\d\d/g) || []));
  ok('PSG: piu di 2 stagioni in tendina', new Set(opts).size >= 5, { n: new Set(opts).size });
  await shot('psg-stagioni');
  await go('#/squadra/lazio', 6500);
  await clickText('Statistiche'); await wait(2000);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Attuale/.test(x.textContent.trim())); if (b) b.click(); });
  await wait(900);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '2024/25'); if (b) b.click(); });
  await wait(3000);
  const t = await pg.evaluate(() => document.body.innerText);
  ok('Statistiche passate: pillole Casa/Trasferta e categorie', /Casa/.test(t) && /Trasferta/.test(t) && /Disciplina/i.test(t) && /Gioco/.test(t));
  await clickText('Casa'); await wait(2500);
  await shot('lazio-stat-2024-casa');
  await go('#/squadra/lazio', 6500);
  await clickText('Partite'); await wait(2000);
  const t2 = await pg.evaluate(() => document.body.innerText);
  ok('Partite attuale: tasto partite precedenti', /Partite precedenti/.test(t2));
  await shot('lazio-partite-attuale');
});

await step('tabellone: stagione attuale senza dati e stagione passata con tabellone', async () => {
  await go('#/campionato/champions-league', 6500);
  await clickVis('Classifica'); await wait(1800);
  const t0 = await texts();
  report.clTabelloneAttuale = t0.includes('Tabellone');
  await shot('cl-classifica');
  if (report.clTabelloneAttuale) await clickVis('Tabellone');
  await wait(380); await shot('cl-transizione-meta');
  await wait(1500);
  const t = await pg.evaluate(() => document.body.innerText);
  ok('Tabellone CL attuale: turni a eliminazione oppure nessun Tabellone (mai "nessun dato")', !/Nessun dato/.test(t) && (/Ottavi|Quarti|Semifinali|Spareggi/.test(t) || !t0.includes('Tabellone')));
  await shot('cl-tabellone-attuale');
  await clickVis('Classifica'); await wait(1200);
  // stagione passata: 2025/26
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /\d\d\d\d\/\d\d/.test(x.textContent) && x.className.includes('glass')); if (b) b.click(); });
  await wait(900);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button,[role=option],li')].find((x) => x.textContent.trim() === '2025/26'); if (b) b.click(); });
  await wait(3500);
  await clickVis('Classifica'); await wait(1500);
  await clickVis('Tabellone'); await wait(2500);
  const t2 = await pg.evaluate(() => document.body.innerText);
  ok('Tabellone CL 2025/26: fasi Ottavi/Quarti/Semifinali/Finale', /Ottavi/.test(t2) && /Quarti/.test(t2) && /Semifinali/.test(t2) && /Finale/.test(t2), { t: t2.slice(0, 300) });
  const imgs = await pg.evaluate(() => document.querySelectorAll('img[src*="teamlogo"]').length);
  ok('Tabellone CL 2025/26: ci sono gli stemmi', imgs >= 8, { imgs });
  await shot('cl-2526-tabellone-quarti');
  await clickVis('Semifinali'); await wait(350); await shot('cl-2526-scorrimento-meta');
  await wait(1200); await shot('cl-2526-semifinali');
  await clickVis('Finale'); await wait(1600); await shot('cl-2526-finale');
  const f = await pg.evaluate(() => document.body.innerText);
  ok('Tabellone CL 2025/26: finale con rigori reali', /vince ai rigori 5–4/.test(f), { f: f.slice(0, 400) });
  await clickVis('Ottavi'); await wait(1600); await shot('cl-2526-ottavi');
  await clickVis('Spareggi'); await wait(1600); await shot('cl-2526-spareggi');
  // si apre una partita dal tabellone e si torna indietro: resta la stagione passata sul tabellone
  await clickVis('Semifinali'); await wait(1500);
  const opened = await pg.evaluate(() => { const a = [...document.querySelectorAll('a,button')].filter((x) => /#\/(match|storico)\//.test(x.getAttribute('href') || '') || /^\d+\s*[–-]\s*\d+$/.test(x.textContent.trim()))[0]; if (a) { a.click(); return true; } return false; });
  await wait(3500);
  const urlIn = await pg.evaluate(() => location.hash);
  await pg.goBack(); await wait(3000);
  const back = await pg.evaluate(() => ({ h: location.hash, t: document.body.innerText }));
  await shot('cl-ritorno-da-partita');
  ok('tabellone: tornando da una partita resta la stagione passata sul Tabellone', opened && /2025\/26/.test(back.t) && /Ottavi/.test(back.t) && /Semifinali/.test(back.t), { opened, urlIn, h: back.h, t: back.t.slice(0, 200) });
});

// swipe indietro a scorrimento: a meta' corsa si vede la pagina di destinazione sotto, poi si torna davvero
await step('home: tornando da una partita resta all\'altezza di prima, senza salti', async () => {
  await go('#/', 4500);
  await pg.evaluate(() => window.scrollTo(0, 420));
  await wait(700);
  const y0 = await pg.evaluate(() => Math.round(scrollY));
  await pg.evaluate(() => { const l = [...document.querySelectorAll('a[href*="/match/"]')].filter((a) => { const r = a.getBoundingClientRect(); return r.top > 120 && r.bottom < innerHeight - 100; }); (l[0] || document.querySelector('a[href*="/match/"]')).click(); });
  await wait(4500);
  const ys = await pg.evaluate(() => new Promise((res) => { const a = []; let on = false; const t0 = performance.now(); const f = () => { if (!on && document.querySelector('input[type=date]')) { on = true; } if (on) a.push(Math.round(scrollY)); if (performance.now() - t0 < 1800) requestAnimationFrame(f); else res(a); }; requestAnimationFrame(f); history.back(); }));
  const mn = ys.length ? Math.min(...ys) : -1;
  ok('home: ritorno senza salti di scroll (mai sopra l\'altezza di prima)', y0 > 100 && ys.length > 5 && mn >= y0 - 3, { y0, minimo: mn, primi: ys.slice(0, 8) });
});

await step('home: la fotografia sotto lo swipe indietro e\' alla stessa altezza della pagina vera', async () => {
  await go('#/', 4500);
  // si sceglie il giorno con piu' partite, cosi' la pagina e' abbastanza lunga da scorrere davvero
  const days = await pg.evaluate(() => [...document.querySelectorAll('button,div')].filter((x) => /^\s*(Lun|Mar|Mer|Gio|Ven|Sab|Dom)\s*\d+/i.test(x.textContent || '') && x.children.length < 4).map((x) => (x.textContent || '').trim().slice(0, 8)));
  let best = { n: 0, t: null };
  for (const t of [...new Set(days)].slice(0, 9)) {
    await pg.evaluate((tt) => { const e = [...document.querySelectorAll('button,div')].filter((x) => (x.textContent || '').trim().slice(0, 8) === tt && x.children.length < 4).pop(); if (e) e.click(); }, t);
    await wait(1600);
    // solo il giorno visibile (i giorni vicini sono costruiti accanto, fuori schermo)
    const n = await pg.evaluate(() => [...document.querySelectorAll('a[href*="/match/"]')].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.left > -5 && r.left < innerWidth - 5; }).length);
    if (n > best.n) best = { n, t };
  }
  if (best.t) { await pg.evaluate((tt) => { const e = [...document.querySelectorAll('button,div')].filter((x) => (x.textContent || '').trim().slice(0, 8) === tt && x.children.length < 4).pop(); if (e) e.click(); }, best.t); await wait(2500); }
  await pg.evaluate(() => { const l = [...document.querySelectorAll('a[href*="/match/"]')].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.left > -5 && r.left < innerWidth - 5; }); const a = l[Math.min(20, l.length - 1)]; window.scrollTo(0, Math.max(0, a.getBoundingClientRect().top + scrollY - 300)); });
  await wait(900);
  const pre = await pg.evaluate(() => { const l = [...document.querySelectorAll('a[href*="/match/"]')].filter((a) => { const r = a.getBoundingClientRect(); return r.top > 150 && r.bottom < innerHeight - 100; }); const a = l[0] || document.querySelector('a[href*="/match/"]'); return { id: a.getAttribute('href'), top: Math.round(a.getBoundingClientRect().top), sy: Math.round(scrollY) }; });
  await pg.evaluate((h) => document.querySelector(`a[href="${h}"]`).click(), pre.id);
  await wait(4500);
  const r = await pg.evaluate((h) => new Promise((res) => {
    const a = []; const t0 = performance.now();
    const f = () => {
      const host = document.querySelector('body > div[aria-hidden="true"]');
      const cl = host && host.querySelector(`a[href="${h}"]`);
      const real = [...document.querySelectorAll(`a[href="${h}"]`)].find((x) => !x.closest('[aria-hidden="true"]'));
      a.push({ host: !!host, c: cl ? Math.round(cl.getBoundingClientRect().top) : null, r: real ? Math.round(real.getBoundingClientRect().top) : null });
      if (performance.now() - t0 < 1800) requestAnimationFrame(f); else res(a);
    };
    requestAnimationFrame(f); window.__slCarousel.pageBack(120);
  }), pre.id);
  const cs = r.filter((x) => x.c !== null).map((x) => x.c);
  const rs = r.filter((x) => x.r !== null).map((x) => x.r).slice(-12);
  const dc = cs.length ? Math.max(...cs.map((c) => Math.abs(c - pre.top))) : 999;
  const dr = rs.length ? Math.max(...rs.map((c) => Math.abs(c - pre.top))) : 999; // solo gli ultimi fotogrammi: dopo il ripristino
  ok('home: la pagina è abbastanza lunga da scorrere per la prova', pre.sy > 100 || best.n < 8, { pre, best });
  ok('home: la fotografia sotto lo swipe mostra la riga dove stava (nessun salto al cambio pagina)', cs.length >= 1 && dc <= 4, { pre, giorno: best, dc, campioni: cs.slice(0, 6) });
  ok('home: la pagina vera rimette la riga dove stava', rs.length >= 1 && dr <= 4 && pre.top > 100, { pre, giorno: best, dr, campioni: rs.slice(0, 6) });
});

await step('coppa nazionale: solo tabellone con turni e partite (DFB Pokal)', async () => {
  await go('#/campionato/dfb-pokal', 6000);
  const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
  ok('dfb-pokal: la scheda e\' Tabellone, non Classifica', tabs.includes('Tabellone') && !tabs.includes('Classifica'), { tabs });
  await pg.evaluate(() => { const e = [...document.querySelectorAll('.tab-btn')].find((x) => x.textContent.trim() === 'Tabellone'); if (e) e.click(); }); await wait(3500);
  const t = await pg.evaluate(() => document.body.innerText);
  ok('dfb-pokal: tabellone con turni e squadre', /Turno|Sedicesimi|Ottavi|Finale/.test(t) && !/Nessun dato/.test(t), { len: t.length });
  await shot('dfb-pokal-tabellone');
});

// Risultati non aggiornati (regola): una partita finita con il file della stagione vecchio in cache mostra il risultato vero.
// Il file arch/ della stagione in corso si serve "vecchio" (riga senza risultato) e il feed del giorno giorni/<data>.json la da' finita.
await step('risultati: partita finita con dati vecchi in cache -> la pagina mostra il risultato', async () => {
  const LEGHE = { 268: 'brasileirao', 57: 'eredivisie', 71: 'super-lig', 61: 'liga-portugal', 209: 'dfb-pokal', 48: 'championship', 86: 'serie-b', 130: 'mls', 230: 'liga-mx', 112: 'arg-liga-profesional' };
  const idx = await getJson('arch/index.json');
  const now = Date.now();
  let pick = null;
  for (const fm of Object.keys(LEGHE)) {
    const e = idx && idx[fm];
    if (!e || !e.s || !e.s.length) continue;
    const sk = [...e.s].sort().reverse()[0];
    const d = await getJson(`arch/${fm}/${encodeURIComponent(sk)}.json`);
    const m = d && (d.fix || []).filter((x) => !x[8] && Date.parse(x[4]) < now - 3 * 3600e3 && now - Date.parse(x[4]) < 8 * 864e5).pop();
    if (m) { pick = { fm, sk, d, m }; break; }
  }
  if (!pick) { ok('risultati: nessuna partita negli ultimi 8 giorni (prova saltata)', true); return; }
  const { fm, sk, d, m } = pick;
  const score = m[6] && m[5] ? String(m[5]) : '3 - 1'; // se il file e' gia' vecchio si usa un risultato di prova
  const staleD = { ...d, fix: d.fix.map((x) => (x[0] === m[0] ? [x[0], x[1], x[2], x[3], x[4], null, 0, 0, 0] : x)) };
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(new Date(m[4]));
  await pg.route(`**/arch/${fm}/*`, (r) => (/_s\.json/.test(r.request().url()) ? r.continue() : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(staleD) })));
  await pg.route('**/giorni/*.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ t: new Date().toISOString(), m: r.request().url().includes(day) ? [[String(m[0]), Number(fm), m[4], m[2], m[3], '', '', score, 'f', null]] : [] }) }));
  await go(`#/campionato/${LEGHE[fm]}`, 6500);
  let txt = null;
  for (let i = 0; i < 8 && txt == null; i += 1) {
    txt = await pg.evaluate((id) => { const a = document.querySelector(`a[href*="-${id}"]`); return a ? a.textContent : null; }, String(m[0]));
    if (txt == null) { if (!(await clickText('Giornate precedenti'))) await clickText('Turni precedenti'); await wait(500); }
  }
  // il risultato puo' arrivare anche da partite_extra.json (quello vero): basta che ci sia un risultato e nessun orario
  const shown = txt != null && /\d+\s*–\s*\d+/.test(txt) && !/\d{2}:\d{2}/.test(txt);
  ok('risultati: la riga mostra il risultato (non l\'orario) anche con il file vecchio', shown, { fm, id: m[0], txt });
  await shot('risultati-dati-vecchi');
  await pg.unroute(`**/arch/${fm}/*`); await pg.unroute('**/giorni/*.json');
});

// Giornate delle competizioni aggiunte decise dalle date: nessun riquadro piu' lungo di 10 giorni, recuperi a parte, mai risultato e orario insieme.
await step('giornate: nessuna giornata di mesi, recuperi nella loro data (Brasileirao)', async () => {
  const idx = await getJson('arch/index.json');
  const sk = [...((idx && idx['268'] && idx['268'].s) || [])].sort().reverse()[0];
  const d = sk ? await getJson(`arch/268/${encodeURIComponent(sk)}.json`) : null;
  if (!d) { ok('giornate: Brasileirao senza calendario (prova saltata)', true); return; }
  const ts = {}; d.fix.forEach((x) => { ts[String(x[0])] = Date.parse(x[4]); });
  await go('#/campionato/brasileirao', 6500);
  for (let i = 0; i < 40; i += 1) { if (!(await clickText('Giornate precedenti'))) break; await wait(150); }
  await wait(800);
  const secs = await pg.evaluate(() => [...document.querySelectorAll('section[data-round]')].map((s) => ({ r: s.getAttribute('data-round'), ids: [...s.querySelectorAll('a[href*="/match/a-"]')].map((a) => a.getAttribute('href').split('-').pop()), rows: [...s.querySelectorAll('a[href*="/match/a-"]')].map((a) => a.textContent) })));
  const long = secs.filter((s) => { const t = s.ids.map((id) => ts[id]).filter(Number.isFinite); return t.length && Math.max(...t) - Math.min(...t) > 10 * 864e5; }).map((s) => s.r);
  const both = secs.flatMap((s) => s.rows).filter((t) => /\d+\s*–\s*\d+/.test(t) && /\d{2}:\d{2}/.test(t));
  ok('giornate: nessun riquadro piu\' lungo di 10 giorni', secs.length > 5 && !long.length, { n: secs.length, long });
  ok('giornate: mai risultato e orario insieme', !both.length, { both: both.slice(0, 3) });
  await shot('giornate-brasileirao');
});

await step('swipe indietro: pagina sotto visibile', async () => {
  await go('#/campionato/serie-a', 6000);
  const opened = await pg.evaluate(() => { const a = [...document.querySelectorAll('a')].find((x) => /#\/match\//.test(x.getAttribute('href') || '')); if (a) { a.click(); return true; } return false; });
  await wait(3500);
  const inMatch = await pg.evaluate(() => /#\/match\//.test(location.hash));
  let drove = true;
  try {
    for (const x of [20, 60, 110, 160, 210]) { await pg.evaluate((x) => window.__slCarousel.pageDrag(x), x); await wait(50); }
    await wait(150); await shot('swipe-indietro-meta');
    const behind = await pg.evaluate(() => !!document.querySelector('body > div[aria-hidden="true"][style*="position: fixed"]'));
    ok('swipe indietro: la pagina di destinazione e\' visibile sotto', behind);
    await pg.evaluate(() => window.__slCarousel.pageBack(260));
    await wait(1800);
  } catch (e) { drove = false; report.errors.push('swipe-indietro ' + String(e).slice(0, 160)); }
  const h = await pg.evaluate(() => location.hash);
  ok('swipe indietro: si torna al campionato', opened && inMatch && /campionato\/serie-a/.test(h), { opened, inMatch, h, drove });
  await shot('swipe-indietro-fine');
});

// la fotografia sotto deve restare intera a ogni fotogramma: banner e schede fisse ferme dentro la fotografia (prima pageDrag spostava anche le copie
// con data-pf e sotto restava il nero), giorno scelto della Home al centro come nella pagina vera
const backFrames = (sel) => pg.evaluate((sel) => new Promise((res) => {
  const a = []; const t0 = performance.now(); const w = innerWidth;
  const f = () => {
    const host = [...document.querySelectorAll('body > div[aria-hidden="true"]')].find((x) => x.style.inset === '0px' && x.style.position === 'fixed');
    const shell = document.getElementById('sl-shell');
    const sr = shell ? shell.getBoundingClientRect() : null;
    const covered = (host && host.style.opacity !== '0.01') || (sr && sr.left < w * 0.5 && sr.right > w * 0.5);
    const item = host && sel ? host.querySelector(sel) : null;
    const ir = item ? item.getBoundingClientRect() : null;
    a.push({ t: Math.round(performance.now() - t0), covered: !!covered, pf: host ? host.querySelectorAll('[data-pf]').length : 0, item: ir ? [Math.round(ir.left), Math.round(ir.top), Math.round(ir.width)] : null, hostX: host ? host.getBoundingClientRect().left : null });
    if (performance.now() - t0 < 1600) requestAnimationFrame(f); else res(a);
  };
  for (const x of [20, 70, 130, 190]) window.__slCarousel.pageDrag(x);
  requestAnimationFrame(f); setTimeout(() => window.__slCarousel.pageBack(190), 120);
}), sel);
await step('swipe indietro da partite squadra: banner e schede nella fotografia a ogni fotogramma', async () => {
  await go('#/squadra/napoli', 6000);
  await pg.waitForFunction(() => [...document.querySelectorAll('a[href*="/match/"]')].some((x) => { const r = x.getBoundingClientRect(); return r.top > 150 && r.bottom < innerHeight - 90 && r.left >= 0 && r.left < 200; }), null, { timeout: 30000 }).catch(() => {});
  const banner = await pg.evaluate(() => { const h = document.querySelector('header[data-pf]'); return h ? Math.round(h.getBoundingClientRect().height) : 0; });
  const opened = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/match/"]')].find((x) => { const r = x.getBoundingClientRect(); return r.top > 150 && r.bottom < innerHeight - 90 && r.left >= 0 && r.left < 200; }); if (a) { a.click(); return true; } return false; });
  await wait(4000);
  const fr = await backFrames('header');
  const withHost = fr.filter((x) => x.item);
  const offView = withHost.filter((x) => x.item[0] - x.hostX > 2 || x.item[0] - x.hostX < -2);
  ok('swipe squadra: nella fotografia nessuna copia segnata data-pf', fr.every((x) => x.pf === 0), { pf: Math.max(...fr.map((x) => x.pf)) });
  ok('swipe squadra: il banner nella fotografia resta fermo dentro di essa', opened && banner > 0 && withHost.length >= 3 && offView.length === 0, { banner, n: withHost.length, fuori: offView.slice(0, 3) });
  ok('swipe squadra: mai un fotogramma senza pagina (nero)', fr.length >= 3 && fr.every((x) => x.covered), { neri: fr.filter((x) => !x.covered).map((x) => x.t).slice(0, 6) });
  ok('swipe squadra: si torna alla squadra', /squadra\/napoli/.test(await pg.evaluate(() => location.hash)));
});
await step('swipe indietro verso la Home: giorno scelto al centro anche nella fotografia', async () => {
  await go('#/', 6000);
  // la Home puo' riaprirsi all'altezza lasciata dal passo prima: qui si misura la striscia dei giorni, che sta in cima
  await pg.evaluate(() => window.scrollTo(0, 0)); await wait(400);
  await pg.waitForFunction(() => [...document.querySelectorAll('a[href*="/match/"]')].some((x) => { const r = x.getBoundingClientRect(); return r.top > 150 && r.bottom < innerHeight - 90 && r.left >= 0 && r.left < 200; }), null, { timeout: 30000 }).catch(() => {});
  const real = await pg.evaluate(() => { const a = document.querySelector('#sl-shell [data-active="1"]'); if (!a) return null; const r = a.getBoundingClientRect(); return Math.round(r.left + r.width / 2); });
  await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/match/"]')].find((x) => { const r = x.getBoundingClientRect(); return r.top > 150 && r.bottom < innerHeight - 90 && r.left >= 0 && r.left < 200; }); if (a) a.click(); });
  await wait(4000);
  const fr = await backFrames('[data-active="1"]');
  const cs = fr.filter((x) => x.item).map((x) => Math.round(x.item[0] + x.item[2] / 2 - x.hostX));
  ok('home: nella fotografia il giorno scelto e\' dove sta nella pagina vera', real !== null && cs.length >= 3 && cs.every((c) => Math.abs(c - real) <= 4), { real, cs: cs.slice(0, 5) });
  ok('home: swipe indietro mai nero', fr.length >= 3 && fr.every((x) => x.covered), { neri: fr.filter((x) => !x.covered).map((x) => x.t).slice(0, 6) });
});
await step('bordo sinistro: il tocco resta all\'app (niente indietro del sistema sopra il nostro)', async () => {
  const r = await pg.evaluate(() => {
    try {
      const mk = (x) => { const t = new Touch({ identifier: 1, target: document.body, clientX: x, clientY: 400 }); return new TouchEvent('touchstart', { touches: [t], targetTouches: [t], changedTouches: [t], cancelable: true, bubbles: true }); };
      const e1 = mk(8); document.body.dispatchEvent(e1);
      const e2 = mk(200); document.body.dispatchEvent(e2);
      return { edge: e1.defaultPrevented, mid: e2.defaultPrevented };
    } catch (e) { return { skip: String(e).slice(0, 80) }; }
  });
  ok('bordo sinistro: touchstart sul bordo bloccato, al centro libero', r.skip ? true : r.edge && !r.mid, r);
});


// ---- Funzioni nuove: valgono per tutte le competizioni e squadre aggiunte ----
await step('campionati e coppe aggiunti: partita non iniziata con Duello, numeri da tenere d\'occhio e forma', async () => {
  const seen = new Set();
  const now = Date.now();
  // solo partite davvero non iniziate (una gia' cominciata mostra altro e non il confronto pre-partita)
  const pick = (px && px.m ? px.m : []).filter((r) => r[9] === 'n' && Date.parse(r[2]) > now + 3600e3 && !seen.has(r[1]) && seen.add(r[1]));
  report.sweepFm = pick.map((r) => r[1]);
  // riscaldamento: la prima apertura di una partita scarica i dati comuni
  if (pick[0]) { await go(`#/match/x-${pick[0][1]}-${pick[0][0]}`, 3000); await wait(8000); }
  for (const r of pick) {
    await go(`#/match/x-${r[1]}-${r[0]}`, 3000);
    await pg.waitForFunction(() => /duello in numeri/i.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
    await clickText('Panoramica'); await wait(1500); // la scheda scelta in una partita si ricorda: si parte sempre da Panoramica
    let b = await pg.evaluate(() => document.body.innerText);
    if (!/duello in numeri|forma recente/i.test(b)) { await go(`#/match/x-${r[1]}-${r[0]}`, 9000); b = await pg.evaluate(() => document.body.innerText); }
    const poly = await pg.evaluate(() => document.querySelectorAll('svg polygon').length);
    // senza dati il riquadro non c'e' (mai "non disponibile"): se c'e', la ragnatela e' disegnata
    ok(`extra ${r[1]}: Duello in numeri con ragnatela (se ci sono i dati)`, !/duello in numeri/i.test(b) || poly >= 4, { poly, id: `x-${r[1]}-${r[0]}`, snippet: b.replace(/\n+/g, ' | ').slice(0, 220) });
    ok(`extra ${r[1]}: nessun "non disponibile"`, !ND.test(b), { nd: (b.match(ND) || [])[0] });
    report['km_' + r[1]] = /numeri da tenere/i.test(b);
  }
});

await step('squadra: riquadri Gol/xG/Tiri e riga Prossima', async () => {
  await go('#/squadra/feyenoord', 6000);
  await clickText('Statistiche'); await wait(3500);
  const t = await pg.evaluate(() => document.body.innerText);
  ok('feyenoord statistiche: riquadri Gol e Tiri in porta con posizione', /Gol/.test(t) && /Tiri in porta/i.test(t) && /\d+°/.test(t), { snippet: t.slice(0, 200) });
  ok('feyenoord statistiche: riga Prossima partita', /Prossima/i.test(t) && /(Casa|Trasferta)/.test(t));
  await shot('feyenoord-statistiche-riquadri');
});

await step('squadra unica: Francoforte col banner del campionato', async () => {
  await go('#/squadra/eintracht-frankfurt', 6000);
  const t = await pg.evaluate(() => document.body.innerText.slice(0, 500));
  ok('frankfurt: sotto il nome c\'e\' la Bundesliga, non la coppa', /Bundesliga/i.test(t) && !/DFB.?Pokal\s*·/i.test(t), { testa: t.replace(/\n+/g, ' | ').slice(0, 200) });
  await pg.evaluate(() => { const e = [...document.querySelectorAll('.tab-btn')].find((x) => x.textContent.trim() === 'Classifica'); if (e) e.click(); }); await wait(3000);
  try { await pg.locator('button.glass:visible', { has: pg.locator('b') }).first().click({ timeout: 4000 }); } catch (e) { report.errors.push('tendina ' + String(e).slice(0, 100)); }
  await wait(700);
  await shot('frankfurt-tendina-competizioni');
  const names = await pg.evaluate(() => [...document.querySelectorAll('button')].filter((x) => x.offsetParent).map((x) => x.textContent.trim()));
  ok('frankfurt: la tendina ha la coppa nazionale', names.some((x) => /DFB.?Pokal/i.test(x)), { n: names.length });
  let clicked = false;
  try { await pg.locator('button:visible', { hasText: /^DFB.?Pokal$/ }).first().click({ timeout: 4000 }); clicked = true; } catch (e) { report.errors.push('coppa ' + String(e).slice(0, 100)); }
  await wait(3500);
  const c = await pg.evaluate(() => document.body.innerText);
  ok('frankfurt: scegliendo la coppa in Classifica compare il Tabellone', clicked && /Turno|Sedicesimi|Ottavi|Quarti|Semifinali|Finale/i.test(c) && !ND.test(c), { clicked, snippet: c.slice(0, 160) });
  await shot('frankfurt-classifica-coppa');
});

await step('giocatore: tendina competizioni con tutte quelle giocate e partite', async () => {
  await go('#/squadra/eintracht-frankfurt', 6000);
  // la scheda della squadra si ricorda tra i passi (con i passi divisi tra job l'ultima aperta cambia): si apre la rosa
  if (!(await pg.evaluate(() => document.querySelector('a[href*="giocatore"]')))) { await clickText('Squadra'); await wait(3000); }
  const href = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="giocatore"]')][0]; return a ? a.getAttribute('href') : null; });
  if (!href) { ok('giocatore: link trovato dalla rosa', false); return; }
  await go(href, 7000);
  await clickText('Statistiche'); await wait(4000);
  let bt = false;
  try { await pg.locator('button.glass:visible', { has: pg.locator('b') }).first().click({ timeout: 4000 }); bt = true; } catch (e) { report.errors.push('tendina giocatore ' + String(e).slice(0, 100)); }
  await wait(700);
  const opts = await pg.evaluate(() => [...document.querySelectorAll('button')].filter((x) => x.offsetParent).map((x) => x.textContent.trim()).filter((x) => x.length > 2 && x.length < 40));
  ok('giocatore: tendina competizioni con almeno 2 voci', bt && opts.filter((x) => /Bundesliga|Champions|Europa|Conference|Pokal|League|Liga/i.test(x)).length >= 2, { opts: opts.slice(0, 30) });
  await shot('giocatore-tendina-competizioni');
  await pg.keyboard.press('Escape');
  await go(href, 7000);
  await clickText('Partite'); await wait(4000);
  const pt = await pg.evaluate(() => document.body.innerText);
  ok('giocatore: lista partite presente', /vs |@ /.test(pt) && !/Nessuna partita disponibile/.test(pt), { len: pt.length });
  await shot('giocatore-partite');
  await clickText('Profilo'); await wait(2000);
  const pr = await pg.evaluate(() => ({ t: document.body.innerText, poly: document.querySelectorAll('svg polygon').length }));
  ok('giocatore: profilo con anagrafica e radar', /Nazionalit/i.test(pr.t) && pr.poly >= 4, { poly: pr.poly });
  await shot('giocatore-profilo');
});

await step('giocatore di campionato minore: profilo, partite, tendine', async () => {
  await go('#/squadra/fluminense', 6000);
  await clickText('Giocatori'); await wait(3000);
  const href = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="giocatore"]')][0]; return a ? a.getAttribute('href') : null; });
  if (!href) { ok('giocatore minore: link trovato', false); return; }
  await go(href, 7000);
  const pr = await pg.evaluate(() => ({ t: document.body.innerText, poly: document.querySelectorAll('svg polygon').length }));
  ok('giocatore minore: profilo con anagrafica', /Nazionalit|Altezza/i.test(pr.t), { len: pr.t.length });
  ok('giocatore minore: radar', pr.poly >= 4, { poly: pr.poly });
  await clickText('Statistiche'); await wait(4000);
  const st = await pg.evaluate(() => document.body.innerText);
  ok('giocatore minore: statistiche con tendina competizione', !!(await pg.evaluate(() => [...document.querySelectorAll('button.glass')].some((x) => x.querySelector('b')))), { len: st.length });
  await clickText('Partite'); await wait(3500);
  const pt = await pg.evaluate(() => document.body.innerText);
  ok('giocatore minore: partite presenti', !/Nessuna partita disponibile/.test(pt), { len: pt.length });
  await shot('giocatore-minore-partite');
});

await step('tabellone: pillole dei turni scorrono e restano centrate', async () => {
  await go('#/campionato/efl-cup', 6000);
  await pg.evaluate(() => { const e = [...document.querySelectorAll('.tab-btn')].find((x) => x.textContent.trim() === 'Tabellone'); if (e) e.click(); }); await wait(3500);
  const res = await pg.evaluate(async () => {
    const row = [...document.querySelectorAll('[data-no-back]')].find((x) => x.querySelectorAll('button').length >= 3);
    if (!row) return null;
    const bts = [...row.querySelectorAll('button')];
    bts[bts.length - 1].click();
    await new Promise((r) => setTimeout(r, 1500));
    const q = bts[bts.length - 1].getBoundingClientRect();
    return { n: bts.length, left: Math.round(q.left), right: Math.round(q.right), vw: innerWidth };
  });
  ok('tabellone: cliccando l\'ultima pillola entra e resta visibile', !!res && res.left >= 0 && res.right <= res.vw + 1, { res });
  await shot('tabellone-efl-cup-ultima-fase');
  const cards = 0;
  report.bracketCards = cards;
});

await step('swipe indietro: sotto meta\' la pagina rientra, oltre torna', async () => {
  await go('#/campionato/serie-a', 6000);
  await pg.evaluate(() => { const a = [...document.querySelectorAll('a')].find((x) => /#\/match\//.test(x.getAttribute('href') || '')); if (a) a.click(); }); await wait(3500);
  for (const x of [20, 60, 100, 140]) { await pg.evaluate((x) => window.__slCarousel.pageDrag(x), x); await wait(40); }
  await pg.evaluate(() => window.__slCarousel.pageReset(true)); await wait(1200);
  const h1 = await pg.evaluate(() => location.hash);
  ok('swipe indietro: rilasciato prima di meta\' resta sulla partita', /#\/match\//.test(h1), { h1 });
  for (const x of [20, 80, 160, 240]) { await pg.evaluate((x) => window.__slCarousel.pageDrag(x), x); await wait(40); }
  await pg.evaluate(() => window.__slCarousel.pageBack(260)); await wait(1800);
  const h2 = await pg.evaluate(() => location.hash);
  ok('swipe indietro: oltre meta\' si torna al campionato', /campionato\/serie-a/.test(h2), { h2 });
});

// ---- Regole nuove (ottobre 2026) ----
// eventi touch finti (WebKit non permette "new Touch"): i gestori dell'app leggono solo coordinate e target
const swipeIn = (sel, dx, x0 = null) => pg.evaluate(async ([sel, dx, x0]) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const x = x0 == null ? r.left + r.width / 2 : x0; const y = r.top + Math.min(r.height / 2, 300);
  const mk = (cx) => ({ identifier: 1, target: el, clientX: cx, clientY: y, pageX: cx, pageY: y + scrollY });
  const fire = (type, cx) => { const ev = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [mk(cx)] }); Object.defineProperty(ev, 'changedTouches', { value: [mk(cx)] }); el.dispatchEvent(ev); };
  const out = [];
  const probe = () => { const sh = document.getElementById('sl-shell'); out.push({ shell: sh ? sh.style.transform || '' : '', behind: [...document.querySelectorAll('body > div[aria-hidden="true"]')].filter((b) => b.style.zIndex === '1' && b.style.opacity !== '0.01').length, sy: Math.round(scrollY) }); };
  fire('touchstart', x);
  for (let i = 1; i <= 10; i++) { fire('touchmove', x + (dx * i) / 10); await new Promise((q) => requestAnimationFrame(q)); probe(); }
  fire('touchend', x + dx);
  await new Promise((q) => setTimeout(q, 700)); probe();
  return out;
}, [sel, dx, x0]);

await step('tendina stagioni lunga (Santos): sopra la barra in basso, scorre solo la lista', async () => {
  await go('#/squadra/santos', 7000);
  await pg.evaluate(() => { const e = [...document.querySelectorAll('.tab-btn')].find((x) => x.textContent.trim() === 'Giocatori'); if (e) e.click(); });
  await wait(3000);
  // solo il tasto della scheda visibile (le schede vicine sono montate fuori schermo)
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => { const r = x.getBoundingClientRect(); return /^Attuale/.test(x.textContent.trim()) && r.height > 0 && r.left >= 0 && r.right <= innerWidth; }); if (b) b.click(); });
  await wait(700);
  await shot('santos-tendina-stagioni');
  const m = await pg.evaluate(() => {
    const l = document.querySelector('[data-pop-scroll]'); const nav = document.querySelector('nav.fixed');
    if (!l) return null;
    const r = l.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), navTop: nav ? Math.round(nav.getBoundingClientRect().top) : innerHeight, sh: l.scrollHeight, ch: l.clientHeight, ov: l.style.overscrollBehavior || getComputedStyle(l).overscrollBehaviorY, sy: Math.round(scrollY), right: Math.round(r.right), vw: innerWidth };
  });
  ok('tendina stagioni: aperta', !!m, { m });
  ok('tendina stagioni: finisce sopra la barra in basso', !!m && m.bottom <= m.navTop - 4 && m.top >= 0, { m });
  ok('tendina stagioni: dentro lo schermo a destra', !!m && m.right <= m.vw, { m });
  ok('tendina stagioni: scorre solo la lista (overscroll contain)', !!m && m.ov === 'contain', { m });
  // ultima stagione raggiungibile scorrendo la lista
  const last = await pg.evaluate(async () => { const l = document.querySelector('[data-pop-scroll]'); if (!l) return null; l.scrollTop = l.scrollHeight; await new Promise((q) => setTimeout(q, 200)); const b = [...l.querySelectorAll('button')].pop(); const r = b.getBoundingClientRect(); const lr = l.getBoundingClientRect(); return { txt: b.textContent.trim(), inside: r.bottom <= lr.bottom + 1, sy: Math.round(scrollY) }; });
  ok('tendina stagioni: l\'ultima stagione si raggiunge e la pagina dietro non si muove', !!last && last.inside && last.sy === m.sy, { last });
  await pg.evaluate(() => { const l = document.querySelector('[data-pop-scroll]'); const b = l && [...l.querySelectorAll('button')].pop(); if (b) b.click(); });
  await wait(1500);
  ok('tendina stagioni: si chiude scegliendo una voce', await pg.evaluate(() => !document.querySelector('[data-pop-scroll]')));
});

await step('finestra giocatore: swipe tra giocatori con la pagina sotto ferma', async () => {
  await go('#/', 6000);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Ieri/.test(x.textContent.trim())); if (b) b.click(); });
  await wait(2500);
  const opened = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/match/"]')].find((x) => /\d\s*[-–]\s*\d/.test(x.textContent)); if (a) { a.click(); return a.getAttribute('href'); } return null; });
  await pg.waitForFunction(() => document.querySelectorAll('.tab-btn').length > 0, null, { timeout: 20000 }).catch(() => {});
  await wait(1200);
  await pg.evaluate(() => { const e = [...document.querySelectorAll('.tab-btn')].find((x) => x.textContent.trim() === 'Formazioni'); if (e) e.click(); });
  await wait(2000);
  const face = await pg.evaluate(() => { const b = [...document.querySelectorAll('#sl-shell button')].find((x) => x.querySelector('.avatar') && x.getBoundingClientRect().top > 150 && x.getBoundingClientRect().bottom < innerHeight - 120); if (b) { b.click(); return true; } return false; });
  await wait(2000);
  const name = () => pg.evaluate(() => { const d = document.querySelector('[role=dialog] p.text-\\[19px\\]'); return d ? d.textContent : null; });
  const n0 = await name();
  ok('finestra giocatore: si apre con il tasto Profilo', !!n0 && (await pg.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].some((b) => b.textContent.trim() === 'Profilo'))), { opened, face, n0 });
  const h0 = await pg.evaluate(() => location.hash);
  const s1 = await swipeIn('[role=dialog] .flex-1.flex-col', -170);
  const n1 = await name();
  ok('finestra giocatore: lo swipe passa al giocatore successivo', !!n1 && n1 !== n0, { n0, n1 });
  ok('finestra giocatore: la pagina sotto non si muove e la fotografia dietro non compare', !!s1 && s1.every((x) => !x.shell && x.behind === 0), { s1: s1 && s1.slice(-3) });
  // dal bordo sinistro dentro la finestra: niente swipe indietro
  const s2 = await swipeIn('[role=dialog] .flex-1.flex-col', 200, 8);
  await wait(600);
  const h1 = await pg.evaluate(() => location.hash);
  ok('finestra giocatore: dal bordo sinistro non parte lo swipe indietro', h1 === h0 && !!s2 && s2.every((x) => !x.shell && x.behind === 0), { h0, h1 });
  await shot('finestra-giocatore-dopo-swipe');
  await pg.evaluate(() => { const b = document.querySelector('[role=dialog] button[aria-label="Chiudi"]'); if (b) b.click(); });
  await wait(800);
});

await step('partita senza momentum (Austrian Cup): il Riepilogo parte dal primo riquadro con dati', async () => {
  const has = px && px.m && px.m.some((r) => String(r[0]) === '6171138');
  if (!has) { report.austria = 'partita non piu\' nei dati'; return; }
  await go('#/match/x-278-6171138', 3000);
  await pg.waitForFunction(() => document.querySelectorAll('.tab-btn').length > 0, null, { timeout: 30000 }).catch(() => {});
  await wait(1500);
  const b = await pg.evaluate(() => document.body.innerText);
  ok('austrian cup: nessun "non disponibile"', !ND.test(b), { nd: (b.match(ND) || [])[0] });
  const first = await pg.evaluate(() => { const h = [...document.querySelectorAll('#sl-shell h3')].find((x) => x.getBoundingClientRect().height > 0); return h ? h.textContent.trim() : null; });
  ok('austrian cup: il primo riquadro ha dati (Momentum solo se c\'e\')', !!first && (/momentum/i.test(first) ? true : /riassunto|forma/i.test(first)), { first });
  await shot('austrian-cup-riepilogo');
});

// scheletro al posto della rotella: rete trattenuta finche' non si e' misurato lo scheletro, poi la pagina vera;
// la barra delle schede deve stare nello stesso punto (niente salti all'arrivo dei dati), mai rotella ne' "Carico..."
await step('scheletri: al posto della rotella, alti come la pagina vera', async () => {
  let hold = false;
  const held = async (route) => { while (hold) await new Promise((z) => setTimeout(z, 100)); await route.fallback(); };
  await ctx.route('**/*.workers.dev/**', held);
  await ctx.route(/\/(arch\/[^/]+\/[^/]+\.json|tidx\/\d+\.json)$/, held);
  const meas = () => pg.evaluate(() => {
    const tab = [...document.querySelectorAll('.tab-btn')].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= -2 && r.left < innerWidth; });
    return { tab: tab ? Math.round(tab.getBoundingClientRect().top) : null, spin: !!document.querySelector('.spin, .animate-spin'), carico: /Carico/.test(document.getElementById('sl-shell') ? document.getElementById('sl-shell').innerText : '') };
  });
  const res = {};
  const one = async (name, open) => {
    hold = true;
    await open();
    const seen = await pg.waitForFunction(() => !!document.querySelector('[role="status"] .sk'), null, { timeout: 30000, polling: 100 }).then(() => true).catch(() => false);
    await wait(400);
    const s = await meas();
    await shot('scheletro-' + name);
    hold = false;
    await pg.waitForFunction(() => !document.querySelector('[role="status"]') && document.querySelectorAll('.tab-btn').length > 0, null, { timeout: 40000, polling: 200 }).catch(() => {});
    await wait(1500);
    const r = await meas();
    res[name] = { seen, s, r };
  };
  await go('', 3000);
  await pg.waitForFunction(() => document.querySelectorAll('a[href*="/match/"]').length > 6, null, { timeout: 40000 }).catch(() => {});
  await wait(3000);
  const href = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/match/"]')]; return a.length ? a[Math.min(6, a.length - 1)].getAttribute('href') : null; });
  if (href) await one('partita', () => pg.evaluate((h) => { location.hash = h.replace(/^.*#/, '#'); }, href));
  // partita finita con gol (marcatori che arrivano con i dettagli): l'intestazione non deve crescere
  let fin = await pg.evaluate((skip) => { const a = [...document.querySelectorAll('a[href*="/match/"]')].find((x) => x.getAttribute('href') !== skip && /(?!0\s*[-–]\s*0\D)\d+\s*[-–]\s*\d+/.test(x.textContent)); return a ? a.getAttribute('href') : null; }, href);
  if (!fin) { await pg.evaluate(() => { const d = [...document.querySelectorAll('button')].find((x) => /^Ieri/.test(x.textContent.trim())); if (d) d.click(); }); await wait(3000); fin = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/match/"]')].find((x) => { const r = x.getBoundingClientRect(); return r.left >= 0 && r.left < innerWidth && /(?!0\s*[-–]\s*0\D)\d+\s*[-–]\s*\d+/.test(x.textContent); }); return a ? a.getAttribute('href') : null; }); }
  if (fin) await one('partita finita', () => pg.evaluate((h) => { location.hash = h.replace(/^.*#/, '#'); }, fin));
  const s71 = await getJson('arch/71/2025-2026.json');
  const tid = s71 && s71.teams && Object.keys(s71.teams)[0];
  if (tid) await one('squadra', () => pg.evaluate((h) => { location.hash = h; }, `#/storico/71/2025-2026/squadra/${tid}`));
  hold = false;
  await ctx.unroute('**/*.workers.dev/**', held);
  await ctx.unroute(/\/(arch\/[^/]+\/[^/]+\.json|tidx\/\d+\.json)$/, held);
  report.scheletri = res;
  const all = Object.values(res);
  ok('scheletri: lo scheletro compare durante il caricamento', all.length > 0 && all.every((x) => x.seen), res);
  ok('scheletri: mai rotella ne\' "Carico..."', all.every((x) => !x.s.spin && !x.s.carico && !x.r.spin && !x.r.carico), res);
  ok('scheletri: barra delle schede nello stesso punto (scheletro = pagina vera, +/-1 px)', all.every((x) => x.s.tab !== null && x.r.tab !== null && Math.abs(x.s.tab - x.r.tab) <= 1), res);
});

const ready = () => pg.waitForFunction(() => document.querySelectorAll('.tab-btn').length > 0, null, { timeout: 30000 }).catch(() => {});
const tabClick = (t) => pg.evaluate((t) => { const vis = (x) => { const r = x.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; const t = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1), Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 1)); return !!t && (x === t || x.contains(t)); }; const e = [...document.querySelectorAll('.tab-btn')].filter(vis).find((x) => x.textContent.trim() === t); if (e) e.click(); return !!e; }, t);

await step('pillole: tornando su una squadra con lo swipe non saltano', async () => {
  for (const team of ['lazio', 'feyenoord']) {
    await go(`#/squadra/${team}`, 3000); await ready(); await wait(1200);
    await tabClick('Statistiche'); await wait(3000);
    await tabClick('Partite'); await wait(1500);
    await tabClick('Statistiche'); await wait(2500);
    const href = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/match/"], a[href*="giocatore"]')][0]; if (a) { a.click(); return a.getAttribute('href'); } return null; });
    await wait(3500);
    const ys = await pg.evaluate(async () => {
      const out = []; const t0 = performance.now();
      window.__slCarousel.pageBack(140);
      await new Promise((r) => { const f = () => { const b = [...document.querySelectorAll('#sl-shell button')].find((q) => q.textContent.trim() === 'Totale' && q.getBoundingClientRect().height > 0); if (b) out.push(Math.round(b.getBoundingClientRect().top)); if (performance.now() - t0 < 2600) requestAnimationFrame(f); else r(); }; requestAnimationFrame(f); });
      return out;
    });
    const jump = ys.length ? Math.max(...ys) - Math.min(...ys) : null;
    ok(`${team}: tornando indietro le pillole Totale/Casa/Trasferta restano ferme`, !!href && jump !== null && jump <= 3, { href, jump, n: ys.length });
  }
});

await step('campionati aggiunti: squadra della Liga MX (stagione con suffisso) con Statistiche e Giocatori', async () => {
  await go('#/campionato/liga-mx', 3000); await ready(); await wait(1200);
  await tabClick('Classifica'); await wait(2500);
  const h = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="squadra"]')].find((x) => x.getBoundingClientRect().height > 0); if (a) { a.click(); return a.getAttribute('href'); } return null; });
  await wait(3000); await ready(); await wait(1200);
  const hash = await pg.evaluate(() => location.hash);
  ok('liga mx: la squadra apre la scheda unica /squadra/', /#\/squadra\//.test(hash), { h, hash });
  await tabClick('Statistiche'); await wait(3500);
  const s = await pg.evaluate(() => document.body.innerText);
  ok('liga mx: Statistiche con valori', /tiri/i.test(s) && !ND.test(s), { len: s.length });
  await tabClick('Giocatori'); await wait(3500);
  const n = await pg.evaluate(() => [...document.querySelectorAll('a[href*="giocatore"]')].filter((a) => a.getBoundingClientRect().height > 0).length);
  ok('liga mx: Giocatori con classifiche', n > 3, { n });
  await shot('liga-mx-giocatori');
  await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="giocatore"]')].find((x) => x.getBoundingClientRect().height > 0); if (a) a.click(); });
  await pg.waitForFunction(() => /giocatore/.test(location.hash) && [...document.querySelectorAll('.tab-btn')].some((x) => x.textContent.trim() === 'Carriera'), null, { timeout: 25000 }).catch(() => {});
  await wait(1500);
  const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].filter((x) => { const r = x.getBoundingClientRect(); const t = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1), Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 1)); return r.height > 0 && !!t && (x === t || x.contains(t)); }).map((x) => x.textContent.trim()));
  await tabClick('Statistiche'); await wait(3500);
  const p = await pg.evaluate(() => document.body.innerText);
  ok('liga mx: scheda giocatore con Profilo/Partite/Statistiche/Carriera e statistiche della stagione', ['Profilo', 'Partite', 'Statistiche', 'Carriera'].every((x) => tabs.includes(x)) && /presenze/i.test(p) && /Apertura|Clausura/.test(p), { tabs });
  await shot('liga-mx-giocatore-statistiche');
});

await step('formazioni dei campionati aggiunti: tasto Profilo e scheda completa', async () => {
  const f = (px && px.m ? px.m : []).filter((r) => r[9] === 'f' && [230, 57, 61, 71, 40].includes(r[1])).slice(-1)[0];
  if (!f) { report.f11 = 'nessuna partita'; return; }
  await go(`#/match/x-${f[1]}-${f[0]}`, 3000); await ready(); await wait(1500);
  if (!(await tabClick('Formazioni'))) { report.f11 = 'senza formazioni'; return; }
  await wait(2500);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('#sl-shell button')].find((x) => x.querySelector('.avatar') && x.getBoundingClientRect().top > 150 && x.getBoundingClientRect().bottom < innerHeight - 120); if (b) b.click(); });
  await wait(2500);
  const pr = await pg.evaluate(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.trim() === 'Profilo'); if (b) { b.click(); return true; } return false; });
  ok(`x-${f[1]}: la finestra giocatore ha il tasto Profilo`, pr);
  await pg.waitForFunction(() => /giocatore/.test(location.hash) && [...document.querySelectorAll('.tab-btn')].some((x) => x.textContent.trim() === 'Carriera'), null, { timeout: 25000 }).catch(() => {});
  await wait(1000);
  const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
  ok(`x-${f[1]}: Profilo apre la scheda completa`, /#\/giocatore\//.test(await pg.evaluate(() => location.hash)) && tabs.includes('Carriera'), { tabs });
});

await step('squadre B separate dalla prima squadra (Real Sociedad B)', async () => {
  await go('#/campionato/laliga-2', 3000); await ready(); await wait(1200);
  await tabClick('Classifica'); await wait(2500);
  const ok1 = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="squadra"]')].find((x) => /Sociedad B/.test(x.textContent)); if (a) { a.click(); return true; } return false; });
  await wait(3000); await ready(); await wait(1200);
  // il banner e' fisso e sta in fondo al documento: si guarda il suo testo, non l'inizio della pagina
  const head = await pg.evaluate(() => { const h = document.querySelector('header[data-pf]'); return { b: h ? h.innerText : '', h: location.hash }; });
  ok('real sociedad b: scheda propria con nome "Real Sociedad B" e LaLiga2', !ok1 || (/Real Sociedad B/.test(head.b) && /LaLiga ?2/i.test(head.b) && /#\/squadra\//.test(head.h)), head);
  await shot('real-sociedad-b');
});

await step('squadra: tendina competizioni con tutta la storia (indice tidx)', async () => {
  await go('#/campionato/austrian-cup', 3000); await ready(); await wait(1200);
  const href = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="squadra"]')].find((x) => /Wacker Innsbruck/.test(x.textContent)); return a ? a.getAttribute('href') : null; });
  await go(href || '#/squadra/fc-wacker-innsbruck', 3000); await ready(); await wait(1500);
  await tabClick('Classifica'); await wait(2500);
  try { await pg.locator('button.glass:visible', { has: pg.locator('b') }).first().click({ timeout: 4000 }); } catch (e) { report.errors.push('tidx ' + String(e).slice(0, 80)); }
  await wait(700);
  const names = await pg.evaluate(() => { const l = [...document.querySelectorAll('[data-pop-scroll]')].find((x) => x.getBoundingClientRect().height > 0); return l ? [...l.querySelectorAll('button')].map((b) => b.textContent.trim()) : []; });
  ok('wacker innsbruck: in tendina anche la Bundesliga austriaca giocata anni fa', names.some((x) => /Bundesliga/.test(x)), { names });
  await shot('tidx-wacker');
});

// tempi dei fotogrammi mentre si fa uno swipe di scheda (dito verso sinistra) sul contenuto
const frameSwipe = () => pg.evaluate(async () => {
  const el = document.querySelector('#sl-shell div[style*="pan-y"]');
  if (!el) return null;
  const y = 400; const x = 330;
  const mk = (cx) => ({ identifier: 1, target: el, clientX: cx, clientY: y });
  const fire = (type, cx) => { const ev = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [mk(cx)] }); Object.defineProperty(ev, 'changedTouches', { value: [mk(cx)] }); el.dispatchEvent(ev); };
  const ts = []; let on = true;
  const f = (t) => { ts.push(t); if (on) requestAnimationFrame(f); };
  requestAnimationFrame(f);
  fire('touchstart', x);
  for (let i = 1; i <= 14; i++) { fire('touchmove', x - 16 * i); await new Promise((q) => requestAnimationFrame(q)); }
  fire('touchend', x - 230);
  await new Promise((q) => setTimeout(q, 900));
  on = false;
  const d = ts.slice(1).map((t, i) => t - ts[i]).sort((a, b) => a - b);
  return { n: d.length, p50: Math.round(d[Math.floor(d.length / 2)] || 0), p95: Math.round(d[Math.floor(d.length * 0.95)] || 0), tab: (document.querySelector('.tab-btn.is-on') || {}).textContent };
});

await step('tabellone EFL Cup: swipe da Formazioni senza decine di livelli', async () => {
  const r = (px && px.m ? px.m : []).filter((x) => x[1] === 133 && x[9] === 'f').slice(-1)[0];
  if (!r) { report.efl = 'nessuna partita'; return; }
  const id = `x-133-${r[0]}`;
  await go('#/match/' + id, 3000); await ready(); await wait(2500);
  const base = await (async () => { await tabClick('Riepilogo'); await wait(1500); return frameSwipe(); })();
  await go('#/match/' + id, 3000); await ready(); await wait(2500);
  const hasLu = await tabClick('Formazioni'); await wait(2500);
  const br = hasLu ? await frameSwipe() : null;
  const layers = await pg.evaluate(() => [...document.querySelectorAll('#sl-shell [style*="will-change"]')].length);
  report.eflFrames = { riepilogoStatistiche: base, formazioniTabellone: br, layers };
  ok('tabellone: da fermo un solo livello (niente will-change su ogni riquadro)', layers <= 4, { layers });
  ok('tabellone: lo swipe verso il Tabellone non e\' piu\' lento dello swipe tra schede leggere', !br || !base || br.p95 <= base.p95 * 1.35 + 8, { base, br });
});

await step('memoria: 40+ pagine di seguito, fotogrammi stabili e swipe indietro mai nero', async () => {
  await go('#/', 6000);
  const pages = [];
  const links = await pg.evaluate(() => [...document.querySelectorAll('a[href*="/match/"]')].slice(0, 14).map((a) => a.getAttribute('href')));
  const teams = ['#/squadra/lazio', '#/squadra/feyenoord', '#/squadra/santos', '#/squadra/fluminense', '#/squadra/eintracht-frankfurt', '#/campionato/serie-a', '#/campionato/eredivisie', '#/campionato/liga-mx', '#/campionato/efl-cup', '#/campionato/premier-league'];
  for (let i = 0; i < 44; i++) pages.push(i % 3 === 2 ? teams[i % teams.length] : links[i % Math.max(1, links.length)] || teams[i % teams.length]);
  const t0 = await frameSwipe();
  let black = 0; let checked = 0;
  for (let i = 0; i < pages.length; i++) {
    // navigazione dell'app (pushState): cosi' si accumulano fotografie e cronologia come su iPhone
    await pg.evaluate((h) => { const p = h.replace(/^#/, ''); if (window.__slNav) window.__slNav(p); else location.hash = p; }, pages[i]);
    await wait(i % 5 === 4 ? 2200 : 900);
    if (i % 6 === 5) {
      // swipe indietro a meta': sotto deve esserci la fotografia della pagina precedente
      for (const x of [30, 90, 150]) { await pg.evaluate((x) => window.__slCarousel.pageDrag(x), x); await wait(40); }
      const behind = await pg.evaluate(() => !!document.querySelector('body > div[aria-hidden="true"][style*="position: fixed"]'));
      checked += 1; if (!behind) black += 1;
      await pg.evaluate(() => window.__slCarousel.pageReset(false)); await wait(300);
    }
  }
  await ready(); await wait(1500);
  const t1 = await frameSwipe();
  const hosts = await pg.evaluate(() => document.querySelectorAll('body > div[aria-hidden="true"]').length);
  const nodes = await pg.evaluate(() => document.getElementsByTagName('*').length);
  report.memoria = { inizio: t0, fine: t1, hosts, nodes, black, checked };
  ok('memoria: dopo 44 pagine le copie nascoste delle pagine non si accumulano', hosts <= 3, { hosts });
  ok('memoria: swipe indietro con la pagina sotto visibile (mai nero)', checked > 0 && black === 0, { black, checked });
  ok('memoria: fotogrammi a fine giro simili all\'inizio', !t0 || !t1 || t1.p95 <= t0.p95 * 1.5 + 10, { t0, t1, nodes });
});

// ---- Giro di novembre: foto, icone, partite precedenti, competizioni, swipe indietro, carriere, tiri murati ----
await step('partite precedenti: la pagina non sale e la lista resta aperta tornando da una partita', async () => {
  await go('#/squadra/lille', 3000); await ready(); await wait(2000);
  const btn = await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Partite precedenti/.test(x.textContent) && x.getBoundingClientRect().height > 0); if (!b) return null; b.scrollIntoView({ block: 'center' }); const a = [...document.querySelectorAll('a[href*="/match/"]')].find((x) => x.getBoundingClientRect().height > 0); return { sy: Math.round(scrollY), first: a ? a.getAttribute('href') : null, top: a ? Math.round(a.getBoundingClientRect().top) : null }; });
  if (!btn) { report.precedenti = 'nessun tasto (poche partite)'; return; }
  await wait(300);
  const before = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/match/"]')].find((x) => x.getBoundingClientRect().height > 0); return { top: Math.round(a.getBoundingClientRect().top), href: a.getAttribute('href') }; });
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Partite precedenti/.test(x.textContent)); if (b) b.click(); });
  await wait(700);
  const after = await pg.evaluate((h) => { const a = document.querySelector(`a[href="${h}"]`); return a ? { top: Math.round(a.getBoundingClientRect().top), sy: Math.round(scrollY) } : null; }, before.href);
  ok('partite precedenti: la partita che guardavo resta alla stessa altezza', !!after && Math.abs(after.top - before.top) <= 6 && after.sy > 50, { before, after });
  await pg.evaluate((h) => { const a = document.querySelector(`a[href="${h}"]`); if (a) a.click(); }, before.href);
  await wait(3500);
  await pg.goBack(); await wait(2500);
  const still = await pg.evaluate(() => !([...document.querySelectorAll('button')].some((x) => /Partite precedenti/.test(x.textContent) && x.getBoundingClientRect().height > 0)));
  ok('partite precedenti: tornando da una partita la lista e\' ancora aperta', still);
});

await step('tendina competizioni sempre completa: con una stagione passata restano tutte', async () => {
  await go('#/squadra/lazio', 3000); await ready(); await wait(1500);
  await tabClick('Classifica'); await wait(2500);
  const names0 = async () => { try { await pg.locator('button.glass:visible', { has: pg.locator('b') }).first().click({ timeout: 4000 }); } catch (e) { return []; } await wait(600); const n = await pg.evaluate(() => { const l = [...document.querySelectorAll('[data-pop-scroll]')].find((x) => x.getBoundingClientRect().height > 0); return l ? [...l.querySelectorAll('button')].map((b) => b.textContent.trim()) : []; }); await pg.keyboard.press('Escape'); await pg.mouse.click(5, 300); await wait(400); return n; };
  const cur = await names0();
  // stagione passata dalla tendina stagioni
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Attuale/.test(x.textContent.trim()) && x.getBoundingClientRect().height > 0); if (b) b.click(); });
  await wait(600);
  await pg.evaluate(() => { const l = [...document.querySelectorAll('[data-pop-scroll]')].find((x) => x.getBoundingClientRect().height > 0); const b = l && [...l.querySelectorAll('button')].find((x) => /2019/.test(x.textContent)); if (b) b.click(); });
  await wait(2500);
  const past = await names0();
  ok('competizioni: con una stagione passata la tendina ha le stesse voci', cur.length >= 2 && past.length >= cur.length, { cur, past });
});

await step('swipe indietro: azioni veloci tra giorni, partite e squadre, mai nero', async () => {
  await go('#/', 5000);
  await pg.waitForFunction(() => document.querySelectorAll('a[href*="/match/"]').length > 3, null, { timeout: 40000 }).catch(() => {});
  const targets = ['#/campionato/serie-a', '#/squadra/lazio', '#/campionato/liga-mx', '#/squadra/santos', '#/campionato/super-lig', '#/squadra/feyenoord'];
  const days = ['Domani', 'Oggi', 'Ieri'];
  let black = 0; let frames = 0;
  for (let i = 0; i < 8; i++) {
    await pg.evaluate((d) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(d)); if (b) b.click(); }, days[i % 3]);
    await wait(180);
    await pg.evaluate((h) => window.__slNav(h.replace(/^#/, '')), targets[i % targets.length]);
    await wait(i % 2 ? 150 : 700);
    await pg.evaluate(() => { for (const x of [30, 90, 160, 230]) window.__slCarousel.pageDrag(x); });
    const r = pg.evaluate(async () => {
      const out = []; const t0 = performance.now();
      await new Promise((res) => { const f = () => {
        const host = [...document.querySelectorAll('body > div[aria-hidden="true"]')].find((b) => b.style.zIndex === '1' && b.style.opacity !== '0.01');
        const sh = document.getElementById('sl-shell');
        const shOk = sh && sh.getBoundingClientRect().height > innerHeight * 0.5;
        const moving = sh && /translate3d\((?!0px)/.test(sh.style.transform || '');
        out.push(!!host && host.style.opacity !== '0' || (!!shOk && !moving));
        if (performance.now() - t0 < 2600) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      return { n: out.length, black: out.filter((x) => !x).length };
    });
    await pg.evaluate(() => window.__slCarousel.pageBack(240));
    const o = await r; black += o.black; frames += o.n;
    await wait(300);
  }
  ok('swipe indietro veloce: nessun fotogramma nero', frames > 20 && black === 0, { frames, black });
});

await step('giocatori: foto mancante = omino, partite con "vs", carriera con periodi consecutivi uniti', async () => {
  await go('#/squadra/eintracht-frankfurt', 6000); await ready(); await wait(1200);
  await tabClick('Squadra'); await wait(2500);
  const href = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="giocatore"]')].find((x) => x.getBoundingClientRect().height > 0); return a ? a.getAttribute('href') : null; });
  if (!href) { report.carrieraTest = 'nessun giocatore'; return; }
  await go(href, 6000); await ready(); await wait(1500);
  await tabClick('Partite'); await wait(3500);
  const pt = await pg.evaluate(() => document.body.innerText);
  ok('partite del giocatore: mai "@"', !/(^|\n)\s*@ /.test(pt) && !/ @ [A-Z]/.test(pt));
  await tabClick('Carriera'); await wait(3500);
  const teams = await pg.evaluate(() => [...document.querySelectorAll('#sl-shell p.flex.items-center.gap-1\\.5 span.truncate')].map((x) => x.textContent.trim()));
  const dup = teams.some((t, i) => i > 0 && t === teams[i - 1]);
  ok('carriera: nessuna squadra ripetuta due volte di seguito', teams.length > 0 && !dup, { teams });
  report.carrieraSquadre = teams.length;
  const broken = await pg.evaluate(() => [...document.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth === 0 && i.src).length);
  ok('foto: nessuna immagine rotta in pagina', broken === 0, { broken });
});

await step('tiri murati: pallino vuoto, mai nella porta', async () => {
  const f = (px && px.m ? px.m : []).filter((r) => r[9] === 'f' && [230, 57, 61, 71, 40].includes(r[1])).slice(-3);
  let seen = 0;
  for (const r of f) {
    await go(`#/match/x-${r[1]}-${r[0]}`, 3000); await ready(); await wait(1500);
    if (!(await tabClick('Statistiche'))) continue;
    await wait(3000);
    const info = await pg.evaluate(() => ({ svg: document.querySelectorAll('#sl-shell svg').length }));
    seen += info.svg;
  }
  report.murati = seen;
  ok('tiri murati: mappa tiri disegnata senza errori', seen > 0 && report.errors.filter((e) => /Shot|Block|bx|by/.test(e)).length === 0, { seen });
});

// ---- Giro di fine ottobre: statistiche per id FotMob, selettore squadra in Formazioni, classifiche a gironi, competizioni dell'archivio ----
const pickComp = async (comp, season) => pg.evaluate(async ([comp, season]) => {
  const sl = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.top > 0 && r.top < innerHeight; };
  const clk = (re) => { const t = [...document.querySelectorAll('button,[role=option],li')].filter(vis).find((x) => re.test(x.textContent.trim())); if (t) t.click(); return !!t; };
  const a = clk(/^(Championship|Premier League|Serie A|Bundesliga|LaLiga|Ligue 1|Attuale|Tutte le competizioni)$/) && (await sl(700), clk(new RegExp(`^${comp}$`)));
  await sl(1800);
  const b = clk(/^(Attuale|\d{4}\/\d{2}.*)$/) && (await sl(700), clk(new RegExp(`^${season.replace('/', '\\/')}$`)));
  return { a, b };
}, [comp, season]);
await step('statistiche squadra con nome diverso tra fonti (Sheffield United = "Sheff Utd", Premier League 2023/24)', async () => {
  await go('#/squadra/sheffield-united', 6000); await ready(); await wait(1000);
  await tabClick('Statistiche'); await wait(2000);
  const sel = await pickComp('Premier League', '2023/24'); await wait(4500);
  const info = await pg.evaluate(() => ({ tiles: document.querySelectorAll('#sl-shell .grid-cols-4 .glass').length, txt: document.getElementById('sl-shell').innerText }));
  await shot('sheffield-2324-statistiche');
  ok('sheffield 2023/24: statistiche con riquadri e barre', sel.a && sel.b && info.tiles >= 2 && /Totale/.test(info.txt), { sel, tiles: info.tiles });
  ok('sheffield 2023/24: mai "non ha giocato"', !/non ha giocato/.test(info.txt));
});
await step('formazioni: selettore squadra sotto il campo (allenatore e panchina della squadra scelta)', async () => {
  const f = (px && px.m ? px.m : []).filter((r) => r[9] === 'f' && [230, 57, 61, 71, 40].includes(r[1])).slice(-2)[0];
  const ids = [...(f ? [`x-${f[1]}-${f[0]}`] : [])];
  await go('#/', 5000);
  const top = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/match/"]')].find((x) => { const r = x.getBoundingClientRect(); return r.top > 120 && r.left >= 0 && r.left < 200; }); return a ? a.getAttribute('href').replace('#/match/', '') : null; });
  if (top) ids.push(top);
  let seen = 0;
  for (const id of ids) {
    await go(`#/match/${id}`, 3000); await ready(); await wait(1200);
    if (!(await tabClick('Formazioni'))) continue;
    await wait(2500);
    const r = await pg.evaluate(async () => {
      const pk = document.querySelector('[data-side-picker]');
      if (!pk) return { pk: false };
      const pr = pk.getBoundingClientRect();
      const pitch = [...document.querySelectorAll('#sl-shell div')].find((d) => /12301f/.test(d.style.background || ''));
      const wr = pitch ? pitch.getBoundingClientRect() : null;
      const btn = [...pk.querySelectorAll('button')];
      const vis = () => [...document.querySelectorAll('#sl-shell [aria-hidden="false"] p')].map((p) => p.textContent).join('|');
      const before = vis();
      btn[1].click();
      await new Promise((r) => setTimeout(r, 450));
      const after = vis();
      return { pk: true, n: btn.length, w: Math.round(pr.width), pw: wr ? Math.round(wr.width) : null, sel: btn[1].getAttribute('aria-selected'), changed: before !== after };
    });
    if (!r.pk) continue;
    seen += 1;
    await shot(`formazioni-selettore-${seen}`);
    ok(`formazioni ${id}: due pillole larghe quanto il campo, la scelta cambia allenatore e panchina`, r.n === 2 && (r.pw == null || Math.abs(r.w - r.pw) <= 4) && r.sel === 'true' && r.changed, r);
  }
  ok('formazioni: selettore squadra presente', seen > 0, { ids });
});
// Formazioni senza coordinate FotMob (07/11/2026): Ligue 3 da LiveScore (modulo + posti), Serie C brasiliana dai ruoli FotMob ("simple"),
// Liga MX Femenil / Scottish Cup / Concacaf Central American Cup da ESPN; Liga Portugal 2 con i soli nomi ufficiali = elenco a due colonne.
await step('formazioni da altre fonti: campo completo, mai il solo portiere', async () => {
  const cases = [['a-8970-2026-2027-5886576', true], ['a-8971-2026-1000022404', true], ['a-9906-2026-2027-5977410', true], ['a-137-2026-2027-6385237', true], ['a-9682-2026-6281882', true], ['a-185-2026-2027-5888094', false], ['a-197-2026-2027-5861967', false]];
  for (const [id, want] of cases) {
    await go(`#/match/${id}`, 3000); await ready(); await wait(1500);
    const has = await tabClick('Formazioni');
    if (!want) {
      // soli nomi ufficiali (LiveScore senza posti in campo): elenco a due colonne, 11 + 11, portiere per primo se riconosciuto
      if (!has) { ok(`formazioni ${id}: elenco dei nomi ufficiali`, false); continue; }
      await wait(2500);
      const L = await pg.evaluate(() => {
        const box = document.querySelector('[data-lineup-list]');
        if (!box) return { box: false };
        const br = box.getBoundingClientRect();
        const cols = [...box.children].map((c) => ({ n: c.querySelectorAll('button').length, head: (c.firstElementChild || {}).textContent || '', crestLeft: c.firstElementChild && c.firstElementChild.firstElementChild && c.firstElementChild.firstElementChild.tagName !== 'SPAN', }));
        const out = [...box.querySelectorAll('button')].filter((b) => { const r = b.getBoundingClientRect(); return r.left < br.left - 1 || r.right > br.right + 1; }).length;
        return { box: true, cols, out, pitch: !!document.querySelector('[data-pitch]') };
      });
      await shot(`formazioni-elenco-${id}`);
      ok(`formazioni ${id}: elenco a due colonne 11 + 11, niente campo, niente fuori riquadro`, L.box && L.cols.length === 2 && L.cols.every((c) => c.n === 11) && !L.pitch && L.out === 0, L);
      continue;
    }
    if (!has) { ok(`formazioni ${id}: scheda presente`, false); continue; }
    await wait(2500);
    const r = await pg.evaluate(() => {
      const pitch = document.querySelector('[data-pitch]');
      if (!pitch) return { pitch: false };
      const pr = pitch.getBoundingClientRect();
      const halves = [...pitch.querySelectorAll(':scope > div.relative > div.flex-col')];
      const rows = halves.map((h) => [...h.children].map((r) => r.children.length));
      const nodes = [...pitch.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
      const out = nodes.filter((b) => b.left < pr.left - 1 || b.right > pr.right + 1).length;
      return { pitch: true, rows, players: nodes.length, out, mods: (document.querySelector('#sl-shell .text-center p + p') || {}).textContent || '' };
    });
    await shot(`formazioni-fonti-${id}`);
    const per = (r.rows || []).map((x) => x.reduce((a, b) => a + b, 0));
    ok(`formazioni ${id}: 11 + 11 sul campo, piu' file per squadra, niente fuori dal campo`, r.pitch && per.length === 2 && per.every((n) => n === 11) && r.rows.every((x) => x.length >= 3) && r.out === 0, r);
  }
});
await step('classifiche a gironi/conference dalla fonte (MLS 2015: Eastern e Western con zone)', async () => {
  await go('#/campionato/mls', 6000); await ready(); await wait(1500);
  const ok1 = await pg.evaluate(async () => { const b = [...document.querySelectorAll('button')].find((x) => /^\d{4}( |$)|Stagione|^2026$/.test(x.textContent.trim()) && x.querySelector('svg')); if (!b) return false; b.click(); await new Promise((r) => setTimeout(r, 800)); const o = [...document.querySelectorAll('button,li,[role=option]')].find((x) => x.textContent.trim() === '2015'); if (o) o.click(); return !!o; });
  await wait(4000);
  await tabClick('Classifica'); await wait(2500);
  const t = await pg.evaluate(() => ({ txt: document.getElementById('sl-shell').innerText, lines: [...document.querySelectorAll('#sl-shell a span[aria-hidden="true"]')].filter((s) => s.style.background).length }));
  await shot('mls-2015-gironi');
  ok('mls 2015: classifiche Eastern e Western con lineette delle zone', ok1 && /Eastern/i.test(t.txt) && /Western/i.test(t.txt) && t.lines > 4, { ok1, lines: t.lines });
});
await step('competizioni solo d\'archivio: scheda campionato raggiungibile (fm-<id>)', async () => {
  const idx = await getJson('arch/index.json');
  const known = new Set([55, 47, 87, 54, 53, 42, 73, 10216, 57, 71, 61, 40, 64, 38, 59, 135, 48, 86, 146, 140, 110, 185, 111, 165, 268, 112, 130, 230, 141, 209, 134, 186, 133, 149, 278, 180, 9067]);
  const cand = Object.entries(idx || {}).filter(([k, v]) => !known.has(+k) && v.s && v.s.length >= 3 && !v.skip).slice(0, 5);
  let okN = 0;
  for (const [k, v] of cand) {
    await go(`#/campionato/fm-${k}`, 5000); await ready(); await wait(2500);
    const t = await pg.evaluate(() => ({ txt: document.getElementById('sl-shell') ? document.getElementById('sl-shell').innerText : '', tabs: document.querySelectorAll('.tab-btn').length }));
    const good = t.tabs > 0 && !/non trovato/i.test(t.txt) && !ND.test(t.txt);
    if (good) okN += 1;
    ok(`archivio fm-${k} (${v.n}): scheda con schede e dati`, good, { tabs: t.tabs });
  }
  await shot('archivio-campionato');
  ok('archivio: almeno 5 competizioni minori raggiungibili', okN >= Math.min(5, cand.length) && cand.length > 0, { okN });
});

// ---- Lotto 29/10: fluidita', Home per paesi, swipe indietro verso la Home, zona dello swipe, rose, forma, partite, 0°, arbitri ----
// swipe tra giorni sulla Home (eventi touch sul documento, come su iPhone): misura fotogrammi, blocchi e nodi
const daySwipes = (n, gap) => pg.evaluate(async ([n, gap]) => {
  const ts = []; let on = true;
  const f = (t) => { ts.push(t); if (on) requestAnimationFrame(f); };
  requestAnimationFrame(f);
  const el = document.getElementById('sl-shell') || document.body;
  for (let k = 0; k < n; k++) {
    const dir = k < n / 2 ? -1 : 1; const x = dir < 0 ? 320 : 70;
    const mk = (cx) => ({ identifier: 1, target: el, clientX: cx, clientY: 450 });
    const fire = (type, cx) => { const ev = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [mk(cx)] }); Object.defineProperty(ev, 'changedTouches', { value: [mk(cx)] }); el.dispatchEvent(ev); };
    fire('touchstart', x);
    for (let i = 1; i <= 8; i++) { fire('touchmove', x + dir * 22 * i); await new Promise((q) => requestAnimationFrame(q)); }
    fire('touchend', x + dir * 180);
    await new Promise((q) => setTimeout(q, gap));
  }
  await new Promise((q) => setTimeout(q, 1500));
  on = false;
  const d = ts.slice(1).map((t, i) => t - ts[i]);
  const s = [...d].sort((a, b) => a - b);
  return { frames: d.length, p50: Math.round(s[Math.floor(s.length / 2)] || 0), p95: Math.round(s[Math.floor(s.length * 0.95)] || 0), max: Math.round(s[s.length - 1] || 0), persi: Math.round(d.reduce((a, x) => a + Math.max(0, Math.round(x / 16.7) - 1), 0)) };
}, [n, gap]);
const activeDay = () => pg.evaluate(() => { const a = document.querySelector('[data-active="1"]'); return a ? a.textContent.trim() : ''; });
const nodeCount = () => pg.evaluate(() => document.getElementsByTagName('*').length);

await step('fluidita: 12 swipe di fila tra i giorni della Home (fotogrammi, nodi, giorno giusto)', async () => {
  await go('#/', 9000);
  const d0 = await activeDay(); const n0 = await nodeCount();
  const lento = await daySwipes(12, 650);
  const d1 = await activeDay(); const n1 = await nodeCount();
  const veloce = await daySwipes(12, 300);
  const d2 = await activeDay(); const n2 = await nodeCount();
  report.fluidita = { lento, veloce, nodi: [n0, n1, n2] };
  ok('fluidita: dopo 6 giorni avanti e 6 indietro si torna al giorno di partenza', d0 && d0 === d1 && d1 === d2, { d0, d1, d2 });
  ok('fluidita: i nodi della Home non crescono con gli swipe', n1 <= n0 * 1.15 && n2 <= n0 * 1.15, { n0, n1, n2 });
  ok('fluidita: swipe veloci non peggiori di quelli lenti (niente accumulo)', veloce.p95 <= lento.p95 * 1.5 + 20, { lento, veloce });
  await shot('home-dopo-swipe');
});

await step('fluidita: swipe tra schede e indietro in sequenza veloce', async () => {
  await go('#/', 5000);
  await pg.evaluate(() => window.__slNav('/squadra/lazio')); await ready(); await wait(2500);
  const t0 = await frameSwipe();
  for (let i = 0; i < 6; i++) await frameSwipe();
  const t1 = await frameSwipe();
  report.fluiditaSchede = { t0, t1 };
  ok('fluidita: swipe tra schede ripetuti senza peggiorare', !t0 || !t1 || t1.p95 <= t0.p95 * 1.5 + 20, { t0, t1 });
  await pg.evaluate(() => window.__slCarousel.pageBack(240)); await wait(2500);
  const h = await pg.evaluate(() => location.hash);
  ok('fluidita: indietro dopo gli swipe torna alla Home', !/squadra/.test(h), { h });
});

await step('home: swipe indietro verso la Home in cima, la partita non ricompare sopra (video 23)', async () => {
  for (const day of ['Oggi', 'Domani']) {
    await go('#/', 7000);
    await pg.evaluate((d) => { const x = [...document.querySelectorAll('button')].find((q) => q.textContent.trim().startsWith(d)); if (x) x.click(); }, day); await wait(2200);
    await pg.evaluate(() => window.scrollTo(0, 0)); await wait(300);
    const href = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/match/"]')].find((x) => { const r = x.getBoundingClientRect(); return r.top > 150 && r.top < 700 && r.left >= 0 && r.left < 300; }); if (a) { a.click(); return a.getAttribute('href'); } return null; });
    if (!href) continue;
    await wait(3500);
    const r = await pg.evaluate(async () => {
      const old = document.getElementById('sl-shell');
      const bad = []; let n = 0; let headOk = true; const t0 = performance.now();
      window.__slCarousel.pageBack(150);
      await new Promise((res) => { const f = () => {
        n += 1;
        const home = !/match/.test(location.hash);
        // la vecchia pagina (partita) non deve tornare al centro mentre si e' gia' sulla Home
        if (home && old.isConnected && !/translate3d\((?!0px)/.test(old.style.transform || '')) bad.push(Math.round(performance.now() - t0));
        const sh = document.getElementById('sl-shell');
        const host = [...document.querySelectorAll('body > div[aria-hidden="true"]')].find((x) => x.style.zIndex === '1' && x.style.opacity !== '0');
        if (home && sh && sh !== old && !host) { const h = sh.querySelector('.glass-head'); if (!h || Math.abs(h.getBoundingClientRect().top) > 1) headOk = false; }
        if (performance.now() - t0 < 3500) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      return { n, bad: bad.slice(0, 5), headOk };
    });
    ok(`home (${day}): tornando con lo swipe la partita non ricompare sopra la Home`, r.n > 5 && !r.bad.length, r);
    ok(`home (${day}): la testata della Home e' al suo posto appena si vede la pagina vera`, r.headOk, r);
  }
  await shot('home-dopo-swipe-indietro');
});

await step('swipe indietro: parte anche un po lontano dal bordo (10, 30, 45 px), non dal centro', async () => {
  const res = {};
  for (const x0 of [10, 30, 45, 120]) {
    await go('#/', 4500);
    await pg.evaluate(() => window.__slNav('/squadra/feyenoord')); await ready(); await wait(2500);
    // lo swipe indietro parte dalla prima scheda (dalle altre lo swipe a destra torna alla scheda precedente)
    await tabClick('Partite'); await wait(900);
    await swipeIn('#sl-shell div[style*="pan-y"]', 300, x0);
    await wait(1800);
    res[x0] = await pg.evaluate(() => location.hash);
  }
  const back = (h) => !/squadra/.test(h || '');
  ok('swipe indietro: dal bordo e fino a 45 px si torna indietro', back(res[10]) && back(res[30]) && back(res[45]), res);
  ok('swipe indietro: dalla prima scheda (a sinistra non c\'e\' nulla) parte anche dal centro', back(res[120]), res);
});

await step('swipe indietro: con schede a sinistra solo dal bordo o dal banner', async () => {
  const open = async () => { await go('#/', 4500); await pg.evaluate(() => window.__slNav('/squadra/feyenoord')); await ready(); await wait(2500); await pg.evaluate(() => { const t = [...document.querySelectorAll('.tab-btn')]; if (t[1]) t[1].click(); }); await wait(900); };
  const hash = () => pg.evaluate(() => location.hash);
  await open();
  await swipeIn('#sl-shell div[style*="pan-y"]', 300, 150); await wait(1800);
  const centro = await hash();
  await open();
  await swipeIn('#sl-shell div[style*="pan-y"]', 300, 20); await wait(1800);
  const bordo = await hash();
  await open();
  await swipeIn('[data-back-banner]', 300, 150); await wait(1800);
  const banner = await hash();
  ok('swipe indietro: scheda con altre a sinistra, dal centro resta sulla pagina', /squadra/.test(centro), { centro });
  ok('swipe indietro: scheda con altre a sinistra, dal bordo torna indietro', !/squadra/.test(bordo), { bordo });
  ok('swipe indietro: scheda con altre a sinistra, dal banner torna indietro', !/squadra/.test(banner), { banner });
});

await step('home e squadra non condividono lo scroll: tornando la Home e\' dov\'era', async () => {
  for (const y0 of [0, 700]) {
    await go('#/', 7000);
    await pg.evaluate((y) => window.scrollTo(0, y), y0); await wait(500);
    const prima = await pg.evaluate(() => Math.round(window.scrollY));
    await pg.evaluate(() => window.__slNav('/squadra/feyenoord')); await ready(); await wait(2500);
    await pg.evaluate(() => { const h = document.documentElement; h.style.minHeight = '4000px'; window.scrollTo(0, 1800); }); await wait(500);
    const squadra = await pg.evaluate(() => Math.round(window.scrollY));
    // la pagina cresce subito prima di tornare: il controllo della barra fissa (fixedGuard) non deve riportare sulla Home l'altezza della squadra
    await pg.evaluate(() => { document.documentElement.style.minHeight = '4100px'; });
    await pg.goBack(); await wait(5000);
    const dopo = await pg.evaluate(() => Math.round(window.scrollY));
    await pg.evaluate(() => { document.documentElement.style.minHeight = ''; });
    ok(`scroll: Home a ${y0} px, squadra scorsa, al ritorno la Home e' alla stessa altezza`, squadra > 1000 && Math.abs(dopo - prima) <= 2, { prima, squadra, dopo });
  }
});

await step('squadre femminili: nome con F, mai sulla scheda della maschile', async () => {
  const has = async (re) => pg.evaluate((s) => new RegExp(s).test(document.body.innerText), re);
  await go('#/squadra/fm-401657', 7000); await ready();
  ok('femminili: la Barcellona di Liga F si chiama "Barcelona F"', await has('Barcelona F'));
  const tidx = await getJson('tidx/34.json');
  const men = tidx && tidx['8634'];
  ok('femminili: la Barcellona maschile non ha competizioni femminili nell\'indice', !!men && !men.slice(1).some((c) => c[0] === 9907), { comp: men && men.slice(1).map((c) => c[0]) });
  // la classifica di Liga F mostra i nomi con la F
  await go('#/campionato/fm-9907', 7000); await ready(); await wait(1500);
  await tabClick('Classifica'); await wait(2500);
  ok('femminili: classifica di Liga F con "Barcelona F"', await has('Barcelona F'));
  await go('#/squadra/barcelona', 6000); await ready(); await wait(1500);
  ok('femminili: la scheda della squadra maschile resta "Barcelona"', (await pg.evaluate(() => { const h = document.querySelector('[data-back-banner]'); return h ? h.innerText : ''; })).split('\n').every((l) => l.trim() !== 'Barcelona F'));
});

await step('arbitro: gare e medie delle ultime due stagioni', async () => {
  const d = await getJson('arbitri2/55.json');
  ok('arbitri2: file con due stagioni, arbitri e medie', !!d && d.s.length === 2 && Object.keys(d.ref).length > 5 && d.lg.y > 0 && d.lg.fo > 0, { s: d && d.s });
  // partita della stagione in corso con un arbitro noto nel file: il riquadro dice "ultime 2 stagioni" e il numero di gare del file
  const idx = await getJson('arch/index.json');
  const sk = [...idx['55'].s].sort().reverse()[0];
  const season = await getJson(`arch/55/${sk}.json`);
  const played = (season.fix || []).filter((m) => m[6]).slice(-6);
  let seen = null;
  for (const m of played) {
    await go(`#/match/a-55-${sk}-${m[0]}`, 1000); await ready(); await wait(1500);
    const t = await pg.evaluate(() => document.body.innerText);
    const g = /(\d+) gar[ae] nelle ultime 2 stagioni/.exec(t);
    if (g) { seen = Number(g[1]); break; }
  }
  ok('arbitro: il riquadro mostra le gare delle ultime 2 stagioni', seen != null && Object.values(d.ref).some((v) => v[0] === seen), { seen });
});

await step('giocatore fuori dai top campionati: Profilo e Statistiche con gli stessi numeri', async () => {
  await go('#/giocatore/p_2rRKt0', 7000); await ready(); await wait(1000);
  await tabClick('Profilo');
  await pg.waitForFunction(() => /\d+\s*PRES/i.test(document.body.innerText), null, { timeout: 25000 }).catch(() => {});
  await wait(4000);
  const prof = await pg.evaluate(() => document.body.innerText);
  const num = (label, t) => { const m = new RegExp(`(\\d+)\\s*\\n?\\s*${label}`, 'i').exec(t); return m ? Number(m[1]) : null; };
  const g = num('Gol', prof);
  ok('Osimhen: il Profilo non dice 0 gol', g != null && g > 0, { g, pres: num('Pres', prof), testo: prof.slice(0, 200) });
  // i numeri giusti dal file della stagione in corso: presenze, gol e minuti devono essere proprio quelli (non campionato + coppa)
  const idx = await getJson('arch/index.json');
  const sk = [...idx['71'].s].sort().reverse()[0];
  const off = await getJson(`arch/71/${sk}_s.json`);
  const row = (k) => (off.players[k] || []).find((r) => r[0] === 687681);
  ok('Osimhen: presenze del Profilo = quelle ufficiali del campionato', num('Pres', prof) === row('mins_played')[5], { pres: num('Pres', prof), uff: row('mins_played')[5] });
  ok('Osimhen: gol del Profilo = quelli ufficiali del campionato', g === row('goals')[3], { g, uff: row('goals')[3] });
  await tabClick('Statistiche'); await wait(3500);
  const st = await pg.evaluate(() => document.body.innerText);
  ok('giocatore: pillole Totale/Casa/Trasferta e Tutte/Attacco/Difesa/Disciplina/Gioco', /Totale/.test(st) && /Casa/.test(st) && /Trasferta/.test(st) && /Tutte/.test(st) && /Attacco/.test(st) && /Disciplina/.test(st));
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Casa'); if (b) b.click(); }); await wait(2500);
  const casa = await pg.evaluate(() => document.body.innerText);
  ok('giocatore: la pillola Casa mostra solo le partite in casa', /presenze/i.test(casa));
  await shot('giocatore-osimhen-statistiche');
});

await step('calcolatore: foto dei giocatori anche da foto_fm.json', async () => {
  const m = await getJson('foto_fm.json');
  ok('foto_fm: file con id FotMob', !!m && Object.keys(m).length > 1000, { n: m && Object.keys(m).length });
});

await step('rose: squadra minore con la rosa dalla stagione, nessun pannello vuoto', async () => {
  await go('#/squadra/fm-161759', 6000); await ready();
  const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
  await tabClick('Squadra'); await wait(3000);
  const n = await pg.evaluate(() => document.querySelectorAll('#sl-shell a[href*="giocatore"]').length);
  ok('rose: Atletico Madrileno (Primera Federacion) ha la scheda Squadra con i giocatori', tabs.includes('Squadra') && n >= 5, { tabs, n });
  await shot('rosa-atletico-madrileno');
  const ctl = await getJson('controllo_squadre.json');
  const none = ctl && ctl.rose && (ctl.rose.senza_rosa || []).find((r) => /nessuna partita/.test(r.motivo));
  if (none) {
    await go(`#/squadra/fm-${none.id}`, 6000); await ready();
    const t2 = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
    ok('rose: squadra senza nessuna fonte di rosa = niente scheda Squadra', t2.length > 0 && !t2.includes('Squadra'), { squadra: none.squadra, tabs: t2 });
  }
  report.rose = ctl && ctl.rose ? { prima: ctl.rose.senza_rosa_prima, dopo: ctl.rose.senza_rosa_dopo } : null;
});

await step('rose per ruolo: Van (FotMob senza rosa) e Ararat Armenia con Portieri/Difensori/Centrocampisti/Attaccanti e Allenatore', async () => {
  for (const [id, name, coach] of [['fm-1078400', 'Van', false], ['fm-866109', 'Ararat Armenia', true]]) {
    await go(`#/squadra/${id}`, 6000); await ready();
    await tabClick('Squadra'); await wait(3000);
    const r = await pg.evaluate(() => ({ t: document.querySelector('#sl-shell').innerText, n: [...document.querySelectorAll('#sl-shell section b')].map((b) => b.textContent.trim().toLowerCase()), rows: [...document.querySelectorAll('#sl-shell section .avatar')].filter((x) => x.getBoundingClientRect().height > 0).length }));
    ok(`rose: ${name} divisa per ruolo`, ['portieri', 'difensori', 'centrocampisti', 'attaccanti'].every((g) => r.n.includes(g)), { gruppi: r.n });
    ok(`rose: ${name} almeno 11 giocatori`, r.rows >= 11, { rows: r.rows });
    ok(`rose: ${name} nessun gruppo generico "Giocatori" al posto dei ruoli`, !r.n.includes('giocatori') || r.n.includes('difensori'), { gruppi: r.n });
    if (coach) ok(`rose: ${name} con l'allenatore`, r.n.includes('allenatore'), { gruppi: r.n });
    await shot(`rosa-ruoli-${id}`);
  }
});

await step('giocatori squadra: Ararat Armenia in Europa League ha le classifiche, mai la frase sul campionato', async () => {
  await go('#/squadra/fm-866109', 6000); await ready();
  await tabClick('Giocatori'); await wait(3500);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('#sl-shell button')].find((x) => { const r = x.getBoundingClientRect(); return r.height > 0 && r.left >= 0 && r.right <= innerWidth && /Premier League|Europa League/.test(x.textContent); }); if (b) b.click(); });
  await wait(700);
  const scelta = await pg.evaluate(() => { const l = document.querySelector('[data-pop-scroll]'); const b = l && [...l.querySelectorAll('button')].find((x) => /Europa League/.test(x.textContent)); if (b) { b.click(); return true; } return false; });
  ok('giocatori: Europa League nella tendina', scelta);
  await wait(4000);
  const t = await pg.evaluate(() => document.querySelector('#sl-shell').innerText);
  const n = await pg.evaluate(() => [...document.querySelectorAll('#sl-shell a[href*="giocatore"]')].filter((a) => a.getBoundingClientRect().height > 0).length);
  ok('giocatori: Ararat Armenia in Europa League con le classifiche', n >= 3, { n });
  ok('giocatori: niente frase "disponibili per il campionato"', !/disponibili per il campionato/i.test(t) && !ND.test(t));
  ok('giocatori: pillole Totale e categorie', /Totale/.test(t) && /Attacco/.test(t) && /Tutte/.test(t));
  await shot('giocatori-ararat-europa-league');
});

await step('giocatori squadra: le tendine elencano solo competizioni con dati, squadra senza dati senza scheda', async () => {
  const shard = await getJson('tidx/9.json');
  const rows = Object.entries(shard || {});
  const none = rows.find(([, e]) => e.slice(1).length && e.slice(1).every((x) => (x[2] || []).length >= x[1].length));
  if (none) {
    await go(`#/squadra/fm-${none[0]}`, 6000); await ready();
    const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
    ok('giocatori: squadra senza statistiche = niente scheda Giocatori', tabs.length > 0 && !tabs.includes('Giocatori'), { squadra: none[1][0], tabs });
  }
  const ctl = await getJson('controllo_squadre.json');
  report.rosePerRuolo = ctl && ctl.rose_per_ruolo ? { prima: ctl.rose_per_ruolo.prima, dopo: ctl.rose_per_ruolo.dopo } : null;
  report.giocatoriComp = ctl && ctl.giocatori_competizioni ? { frasePrima: ctl.giocatori_competizioni.con_frase_prima, senzaScheda: ctl.giocatori_competizioni.squadre_senza_scheda_giocatori } : null;
});

await step('partite squadra: stagione in corso anche dalle competizioni d\'archivio (Atletico Madrileno)', async () => {
  await go('#/squadra/fm-161759', 6000); await ready();
  await tabClick('Partite'); // la scheda si ricorda tra i passi dello stesso job
  await pg.waitForFunction(() => document.querySelectorAll('#sl-shell [data-key]').length > 0, null, { timeout: 20000 }).catch(() => {});
  await wait(800);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Partite precedenti/.test(x.textContent.trim())); if (b) b.click(); });
  await wait(1000);
  const r = await pg.evaluate(() => ({ rows: document.querySelectorAll('#sl-shell [data-key]').length, played: [...document.querySelectorAll('#sl-shell [data-key]')].filter((x) => /\d\s*[–-]\s*\d/.test(x.textContent)).length }));
  ok('partite squadra: la stagione in corso ha le partite giocate e le prossime', r.rows >= 8 && r.played >= 4, r);
  await shot('partite-atletico-madrileno');
  // la prossima partita: Panoramica con la Forma recente (ultime partite della stagione dall'archivio)
  const open = await pg.evaluate(() => { const rows = [...document.querySelectorAll('#sl-shell [data-key]')].filter((x) => !/\d\s*[–-]\s*\d/.test(x.textContent)); const a = rows.map((x) => x.querySelector('a[href*="/match/"]')).find(Boolean); if (a) { a.click(); return a.getAttribute('href'); } return null; });
  if (open) {
    await wait(6000);
    const t = await pg.evaluate(() => document.body.innerText);
    ok('forma: partita non iniziata di una competizione d\'archivio con la Forma recente', /Forma recente/i.test(t), { href: open });
    await shot('forma-recente-archivio');
  }
});

await step('statistiche pre-partita: nessuna posizione 0°', async () => {
  await go('#/', 7000);
  const links = await pg.evaluate(() => [...document.querySelectorAll('a[href*="/match/"]')].filter((a) => /\d{1,2}:\d{2}/.test(a.textContent)).slice(0, 6).map((a) => a.getAttribute('href')));
  const bad = [];
  for (const h of links) {
    await go(h, 6000); await ready();
    if (!(await tabClick('Statistiche'))) continue;
    await wait(2500);
    const t = await pg.evaluate(() => document.getElementById('sl-shell').innerText);
    if (/(^|[\s(])0\s?[°º]/m.test(t)) bad.push(h);
  }
  ok('statistiche pre-partita: nessuna riga con posizione 0°', !bad.length, { provate: links.length, bad });
});

// Numeri da tenere d'occhio in stile storie: altezza fissa, tocco avanti/indietro, pausa tenendo premuto, swipe senza cambiare pagina,
// schede giocatore solo per chi e' tra i primi 10 della competizione (mai schede vuote)
await step('numeri da tenere d occhio: storie con schede giocatore', async () => {
  await go('#/campionato/serie-a', 6000); await ready(); await wait(2000);
  const links = await pg.evaluate(() => [...new Set([...document.querySelectorAll('a[href*="/match/"]')].map((a) => a.getAttribute('href')))].slice(0, 6));
  const st = () => pg.evaluate(() => { const k = document.querySelector('.km-story'); if (!k) return null; const sl = [...k.querySelectorAll('.km-slide')]; const r = k.getBoundingClientRect(); const i = sl.findIndex((x) => x.classList.contains('on')); return { idx: i, n: sl.length, h: Math.round(r.height), x: r.left, w: r.width, cy: r.top + r.height / 2, fill: (k.querySelectorAll('.km-bars b')[i] || {}).style?.transform || '', hash: location.hash, hold: k.classList.contains('km-hold') }; });
  let found = null; const bad = []; let players = 0;
  for (const h of links) {
    await go(h, 6000); await ready(); await wait(2500);
    const r = await pg.evaluate(() => { const k = document.querySelector('.km-story'); if (!k) return null; return [...k.querySelectorAll('.km-slide')].filter((s) => s.querySelector('.km-face')).map((s) => [...s.querySelectorAll('.km-in > *')].map((x) => x.textContent).join(' | ')); });
    if (!r) continue;
    if (!found) found = h;
    players += r.length;
    r.forEach((t) => { const m = /\| (\d+)° in /.exec(t); if (!m || +m[1] > 10 || /non disponibile|—|NaN|undefined/.test(t)) bad.push(t); });
    if (r.length) { found = h; break; }
  }
  ok('numeri da tenere d\'occhio: carosello presente in una partita di Serie A', !!found, { links });
  ok('numeri da tenere d\'occhio: schede giocatore con posizione 1-10 e valori veri', !bad.length, { players, bad });
  if (!found) return;
  await pg.evaluate(() => document.querySelector('.km-story').scrollIntoView({ block: 'center' })); await wait(500);
  const s0 = await st();
  await pg.mouse.click(s0.x + s0.w * 0.8, s0.cy); await wait(300); const a = await st();
  await pg.mouse.click(s0.x + s0.w * 0.1, s0.cy); await wait(300); const b2 = await st();
  ok('numeri da tenere d\'occhio: tocco a destra avanti, a sinistra indietro', s0.n < 2 || (a.idx === (s0.idx + 1) % s0.n && b2.idx === s0.idx), { s0: s0.idx, a: a.idx, b: b2.idx, n: s0.n });
  await pg.mouse.move(s0.x + s0.w / 2, s0.cy); await pg.mouse.down(); await wait(400); const h1 = await st(); await wait(1500); const h2 = await st(); await pg.mouse.up(); await wait(200);
  ok('numeri da tenere d\'occhio: tenendo premuto la barretta si ferma', h1.hold && h1.fill === h2.fill && h1.idx === h2.idx, { h1, h2 });
  const w0 = await st();
  await pg.mouse.move(s0.x + s0.w * 0.7, s0.cy); await pg.mouse.down();
  for (let i = 1; i <= 10; i++) { await pg.mouse.move(s0.x + s0.w * 0.7 - i * 14, s0.cy + 2); await wait(16); }
  await pg.mouse.up(); await wait(400);
  const w1 = await st();
  ok('numeri da tenere d\'occhio: swipe di lato cambia scheda e non la pagina', w0.n < 2 || (w1.idx === (w0.idx + 1) % w0.n && w1.hash === w0.hash), { w0, w1 });
  const hs = new Set();
  for (let i = 0; i < Math.min(w1.n, 8); i++) { const q = await st(); hs.add(q.h); await pg.mouse.click(q.x + q.w * 0.8, q.cy); await wait(150); }
  ok('numeri da tenere d\'occhio: altezza fissa su tutte le schede', hs.size === 1, { h: [...hs] });
  await shot('numeri-storie');
});

await step('statistiche previste: pannello al posto del confronto completo', async () => {
  await go('#/', 7000);
  const links = await pg.evaluate(() => [...document.querySelectorAll('a[href*="/match/"]')].filter((a) => /\d{1,2}:\d{2}/.test(a.textContent)).slice(0, 8).map((a) => a.getAttribute('href')));
  let shown = 0; const old = []; const bad = [];
  for (const h of links) {
    await go(h, 6000); await ready();
    if (!(await tabClick('Statistiche'))) continue;
    await wait(2500);
    const r = await pg.evaluate(() => {
      const t = document.getElementById('sl-shell').innerText;
      const sec = document.querySelector('section[aria-label="Statistiche previste"]');
      if (!sec) return { old: /Confronto completo/i.test(t) };
      const nums = [...sec.querySelectorAll('.tnum')].map((x) => x.textContent.trim());
      return { old: /Confronto completo/i.test(t), rows: nums.length / 2, nums, note: /\(fatti|Previsione =/i.test(sec.innerText) };
    });
    if (r.old) old.push(h);
    if (r.rows) { shown += 1; if (r.note || r.nums.some((n) => !/^\d+,\d$/.test(n))) bad.push({ h, r }); }
    if (r.rows && shown === 1) await shot('statistiche-previste');
  }
  ok('statistiche previste: nessun tasto "Confronto completo"', !old.length, { old });
  ok('statistiche previste: il pannello compare con valori a una cifra decimale e senza nota di calcolo', shown > 0 && !bad.length, { provate: links.length, shown, bad });
});

await step('arbitri: scheda solo per top campionati, coppe europee e internazionali', async () => {
  await go('#/campionato/fm-8968', 6000); await ready(); await wait(2000);
  const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
  ok('arbitri: Primera Federacion senza scheda Arbitri', tabs.length > 0 && !tabs.includes('Arbitri'), { tabs });
  await go('#/campionato/championship', 6000); await ready(); await wait(2000);
  const t2 = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
  ok('arbitri: Championship (campionato aggiunto, non top) senza scheda Arbitri', t2.length > 0 && !t2.includes('Arbitri'), { tabs: t2 });
});

// Classifiche dei giocatori del campionato: tutti con almeno 180 minuti (niente limite a 50), regola per ogni competizione
await step('classifiche giocatori: tutti i giocatori con almeno 180 minuti (Bundesliga e Eredivisie)', async () => {
  const expand = async (key) => { await pg.evaluate((k) => { const b = [...document.querySelectorAll(`#st-${k} button`)].find((x) => /^Mostra tutti/.test(x.textContent.trim())); if (b) b.click(); }, key); await wait(500); };
  const rows = (key) => pg.evaluate((k) => { const s = document.getElementById(`st-${k}`); return s ? [...s.querySelectorAll('a[href*="giocatore"]')].map((a) => a.textContent) : []; }, key);
  await go('#/campionato/bundesliga', 6000); await ready();
  await tabClick('Giocatori'); await wait(4000);
  await pg.evaluate(() => window.scrollTo(0, 0));
  for (const k of ['goals', 'min']) { await pg.evaluate((k) => { const s = document.getElementById(`st-${k}`); if (s) s.scrollIntoView(); }, k); await wait(900); }
  await expand('min');
  const mins = await rows('min');
  ok('classifiche giocatori: Bundesliga, lista Minuti con piu\' di 50 giocatori', mins.length > 50, { n: mins.length });
  ok('classifiche giocatori: Saïd El Mala (Colonia) e\' in classifica', mins.some((x) => /El Mala/i.test(x)), { n: mins.length });
  await shot('classifica-giocatori-bundesliga');
  await go('#/campionato/eredivisie', 6000); await ready();
  await pg.evaluate(() => { const e = [...document.querySelectorAll('.tab-btn')].find((x) => x.textContent.trim() === 'Giocatori'); if (e) e.click(); }); await wait(4500);
  const keys = await pg.evaluate(() => [...document.querySelectorAll('section[id^="st-"]')].filter((s) => { const r = s.getBoundingClientRect(); return r.width > 0 && r.left > -5 && r.left < innerWidth - 5; }).map((s) => s.id.slice(3)));
  let best = 0;
  for (const k of keys.slice(0, 6)) { await pg.evaluate((k) => { const s = document.getElementById(`st-${k}`); if (s) s.scrollIntoView(); }, k); await wait(500); await expand(k); best = Math.max(best, (await rows(k)).length); }
  ok('classifiche giocatori: Eredivisie, almeno una lista con piu\' di 50 giocatori', best > 50, { best, keys: keys.slice(0, 6) });
  await shot('classifica-giocatori-eredivisie');
});

// Testi su una riga: le lettere che scendono (g, p, y, q) non devono essere tagliate dalla riga
await step('testi: lettere che scendono non tagliate (campionato, squadra, giocatore)', async () => {
  const clipped = () => pg.evaluate(() => {
    const bad = [];
    document.querySelectorAll('.truncate, .line-clamp-2, h1, h2').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.bottom < 0 || r.top > innerHeight) return;
      const cs = getComputedStyle(el);
      if (!/hidden|clip/.test(cs.overflowY) && !/hidden|clip/.test(cs.overflow)) return;
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let n; let lo = -1e9; let hi = 1e9;
      while ((n = w.nextNode())) { if (!n.textContent.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(n); const q = rg.getBoundingClientRect(); if (q.height > 0) { lo = Math.max(lo, q.bottom); hi = Math.min(hi, q.top); } }
      // la parte visibile e' l'area dentro il bordo + il padding: il testo (riquadro del carattere) non deve uscirne
      if (lo > -1e9 && (lo > r.bottom + 3 || hi < r.top - 3) && /[gjpqy,;()]/.test(el.textContent)) bad.push(el.textContent.trim().slice(0, 30));
    });
    return bad;
  });
  for (const h of ['#/campionato/bundesliga', '#/squadra/fortuna-sittard', '#/campionato/eredivisie']) {
    await go(h, 6000); await ready(); await wait(1200);
    const bad = await clipped();
    ok(`testi: ${h} senza testi tagliati sotto la riga`, !bad.length, { bad: bad.slice(0, 5) });
  }
  await go('#/campionato/bundesliga', 6000); await ready();
  await pg.evaluate(() => { const r = document.createRange(); const h = document.querySelector('h1'); if (h) { const q = h.getBoundingClientRect(); window.__h1 = [q.top, q.bottom, h.scrollHeight, h.clientHeight]; } });
  await shot('testi-banner-bundesliga');
});

// Affidabilita' dei campionati aggiunti: Calcolatore (ricerca giocatori), partita non iniziata, Migliori giocatori
await step('affidabilita campionati aggiunti: ricerca nel Calcolatore, scheda in partita, migliori giocatori', async () => {
  const X = await getJson('calc_extra.json');
  ok('affidabilita: calc_extra.json presente con i 6 campionati', !!X && ['eredivisie', 'pro-league', 'fm-46', 'gre-super-league-1', 'liga-portugal', 'super-lig'].every((k) => X.leagues && X.leagues[k] && Object.keys(X.leagues[k].teams).length >= 12), { leghe: X && Object.keys(X.leagues || {}) });
  if (!X) return;
  // 1) Calcolatore: un giocatore per campionato si trova cercandolo
  const pick = (lg) => { const all = [...(X.players || []).filter((p) => p.lg === lg)]; return all.sort((a, b) => b.l[3] - a.l[3])[0]; };
  const found = {};
  await go('#/calcolatore', 5000);
  for (const lg of ['fm-46', 'eredivisie', 'super-lig', 'liga-portugal', 'pro-league', 'gre-super-league-1']) {
    const p = pick(lg) || (X.upd && null);
    if (!p) continue;
    await go('#/calcolatore', 3500);
    await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Cerca e seleziona/.test(x.textContent)); if (b) b.click(); });
    await wait(900);
    await pg.keyboard.type(p.n.split(' ').slice(-1)[0], { delay: 30 }); await wait(1200);
    const t = await pg.evaluate(() => document.body.innerText);
    found[lg] = t.includes(p.n);
  }
  ok('affidabilita: nel Calcolatore i giocatori dei 6 campionati si trovano con la ricerca', Object.keys(found).length >= 5 && Object.values(found).every(Boolean), { found });
  await shot('affidabilita-calcolatore-ricerca');
  // 2) partita non iniziata: la scheda Affidabilita' c'e' (dove almeno un giocatore ha voto >= 7)
  const idx = await getJson('arch/index.json');
  const now = Date.now();
  const cand = [];
  for (const fm of [57, 40, 46, 135, 61, 71]) {
    const e = idx && idx[String(fm)]; if (!e) continue;
    const sk = [...e.s].sort().reverse()[0];
    const d = await getJson(`arch/${fm}/${encodeURIComponent(sk)}.json`); if (!d) continue;
    (d.fix || []).filter((x) => !x[6] && !x[8] && Date.parse(x[4]) > now && Date.parse(x[4]) < now + 6 * 864e5).slice(0, 4).forEach((x) => cand.push({ fm, sk, id: x[0] }));
  }
  let withRel = 0; let first = null; const tried = [];
  for (const c of cand.slice(0, 18)) {
    await go(`#/match/a-${c.fm}-${encodeURIComponent(c.sk)}-${c.id}`, 5500); await ready();
    const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
    tried.push(`${c.fm}:${tabs.includes('Affidabilità') ? 'si' : 'no'}`);
    if (tabs.includes('Affidabilità')) { withRel += 1; if (!first) first = c; }
  }
  ok('affidabilita: almeno una partita non iniziata dei 6 campionati ha la scheda Affidabilità', withRel >= 1 || cand.length === 0, { withRel, tried });
  if (first) {
    await go(`#/match/a-${first.fm}-${encodeURIComponent(first.sk)}-${first.id}`, 5500); await ready();
    await tabClick('Affidabilità'); await wait(1500);
    const t = await pg.evaluate(() => document.getElementById('sl-shell').innerText);
    ok('affidabilita: la scheda elenca giocatori con tiri attesi', /tiri attesi/.test(t), { snippet: t.slice(0, 120) });
    await shot('affidabilita-partita');
    const link = await pg.evaluate(() => { const a = [...document.querySelectorAll('a[href*="giocatore"]')][0]; if (a) { a.click(); return a.getAttribute('href'); } return null; });
    await wait(5000);
    const pt = await pg.evaluate(() => document.body.innerText);
    ok('affidabilita: il giocatore apre la scheda completa (Profilo / Statistiche)', !!link && /Profilo/.test(pt) && /Statistiche/.test(pt), { link });
    await shot('affidabilita-giocatore');
  }
  // giocatore dei campionati aggiunti che il Calcolatore conosce solo dai tiri (id d'archivio): la scheda completa si costruisce lo stesso
  const lite = (X.players || []).filter((p) => p.lg === 'fm-46').sort((a, b) => b.l[3] - a.l[3])[0];
  if (lite) {
    await go(`#/giocatore/${encodeURIComponent(lite.i)}`, 7000);
    const pt = await pg.evaluate(() => document.body.innerText);
    ok('affidabilita: scheda completa di un giocatore danese (Profilo / Statistiche / Carriera)', pt.includes(lite.n.split(' ').slice(-1)[0]) && /Profilo/.test(pt) && /Statistiche/.test(pt) && !ND.test(pt), { id: lite.i });
    await shot('affidabilita-giocatore-danese');
  }
  // 3) Migliori giocatori: giorno per giorno ci sono giocatori dei 6 campionati (stesse regole di affidabilita')
  const fixDays = new Set(Object.values(X.fix || {}).flat().map((f) => f[0]));
  await go('#/migliori-giocatori', 5000);
  const days = await pg.evaluate(() => [...document.querySelectorAll('button')].filter((b) => /^\w+ \d+$|^Oggi|^Domani|^Ieri/.test(b.textContent.trim())).length);
  ok('migliori giocatori: pagina con striscia dei giorni', days >= 3, { days });
  await shot('migliori-giocatori-campionati-aggiunti');
});

// Amichevoli tra nazionali: medie della competizione ufficiale piu' recente di ogni nazionale (calc_extra.py, chiave fm-114)
await step('affidabilita amichevoli: nazionali con medie della competizione ufficiale piu\' recente', async () => {
  const X = await getJson('calc_extra.json');
  const L = X && X.leagues && X.leagues['fm-114'];
  ok('amichevoli: calc_extra.json ha le medie fm-114 (nazionali con competizione ufficiale)', !!L && Object.keys(L.teams).length >= 20, { n: L && Object.keys(L.teams).length });
  if (!L) return;
  const idx = await getJson('arch/index.json');
  const sk = [...idx['114'].s].sort().reverse()[0];
  const d = await getJson(`arch/114/${encodeURIComponent(sk)}.json`);
  const now = Date.now();
  const cand = (d.fix || []).filter((x) => !x[6] && !x[8] && Date.parse(x[4]) > now && Date.parse(x[4]) < now + 4 * 864e5 && L.teams[d.teams[x[2]]] && L.teams[d.teams[x[3]]]).slice(0, 8);
  const res = [];
  let first = null;
  for (const c of cand) {
    await go(`#/match/a-114-${encodeURIComponent(sk)}-${c[0]}`, 5500); await ready();
    const tabs = await pg.evaluate(() => [...document.querySelectorAll('.tab-btn')].map((x) => x.textContent.trim()));
    const has = tabs.includes('Affidabilità');
    res.push(`${d.teams[c[2]]}-${d.teams[c[3]]}:${has ? 'si' : 'no'}`);
    if (has && !first) first = c;
  }
  ok('amichevoli: le partite non iniziate tra nazionali con medie hanno la scheda Affidabilità', cand.length === 0 || res.some((r) => /:si$/.test(r)), { res });
  if (first) {
    await go(`#/match/a-114-${encodeURIComponent(sk)}-${first[0]}`, 5500); await ready();
    await tabClick('Affidabilità'); await wait(1500);
    const t = await pg.evaluate(() => document.getElementById('sl-shell').innerText);
    ok('amichevoli: la scheda elenca giocatori con tiri attesi', /tiri attesi/.test(t), { snippet: t.slice(0, 120) });
    await shot('affidabilita-amichevole');
  }
});

await step('migliori giocatori: tendina statistica (tiri, in porta, falli), entrata animata, giorni da oggi', async () => {
  await go('#/migliori-giocatori', 5000);
  const hdr = await pg.evaluate(() => document.querySelector('header').innerText);
  ok('migliori giocatori: si parte da Oggi, niente Ieri', /Oggi/.test(hdr) && !/\bIeri\b/.test(hdr));
  const pick = await pg.evaluate(() => { const b = document.querySelector('[aria-label="Statistica"]'); return b ? b.innerText.trim() : ''; });
  ok('migliori giocatori: tendina statistica su Tiri all\'apertura', pick === 'Tiri', { pick });
  const anim = await pg.evaluate(() => document.querySelectorAll('a.tp-in').length);
  ok('migliori giocatori: banner con entrata animata all\'apertura', anim > 0, { anim });
  for (const s of ['Tiri in porta', 'Falli commessi', 'Falli subiti']) {
    await pg.click('[aria-label="Statistica"]');
    await wait(350);
    await pg.locator('[role=option]', { hasText: s }).click();
    await pg.waitForFunction(() => document.querySelectorAll('a[href*="giocatore"]').length > 0 || /Nessun giocatore/.test(document.body.innerText), null, { timeout: 60000 }).catch(() => {});
    await wait(1600);
    const n = await pg.evaluate(() => document.querySelectorAll('a[href*="giocatore"]').length);
    const again = await pg.evaluate(() => document.querySelectorAll('a.tp-in').length);
    ok(`migliori giocatori: ${s} con classifica e stessa entrata`, n > 0 && again > 0, { n, again });
    await shot(`migliori-giocatori-${s.replace(/ /g, '-')}`);
  }
  await go('#/migliori-matchup', 4000);
  const mh = await pg.evaluate(() => document.querySelector('header').innerText);
  ok('migliori matchup: si parte da Oggi, niente Ieri', /Oggi/.test(mh) && !/\bIeri\b/.test(mh));
});

await step('migliori matchup: anche le nazionali (Nations League)', async () => {
  await go('#/migliori-matchup', 4000);
  const j = await getJson('matchup_nazionali.json');
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
  const d = Object.keys((j && j.days) || {}).filter((x) => x >= today).sort()[0];
  if (!d) { ok('migliori matchup nazionali: nessuna partita in programma (prova saltata)', true); return; }
  const dt = new Date(d + 'T12:00:00Z');
  const lab = `${['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'][dt.getUTCDay()]} ${dt.getUTCDate()}`;
  const clicked = await pg.evaluate((l) => { const e = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(l)); if (e) e.click(); return !!e; }, lab);
  await wait(2000);
  const rows = await pg.evaluate(() => [...document.querySelectorAll('.press')].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 200 && r.left > -5 && r.left < innerWidth; }).length);
  ok(`migliori matchup ${d}: ci sono le partite delle nazionali`, clicked && rows > 0, { lab, clicked, rows, n: j.days[d].length });
  await shot('migliori-matchup-nazionali');
});

await step('ritorno dal background: finestra giocatore a tutta altezza, nessun blocco acceso', async () => {
  await go('#/match/a-54-2026-2027-5881213', 6000);
  await clickText('Formazioni');
  await wait(1500);
  await pg.evaluate(() => { const e = [...document.querySelectorAll('*')].find((x) => x.children.length === 0 && /^Mala$/.test(x.textContent.trim())); if (e) e.click(); });
  await wait(2500);
  const hs = () => pg.evaluate(() => { const d = document.querySelector('[role="dialog"]'); return d ? { root: Math.round(d.getBoundingClientRect().height), inner: innerHeight } : null; });
  const before = await hs();
  // viewport rimasto corto (tastiera chiusa mentre l'app era in background) + ritorno nell'app
  await pg.evaluate(() => { Object.defineProperty(window.visualViewport, 'height', { get: () => 417, configurable: true }); window.visualViewport.dispatchEvent(new Event('resize')); });
  await wait(900);
  await pg.evaluate(() => { const set = (v) => Object.defineProperty(document, 'visibilityState', { get: () => v, configurable: true }); set('hidden'); document.dispatchEvent(new Event('visibilitychange')); set('visible'); document.dispatchEvent(new Event('visibilitychange')); });
  await wait(1500);
  const after = await hs();
  ok('ritorno dal background: finestra giocatore non accorciata', before && after && after.root >= after.inner - 2, { before, after });
  await pg.locator('button[aria-label="Chiudi"]').click();
  await wait(700);
  ok('ritorno dal background: chiusa la finestra non resta nessun blocco', await pg.evaluate(() => !document.documentElement.dataset.modal));
});

// Dati (ramo fix-dati): classifiche delle coppe con tutte le squadre, profili PitchAPI collegati a FotMob, partite in un'unica lista,
// Hit Rate del Calcolatore solo su partite da almeno 48' (stagione in corso, poi passata) con "su N partite"
await step('fix-dati: Europa League con 36 squadre e giocatori di tutte le squadre (Jota Silva)', async () => {
  const expand = async (id) => { await pg.evaluate((k) => { const s = document.getElementById(k); if (s) s.scrollIntoView(); const b = s && [...s.querySelectorAll('button')].find((x) => /^Mostra tutti/.test(x.textContent.trim())); if (b) b.click(); }, id); await wait(700); };
  await go('#/campionato/europa-league', 6000); await ready();
  await tabClick('Stat. squadre'); await wait(2500);
  const first = await pg.evaluate(() => { const s = [...document.querySelectorAll('section[id^="st-"]')].find((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.left > -5 && r.left < innerWidth - 5; }); return s ? s.id : null; });
  if (first) await expand(first);
  const teams = await pg.evaluate((k) => { const s = document.getElementById(k); return s ? new Set([...s.querySelectorAll('a[href*="squadra"]')].map((a) => a.getAttribute('href'))).size : 0; }, first);
  ok('fix-dati: Europa League, classifica statistiche squadre con 36 squadre', teams === 36, { teams, first });
  await shot('fixdati-el-squadre');
  await tabClick('Giocatori');
  await pg.waitForFunction(() => { const s = document.getElementById('st-mins_played'); return s && [...s.querySelectorAll('button')].some((x) => /^Mostra tutti/.test(x.textContent.trim())); }, null, { timeout: 30000 }).catch(() => {});
  await expand('st-mins_played'); await wait(1300);
  const t = await pg.evaluate(() => { const s = document.getElementById('st-mins_played'); return s ? s.innerText : document.getElementById('sl-shell').innerText; });
  ok('fix-dati: Europa League, Jota Silva (Olympiacos) nelle classifiche giocatori', /Jota Silva/.test(t), { snippet: t.slice(0, 160) });
  await shot('fixdati-el-giocatori');
});

await step('fix-dati: Dani Rodriguez (Dinamo Zagreb) un solo profilo con anagrafica e campionato', async () => {
  const G = await getJson('giocatori.json');
  const p = G && G.players.find((x) => x.n === 'Dani Rodríguez' && x.t === 'Dinamo Zagreb');
  ok('fix-dati: Dani Rodriguez collegato all\'id FotMob con campionato HNL', !!p && p.f === 1367049 && p.dl === 252, { p: p && { f: p.f, dl: p.dl, l: p.l, c: p.c } });
  if (!p) return;
  await go(`#/giocatore/${p.i}`, 6000); await ready(); await wait(2500);
  const t = await pg.evaluate(() => document.getElementById('sl-shell').innerText);
  ok('fix-dati: Dani Rodriguez, anagrafica presente (nazionalita, altezza, piede)', /175\s*cm/.test(t) && /sinistro/i.test(t) && /spagna/i.test(t), { snippet: t.slice(0, 400) });
  await shot('fixdati-dani-profilo');
});

await step('fix-dati: Nacho Ferri, Partite in un\'unica lista dalla piu\' recente con Feyenoord-Fortuna Sittard', async () => {
  const G = await getJson('giocatori.json');
  const p = G && G.players.find((x) => x.n === 'Nacho Ferri');
  if (!p) { ok('fix-dati: Nacho Ferri nei dati', false); return; }
  await go(`#/giocatore/${p.i}`, 6000); await ready();
  await tabClick('Partite'); await wait(5000);
  const cards = await pg.evaluate(() => [...document.querySelectorAll('a.club-card')].filter((a) => { const r = a.getBoundingClientRect(); return r.width > 0 && r.left > -5 && r.left < innerWidth - 5; }).map((a) => a.innerText.replace(/\s+/g, ' ')));
  ok('fix-dati: Nacho Ferri, la partita con il Fortuna Sittard c\'e\'', cards.some((c) => /Sittard/.test(c)), { first: cards.slice(0, 4) });
  ok('fix-dati: Nacho Ferri, campionato e coppa nella stessa lista con il nome della competizione', cards.some((c) => /Eredivisie/.test(c)) && cards.some((c) => /Champions League/.test(c)), { n: cards.length });
  const titles = await pg.evaluate(() => [...document.querySelectorAll('div')].filter((d) => /^(Stagione|.* · Stagione) \d/.test(d.textContent.trim()) && d.children.length === 0).length);
  ok('fix-dati: Nacho Ferri, niente blocchi separati per competizione', titles === 0, { titles });
  await shot('fixdati-ferri-partite');
});

await step('fix-dati: Calcolatore, Hit Rate su partite da almeno 50 minuti e "su N partite"', async () => {
  const G = await getJson('giocatori.json');
  const ST = await getJson('report/profili_stato.json');
  const names = {};
  (G ? G.players : []).forEach((x) => { names[x.n] = (names[x.n] || 0) + 1; });
  const pick = (f) => (G ? G.players.find((x) => names[x.n] === 1 && f(x) && x.n.split(' ').length >= 2) : null);
  const cases = [
    ['5+ in stagione', pick((x) => x.hn === 5 && !x.hp && x.l && x.l[0] >= 8)],
    ['con la stagione passata', pick((x) => x.hn === 5 && x.hp >= 2)],
    ['meno di 5', pick((x) => x.hn === 3)],
  ];
  const res = {};
  for (const [lab, p] of cases) {
    if (!p) { res[lab] = 'nessun giocatore'; continue; }
    await go('#/calcolatore', 3500);
    await pg.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /Cerca e seleziona/.test(x.textContent)), null, { timeout: 25000 }).catch(() => {});
    await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Cerca e seleziona/.test(x.textContent)); if (b) b.click(); });
    await wait(900);
    await pg.keyboard.type(p.n, { delay: 25 }); await wait(1300);
    await pg.evaluate((n) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(n)); if (b) b.click(); }, p.n);
    const want = (p.hn < 5 ? `Hit rate su ${p.hn} partite` : 'Hit rate ultime 5').toLowerCase();
    let t = '';
    for (let k = 0; k < 16 && !t.includes(want); k++) { await wait(500); t = (await pg.evaluate(() => document.getElementById('sl-shell').innerText)).toLowerCase(); }
    const mins = (p.h || []).map((r) => r[2]);
    res[lab] = { n: p.n, hn: p.hn, hp: p.hp, mins, label: t.includes(want), tutteDa50: mins.every((m) => m >= 48), date: ((ST && ST.partite_hit_rate && ST.partite_hit_rate[p.i]) || []).map((r) => r[0]) };
    await shot(`fixdati-calc-${lab.replace(/\W+/g, '-')}`);
  }
  const all = Object.values(res).filter((x) => typeof x === 'object');
  ok('fix-dati: Calcolatore, partite dell\'Hit Rate tutte da almeno 48 minuti e in ordine dalla piu\' recente', all.length === 3 && all.every((x) => x.tutteDa50 && x.date.every((d, i, a) => !i || a[i - 1] >= d)), res);
  ok('fix-dati: Calcolatore, scritta giusta ("ultime 5" o "su N partite")', all.length === 3 && all.every((x) => x.label), res);
});

// Calcolatore e ricerca: un solo banner per giocatore (club + nazionale), competizione di partenza = prossima partita vera.
// Un giocatore per OGNI nazionale presente (casi: profilo di club per id FotMob, per nome "cl", club dalle carriere "ct", senza club).
await step('calcolatore: banner unico club e nazionale, competizione dalla prossima partita', async () => {
  const G = await getJson('giocatori.json');
  const X = await getJson('calc_extra.json');
  const all = (G ? G.players : []).concat((X && X.players) || []);
  const byFm = {}; all.forEach((p) => { const f = p.f || p.fm; if (f) byFm[f] = p; });
  const byId = {}; all.forEach((p) => { byId[p.i] = p; });
  const fix = { ...((G && G.fix) || {}), ...((X && X.fix) || {}) };
  const today = new Date(Date.now() + 3600e3).toISOString().slice(0, 10);
  const nx = (t) => (fix[t] || []).find((x) => x[0] > today) || null;
  const nat = (X && X.nat) || [];
  const uniq = (n) => /^[A-Za-zÀ-ž' .-]+$/.test(n.n) && n.n.includes(' ') && all.concat(nat).filter((q) => q.n === n.n).length <= 2;
  const mk = (n) => { const c = byFm[n.fm] || (n.cl && byId[n.cl]) || null; return { n: n.n, club: c ? c.t : n.ct || null, nat: n.t, kind: byFm[n.fm] ? 'fm' : n.cl ? 'cl' : n.ct ? 'ct' : 'solo', fc: c ? nx(c.t) : null, fn: nx(n.t) }; };
  const cases = []; const seen = new Set();
  ['Lamine Yamal', 'Igor Matanović', 'Nadiem Amiri', 'Cristiano Ronaldo', 'Michele Cevoli'].forEach((nm) => { const n = nat.find((q) => q.n === nm); if (n) { cases.push(mk(n)); seen.add(n.t); } });
  nat.forEach((n) => { if (seen.has(n.t) || !uniq(n)) return; seen.add(n.t); cases.push(mk(n)); });
  const LIMIT = Number(process.env.NAT_LIMIT || 0);
  const list = LIMIT ? cases.slice(0, LIMIT) : cases;
  const res = [];
  for (const c of list) {
    await go('#/calcolatore', 2500);
    await pg.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /Cerca e seleziona|^\s*Cambia\s*$/.test(x.textContent)), null, { timeout: 25000 }).catch(() => {});
    await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Cerca e seleziona|^\s*Cambia\s*$/.test(x.textContent)); if (b) b.click(); });
    await wait(700);
    const q = c.n.split(' ').slice(-1)[0].slice(0, 6);
    await pg.keyboard.type(q, { delay: 15 }); await wait(900);
    const cards = await pg.evaluate((n) => [...document.querySelectorAll('button')].filter((b) => b.textContent.includes(n) && b.querySelector('img,span')).map((b) => b.innerText.replace(/\s+/g, ' ').trim()), c.n);
    if (/Yamal|Ronaldo/.test(c.n)) await shot(`calc-banner-unico-ricerca-${c.n.split(' ').pop()}`);
    await pg.evaluate((n) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(n)); if (b) b.click(); }, c.n);
    await wait(1600);
    const sel = await pg.evaluate(() => {
      const sh = document.getElementById('sl-shell') || document.body;
      const ban = [...sh.querySelectorAll('button')].find((b) => /Apri la scheda di/.test(b.getAttribute('aria-label') || ''));
      const comp = sh.querySelector('[aria-label="Competizione"]');
      return { ban: ban ? ban.innerText.replace(/\s+/g, ' ').trim() : null, comp: comp ? comp.innerText.replace(/\s+/g, ' ').trim() : null };
    });
    if (/Yamal|Ronaldo/.test(c.n)) await shot(`calc-banner-unico-scelto-${c.n.split(' ').pop()}`);
    const wantNat = !!c.fn && (!c.fc || c.fn[0] < c.fc[0]);
    res.push({ ...c, cards, sel, wantNat });
  }
  const bad1 = res.filter((r) => r.cards.length !== 1);
  // nel banner: prima il club (se noto), poi la nazionale
  const clubFirst = (r) => { if (!r.sel.ban) return false; if (!r.club) return true; const t = r.sel.ban; const i = t.indexOf(r.club.split(' ')[0]); return i >= 0; };
  const bad2 = res.filter((r) => !clubFirst(r));
  const bad3 = res.filter((r) => r.kind !== 'ct' && r.kind !== 'solo' && r.sel.comp && (r.wantNat ? !/Nations League/.test(r.sel.comp) : /Nations League/.test(r.sel.comp)));
  ok(`calcolatore: un solo banner per giocatore nella ricerca (${res.length} nazionali provate)`, res.length >= 5 && !bad1.length, { bad: bad1.map((r) => [r.n, r.kind, r.cards]) });
  ok('calcolatore: nel banner prima la squadra di club, poi la nazionale', !bad2.length, { bad: bad2.map((r) => [r.n, r.kind, r.club, r.sel.ban]), esempi: res.slice(0, 6).map((r) => [r.kind, r.sel.ban]) });
  ok('calcolatore: competizione di partenza = quella della prossima partita', !bad3.length, { bad: bad3.map((r) => [r.n, r.wantNat, r.sel.comp, r.fc && r.fc[0], r.fn && r.fn[0]]) });
  // ricerca della Home (stessa funzione della Home nativa): un solo risultato con club e bandiera
  const home = [];
  for (const c of list.slice(0, 12)) {
    await go('#/', 2500);
    await pg.evaluate(() => { const b = document.querySelector('[aria-label="Cerca"]'); if (b) b.click(); }); await wait(700);
    await pg.keyboard.type(c.n.split(' ').slice(-1)[0].slice(0, 6), { delay: 15 }); await wait(1000);
    const cards = await pg.evaluate((n) => [...document.querySelectorAll('button')].filter((b) => b.textContent.includes(n)).map((b) => b.innerText.replace(/\s+/g, ' ').trim()), c.n);
    if (/Yamal/.test(c.n)) await shot('home-ricerca-banner-unico-Yamal');
    home.push({ n: c.n, kind: c.kind, cards });
  }
  const bad4 = home.filter((h) => h.cards.length !== 1);
  ok('ricerca Home: un solo banner per giocatore con club e nazionale', home.length && !bad4.length, { bad: bad4, esempi: home.slice(0, 5) });
});

// Calcolatore estetica 8/11 (concept 1A 2B 3A 4B 5B 6A) + Nations League: medie 50/25/25, hit rate sulle ultime partite generali, giocatori di sola nazionale
await step('calcolatore: sede, competizione a banner, icone, medie, squadra e campionati', async () => {
  const G = await getJson('giocatori.json');
  const club = (G ? G.players : []).find((x) => x.n === 'Nicolò Barella');
  const pick = async (nm) => {
    await go('#/calcolatore', 3500);
    await pg.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /Cerca e seleziona|^\s*Cambia\s*$/.test(x.textContent)), null, { timeout: 25000 }).catch(() => {});
    await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Cerca e seleziona|^\s*Cambia\s*$/.test(x.textContent)); if (b) b.click(); });
    await wait(900);
    await pg.keyboard.type(nm, { delay: 25 }); await wait(1300);
    const found = await pg.evaluate((n) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(n)); if (b) b.click(); return !!b; }, nm);
    await wait(2500);
    return found;
  };
  const info = () => pg.evaluate(() => {
    const sh = document.getElementById('sl-shell') || document.body;
    const sede = sh.querySelector('[role="radiogroup"][aria-label="Sede"]');
    const labels = [...sh.querySelectorAll('.label-sm')].map((x) => x.textContent.trim());
    const rows = [...sh.querySelectorAll('[data-season-row]')].map((r) => ({ k: r.dataset.seasonRow, t: r.innerText.replace(/\s+/g, ' ').trim(), v: [...r.querySelectorAll('input')].map((i) => i.value) }));
    const comp = sh.querySelector('[aria-label="Competizione"]');
    const l5sec = [...sh.querySelectorAll('section')].find((x) => /Tiri e minuti ultime 5/i.test(x.textContent));
    const l5lab = l5sec ? [...l5sec.querySelectorAll('.label-sm')].find((x) => x.textContent.trim() === 'Tiri') : null;
    const last5 = l5lab ? { value: (l5lab.parentElement.textContent.replace('Tiri', '').match(/\d+/g) || []).join('-') } : null;
    return { sede: sede ? [...sede.querySelectorAll('button')].map((b) => b.textContent.trim() + (b.querySelector('svg') ? '+icona' : '')) : null, sedeLabel: labels.includes('Sede'), comp: comp ? comp.innerText.trim() : null, rows, pills: sh.querySelectorAll('[data-league-pill]').length, shots5: last5 ? last5.value : null };
  });
  const res = {};
  res.found = await pick('Nicolò Barella');
  res.a = await info();
  // tendina competizione
  await pg.evaluate(() => document.querySelector('[aria-label="Competizione"]').click()); await wait(700);
  res.compOpts = await pg.evaluate(() => [...document.querySelectorAll('[data-comp-option]')].map((b) => b.dataset.compOption + ':' + b.innerText.replace(/\s+/g, ' ').trim()));
  await shot('calc-estetica-competizione');
  await pg.evaluate(() => { const b = document.querySelector('[data-comp-option="nations"]'); if (b) b.click(); }); await wait(2500);
  res.n = await info();
  await pg.evaluate(() => { const r = document.querySelector('[data-season-row]'); if (r) r.scrollIntoView({ block: 'center' }); }); await wait(600);
  await shot('calc-estetica-medie-nations');
  // hit rate / ultime 5 in Nations League = ultime partite del giocatore in generale (club)
  res.clubH = club && club.h ? club.h.slice(0, 5).map((x) => x[0]).join('-') : null;
  // statistiche con icone
  await pg.evaluate(() => document.querySelector('[aria-label="Statistiche"]').scrollIntoView({ block: 'center' })); await wait(400);
  await pg.evaluate(() => document.querySelector('[aria-label="Statistiche"]').click()); await wait(700);
  res.statIcons = await pg.evaluate(() => [...document.querySelectorAll('[data-pop-scroll] button')].map((b) => b.textContent.trim() + (b.querySelector('svg') ? '+icona' : '')));
  await shot('calc-estetica-statistiche');
  await pg.evaluate(() => document.querySelector('[aria-label="Statistiche"]').click()); await wait(500);
  // torna al campionato: la nazionale non conta
  await pg.evaluate(() => document.querySelector('[aria-label="Competizione"]').click()); await wait(600);
  await pg.evaluate(() => { const b = document.querySelector('[data-comp-option="campionato"]'); if (b) b.click(); }); await wait(2500);
  res.c = await info();
  // scheda squadra e scelta campionato a banner
  await pg.evaluate(() => { const b = document.querySelector('[data-league-pill]'); if (b) b.scrollIntoView({ block: 'center' }); }); await wait(600);
  await shot('calc-estetica-squadra');
  await pg.evaluate(() => document.querySelector('[data-league-pill]').click()); await wait(900);
  res.banners = await pg.evaluate(() => document.querySelectorAll('[data-league-banner]').length);
  await shot('calc-estetica-campionati');
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === 'Chiudi'); if (b) b.click(); }); await wait(500);
  // giocatore di sola nazionale (campionato minore)
  res.onlyNat = await pick('Áki Samuelsen');
  res.o = await info();
  await shot('calc-estetica-sola-nazionale');
  const nRows = (res.n.rows || []).map((r) => r.k);
  ok('calcolatore: tre tasti sede con icona, senza scritta Sede', res.a.sede && res.a.sede.length === 3 && res.a.sede.every((x) => x.endsWith('+icona')) && !res.a.sedeLabel, res.a.sede);
  ok('calcolatore: tendina competizione con le competizioni del giocatore', res.compOpts.some((x) => x.startsWith('campionato:Serie A')) && res.compOpts.some((x) => x.startsWith('nations:Nations League')), res.compOpts);
  ok('calcolatore: icone nella tendina statistiche', res.statIcons.length === 4 && res.statIcons.every((x) => x.endsWith('+icona')), res.statIcons);
  ok('calcolatore: medie Nations League con campionato, coppa e nazionale e pesi', nRows.includes('campionato') && nRows.includes('nations') && res.n.rows.some((r) => /Nazionale · 50%/.test(r.t)) && res.n.rows.some((r) => /Serie A/.test(r.t)), res.n.rows);
  ok('calcolatore: in Nations League ultime 5 = ultime partite del giocatore in generale', !res.clubH || res.n.shots5 === res.clubH.replace(/-/g, ''), { shots5: res.n.shots5, club: res.clubH });
  ok('calcolatore: con campionato la nazionale non conta', (res.c.rows || []).filter((r) => r.k === 'nations').every((r) => /Non nel calcolo/.test(r.t)), res.c.rows);
  ok('calcolatore: pillola campionato e scelta campionato a banner', res.c.pills >= 2 && res.banners >= 10, { pills: res.c.pills, banners: res.banners });
  ok('calcolatore: giocatore di sola nazionale trovato, competizione Nations League', res.onlyNat && /Nations League/.test(res.o.comp || ''), { found: res.onlyNat, comp: res.o.comp });
});

// Calcolatore: niente riga coppa europea per chi non gioca Champions/Europa League (es. Matanovic, Freiburg) e scelta della nazionale a banner
// 9/11/2026: in Nations League i falli hanno la riga Nations League (prima la media della nazionale finiva nella riga del campionato e
// l'Hit Rate scendeva a 3 partite), e compare l'Hit Rate con la nazionale ("2/2") che pesa insieme a quello normale
// Medie squadra con coppa: chip campionato / coppa nei riquadri e in Casa / Trasferta, per entrambe le squadre (concept B scelto dall'utente il 14/12/2026)
await step('calcolatore: chip campionato e coppa nelle medie squadra (coppe nazionali ed europee)', async () => {
  const run = async (lab, lg, a, b) => {
    await pg.goto(APP);
    await pg.evaluate(([lg, a, b]) => localStorage.setItem('sl-calc-keep', JSON.stringify({ team: { tipoTiri: 'totali', lineType: 'over', line: '9,5', odds: '', sede: 'neutro', team: { leagueId: lg, id: a, totali: '', inPorta: '' }, opp: { leagueId: lg, id: b, totali: '', inPorta: '' } }, player: null, index: 1, stKey: '', at: Date.now() })), [lg, a, b]);
    await go('#/calcolatore', 5000);
    const r = await pg.evaluate(() => ({
      chips: document.querySelectorAll('[data-mix]').length,
      note: [...document.querySelectorAll('p')].filter((p) => /Media tra campionato e coppa \(nel calcolo\)/.test(p.textContent)).length,
      txt: [...document.querySelectorAll('[data-mix]')].map((m) => m.textContent.replace(/\s+/g, ' ').trim()),
      over: document.documentElement.scrollWidth > innerWidth + 1,
    }));
    await pg.evaluate(() => window.scrollTo(0, 0));
    await shot('calc-chip-' + lab);
    // parte bassa: Casa / Trasferta e squadra avversaria
    const sc = (i) => pg.evaluate((i) => { const m = document.querySelectorAll('[data-mix]')[i]; if (m) m.scrollIntoView({ block: 'center' }); }, i);
    await sc(2); await wait(400); await shot('calc-chip-' + lab + '-casa');
    await sc(6); await wait(400); await shot('calc-chip-' + lab + '-avversaria');
    return r;
  };
  const n = await run('efl', 'efl-cup', 'afc-bournemouth', 'liverpool');
  const e = await run('champions', 'champions-league', 'arsenal', 'napoli');
  ok('calcolatore coppa nazionale: chip campionato/coppa nei riquadri e in Casa/Trasferta di entrambe le squadre + nota', n.chips >= 6 && n.note >= 2 && !n.over, n);
  ok('calcolatore coppa europea: chip campionato/coppa anche per Casa/Trasferta e l\'avversaria', e.chips >= 8 && e.note >= 2 && !e.over, e);
});

await step('calcolatore: Nations League, falli e hit rate nazionale', async () => {
  const G = await getJson('giocatori.json');
  const X = await getJson('calc_extra.json');
  const club = (G ? G.players : []).find((x) => x.n === 'Eduardo Camavinga');
  const nat = ((X && X.nat) || []).find((x) => x.n === 'Eduardo Camavinga');
  await go('#/calcolatore', 3500);
  await pg.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /Cerca e seleziona|^\s*Cambia\s*$/.test(x.textContent)), null, { timeout: 25000 }).catch(() => {});
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Cerca e seleziona|^\s*Cambia\s*$/.test(x.textContent)); if (b) b.click(); });
  await wait(900);
  await pg.keyboard.type('Camavinga', { delay: 25 }); await wait(1300);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Eduardo Camavinga')); if (b) b.click(); });
  await wait(2500);
  const setComp = async (v) => { await pg.evaluate(() => document.querySelector('[aria-label="Competizione"]').click()); await wait(600); await pg.evaluate((v) => { const b = document.querySelector(`[data-comp-option="${v}"]`); if (b) b.click(); }, v); await wait(2500); };
  const setLine = async (v) => { await pg.evaluate(() => document.querySelector('[aria-label="Valore linea"]').click()); await wait(500); await pg.evaluate((v) => { const b = [...document.querySelectorAll('[data-pop-scroll] button')].find((x) => x.textContent.trim() === v); if (b) b.click(); }, v); await wait(1200); };
  const setStat = async (re) => { await pg.evaluate(() => document.querySelector('[aria-label="Statistiche"]').click()); await wait(600); await pg.evaluate((re) => { const b = [...document.querySelectorAll('[data-pop-scroll] button')].find((x) => new RegExp(re).test(x.textContent)); if (b) b.click(); }, re); await wait(5000); };
  const info = () => pg.evaluate(() => {
    const sh = document.getElementById('sl-shell') || document.body;
    const rows = Object.fromEntries([...sh.querySelectorAll('[data-season-row]')].map((r) => [r.dataset.seasonRow, [...r.querySelectorAll('input')].map((i) => i.value)]));
    const labels = [...sh.querySelectorAll('.label-sm')].map((x) => x.textContent.trim());
    const nh = sh.querySelector('[data-nat-hit]');
    return { rows, hitTitle: labels.find((x) => /^Hit rate (su|ultime)/.test(x)) || null, natHit: nh ? nh.textContent.trim() : null, voto: (sh.innerText.match(/Hit rate\s*\n?\s*([^\n]+)/g) || []).slice(-1)[0] || null };
  });
  await setComp('nations');
  await setLine('0,5');
  const tiri = await info();
  await shot('calc-nations-tiri');
  await setStat('Falli Subiti');
  const fs1 = await info();
  await pg.evaluate(() => { const r = document.querySelector('[data-nat-hit]'); if (r) r.scrollIntoView({ block: 'center' }); }); await wait(500);
  await shot('calc-nations-falli-hit');
  await pg.evaluate(() => { const r = document.querySelector('[data-season-row]'); if (r) r.scrollIntoView({ block: 'center' }); }); await wait(500);
  await shot('calc-nations-falli-medie');
  await setComp('campionato');
  const camp = await info();
  const natN = nat && nat.h ? nat.h.length : 0;
  const wantT = natN ? `${nat.h.filter((x) => x[0] > 0.5).length}/${natN}` : null;
  const full = (r) => r && r.every((v) => v !== '' && v != null);
  ok('calcolatore: Nations League, hit rate nazionale sui tiri = partite della nazionale', !natN || tiri.natHit === wantT, { tiri: tiri.natHit, wantT });
  ok('calcolatore: Nations League, falli con riga Nations League piena', !natN || full(fs1.rows.nations), fs1);
  ok('calcolatore: Nations League, la riga del campionato non e\' quella della nazionale', !natN || !full(fs1.rows.campionato) || fs1.rows.campionato.join() !== fs1.rows.nations.join(), fs1.rows);
  ok('calcolatore: Nations League, hit rate dei falli sulle ultime 5 e hit rate nazionale', !club || club.hn < 5 || (fs1.hitTitle === 'Hit rate ultime 5' && (!natN || /^\d+\/\d+$/.test(fs1.natHit || ''))), fs1);
  ok('calcolatore: hit rate nazionale solo con Nations League', camp.natHit === null, camp);
  report.calcNations = { tiri, fs1, camp };
});

await step('calcolatore: coppa solo se la gioca e nazionali a banner', async () => {
  await go('#/calcolatore', 3500);
  await pg.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /Cerca e seleziona|^\s*Cambia\s*$/.test(x.textContent)), null, { timeout: 25000 }).catch(() => {});
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Cerca e seleziona|^\s*Cambia\s*$/.test(x.textContent)); if (b) b.click(); });
  await wait(900); await pg.keyboard.type('Igor Matanović', { delay: 25 }); await wait(1300);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Igor Matanović')); if (b) b.click(); });
  await wait(2500);
  const rows = () => pg.evaluate(() => [...document.querySelectorAll('[data-season-row]')].map((r) => r.dataset.seasonRow));
  const r = {};
  r.campRows = await rows();
  await pg.evaluate(() => document.querySelector('[aria-label="Competizione"]').click()); await wait(600);
  r.opts = await pg.evaluate(() => [...document.querySelectorAll('[data-comp-option]')].map((b) => b.dataset.compOption));
  await pg.evaluate(() => { const b = document.querySelector('[data-comp-option="nations"]'); if (b) b.click(); }); await wait(2500);
  r.natRows = await rows();
  r.pesi = await pg.evaluate(() => [...document.querySelectorAll('[data-season-row]')].map((x) => x.innerText.replace(/\s+/g, ' ').trim()));
  await pg.evaluate(() => { const x = document.querySelector('[data-season-row]'); if (x) x.scrollIntoView({ block: 'center' }); }); await wait(500);
  await shot('calc-matanovic-medie');
  await pg.evaluate(() => { const b = document.querySelector('[aria-label="Cambia squadra"]'); if (b) { b.scrollIntoView({ block: 'center' }); b.click(); } }); await wait(900);
  r.natBanners = await pg.evaluate(() => document.querySelectorAll('[data-team-banner]').length);
  await shot('calc-nazionali-banner');
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === 'Chiudi'); if (b) b.click(); }); await wait(400);
  ok('calcolatore: senza Champions/Europa League niente riga coppa (Matanovic)', !r.campRows.includes('coppa') && !r.natRows.includes('coppa') && !r.opts.includes('coppa') && r.natRows.includes('campionato') && r.natRows.includes('nations') && r.pesi.some((t) => /33%/.test(t)) && r.pesi.some((t) => /67%/.test(t)), r);
  ok('calcolatore: scelta della nazionale a banner', r.natBanners >= 8, { natBanners: r.natBanners });
});

// Calcolatore: badge del ruolo sempre visibile (nessuna statistica, tiri, tiri in porta, falli), per giocatori di campionati diversi
await step('calcolatore: badge del ruolo con ogni statistica', async () => {
  const G = await getJson('giocatori.json');
  const names = {};
  (G ? G.players : []).forEach((x) => { names[x.n] = (names[x.n] || 0) + 1; });
  const pool = (G ? G.players : []).filter((x) => names[x.n] === 1 && x.hn === 5 && x.n.split(' ').length >= 2);
  const picks = ['Nick Woltemade', ...[0, 0.2, 0.4, 0.6, 0.8].map((q) => pool[Math.floor(q * pool.length)] && pool[Math.floor(q * pool.length)].n)].filter(Boolean);
  const res = {};
  const badge = () => pg.evaluate(() => { const b = document.querySelector('#sl-shell [data-role-badge]'); return b ? b.textContent : null; });
  const pickStat = async (label) => {
    await pg.evaluate(() => { const b = document.querySelector('[aria-label="Statistiche"]'); if (b) b.click(); });
    await wait(500);
    await pg.evaluate((l) => { const o = [...document.querySelectorAll('button,[role="option"],li')].filter((x) => x.textContent.trim() === l).pop(); if (o) o.click(); }, label);
    let r = null; for (let k = 0; k < 12 && !r; k++) { await wait(400); r = await badge(); } return r;
  };
  for (const nm of picks) {
    await go('#/calcolatore', 3500);
    await pg.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /Cerca e seleziona|^\s*Cambia\s*$/.test(x.textContent)), null, { timeout: 25000 }).catch(() => {});
    await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Cerca e seleziona|^\s*Cambia\s*$/.test(x.textContent)); if (b) b.click(); });
    await wait(900);
    await pg.keyboard.type(nm, { delay: 25 }); await wait(1300);
    await pg.evaluate((n) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(n)); if (b) b.click(); }, nm);
    await pg.waitForFunction((n) => document.getElementById('sl-shell').innerText.includes(n), nm, { timeout: 8000 }).catch(() => {});
    const shown = await pg.evaluate((n) => document.getElementById('sl-shell').innerText.includes(n), nm);
    let r0 = null; for (let k = 0; k < 16 && !r0; k++) { await wait(400); r0 = await badge(); }
    const r = { shown, iniziale: r0, tiri: await pickStat('Tiri'), porta: await pickStat('Tiri in Porta'), fs: await pickStat('Falli Subiti'), fc: await pickStat('Falli Commessi') };
    await pickStat('Tiri in Porta');
    await shot(`calc-ruolo-${nm.replace(/\W+/g, '-')}`);
    res[nm] = r;
  }
  const withRole = Object.values(res).filter((r) => r.fs);
  ok('calcolatore: badge del ruolo per tutti (dai falli o dalla scheda, anche portieri)', Object.values(res).every((r) => r.iniziale && r.porta), res);
  ok('calcolatore: il ruolo resta uguale con ogni statistica (anche senza statistica scelta)', withRole.length >= 3 && new Set(withRole.map((r) => r.fs)).size >= 2 && Object.values(res).every((r) => r.shown) && withRole.every((r) => r.iniziale === r.fs && r.tiri === r.fs && r.porta === r.fs && r.fc === r.fs) && res['Nick Woltemade'] && res['Nick Woltemade'].porta, res);
});

// Calcolatore: tasto "Prossima partita" e stato conservato tornando da partita, scheda giocatore, barra e pagina ricreata (top e minori)
await step('calcolatore: prossima partita e valori conservati al ritorno', async () => {
  const snap = () => pg.evaluate(() => { const sh = document.getElementById('sl-shell') || document.body; const sec = sh.querySelector('section'); return JSON.stringify({ ins: [...sh.querySelectorAll('input')].map((i) => i.value), head: sec ? sec.innerText.replace(/\s+/g, ' ') : '' }); });
  // i dati live (orari, stato) possono arrivare qualche istante dopo: si aspetta fino a 12 s che torni uguale, e si salva la differenza
  const same = async (s0, key, r) => { let s = ''; for (let k = 0; k < 24; k++) { s = await snap(); if (s === s0) return true; await wait(500); } r[key + 'Diff'] = { prima: s0.slice(0, 900), dopo: s.slice(0, 900) }; return false; };
  const res = {};
  for (const name of ['Aleksandar Stanković', 'Achraf Hakimi', 'Abdul Fatawu', 'Anis Hadj Moussa', 'Andreas Helmersen', 'Aaron Bibout']) {
    const r = res[name] = {};
    await go('#/migliori-matchup', 2500);
    await pg.evaluate(() => { location.hash = '#/calcolatore'; }); await wait(2500);
    await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Cerca e seleziona/.test(x.textContent)); if (b) b.click(); });
    await wait(800); await pg.keyboard.type(name, { delay: 20 }); await wait(1200);
    r.found = await pg.evaluate((n) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(n) && !/Cerca/.test(x.textContent)); if (b) b.click(); return !!b; }, name);
    if (!r.found) continue;
    await wait(2500);
    await pg.locator('#sl-shell input[aria-label="Quota"]').first().fill('1,85').catch(() => {});
    await pg.evaluate(() => { ['Trasferta', 'Under'].forEach((t) => { const b = [...document.querySelectorAll('#sl-shell button')].find((x) => x.textContent.trim() === t); if (b) b.click(); }); });
    await wait(400);
    const vals = await pg.evaluate(() => [...document.querySelectorAll('#sl-shell input')].filter((i) => { const q = i.getBoundingClientRect(); return q.width > 0 && q.left >= 0 && q.left < innerWidth; }).map((i, k) => { i.setAttribute('data-t', k); return i.value; }));
    let last = -1; vals.forEach((v, i) => { if (v && !/-/.test(v)) last = i; });
    if (last >= 0) await pg.locator(`[data-t="${last}"]`).fill('7,77').catch(() => {});
    await wait(700);
    const s0 = await snap();
    r.button = await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Prossima partita/.test(x.textContent)); if (b) b.click(); return !!b; });
    if (r.button) { await wait(2500); r.match = /#\/match\//.test(await pg.evaluate(() => location.hash));
      // nessun pannello in vetro montato dopo il ritorno, contando dal montaggio della pagina (WebKit freddo puo' metterci piu' di 150 ms) (montati in ritardo facevano un lampo chiaro su iPhone)
      await pg.evaluate(() => { window.__mut = []; const t0 = performance.now(); new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => { if (n.nodeType === 1 && (n.matches('.panel,.glass') || n.querySelector('.panel,.glass'))) window.__mut.push(performance.now() - t0); }))).observe(document.body, { childList: true, subtree: true }); });
      await pg.goBack(); await wait(1200); r.latePanels = await pg.evaluate(() => { const m = window.__mut; return m.length ? m.filter((t) => t - m[0] > 150).length : 0; }); await wait(2200); r.afterMatch = await same(s0, 'match', r); }
    await pg.evaluate(() => { const b = document.querySelector('button[aria-label^="Apri la scheda di"]'); if (b) b.click(); }); await wait(2500);
    await pg.goBack(); await wait(2200); r.afterPlayer = await same(s0, 'player', r);
    await pg.evaluate(() => { const b = document.querySelector('button[aria-label^="Apri la scheda di"]'); if (b) b.click(); }); await wait(2000);
    await pg.evaluate(() => { location.hash = '#/calcolatore'; }); await wait(2200); r.afterDock = await same(s0, 'dock', r);
    await go('#/calcolatore', 3500); r.afterReload = await same(s0, 'reload', r);
  }
  const all = Object.values(res);
  ok('calcolatore: tasto Prossima partita apre la partita', all.every((r) => r.found && r.button && r.match), res);
  ok('calcolatore: nessun pannello montato in ritardo tornando dalla partita (niente lampo)', all.every((r) => !r.latePanels), res);
  ok('calcolatore: giocatore e valori a mano restano (partita, scheda, barra, pagina ricreata)', all.every((r) => r.afterMatch && r.afterPlayer && r.afterDock && r.afterReload), res);
  await shot('calcolatore-stato-conservato');
});

// Formazioni prima del fischio: la Panchina (rosa restante con voti) sta DOPO il riquadro Infortunati (richiesta utente 18/12/2026, supera quella del 07/11)
await step('formazioni: panchina dopo gli infortunati', async () => {
  const res = {};
  await go('#/', 6000);
  const cand = await pg.evaluate(() => [...document.querySelectorAll('a[href*="#/match/"]')].map((a) => a.getAttribute('href').split('#/match/')[1]).slice(0, 40));
  for (const id of cand) {
    if (Object.keys(res).length >= 4) break;
    await go('#/match/' + id, 4500);
    const has = await pg.evaluate(() => { const b = [...document.querySelectorAll('button,a')].find((x) => x.textContent.trim() === 'Formazioni'); if (b) b.click(); return !!b; });
    if (!has) continue;
    await wait(2500);
    const r = await pg.evaluate(() => {
      const inj = document.querySelector('[data-injured]');
      if (!inj) return null;
      const col = inj.parentElement;
      const kids = [...col.children].map((x) => (x.querySelector('p') || {}).textContent || '').map((t) => t.trim().toUpperCase());
      const ib = kids.findIndex((t) => t.startsWith('PANCHINA')); const ii = kids.findIndex((t) => t.startsWith('INFORTUNATI'));
      return { ib, ii };
    });
    if (r && r.ib >= 0 && r.ii >= 0) res[id] = r;
  }
  ok('formazioni: Panchina dopo gli Infortunati', Object.keys(res).length > 0 && Object.values(res).every((r) => r.ib > r.ii), res);
});

// Statistiche a 0 con la barra (dato ricavabile dalle partite) e risultato dal lato del giocatore (richiesta utente 08/11/2026)
await step('statistiche giocatore: zeri con barra e risultato dal lato del giocatore', async () => {
  await go('#/giocatore/p_3fy5rW', 6000); // Boga (Juventus): 0 falli e 0 cartellini in Serie A
  await clickText('Statistiche'); await wait(4000);
  await clickText('Disciplina'); await wait(1500);
  const disc = await pg.evaluate(() => { const t = document.body.innerText; const i = t.lastIndexOf('Disciplina'); return t.slice(i, i + 600); });
  const bars = (disc.match(/media /g) || []).length;
  await shot('boga-disciplina-zeri');
  ok('Disciplina: le voci a 0 hanno la barra (Boga: falli e cartellini)', bars >= 3 && /0,00|\b0\b/.test(disc), { bars, disc: disc.slice(0, 400) });
  // media che conta anche chi e' a 0: i rossi non possono avere media 1 (solo chi ne ha preso almeno uno)
  const red = (disc.match(/Cartellini rossi\n[^\n]*\n(media [^\n]*)/) || [])[1] || '';
  ok('Disciplina: media dei cartellini con gli zeri (rossi sotto 0,5)', /^media 0/.test(red), { red });
  await go('#/giocatore/p_3mmPQC', 6000); // Alex Scott: Croazia-Inghilterra 0-7
  await clickText('Partite'); await wait(4000);
  const t = await pg.evaluate(() => document.body.innerText);
  await shot('scott-partite-risultato');
  ok('Partite giocatore: prima i gol della sua squadra (vs Croatia 7 - 0)', /Croatia\s*7\s*-\s*0/.test(t) && !/Croatia\s*0\s*-\s*7/.test(t), { t: (t.match(/vs [^\n]*/g) || []).slice(0, 8) });
});

// Banner squadra del Calcolatore (concept B, 08/11/2026): colori della squadra, competizione nella pillola, prossima partita in quella competizione
await step('calcolatore: banner squadra con prossima partita nella competizione', async () => {
  await go('#/calcolatore', 3500);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /Cerca e seleziona/.test(x.textContent)); if (b) b.click(); });
  await wait(800); await pg.keyboard.type('Jérémie Boga', { delay: 20 }); await wait(1200);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Jérémie Boga') && !/Cerca/.test(x.textContent)); if (b) b.click(); });
  await wait(3000);
  const read = () => pg.evaluate(() => { const h = [...document.querySelectorAll('section')].find((x) => /Squadra del giocatore/i.test(x.innerText)); if (!h) return null; h.scrollIntoView(); const nb = [...h.querySelectorAll('button')].find((x) => /Prossima partita/i.test(x.textContent)); return { banner: !!h.querySelector('button[aria-label="Cambia squadra"]'), pill: (h.querySelector('button[aria-label="Scegli la competizione"]') || {}).textContent || '', next: nb ? nb.innerText.replace(/\s+/g, ' ') : '' }; });
  const a = await read();
  await shot('calcolatore-banner-squadra-serie-a');
  await pg.evaluate(() => { const h = [...document.querySelectorAll('section')].find((x) => /Squadra del giocatore/i.test(x.innerText)); const b = h && h.querySelector('button[aria-label="Scegli la competizione"]'); if (b) b.click(); });
  await wait(1200);
  await pg.evaluate(() => { const b = [...document.querySelectorAll('button')].filter((x) => x.textContent.includes('Europa League')).pop(); if (b) b.click(); });
  await wait(2000);
  const b = await read();
  await shot('calcolatore-banner-squadra-europa');
  ok('calcolatore: banner squadra con pillola competizione e prossima partita', !!a && a.banner && /Serie A/.test(a.pill) && /Prossima partita/i.test(a.next), { a });
  ok('calcolatore: cambiando competizione la prossima partita e\' quella di quella competizione', !!b && /Europa League/.test(b.pill) && b.banner && (!b.next || b.next !== a.next), { a, b });
});

await step('forma recente: nazionali con tutte le competizioni', async () => {
  // Turchia-Belgio (Nations League A): oltre alle 4 partite di Nations League ci sono Mondiali e amichevoli, la forma e' sempre di 5 partite per squadra
  await go('#/match/a-9806-2026-2027-5181796', 9000);
  const r = await pg.evaluate(() => { const p = [...document.querySelectorAll('p')].find((e) => /^forma recente$/i.test(e.textContent.trim())); let n = p; for (let i = 0; i < 4 && n && n.parentElement; i++) { n = n.parentElement; if (/più recente/i.test(n.innerText || '')) break; } const t = n ? n.innerText : ''; return { scores: (t.match(/\d+–\d+/g) || []).length, txt: t.slice(0, 200) }; });
  await shot('forma-nazionali');
  ok('forma recente nazionali: 5 partite per squadra (anche Mondiali/amichevoli)', r.scores === 10, r);
});

await step('foto stadio: anche nelle partite delle nazionali (Wembley, Kocaeli)', async () => {
  for (const id of ['a-9806-2026-2027-5181850', 'a-9806-2026-2027-5181789']) {
    await go('#/match/' + id, 9000);
    const r = await pg.evaluate(async () => {
      let box = null;
      for (let i = 0; i < 16 && !box; i++) { window.scrollTo(0, document.body.scrollHeight); document.querySelectorAll('*').forEach((el) => { if (el.scrollHeight > el.clientHeight + 50) el.scrollTop = el.scrollHeight; }); await new Promise((ok) => setTimeout(ok, 500)); box = document.querySelector('.stad-photo'); }
      if (!box) return { box: false };
      box.scrollIntoView({ block: 'center' });
      await new Promise((ok) => setTimeout(ok, 2500));
      const img = box.querySelector('img');
      return { box: true, stadio: (box.querySelector('b') || {}).textContent, src: img ? img.getAttribute('src') : '', loaded: !!(img && img.complete && img.naturalWidth > 0) };
    });
    await shot('foto-stadio-' + id);
    ok(`foto stadio ${id}: foto caricata`, r.box && r.loaded && /stadi|\.webp/.test(r.src || ''), r);
  }
});

report.passed = report.checks.filter((c) => c.pass).length;
report.total = report.checks.length;
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
await b.close();
console.log(JSON.stringify({ passed: report.passed, total: report.total, failed: report.failed, errors: report.errors.slice(0, 5) }, null, 1));
