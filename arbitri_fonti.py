#!/usr/bin/env python3
"""Arbitri dalle pagine partita delle fonti (21/12/2026, regola fissa): FotMob non risponde piu', quindi l'arbitro designato di OGNI partita dell'app si legge
direttamente dalla scheda della partita su LiveScore (info/soccer/<Eid> -> Refs, nome intero) e, se manca, da diretta.it (df_sui_1_<id> -> MIT÷REF, "Brooks J.").
Prova del 21/12 (diag_arbitri4.json): Chelsea-Aston Villa, Athletic-Betis e Celta B-Eldense avevano gia' l'arbitro su entrambe qualche ora prima del fischio.
Se la fonte non lo ha ancora, nessun nome (mai inventati): si riprova a ogni giro. Se la fonte cambia l'arbitro (sostituzione) vince il nome nuovo.
Partite: righe di giorni/<data>.json (id partita FotMob) da 2 giorni fa a 8 giorni avanti; LiveScore le abbina per Pids["1"] (se presente) o per orario + nomi squadre.
Scrive arbitri_fonti.json {idFotMob: {n, src, at, k}}; l'app lo legge in data/arbitriDesignati.js. Uso: python arbitri_fonti.py [numero_giro]"""
import datetime, gzip, json, os, re, sys, time, unicodedata, urllib.request
from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher
from arbitri_web import canon as full_name, valid_name

OUTF = "arbitri_fonti.json"
CYCLE = int(sys.argv[1]) if len(sys.argv) > 1 else 0
UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1"
LS = "https://prod-cdn-public-api.livescore.com/v1/api/app/"
DIRETTA = "https://www.diretta.it/x/feed/"
FEED_H = {"x-fsign": "SW9D1eZo", "User-Agent": UA, "Accept": "*/*", "Referer": "https://www.diretta.it/", "Origin": "https://www.diretta.it"}
NOW = datetime.datetime.now(datetime.timezone.utc)
TODAY = NOW.date()
STAT = {}


def get(url, headers=None, tries=2):
    for k in range(tries):
        try:
            r = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*", **(headers or {})}), timeout=25).read()
            try:
                r = gzip.decompress(r)
            except Exception:
                pass
            return r.decode("utf8", "replace")
        except Exception:
            time.sleep(1 + k)
    return None


def jget(url):
    t = get(url)
    try:
        return json.loads(t) if t else None
    except Exception:
        return None


# ---------- nomi squadre (stessa idea di giocatori_diretta.py, paesi in italiano da worker/diretta.js)
try:
    COUNTRY = dict(re.findall(r'"([a-z ]+)": "([a-z ]+)"', open("worker/diretta.js", encoding="utf-8").read().split("const COUNTRY = {", 1)[1].split("};", 1)[0]))
except Exception:
    COUNTRY = {}
CLUB = [(r"\bmunich\b", "monaco"), (r"\b(cologne|koln)\b", "colonia"), (r"\bmarseille\b", "marsiglia"), (r"\bseville\b", "siviglia"), (r"\blisbon\b", "lisbona"),
        (r"\bturin\b", "torino"), (r"\bnuremberg\b", "norimberga"), (r"\bstuttgart\b", "stoccarda"), (r"\bunited\b", "utd"), (r"\batletico\b", "atl"),
        (r"\bathletic club\b", "athletic bilbao"), (r"\bparis saint germain\b", "psg"), (r"\bparis sg\b", "psg"),
        (r"\bman(?= (?:utd|city)\b)", "manchester"), (r"\bnottm\b", "nottingham"), (r"\bsheff\b", "sheffield"), (r"\bwolves\b", "wolverhampton"), (r"\bspurs\b", "tottenham")]
NOISE = {"fc", "cf", "afc", "sc", "ac", "sv", "fk", "sk", "bk", "if", "ik", "ssc", "us", "ss", "cd", "ud", "rc", "vfl", "vfb", "tsg", "bsc", "1", "de", "the", "cp"}


def tnorm(s):
    s = str(s or "").replace("ø", "o").replace("Ø", "o").replace("æ", "ae").replace("ß", "ss").replace("đ", "d").replace("ð", "d").replace("ł", "l").replace("ı", "i")
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower().replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def tcanon(name):
    s = tnorm(name)
    s = re.sub(r"\b(women|woman|w|ladies|femminile|fem)$", "d", s)
    whole = re.sub(r" (u ?\d\d)$", "", s)
    if whole in COUNTRY:
        s = COUNTRY[whole] + s[len(whole):]
    for a, b in CLUB:
        s = re.sub(a, b, s)
    return " ".join(t for t in s.split() if t and t not in NOISE)


