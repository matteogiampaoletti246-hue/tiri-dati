#!/usr/bin/env python3
"""Partite finite che FotMob non da' piu' (401 dal 1/12/2026): dettaglio da fonti alternative (worker `/fx`: diretta.it, ESPN, 365Scores)
salvato in `partite/<lega>/<stagione>.json.gz` nello STESSO formato di `partite.py` (h/a formazioni con voto, e eventi, s statistiche squadra,
p statistiche giocatore, sx tiri con posizione, i arbitro/stadio). Cosi' Hit Rate, Calcolatore, profili, statistiche stagione e mappe tiri
ricominciano a vedere queste partite. Mai dati di LiveScore/PitchAPI nel repository (repo pubblico): se la fonte di formazione o tiri e'
LiveScore quella parte resta fuori (sta su KV, `giocatori_livescore.py`). Parte da giorni_arch/ + giorni/, mai sovrascrive una partita FotMob completa.
Uso: python3 partite_alt.py [DA_YYYY-MM-DD] [A_YYYY-MM-DD]  (default: dal 2026-12-01 a oggi)"""
import json, os, sys, time, gzip, glob, re, unicodedata, datetime, urllib.request, urllib.parse
from concurrent.futures import ThreadPoolExecutor
W = os.environ.get("WORKER", "https://scalperlab-live.matteo-giampaoletti04.workers.dev")
T0 = time.time(); BUDGET = float(os.environ.get("BUDGET_MIN", "40")) * 60
OK_SRC = {"espn", "diretta", "365scores", "archivio"}          # fonti ammesse nel repository
def load(p):
    with gzip.open(p, "rt", encoding="utf-8") as f: return json.load(f)
