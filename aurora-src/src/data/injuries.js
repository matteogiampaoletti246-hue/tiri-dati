// Infortunati, squalificati e assenti (infortuni.py, 3 volte al giorno): FotMob nel file infortuni.json, decisione completa
// con LiveScore su KV (RAW.infortuniKv, worker /r?k=idx:inj). Voce: { k: inj|sus|abs, r: motivo inglese, ed: rientro ISO|null, e: rientro testo, n: partite saltate }
import { RAW } from './load';

const IT = [
  [/cruciate/i, 'Lesione al legamento crociato'], [/meniscus/i, 'Lesione al menisco'], [/hamstring/i, 'Problema ai flessori'],
  [/thigh/i, 'Problema alla coscia'], [/calf/i, 'Problema al polpaccio'], [/groin/i, 'Problema all\'inguine'], [/sprained ankle/i, 'Distorsione alla caviglia'],
  [/broken ankle/i, 'Frattura alla caviglia'], [/ankle/i, 'Problema alla caviglia'], [/achilles/i, 'Problema al tendine d\'Achille'], [/knee/i, 'Problema al ginocchio'],
  [/muscle|strain/i, 'Problema muscolare'], [/broken nose/i, 'Frattura al naso'], [/broken jaw/i, 'Frattura alla mascella'], [/broken leg/i, 'Frattura alla gamba'],
  [/broken wrist/i, 'Frattura al polso'], [/broken finger/i, 'Frattura al dito'], [/collarbone/i, 'Problema alla clavicola'], [/dislocated shoulder/i, 'Lussazione alla spalla'],
  [/shoulder/i, 'Problema alla spalla'], [/elbow/i, 'Problema al gomito'], [/hand/i, 'Problema alla mano'], [/foot/i, 'Problema al piede'], [/heel/i, 'Problema al tallone'],
  [/shin/i, 'Problema alla tibia'], [/hip/i, 'Problema all\'anca'], [/back/i, 'Problema alla schiena'], [/concussion/i, 'Commozione cerebrale'], [/head/i, 'Trauma alla testa'],
  [/eye/i, 'Problema all\'occhio'], [/leg/i, 'Problema alla gamba'], [/tendon/i, 'Problema al tendine'], [/illness/i, 'Malattia'], [/gastro/i, 'Problema gastrointestinale'],
  [/^unknown/i, 'Infortunio'], [/knock/i, 'Colpo'], [/discomfort/i, 'Fastidio fisico'], [/fitness/i, 'Non al meglio della forma'], [/injur/i, 'Infortunio'],
];
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

export const reasonIt = (r) => {
  if (!r) return 'Infortunato';
  const hit = IT.find(([re]) => re.test(r));
  return hit ? hit[1] : r;
};

// rientro previsto da FotMob: chiave (early/mid/late + mese, circa N settimane, ecc.) -> data stimata + testo italiano
const MONTHS_EN = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function parseReturn(v) {
  const e = (v.x && v.x.expectedReturn) || {};
  const key = String(e.expectedReturnKey || '').replace('expected_return_date_', '');
  const base = v.s || new Date().toISOString().slice(0, 10);
  const rel = { a_few_days: [4, 'Pochi giorni'], about_a_week: [7, 'Circa una settimana'], about_1_2_weeks: [14, '1-2 settimane circa'], a_few_weeks: [21, 'Alcune settimane'], back_in_training: [7, 'Di nuovo in gruppo'] }[key];
  if (rel) return { ed: addDays(base, rel[0]), text: rel[1] };
  if (key === 'out_for_season') return { ed: null, text: 'Fuori per la stagione' };
  if (key === 'doubtful') return { ed: null, text: 'Dubbio' };
  const prm = String(e.expectedReturnDateParam || '').toLowerCase().split(' ');
  const mi = MONTHS_EN.indexOf(prm[0]);
  if (mi >= 0 && /^(early|mid|late)$/.test(key)) {
    const y = Number(prm[1]);
    const day = key === 'early' ? 10 : key === 'mid' ? 20 : new Date(Date.UTC(y, mi + 1, 0)).getUTCDate();
    const pre = key === 'early' ? 'Inizio' : key === 'mid' ? 'Metà' : 'Fine';
    return { ed: `${y}-${String(mi + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`, text: `${pre} ${MESI[mi]} ${y}` };
  }
  return { ed: v.ed || null, text: v.e || null };
}