def sim(a, b):
    x, y = tcanon(a), tcanon(b)
    if not x or not y:
        return 0
    if x == y:
        return 1
    X, Y = set(x.split()), set(y.split())
    sm, lg = (X, Y) if len(X) <= len(Y) else (Y, X)
    if sm <= lg and len("".join(sm)) >= 4:
        return 0.9
    return SequenceMatcher(None, x, y).ratio()


def same_pair(h1, a1, h2, a2):
    return sim(h1, h2) >= 0.75 and sim(a1, a2) >= 0.75


def rome_off(ts):
    d = datetime.datetime.fromtimestamp(ts, datetime.timezone.utc)
    def last_sun(y, m):
        x = datetime.datetime(y, m + 1, 1, tzinfo=datetime.timezone.utc) - datetime.timedelta(days=1)
        return x - datetime.timedelta(days=(x.weekday() + 1) % 7)
    return 2 if last_sun(d.year, 3).replace(hour=1) <= d < last_sun(d.year, 10).replace(hour=1) else 1


def find_match(m, events, when):
    """stessa partita: orario vicino e nomi simili. Riserva (27/12/2026, "Man United"): una squadra identica, l'altra abbastanza simile e un solo candidato."""
    near = [e for e in events if abs(when(e) - m["dt"].timestamp()) <= 2700]
    for e in near:
        if same_pair(m["h"], m["a"], e["h"], e["a"]):
            return e
    loose = []
    for e in near:
        x, y = sim(m["h"], e["h"]), sim(m["a"], e["a"])
        if max(x, y) == 1 and min(x, y) >= 0.6:
            loose.append(e)
    return loose[0] if len(loose) == 1 else None


# ---------- partite dell'app
def load_matches():
    out = []
    for k in range(-2, 9):
        day = (TODAY + datetime.timedelta(days=k)).isoformat()
        try:
            g = json.load(open(f"giorni/{day}.json", encoding="utf-8"))
        except Exception:
            continue
        for r in g.get("m") or []:
            try:
                dt = datetime.datetime.fromisoformat(str(r[2]).replace("Z", "+00:00"))
                if re.fullmatch(r"\d{5,10}", str(r[0])) and r[5] and r[6]:
                    out.append({"id": str(r[0]), "fm": int(r[1]), "dt": dt, "h": r[5], "a": r[6], "st": r[8], "day": k})
            except Exception:
                pass
    return out


# ---------- LiveScore
def livescore_events(days):
    ev = []
    def one(day):
        j = jget(f"{LS}date/soccer/{day:%Y%m%d}/1?countryCode=GB&locale=en&MD=1")
        res = []
        for s in (j or {}).get("Stages", []) if isinstance(j, dict) else []:
            for x in s.get("Events", []):
                try:
                    t1 = (x.get("T1") or [{}])[0].get("Nm"); t2 = (x.get("T2") or [{}])[0].get("Nm")
                    esd = str(x.get("Esd") or "")
                    dt = datetime.datetime.strptime(esd[:14], "%Y%m%d%H%M%S").replace(tzinfo=datetime.timezone.utc) - datetime.timedelta(hours=1)   # l'elenco del giorno con ".../1" da gli orari UTC+1 (sonda 21/12)
                    res.append({"eid": x["Eid"], "fmid": str((x.get("Pids") or {}).get("1") or ""), "h": t1, "a": t2, "dt": dt})
                except Exception:
                    pass
        return res
    with ThreadPoolExecutor(6) as ex:
        for r in ex.map(one, days):
            ev += r
    return ev


def ls_referee(eid):
    j = jget(f"{LS}info/soccer/{eid}?locale=en")
    refs = (j or {}).get("Refs") if isinstance(j, dict) else None
    if refs and isinstance(refs, list) and refs[0].get("Nm"):
        return str(refs[0]["Nm"]).strip()
    return None


# ---------- diretta.it
def diretta_day(off):
    txt = get(DIRETTA + f"f_1_{off}_{rome_off(time.time())}_it_1", FEED_H) or ""
    segs = []
    for chunk in txt.split("~AA÷")[1:]:
        f = dict(kv.split("÷", 1) for kv in ("AA÷" + chunk.split("~")[0]).split("¬") if "÷" in kv)
        try:
            segs.append({"id": f["AA"], "ts": int(f.get("AD") or 0), "h": f.get("CX") or f.get("AE"), "a": f.get("AF")})
        except Exception:
            pass
    return segs