def dump(p, o):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with gzip.open(p, "wt", encoding="utf-8", compresslevel=9) as f: json.dump(o, f, ensure_ascii=False, separators=(",", ":"))
def norm(s):
    s = unicodedata.normalize("NFD", str(s or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z ]", " ", s).split()
def vuota(x):
    x = x or {}
    return not x.get("s") and not x.get("p") and not x.get("h")
def completa(x):
    x = x or {}
    return bool(x.get("h") and x.get("p") and "sx" in x)
def mappa_incompleta(x):
    """Mappa tiri con MENO tiri della riga "Tiri totali" delle statistiche (regola 19/12/2026: mappa e statistiche devono coincidere): la partita si rilegge,
    il worker prova le altre fonti (365Scores) e tiene la mappa piu' completa."""
    try:
        t = ((x or {}).get("s") or {}).get("total_shots")
        sx = (x or {}).get("sx")
        if not t or sx is None: return False
        want = sum(int(str(v).split()[0]) for v in t if v is not None)
        return len(sx) < want
    except Exception: return False
def senza_minuti(x):
    P = (x or {}).get("p") or {}
    return bool(P) and not any((v or {}).get("minutes_played") for v in P.values())

class Names:
    """nome (anche "A. Wharton", solo cognome) -> id giocatore, tra le due distinte della partita"""
    def __init__(self, rec):
        self.rows = []
        for k in ("h", "a"):
            for p in ((rec.get(k) or {}).get("st") or []) + ((rec.get(k) or {}).get("sb") or []):
                if p[0]: self.rows.append((p[0], norm(p[1]), k))
    def find(self, name, side=None):
        t = norm(name)
        if not t: return None
        cand = [r for r in self.rows if side is None or r[2] == side] or self.rows
        for r in cand:
            if r[1] == t: return r[0]
        last = t[-1]
        m = [r for r in cand if r[1] and r[1][-1] == last]
        if len(m) == 1: return m[0][0]
        if len(m) > 1 and len(t[0]) <= 2:
            m2 = [r for r in m if r[1][0][:1] == t[0][:1]]
            if len(m2) == 1: return m2[0][0]
        m3 = [r for r in cand if set(t) <= set(r[1])]
        return m3[0][0] if len(m3) == 1 else None

def lineup(L, tid):
    if not L: return None
    rows = L.get("s") or []; bench = L.get("b") or []
    if not rows: return None
    st = []
    for i, r in enumerate(rows):
        pid = r[7]
        if not pid: return None            # senza id FotMob certo la distinta non entra (mai nomi a caso)
        if L.get("l") or r[2] is None: pos = 20 + i
        elif r[2] <= 0.06: pos = 11
        else: pos = 30 + int(round((r[2] - 0.25) * 100)) * 2 + int(round((1 - (r[3] if r[3] is not None else .5)) * 10))
        x = [pid, r[0], r[1], pos, r[6]]
        if r[4]: x.append("C")
        st.append(x)
    sb = [[r[7], r[0], r[1], None, r[6]] for r in bench if r[7]]
    tid = int(tid) if str(tid).isdigit() else tid
    out = {"id": tid, "f": L.get("f"), "r": None, "st": st, "sb": sb}
    if L.get("co"): out["co"] = L["co"]
    return out

def convert(d, hid, aid):
    rec = {}
    lu_ok = d.get("luSrc") in OK_SRC
    if lu_ok:
        h = lineup(d.get("h"), d.get("hi") or hid); a = lineup(d.get("a"), d.get("ai") or aid)
        if h and a: rec["h"] = h; rec["a"] = a
    nm = Names(rec)
    ev = []
    for e in d.get("ev") or []:
        side = "h" if e.get("h") else "a"
        x = {"time": e["t"], "isHome": bool(e.get("h"))}
        if e.get("a"): x["overloadTime"] = e["a"]
        pid = e.get("id") or nm.find(e.get("n"), side)
        if e["ty"] == "Goal":
            x["type"] = "Goal"; x["nameStr"] = e.get("n")
            if e.get("as"): x["assistStr"] = e["as"]
            if e.get("og"): x["goalDescription"] = "Own goal"
            elif e.get("pen"): x["goalDescription"] = "Penalty"
            if e.get("sc"): x["homeScore"], x["awayScore"] = e["sc"][0], e["sc"][1]
        elif e["ty"] == "Card":
            x["type"] = "Card"; x["card"] = e.get("cd") or "Yellow"; x["nameStr"] = e.get("n")
        elif e["ty"] == "Substitution":
            oid = e.get("oid") or nm.find(e.get("o"), side)
            x["type"] = "Substitution"; x["swap"] = [{"id": str(pid) if pid else None, "name": e.get("n")}, {"id": str(oid) if oid else None, "name": e.get("o")}]
        else: continue
        if pid and e["ty"] != "Substitution": x["p"] = [pid, e.get("n")]
        ev.append(x)
    # punteggio progressivo dei gol se la fonte non lo da'
    hs = as_ = 0
    for x in ev:
        if x.get("type") == "Goal":
            og = x.get("goalDescription") == "Own goal"
            if x["isHome"] != og: hs += 1
            else: as_ += 1
            x.setdefault("homeScore", hs); x.setdefault("awayScore", as_)
    if ev: rec["e"] = ev
    if d.get("stats") and d.get("stSrc") in OK_SRC:
        s = {}
        for g in (d["stats"].get("All") or []):
            if g[0] != "top_stats": s[g[0]] = [None, None]
            for k, _t, vh, va, ph, pa, fm in g[2]:
                if k in s: continue
                def f(v, tot):
                    return "%s (%s%%)" % (v, round(v * 100 / tot)) if fm == "integerWithPercentage" and tot else v
                s[k] = [f(vh, ph), f(va, pa)]
        if any(v[0] is not None for v in s.values()): rec["s"] = s
    pl = d.get("pl") or {}
    if pl and d.get("plSrc") in OK_SRC:
        p = {}
        for pid, v in pl.items():
            dd = {}
            for _g, _t, items in v[3]:
                for k, _l, val, tot, _fm in items:
                    if val is None or val == 0: continue
                    dd.setdefault(k, val)
                    if tot: dd.setdefault(k + "_t", tot)
            if dd: p[str(pid)] = dd
        if p: rec["p"] = p
    sx = []
    if d.get("shSrc") in OK_SRC:
        for r in d.get("sh") or []:
            side = "h" if str(r[2]) == str(d.get("hi") or hid) else "a"
            pid = nm.find(r[3], side)
            if not pid or r[4] is None or r[5] is None: continue
            sx.append(list(r[:2]) + [int(r[2]) if str(r[2]).isdigit() else r[2], pid] + list(r[4:19]) + [pid])
    if d.get("shSrc") in OK_SRC: rec["sx"] = sx
    i = {}
    if (d.get("ref") or {}).get("n"): i["ref"] = d["ref"]["n"]
    if d.get("stad"): i["st"] = d["stad"] if isinstance(d["stad"], str) else (d["stad"] or {}).get("n")
    i = {k: v for k, v in i.items() if v}
    if i: rec["i"] = i
    rec["alt"] = d.get("src") or d.get("luSrc") or "alt"
    minuti(rec)
    return rec

def minuti(rec, force=False):
    """Minuti giocati di ogni giocatore, ricavati da formazioni ed eventi (13/12/2026). Le statistiche giocatore delle fonti alternative non hanno `minutes_played`:
    senza minuti Hit Rate, Calcolatore e profili scartavano la partita (Cunha-Coventry: 69' e 2 gol, non contata nelle ultime 5). Titolare = fino al cambio o al rosso
    (altrimenti fine partita), subentrato = dal minuto del cambio. Giocatori in distinta senza altre statistiche entrano comunque con i soli minuti (0 tiri = 0 vero).
    Stessa convenzione di FotMob: uscito al minuto t = t (45 se t e' 45/46, cambio all'intervallo), entrato al t = 90 - t (45 se t e' 45/46); supplementari = fine 120.
    Solo se la distinta di entrambe le squadre e' nota. Non tocca mai un `minutes_played` gia' presente."""
    h, a = rec.get("h") or {}, rec.get("a") or {}
    if not (h.get("st") and a.get("st")): return 0
    ev = rec.get("e") or []
    # eventi parziali (ESPN appena a fine partita ne aveva 7 su 16: Cunha uscito al 69' risultava da 90'): con meno di 6 cambi i minuti non si inventano,
    # la partita si rilegge (`rt`); solo dopo 3 riletture (partite davvero con pochi cambi) valgono comunque
    if not force and sum(1 for x in ev if x.get("type") == "Substitution") < 6: return 0
    # solo competizioni con i tiri per giocatore (altrimenti non c'e' nulla da contare e uno 0 sarebbe inventato)
    if not any("total_shots" in (v or {}) for v in (rec.get("p") or {}).values()): return 0
    end = 120 if any((x.get("time") or 0) > 90 and not x.get("overloadTime") for x in ev) else 90
    out, inn = {}, {}
    for x in ev:
        t = x.get("time")
        if not isinstance(t, (int, float)): continue
        if x.get("type") == "Substitution":
            sw = x.get("swap") or []
            if len(sw) == 2:
                if (sw[0] or {}).get("id"): inn.setdefault(str(sw[0]["id"]), t)
                if (sw[1] or {}).get("id"): out.setdefault(str(sw[1]["id"]), t)
        elif x.get("type") == "Card" and str(x.get("card") or "").lower() in ("red", "yellowred", "secondyellow") and x.get("p"):
            out.setdefault(str(x["p"][0]), t)
    half = lambda t: t in (45, 46)
    P = rec.setdefault("p", {})
    n = 0
    for L in (h, a):
        for r in L.get("st") or []:
            pid = str(r[0]); t = out.get(pid)
            m = end if t is None else (45 if half(t) else int(t))
            if m > 0 and "minutes_played" not in P.setdefault(pid, {}): P[pid]["minutes_played"] = m; n += 1
        for r in L.get("sb") or []:
            pid = str(r[0]); t = inn.get(pid)
            if t is None: continue
            m = 45 if half(t) else max(1, end - int(t))
            tt = out.get(pid)
            if tt is not None and tt > t: m = max(1, int(tt) - int(t))
            if "minutes_played" not in P.setdefault(pid, {}): P[pid]["minutes_played"] = m; n += 1
    for pid in [k for k, v in P.items() if not v]: del P[pid]
    if n: rec["mn"] = 1          # minuti ricavati da formazioni ed eventi, non dati dalla fonte (`incompleta` in partite.py riprova a scaricarli veri)
    return n

def ripara():
    """Rifa i minuti mancanti (e gli id squadra interi) in TUTTE le partite d'archivio dal 2026 (FotMob e fonti alternative): python3 partite_alt.py --ripara"""
    tot = 0
    for f in sorted(glob.glob("partite/*/*.json.gz")):
        if os.path.basename(f)[:4] < "2026": continue
        try: o = load(f)
        except Exception: continue
        ch = 0
        for m in (o.get("m") or {}).values():
            for k in ("h", "a"):
                if isinstance((m.get(k) or {}).get("id"), str) and m[k]["id"].isdigit(): m[k]["id"] = int(m[k]["id"]); ch += 1
            if not (m.get("h") and m.get("a") and m.get("p")): continue
            ch += minuti(m, force=(m.get("rt") or 0) >= 3 or bool(m.get("alt") and (m.get("rt") or 0) >= 3))
        if ch: dump(f, o); tot += ch; print(f, ch)
    print("ripara:", tot, "correzioni")

def fetch(m):
    day, lg, mid, hn, an, k, hi, ai, sk = m
    q = {"id": mid, "h": hn, "a": an, "l": lg, "s": sk, "k": k}
    if hi: q["hi"] = hi
    if ai: q["ai"] = ai
    u = W + "/fx?" + urllib.parse.urlencode(q)
    for t in range(2):
        try: return m, json.load(urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "scalperlab-partite-alt"}), timeout=90))
        except Exception: time.sleep(2)
    return m, None