const itText = (e) => {
  const t = String(e || '').trim();
  if (!t) return null;
  const m = t.toLowerCase().match(/^(early|mid|late)?[\s-]*(january|february|march|april|may|june|july|august|september|october|november|december)\s*(\d{4})?$/);
  if (m) {
    const pre = { early: 'Inizio', mid: 'Metà', late: 'Fine' }[m[1]] || '';
    return `${pre ? `${pre} ` : ''}${MESI[MONTHS_EN.indexOf(m[2])]}${m[3] ? ` ${m[3]}` : ''}`;
  }
  const rel = [[/few days/i, 'Pochi giorni'], [/about a week/i, 'Circa una settimana'], [/1-2 weeks|1 2 weeks/i, '1-2 settimane circa'], [/2-3 weeks/i, '2-3 settimane circa'], [/few weeks/i, 'Alcune settimane'], [/season/i, 'Fuori per la stagione'], [/back in training/i, 'Di nuovo in gruppo, non ancora convocato'], [/doubt/i, 'In dubbio']];
  const hit = rel.find(([re]) => re.test(t));
  return hit ? hit[1] : null;
};
const fmtIso = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MESI[m - 1]} ${y}`; };

const injMap = () => (RAW.infortuniKv && RAW.infortuniKv.p) || (RAW.infortuni && RAW.infortuni.p) || null;

// Ultima partita GIOCATA (con minuti) di ogni giocatore, da giocatori.json (11/12/2026, richiesta utente: chi gioca esce subito dagli infortunati;
// se si fa male di nuovo la nuova notizia ha una data piu' recente e lo rimette). Si ricostruisce solo quando cambia il file.
let LAST_SRC = null;
let LAST = null;
let TEAM_DAYS = null; // squadra -> date (ISO) delle sue partite giocate (da chi e' sceso in campo)
let OWN_DAYS = null; // giocatore -> date (ISO) in cui e' sceso in campo
let TEAM_OF = null;
const isoOf = (m) => `${m.slice(0, 4)}-${m.slice(4, 6)}-${m.slice(6, 8)}`;
function build() {
  const g = RAW.giocatori && RAW.giocatori.players;
  if (!g) return false;
  if (LAST_SRC !== g) {
    LAST_SRC = g;
    LAST = new Map(); TEAM_DAYS = new Map(); OWN_DAYS = new Map(); TEAM_OF = new Map();
    g.forEach((p) => {
      let m = '';
      const own = new Set();
      (p.h || []).forEach((r) => {
        if (!(r && r.length > 5 && r[2] && r[5])) return;
        const k = String(r[5]);
        own.add(isoOf(k));
        if (k > m) m = k;
      });
      if (m) LAST.set(p.i, isoOf(m));
      OWN_DAYS.set(p.i, own);
      TEAM_OF.set(p.i, p.t);
      if (p.t) { const td = TEAM_DAYS.get(p.t) || new Set(); own.forEach((d) => td.add(d)); TEAM_DAYS.set(p.t, td); }
    });
  }
  return true;
}
function lastPlayed(id) { return build() ? LAST.get(id) || null : null; }

// Squalifica gia' scontata (28/12/2026, richiesta utente): la notizia senza data di rientro ('s' = giorno della notizia) vale una giornata.
// Se da quel giorno (compreso) la squadra ha giocato una partita e il giocatore non e' sceso in campo, l'ha saltata: ha scontato e torna disponibile.
function banServed(id, since, today) {
  if (!since || !build()) return false;
  const td = TEAM_DAYS.get(TEAM_OF.get(id));
  const own = OWN_DAYS.get(id);
  if (!td) return false;
  for (const d of td) if (d >= since && d < today && !(own && own.has(d))) return true;
  return false;
}

export function injuryOf(playerId) {
  const d = injMap();
  const v = d && d[playerId];
  if (!v) return null;
  if (v.k) {
    if ((v.k === 'inj' || v.k === 'sus') && v.s) { const lp = lastPlayed(playerId); if (lp && lp > v.s) return null; } // ha giocato dopo la notizia: non e' piu' infortunato
    if (v.ed && v.ed <= new Date().toISOString().slice(0, 10)) return null; // rientro previsto gia' arrivato
    if (v.k === 'sus' && !v.ed && banServed(playerId, v.s, new Date().toISOString().slice(0, 10))) return null; // squalifica scontata: la squadra ha giocato e lui l'ha saltata
    if (v.k === 'abs') return { reason: `Fuori dai convocati da ${v.n || 2} partite`, ed: null, label: null, kind: 'abs' };
    if (v.k === 'sus') return { reason: 'Squalificato', ed: v.ed || null, label: null, kind: 'sus' };
    return { reason: reasonIt(v.r), ed: v.ed || null, label: itText(v.e) || (v.ed ? fmtIso(v.ed) : null), kind: 'inj' };
  }
  const { ed, text } = parseReturn(v);
  if (ed && ed < new Date().toISOString().slice(0, 10)) return null; // rientro previsto già passato
  const label = text || null;
  return { reason: reasonIt(v.r), ed, label };
}

// il giocatore è fuori alla data della partita (ISO)? Senza data di rientro resta fuori.
export function isOutOn(playerId, matchISO) {
  const i = injuryOf(playerId);
  if (!i) return false;
  if (i.ed && matchISO) return matchISO < i.ed;
  return true;
}

// Infortunati / squalificati / non convocati della partita per squadra (infortuni_partite.py, FotMob): anche giocatori che non sono nel nostro database.
// -> [{ f: id FotMob, n: nome, i: { reason, label } }] solo se l'elenco e' della partita (stessa data)
export function matchOuts(teamFm, matchISO) {
  const e = RAW.infortuniPartite && RAW.infortuniPartite.t && RAW.infortuniPartite.t[String(teamFm)];
  if (!e || !matchISO || Math.abs(new Date(`${e.d}T12:00:00Z`) - new Date(`${matchISO}T12:00:00Z`)) > 864e5) return []; // data UTC contro data italiana: al massimo un giorno
  return (e.p || []).map((x) => ({
    f: x.f,
    n: x.n,
    k: x.k,
    i: { reason: x.k === 'sus' ? 'Squalificato' : x.k === 'nc' ? 'Non convocato' : reasonIt(x.r), label: x.k === 'nc' ? null : itText(x.e) || (x.ed ? fmtIso(x.ed) : null) },
  }));
}