def diretta_referee(mid):
    t = get(DIRETTA + "df_sui_1_" + mid, FEED_H, tries=1) or ""
    m = re.search(r"MIT÷REF¬MIV÷([^¬~]+)", t)
    return m.group(1).strip() if m else None


def main():
    t0 = time.time()
    try:
        saved = json.load(open(OUTF, encoding="utf-8"))
    except Exception:
        saved = {}
    ms = load_matches()
    far = (CYCLE % 4 == 0)   # partite oltre 2 giorni: si rileggono una volta ogni 4 giri; le vicine a ogni giro (sostituzioni comprese)
    todo = []
    for m in ms:
        have = saved.get(m["id"])
        hours = (m["dt"] - NOW).total_seconds() / 3600
        if m["st"] == "f" and have:
            continue   # finita e con arbitro: non si tocca piu'
        if m["st"] == "f" and hours < -72:
            continue
        if hours > 48 and not far:
            continue
        todo.append(m)
    STAT.update({"partite": len(ms), "da_leggere": len(todo)})
    # --- LiveScore
    days = sorted({(m["dt"].date() + datetime.timedelta(days=d)) for m in todo for d in (-1, 0, 1)})
    evs = livescore_events(days)
    by_fm = {e["fmid"]: e for e in evs if e["fmid"]}
    matched = {}
    for m in todo:
        e = by_fm.get(m["id"])
        if not e:
            e = find_match(m, evs, lambda c: c["dt"].timestamp())
        if e:
            matched[m["id"]] = e
    STAT["livescore_abbinate"] = len(matched)
    found = {}
    def job(m):
        e = matched.get(m["id"])
        return m, (ls_referee(e["eid"]) if e else None)
    with ThreadPoolExecutor(10) as ex:
        for m, n in ex.map(job, todo):
            if n:
                found[m["id"]] = (m, n, "LiveScore")
    STAT["livescore_arbitri"] = len(found)
    # --- diretta.it per quelle senza arbitro (da ieri a +7 giorni)
    rest = [m for m in todo if m["id"] not in found and -1 <= m["day"] <= 7]
    if rest:
        segs = []
        for off in range(-1, 8):
            segs += diretta_day(off)
        STAT["diretta_partite"] = len(segs)
        def djob(m):
            c = find_match(m, segs, lambda s: s["ts"])
            return m, (diretta_referee(c["id"]) if c else None)
        with ThreadPoolExecutor(8) as ex:
            for m, n in ex.map(djob, rest):
                if n:
                    found[m["id"]] = (m, n, "Diretta")
        STAT["diretta_arbitri"] = sum(1 for v in found.values() if v[2] == "Diretta")
    # --- salvataggio (nome completo come nell'archivio, cosi' le medie dell'arbitro si trovano)
    ch = 0
    at = NOW.strftime("%Y-%m-%dT%H:%M+00:00")
    for mid, (m, n, src) in found.items():
        try:
            n = full_name(n, m["fm"])
        except Exception:
            pass
        if not valid_name(n):
            continue
        old = saved.get(mid)
        if old and old.get("n") == n:
            continue
        saved[mid] = {"n": n, "src": src, "at": at, "k": m["dt"].strftime("%Y-%m-%dT%H:%MZ")}
        ch += 1
    old_lim = (NOW - datetime.timedelta(days=30)).strftime("%Y-%m-%dT%H:%MZ")
    for k in [k for k, v in saved.items() if str(v.get("k") or "9") < old_lim]:
        del saved[k]
    # controllo: partite dei top campionati nelle prossime 48 ore ancora senza arbitro (avviso visibile nel run di GitHub)
    for m in ms:
        if m["fm"] in (47, 55, 54, 53, 87) and m["id"] not in saved and 0 <= (m["dt"] - NOW).total_seconds() <= 172800:
            print(f"::warning::Arbitro mancante: {m['h']} - {m['a']} ({m['dt']:%d/%m %H:%M} UTC), abbinata LiveScore: {m['id'] in matched}")
    STAT["cambiate"] = ch; STAT["secondi"] = round(time.time() - t0)
    json.dump(dict(sorted(saved.items())), open(OUTF, "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    print(json.dumps(STAT))


if __name__ == "__main__":
    main()