def main():
    a = sys.argv[1:]
    d0 = a[0] if a else "2026-12-01"
    d1 = a[1] if len(a) > 1 else datetime.date.today().isoformat()
    # calendario: giorni_arch (archivio completo) + giorni (finestra recente), stessa forma di riga
    rows = {}
    for f in sorted(glob.glob("giorni_arch/*.json") + glob.glob("giorni/*.json")):
        day = os.path.basename(f)[:10]
        if not (d0 <= day <= d1): continue
        try: j = json.load(open(f))
        except Exception: continue
        for r in (j.get("m") if isinstance(j, dict) else j) or []:
            if len(r) > 8 and r[8] == "f": rows[str(r[0])] = (day, r)
    # stagione di ogni partita: arch/<lega>/<stagione>.json -> fix
    seas = {}
    leagues = {str(r[1]) for _, r in rows.values()}
    for lg in leagues:
        for p in glob.glob("arch/%s/*.json" % lg):
            sk = os.path.basename(p)[:-5]
            if sk.endswith("_s"): continue
            try: fx = json.load(open(p)).get("fix") or []
            except Exception: continue
            for m in fx: seas.setdefault((lg, str(m[0])), sk)
    cache, todo = {}, []
    for mid, (day, r) in rows.items():
        lg = str(r[1]); sk = seas.get((lg, mid))
        if not sk: continue
        p = "partite/%s/%s.json.gz" % (lg, sk)
        if p not in cache: cache[p] = load(p) if os.path.exists(p) else {"done": False, "m": {}}
        cur = cache[p]["m"].get(mid)
        if cur and not vuota(cur) and ((completa(cur) and not (cur.get("alt") and (senza_minuti(cur) or mappa_incompleta(cur)))) or not cur.get("alt")): continue   # senza minuti si rilegge: la partita non conta per Hit Rate e profili
        if cur and cur.get("alt") and (cur.get("rt") or 0) >= (8 if mappa_incompleta(cur) else 4): continue
        todo.append((day, lg, mid, r[5], r[6], r[2], r[3], r[4], sk))
    todo.sort(reverse=True)
    print(len(rows), "finite;", len(todo), "da riempire", flush=True)
    n = 0
    with ThreadPoolExecutor(4) as ex:
        for m, d in ex.map(fetch, todo):
            if time.time() - T0 > BUDGET: print("budget finito"); break
            day, lg, mid, hn, an, k, hi, ai, sk = m
            p = "partite/%s/%s.json.gz" % (lg, sk)
            cur = cache[p]["m"].get(mid)
            if not d or d.get("err"):
                if cur is not None: cur["rt"] = (cur.get("rt") or 0) + 1
                continue
            try: rec = convert(d, hi, ai)
            except Exception as e: print("conv", mid, e); continue
            if not (rec.get("h") or rec.get("p") or rec.get("s") or rec.get("e")):
                if cur is not None: cur["rt"] = (cur.get("rt") or 0) + 1
                continue
            if cur and cur.get("alt"):
                rec["rt"] = (cur.get("rt") or 0) + 1
                if rec["rt"] >= 3: minuti(rec, force=True)
            cache[p]["m"][mid] = rec; n += 1
    for p, o in cache.items(): dump(p, o)
    print(n, "partite scritte in", len(cache), "file")
if __name__ == "__main__":
    ripara() if "--ripara" in sys.argv else main()
