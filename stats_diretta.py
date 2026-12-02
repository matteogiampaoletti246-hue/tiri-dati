#!/usr/bin/env python3
"""Statistiche di squadra delle partite FINITE (stagione in corso) dove FotMob, ESPN e PitchAPI non le hanno: da diretta.it tramite il worker `/fx`
(`stats.All`, gia' con le chiavi FotMob: expected_goals, BallPossesion, total_shots...). 02/12/2026: FotMob risponde 401, queste partite restano senza numeri.
Ordine per ogni voce: FotMob -> ESPN -> PitchAPI -> diretta.it. Una voce gia' presente non si tocca; le voci mancanti si aggiungono (`s` del KV).
Solo su Cloudflare KV (`kvstats`), mai nel repository. Referto: stats_diretta.json / stats_diretta_stato.json (conteggi).
Uso: python stats_diretta.py   (DAYS=giorni indietro, default 10; MAX_MATCH=default 300)"""
import json, os, sys, time, gzip, urllib.request, urllib.parse
import kvstats

W = "https://scalperlab-live.matteo-giampaoletti04.workers.dev"
UA = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1"}
STATE, REPORT = "stats_diretta_stato.json", "stats_diretta.json"
DAYS = int(os.environ.get("DAYS", "10"))
MAX_MATCH = int(os.environ.get("MAX_MATCH", "300"))
MAX_MIN = float(os.environ.get("MAX_MIN", "25"))
RETRY = 6 * 3600
T0 = time.time()


def get(url):
    for _ in range(2):
        try:
            return json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=45).read())
        except Exception:
            time.sleep(1.5)
    return None


def fmt(v, tot, typ):
    if v is None:
        return None
    if tot:
        return "%d (%d%%)" % (v, round(100.0 * v / tot)) if tot else v
    if typ == "double":
        return "%.2f" % v
    return int(v) if float(v) == int(v) else v


def convert(stats):
    out = {}
    for g in (stats or {}).get("All") or []:
        for it in g[2]:
            k = it[0]
            if k.startswith("dl") or k == "expected_goals_on_target_variant":
                continue
            h, a = fmt(it[2], it[4], it[6]), fmt(it[3], it[5], it[6])
            if h is None or a is None:
                continue
            out.setdefault(k, [h, a])
    return out


def main():
    if not kvstats.ON:
        sys.exit("Manca CLOUDFLARE_API_TOKEN")
    idx = json.load(open("arch/index.json"))
    state = json.load(open(STATE)) if os.path.exists(STATE) else {}
    since = time.strftime("%Y-%m-%d", time.gmtime(time.time() - DAYS * 86400))
    rep, done = {"competizioni": {}}, 0
    for fm, e in sorted(idx.items(), key=lambda x: int(x[0])):
        sk = (e.get("s") or [None])[0]
        path = f"partite/{fm}/{sk}.json.gz"
        if not sk or not os.path.exists(path) or not os.path.exists(f"arch/{fm}/{sk}.json"):
            continue
        try:
            d = json.load(gzip.open(path)); arch = json.load(open(f"arch/{fm}/{sk}.json"))
        except Exception:
            continue
        kv = kvstats.load(fm, sk)
        teams = arch.get("teams") or {}
        todo = [r for r in arch.get("fix") or []
                if len(r) > 8 and r[6] and not r[8] and r[4][:10] >= since
                and not (d.get("m") or {}).get(str(r[0]), {}).get("s") and not (kv.get(str(r[0])) or {}).get("s")
                and time.time() - state.get(str(r[0]), 0) > RETRY]
        n = 0
        for r in todo:
            if (time.time() - T0) / 60 > MAX_MIN or done >= MAX_MATCH:
                break
            mid = str(r[0])
            q = urllib.parse.urlencode({"id": mid, "h": teams.get(str(r[2])) or "", "a": teams.get(str(r[3])) or "", "k": r[4], "hi": r[2], "ai": r[3]})
            j = get(f"{W}/fx?{q}")
            done += 1
            s = convert(j.get("stats")) if isinstance(j, dict) and j.get("stSrc") == "diretta" else {}
            if len(s) < 5:
                state[mid] = time.time(); continue
            kv.setdefault(mid, {})["s"] = s; n += 1
            time.sleep(0.3)
        if n:
            if not kvstats.save([(fm, sk, kv)]):
                print("scrittura KV fallita", fm, sk); sys.exit(1)
            rep["competizioni"][f"{e.get('n')} {sk}"] = {"con_statistiche": n, "da_fare": len(todo)}
            print(e.get("n"), sk, rep["competizioni"][f"{e.get('n')} {sk}"], flush=True)
    rep["partite_in_questo_giro"] = done
    json.dump(state, open(STATE, "w"), separators=(",", ":"))
    json.dump(rep, open(REPORT, "w"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
