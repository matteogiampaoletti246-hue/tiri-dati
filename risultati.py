#!/usr/bin/env python3
"""Risultati di tutte le competizioni dell'archivio subito dopo la fine delle partite.
Una richiesta FotMob per giorno (/api/data/matches?date=) copre tutte le leghe:
1) giorni/<YYYY-MM-DD>.json = {"t", "m": [[id, fm, utc, idCasa, idOspite, casa, ospite, punteggio|null, stato, eliminata]]}
   stato: n (da giocare) | l (in corso) | f (finita) | c (annullata/rinviata); punteggio solo a partita finita
   (il live lo da' /fx nell'app: cosi' il file cambia solo a inizio e fine partita e i commit restano pochi);
2) arch/<fm>/<stagione in corso>.json: le partite del feed che mancano dal calendario si aggiungono (calendario.py, poi riga del feed),
   le righe del calendario si correggono (orario, risultato, finita, iniziata, annullata,
   squadra eliminata ai rigori in posizione 9) e il file si riscrive solo se qualcosa e' cambiato.
DAYS = giorni da scaricare rispetto a oggi (ora di Roma), es. "-2..1"."""
import datetime
import gzip
import json
import os
import time
import urllib.request
from zoneinfo import ZoneInfo

UA = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mobile/15E148) AppleWebKit/605.1.15 Mobile Safari/604.1", "Accept": "application/json,*/*"}
try:
    ROME = ZoneInfo("Europe/Rome")
except Exception:  # Windows senza tzdata: basta per scegliere i giorni
    ROME = datetime.timezone(datetime.timedelta(hours=1))
KEEP_DAYS = 10  # file giorni/ piu' vecchi di 10 giorni si cancellano (il passato sta in arch/)
from femminili import is_women_comp, is_women_name, women_name
import calendario

def get(url):
    for k in range(3):
        try:
            r = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40).read()
            try:
                r = gzip.decompress(r)
            except Exception:
                pass
            return json.loads(r)
        except Exception:
            time.sleep(2 * (k + 1))
    return None


def dump(p, o):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(o, f, ensure_ascii=False, separators=(",", ":"))


def iso_ts(t):
    try:
        return datetime.datetime.fromisoformat(str(t).replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def state(s):
    if s.get("cancelled"):
        return "c"
    if s.get("finished"):
        return "f"
    return "l" if s.get("started") else "n"


def days():
    a, b = (os.environ.get("DAYS") or "-2..1").split("..")
    today = datetime.datetime.now(ROME).date()
    return [today + datetime.timedelta(days=i) for i in range(int(a), int(b) + 1)]


WORKER = "https://scalperlab-live.matteo-giampaoletti04.workers.dev"


def _norm(t):
    import unicodedata
    t = unicodedata.normalize("NFD", str(t or "")).encode("ascii", "ignore").decode().lower()
    return "".join(c for c in t if c.isalnum())


FM_TOP = {47, 87, 54, 55, 53, 42, 73, 10216, 140, 86, 48, 108, 109, 61, 57, 38, 40, 135, 63, 64, 65}
LOWER_RE = None


def lg_ok(x, fm):
    """19/12/2026: Celta Vigo-Atletico Madrid (LaLiga) era stata abbinata a Celtiga-Atletico Arteixo (Tercera RFEF) per somiglianza dei nomi:
    data sbagliata e 'finita 0-0'. Mai abbinare una lega senior a serie minori/femminili/giovanili ne' a un'altra lega."""
    import re
    global LOWER_RE
    if LOWER_RE is None:
        LOWER_RE = re.compile(r"tercera|federaci|segunda rfef|femmin|youth|giovanil|primavera|riserve|reserves|\bu ?\d{2}\b|amateur|regionalliga|lega pro|serie d\b", re.I)
    try:
        fm = int(fm)
    except Exception:
        return True
    l = x.get("l")
    if l and fm and int(l) != fm and int(l) in FM_TOP:
        return False
    if fm in FM_TOP and LOWER_RE.search(str(x.get("lgn") or "")):
        return False
    return True


def _sim(a, b):
    import difflib
    import re
    a, b = re.sub(r"\batl\b\.?", "atletico", str(a or ""), flags=re.I), re.sub(r"\batl\b\.?", "atletico", str(b or ""), flags=re.I)
    a, b = _norm(a), _norm(b)
    if not a or not b:
        return 0.0
    if len(min(a, b, key=len)) >= 4 and (a in b or b in a):
        return 0.95
    return difflib.SequenceMatcher(None, a, b).ratio()


def fallback_day(d, old):
    """FotMob non risponde (401 dal 1/12/2026): le righe gia' note del giorno (giorni/<data>.json, con id e campionato FotMob) prendono stato e
    risultato da diretta.it, passando dal worker (`/f?...&all=1`, la stessa fonte di ripiego dell'app). Ritorna le righe aggiornate o None."""
    if not old:
        return None
    j = get("%s/f?date=%s&all=1" % (WORKER, d.strftime("%Y%m%d")))
    fb = (j or {}).get("m") or []
    if not fb:
        return None
    rows = []
    for r in old:
        r = list(r)
        best = None
        t0 = iso_ts(r[2])
        # il worker ha gia' abbinato la partita (stesso id FotMob, anche con nomi italiani di diretta: Stoccarda/VfB Stuttgart)
        for x in fb:
            if str(x.get("id")) == str(r[0]) and lg_ok(x, r[1]):
                best = (9.0, x)
                break
        for x in ([] if best else fb):
            t1 = iso_ts(x.get("t"))
            if t0 is None or t1 is None or abs(t0 - t1) > 5400 or not lg_ok(x, r[1]):
                continue
            a, b = _sim(r[5], x.get("h")), _sim(r[6], x.get("a"))
            if a >= 0.6 and b >= 0.6 and (best is None or a + b > best[0]):
                best = (a + b, x)
        if best and r[8] == "f" and best[1].get("s") and not best[1].get("f") and best[0] >= 9.0:
            r[8], r[7] = "l", best[1].get("sc") or None  # segnata finita per errore (partita iniziata in ritardo e abbinata a un'altra): la fonte la da' in corso
        if best and r[8] in ("n", "l"):
            x = best[1]
            if x.get("f") and x.get("sc"):
                r[8], r[7] = "f", x["sc"]
            elif x.get("s") and not x.get("f"):
                r[8] = "l"
        rows.append(r)
    return rows


def fix_times(first=-2, last=10):
    """Orari sbagliati (05/12/2026): con FotMob giu' restano gli orari del calendario archiviato (segnaposto 00:00, ora locale scritta come UTC,
    giorno scorso). Per le righe NON iniziate si prende l'orario di diretta.it (worker `/f`, stesso orario di ESPN) se differisce di almeno 90
    minuti o cade in un altro giorno (ora di Roma); la riga passa nel file del giorno giusto. Finite: solo se finite anche nella fonte; mai per le live."""
    today = datetime.datetime.now(ROME).date()
    ds = [today + datetime.timedelta(days=i) for i in range(first, last + 1)]
    files = {}
    for d in ds:
        p = "giorni/%s.json" % d.isoformat()
        if os.path.exists(p):
            try:
                files[d.isoformat()] = json.load(open(p, encoding="utf-8")).get("m") or []
            except Exception:
                pass
    fb = {}
    for d in ds:
        j = get("%s/f?date=%s&all=1" % (WORKER, d.strftime("%Y%m%d")))
        for x in (j or {}).get("m") or []:
            if x.get("t"):
                fb[str(x.get("id")) + "|" + x["t"]] = x
    fb = list(fb.values())
    if not fb:
        return 0
    moved = {}
    changed = set()
    fixes = []
    for day, rows in list(files.items()):
        keep = []
        for r in rows:
            r = list(r)
            t0 = iso_ts(r[2])
            best = None
            if r[8] in ("n", "f") and t0 is not None:
                for x in fb:
                    t1 = iso_ts(x["t"])
                    if t1 is None or abs(t1 - t0) > 40 * 3600 or not lg_ok(x, r[1]):
                        continue
                    a, b = _sim(r[5], x.get("h")), _sim(r[6], x.get("a"))
                    if r[8] == "f" and not x.get("f"):
                        continue  # finita: si corregge solo con una partita finita anche nella fonte
                    if a >= 0.7 and b >= 0.7 and (best is None or a + b > best[0]):
                        best = (a + b, x)
            if best:
                t1 = iso_ts(best[1]["t"])
                nd = datetime.datetime.fromtimestamp(t1, ROME).date().isoformat()
                if abs(t1 - t0) >= 5400 or nd != day:
                    r[2] = best[1]["t"]
                    fixes.append((str(r[1]), str(r[0]), r[2]))
                    changed.add(day)
                    if nd != day:
                        moved.setdefault(nd, []).append(r)
                        changed.add(nd)
                        continue
            keep.append(r)
        files[day] = keep
    for nd, rs in moved.items():
        if nd not in files:
            p = "giorni/%s.json" % nd
            try:
                files[nd] = json.load(open(p, encoding="utf-8")).get("m") if os.path.exists(p) else []
            except Exception:
                files[nd] = []
        have = {str(r[0]) for r in files[nd]}
        files[nd] += [r for r in rs if str(r[0]) not in have]
    for day in changed:
        files[day].sort(key=lambda r: (r[2] or "", r[1], r[0]))
        dump("giorni/%s.json" % day, {"t": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"), "m": files[day]})
    # stesso orario nel calendario archiviato (schede squadra, partite precedenti)
    try:
        idx = json.load(open("arch/index.json", encoding="utf-8"))
    except Exception:
        idx = {}
    by = {}
    for fm, i, t in fixes:
        by.setdefault(fm, {})[i] = t
    for fm, m in by.items():
        e = idx.get(fm)
        if not isinstance(e, dict) or not e.get("s"):
            continue
        p = "arch/%s/%s.json" % (fm, sorted(e["s"])[-1])
        if not os.path.exists(p):
            continue
        try:
            dat = json.load(open(p, encoding="utf-8"))
        except Exception:
            continue
        ch = 0
        for row in dat.get("fix") or []:
            if str(row[0]) in m and len(row) > 4 and row[4] != m[str(row[0])]:
                row[4] = m[str(row[0])]
                ch += 1
        if ch:
            with open(p, "w", encoding="utf-8") as f:
                json.dump(dat, f, ensure_ascii=False, separators=(",", ":"))
    return len(changed)


def arch_rows(d, cur, idx):
    """06/12/2026: con FotMob giu' (401) i file giorni/ restavano fermi ai 7 giorni scaricati prima del blocco (Home vuota oltre martedi').
    Il calendario di ogni competizione e' gia' in arch/<fm>/<stagione in corso>.json: le partite non finite di quel giorno (Roma) diventano righe del feed
    (stesso formato di FotMob, stato n/l/f/c). Ritorna {id: riga}. Mai partite inventate: solo quelle del calendario."""
    out = {}
    day = d.isoformat()
    for fm, sk in cur.items():
        p = "arch/%s/%s.json" % (fm, sk)
        if not os.path.exists(p):
            continue
        try:
            dat = json.load(open(p, encoding="utf-8"))
        except Exception:
            continue
        teams = dat.get("teams") or {}
        for m in dat.get("fix") or []:
            if len(m) < 9 or not m[4] or not m[2] or not m[3]:
                continue
            t = iso_ts(m[4])
            if t is None or datetime.datetime.fromtimestamp(t, ROME).date().isoformat() != day:
                continue
            st = "c" if m[8] else "f" if m[6] else "l" if m[7] else "n"
            hn, an = teams.get(str(m[2])), teams.get(str(m[3]))
            if not hn or not an:
                continue
            if is_women_comp(fm, idx[fm].get("n")) or is_women_name(hn) or is_women_name(an):
                hn, an = women_name(hn), women_name(an)
            try:
                hid, aid = int(m[2]), int(m[3])
            except Exception:
                hid, aid = m[2], m[3]
            out[str(m[0])] = [str(m[0]), int(fm), m[4], hid, aid, hn, an, m[5] if st == "f" else None, st, m[9] if len(m) > 9 else None]
    return out


def merge_arch(rows, d, cur, idx):
    """aggiunge alle righe del giorno quelle del calendario che mancano (per id, o stessa coppia di squadre nello stesso giorno)"""
    have = {str(r[0]) for r in rows}
    pairs = {(str(r[3]), str(r[4])) for r in rows}
    add = [r for k, r in arch_rows(d, cur, idx).items() if k not in have and (str(r[3]), str(r[4])) not in pairs]
    return sorted(list(rows) + add, key=lambda r: (r[2] or "", r[1], r[0]))


def main():
    try:
        fix_times()
    except Exception as e:
        print("fix_times:", e)
    idx = json.load(open("arch/index.json", encoding="utf-8"))
    cur = {fm: sorted(e["s"])[-1] for fm, e in idx.items() if isinstance(e, dict) and e.get("s")}
    seen = {}  # fm -> {id: riga}
    ok = 0
    fm_fail = 0
    for d in days():
        # FotMob giu': dopo 2 giorni di fila senza risposta non si insiste (ogni tentativo costa decine di secondi: con 24 giorni il lavoro superava il tempo)
        j = None if fm_fail >= 2 else get("https://www.fotmob.com/api/data/matches?date=%s&timezone=Europe%%2FRome&ccode3=ITA" % d.strftime("%Y%m%d"))
        fm_fail = 0 if j else fm_fail + 1
        p = "giorni/%s.json" % d.isoformat()
        if not j:
            # ripiego (diretta.it): aggiorna stato e risultato delle righe del giorno gia' note; appena FotMob risponde torna lui
            try:
                old0 = json.load(open(p, encoding="utf-8")).get("m") if os.path.exists(p) else None
            except Exception:
                old0 = None
            rows = fallback_day(d, old0)
            if rows is None:
                rows = [list(r) for r in (old0 or [])]  # niente diretta (o niente file): si parte dalle righe note e dal calendario
            rows = merge_arch(rows, d, cur, idx)
            if not rows:
                continue
            ok += 1
            for r in rows:
                if r[1] is None or str(r[1]) not in cur:
                    continue
                s = {"utcTime": r[2], "scoreStr": r[7], "finished": r[8] == "f", "started": r[8] in ("f", "l"), "cancelled": r[8] == "c"}
                seen.setdefault(str(r[1]), {})[r[0]] = (r, s)
            if old0 != rows:
                dump(p, {"t": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"), "m": rows})
            continue
        ok += 1
        rows = []
        for lg in j.get("leagues") or []:
            fm = str(lg.get("primaryId") or lg.get("id"))
            if fm not in cur:
                continue
            for x in lg.get("matches") or []:
                s = x.get("status") or {}
                h, a = x.get("home") or {}, x.get("away") or {}
                st = state(s)
                hn, an = h.get("shortName") or h.get("name"), a.get("shortName") or a.get("name")
                if is_women_comp(fm, idx[fm].get("n")) or is_women_name(hn) or is_women_name(an):
                    hn, an = women_name(hn), women_name(an)
                r = [str(x.get("id")), int(fm), s.get("utcTime"), h.get("id"), a.get("id"), hn,
                     an, s.get("scoreStr") if st == "f" else None, st, x.get("eliminatedTeamId")]
                rows.append(r)
                seen.setdefault(fm, {})[r[0]] = (r, s)
        rows.sort(key=lambda r: (r[2] or "", r[1], r[0]))
        p = "giorni/%s.json" % d.isoformat()
        old = None
        if os.path.exists(p):
            try:
                old = json.load(open(p, encoding="utf-8")).get("m")
            except Exception:
                old = None
        if old != rows:
            dump(p, {"t": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"), "m": rows})
    # partite del feed che il calendario archiviato non ha (play-off, turni di coppa nuovi, id cambiati): prima si riscarica il
    # calendario della competizione (calendario.py, al massimo 15 competizioni per giro), poi cio' che manca ancora entra dalla riga del feed
    added = 0
    asked = 0
    for fm, by in seen.items():
        p = "arch/%s/%s.json" % (fm, cur[fm])
        if not os.path.exists(p):
            continue
        try:
            dat = json.load(open(p, encoding="utf-8"))
        except Exception:
            continue
        have = {str(m[0]) for m in dat.get("fix") or []}
        lost = [k for k, (r, s) in by.items() if k not in have and r[8] != "c" and r[3] and r[4]]
        if not lost:
            continue
        if asked < 15:
            asked += 1
            try:
                ok, sk = calendario.refresh(fm, idx)
                if ok and sk and sk != cur[fm]:
                    cur[fm] = sorted(idx[fm]["s"])[-1]
                    calendario.dump("arch/index.json", idx)
                    p = "arch/%s/%s.json" % (fm, cur[fm])
                dat = json.load(open(p, encoding="utf-8"))
            except Exception:
                pass
            have = {str(m[0]) for m in dat.get("fix") or []}
            lost = [k for k in lost if k not in have]
        if not lost:
            continue
        teams = dat.setdefault("teams", {})
        for k in lost:
            r, s = by[k]
            dat.setdefault("fix", []).append([k, None, str(r[3]), str(r[4]), s.get("utcTime"), s.get("scoreStr") if r[8] == "f" else None,
                                              int(r[8] == "f"), int(r[8] in ("f", "l")), 0])
            for tid, n in ((r[3], r[5]), (r[4], r[6])):
                if n and str(tid) not in teams:
                    teams[str(tid)] = n
            added += 1
        with open(p, "w", encoding="utf-8") as f:
            json.dump(dat, f, ensure_ascii=False, separators=(",", ":"))
    # stagioni in corso dell'archivio: solo le righe cambiate
    fixed = 0
    files = 0
    for fm, by in seen.items():
        p = "arch/%s/%s.json" % (fm, cur[fm])
        if not os.path.exists(p):
            continue
        try:
            dat = json.load(open(p, encoding="utf-8"))
        except Exception:
            continue
        ch = 0
        for m in dat.get("fix") or []:
            hit = by.get(str(m[0]))
            if not hit:
                continue
            r, s = hit
            new = list(m[:9]) + [None] * (9 - len(m[:9]))
            # stesso istante scritto in un altro formato (".000Z"): si lascia com'era
            if s.get("utcTime") and iso_ts(s["utcTime"]) != iso_ts(m[4]):
                new[4] = s["utcTime"]
            new[5] = s.get("scoreStr") if r[8] == "f" else (m[5] if r[8] == "l" else None)
            new[6] = int(r[8] == "f")
            new[7] = int(r[8] in ("f", "l"))
            new[8] = int(r[8] == "c")
            if r[9]:
                new.append(r[9])
            if new != m:
                m[:] = new
                ch += 1
        if ch:
            fixed += ch
            files += 1
            with open(p, "w", encoding="utf-8") as f:
                json.dump(dat, f, ensure_ascii=False, separators=(",", ":"))
    # pulizia dei giorni vecchi
    lim = (datetime.datetime.now(ROME).date() - datetime.timedelta(days=KEEP_DAYS)).isoformat()
    if os.path.isdir("giorni"):
        for f in os.listdir("giorni"):
            if f.endswith(".json") and f[:10] < lim:
                os.remove(os.path.join("giorni", f))
    print("giorni ok", ok, "competizioni", len(seen), "righe corrette", fixed, "file", files, "partite aggiunte al calendario", added, "calendari riscaricati", asked)
    try:
        controllo_completezza()
    except Exception as e:
        print("controllo_completezza:", e)


def controllo_completezza():
    """19/12/2026, regola fissa: ogni partita dei top campionati e delle coppe europee che diretta.it elenca deve stare in giorni/<data>.json nel giorno giusto.
    Se manca: prima si cerca la stessa partita nel calendario con data/ora sbagliata (stessa lega, squadre simili) e la si corregge (anche in arch/);
    cio' che resta mancante finisce in controllo_completezza.json e il giro fallisce (passaggio 'Controllo' del workflow): mai piu' una partita sparita in silenzio."""
    today = datetime.datetime.now(ROME).date()
    ds = [d for d in days() if d >= today - datetime.timedelta(days=1)]
    ds = [d for d in ds if d <= today + datetime.timedelta(days=14)]
    files = {}
    for d in ds:
        p = "giorni/%s.json" % d.isoformat()
        if os.path.exists(p):
            try:
                files[d.isoformat()] = json.load(open(p, encoding="utf-8")).get("m") or []
            except Exception:
                files[d.isoformat()] = []
    missing, fixed, changed = [], [], set()
    for d in ds:
        j = get("%s/f?date=%s&all=1" % (WORKER, d.strftime("%Y%m%d")))
        for x in (j or {}).get("m") or []:
            fm = x.get("l")
            if not fm or int(fm) not in FM_TOP or not lg_ok(x, fm) or not x.get("t"):
                continue
            t1 = iso_ts(x["t"])
            if t1 is None:
                continue
            day = datetime.datetime.fromtimestamp(t1, ROME).date().isoformat()
            if day not in files:
                continue
            def same(r):
                return str(r[0]) == str(x.get("id")) or (int(r[1] or 0) == int(fm) and _sim(r[5], x.get("h")) >= 0.6 and _sim(r[6], x.get("a")) >= 0.6)
            if any(same(r) for r in files[day]):
                continue
            # stessa partita con data o ora sbagliata in un altro giorno del calendario
            cand = None
            for dd, rows in files.items():
                for r in rows:
                    if r[8] == "c" or int(r[1] or 0) != int(fm):
                        continue
                    a, b = _sim(r[5], x.get("h")), _sim(r[6], x.get("a"))
                    if a >= 0.6 and b >= 0.6 and (cand is None or a + b > cand[0]):
                        cand = (a + b, dd, r)
            if cand:
                _, dd, r = cand
                files[dd].remove(r)
                r = list(r)
                r[2] = x["t"]
                r[8] = "f" if x.get("f") else "l" if x.get("s") else "n"
                r[7] = x.get("sc") if r[8] == "f" else None
                files[day].append(r)
                files[day].sort(key=lambda q: (q[2] or "", q[1], q[0]))
                changed.update((dd, day))
                fixed.append([r[0], r[5], r[6], dd, day, x["t"]])
            else:
                missing.append({"day": day, "fm": int(fm), "casa": x.get("h"), "ospite": x.get("a"), "t": x["t"], "lega": x.get("lgn")})
    for day in changed:
        dump("giorni/%s.json" % day, {"t": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"), "m": files[day]})
    # stesso orario nel calendario archiviato (schede squadra, Partite) e risultato azzerato se la partita non e' finita davvero
    if fixed:
        try:
            idx = json.load(open("arch/index.json", encoding="utf-8"))
        except Exception:
            idx = {}
        for fid, h, a, dd, day, t in fixed:
            fm = None
            for r in files[day]:
                if str(r[0]) == str(fid):
                    fm = str(r[1]), r[8], r[7]
            e = idx.get(fm[0]) if fm else None
            if not isinstance(e, dict) or not e.get("s"):
                continue
            p = "arch/%s/%s.json" % (fm[0], sorted(e["s"])[-1])
            if not os.path.exists(p):
                continue
            dat = json.load(open(p, encoding="utf-8"))
            for row in dat.get("fix") or []:
                if str(row[0]) == str(fid):
                    row[4] = t
                    row[5] = fm[2] if fm[1] == "f" else None
                    row[6] = int(fm[1] == "f")
                    row[7] = int(fm[1] in ("f", "l"))
            with open(p, "w", encoding="utf-8") as f:
                json.dump(dat, f, ensure_ascii=False, separators=(",", ":"))
    with open("controllo_completezza.json", "w", encoding="utf-8") as f:
        json.dump({"t": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"), "corrette": fixed, "mancanti": missing}, f, ensure_ascii=False, indent=1)
    print("completezza: corrette", len(fixed), "mancanti", len(missing))
    for m in missing:
        print("MANCA", m)


if __name__ == "__main__":
    main()
