"""Scalda il worker /fx: la prima richiesta a freddo di una partita puo' superare i 10 s del telefono (2/12/2026, Chelsea-Crystal Palace senza
scheda Formazioni). Qui si chiede /fx per le partite delle prossime ore, con nomi e orario come fa l'app: il worker salva la risposta in KV e il telefono
la riceve subito. Nessun dato di terzi nel repository."""
import json, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

W = "https://scalperlab-live.matteo-giampaoletti04.workers.dev"
H_AHEAD = float(sys.argv[1]) if len(sys.argv) > 1 else 4.0

def load(day):
    try:
        return json.load(open(f"giorni/{day}.json"))
    except Exception:
        return None

def rows(d):
    if isinstance(d, dict):
        d = d.get("m") or d.get("matches") or []
    return [r for r in d if isinstance(r, list) and len(r) >= 7]

now = datetime.now(timezone.utc)
todo = []
for off in range(0, int(H_AHEAD // 24) + 2):  # 10/12/2026: con 96 ore si scaldano anche le partite del weekend (formazioni probabili)
    day = (now + timedelta(days=off)).strftime("%Y-%m-%d")
    for r in rows(load(day) or []):
        try:
            ko = datetime.fromisoformat(str(r[2]).replace("Z", "+00:00"))
        except Exception:
            continue
        if now - timedelta(minutes=5) <= ko <= now + timedelta(hours=H_AHEAD):
            todo.append((ko, r))
todo.sort(key=lambda x: x[0])

def hit(x):
    ko, r = x
    q = urllib.parse.urlencode({"id": r[0], "h": r[5], "a": r[6], "k": ko.strftime("%Y-%m-%dT%H:%M:%S.000Z"), "hi": r[3], "ai": r[4]})
    t0 = time.time()
    err = ""
    for tr in range(4):  # 502/1102 a freddo: il tentativo dopo trova gia' le fonti in cache, si ritenta
        try:
            with urllib.request.urlopen(urllib.request.Request(f"{W}/fx?{q}", headers={"User-Agent": "Mozilla/5.0"}), timeout=60) as f:
                n = len(f.read())
            return r[0], 200, n, round(time.time() - t0, 1)
        except Exception as e:
            err = str(e)[:30]
            time.sleep(2 + tr * 2)
    return r[0], err, 0, round(time.time() - t0, 1)

with ThreadPoolExecutor(3) as ex:
    res = list(ex.map(hit, todo[:200]))
print(len(res), "partite;", sum(1 for x in res if x[1] == 200), "ok;", "piu' lente:", sorted(res, key=lambda x: -x[3])[:3])
