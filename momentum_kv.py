#!/usr/bin/env python3
"""MOMENTUM da PitchAPI -> Cloudflare KV `idx:mo/<id partita FotMob>` (7/12/2026: FotMob non risponde piu', il momentum era sparito da tutte le partite).
Il worker (`moKv` in worker/index.js) lo legge dove FotMob non lo da. Dati di terzi: SOLO su KV, mai nel repository (solo gli id gia' fatti in momentum_stato.json).
PitchAPI ha il momentum per i campionati di WANTED (top 5, Eredivisie, Liga Portugal, Super Lig, Pro League, Champions, Europa League). Altrove nessuna serie: il riquadro non compare.
Partite iniziate da meno di GIORNI giorni (default 2; GIORNI=40 per recuperare lo storico); finite e gia' salvate non si rileggono.
Serve PITCHAPI_KEY, CLOUDFLARE_API_TOKEN, CF_ACCOUNT, CF_NAMESPACE. Uso: python momentum_kv.py"""
import json, os, sys, time
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools"))
from update_data import api, find_league, WANTED, SEASON_START, PAUSE
from formazioni_kv import same, fm_day

GIORNI = float(os.environ.get("GIORNI", "2"))
STATO = "momentum_stato.json"
FIN = ("finished", "ft", "full_time", "ended", "after_penalties", "after_extra_time")


def find_fm(m, ko):
    half = None
    for d in (0, -1, 1):
        for x in fm_day((ko + timedelta(days=d)).strftime("%Y-%m-%d")):
            try:
                xt = datetime.fromisoformat(str(x[2]).replace("Z", "+00:00"))
            except Exception:
                continue
            dt = abs((xt - ko).total_seconds())
            if dt <= 600 and same(m["home_team"]["name"], x[5]) and same(m["away_team"]["name"], x[6]):
                return str(x[0])
            if dt <= 300 and (same(m["home_team"]["name"], x[5]) or same(m["away_team"]["name"], x[6])) and half is None:
                half = str(x[0])
    return half


def main():
    stato = json.load(open(STATO)) if os.path.exists(STATO) else {}
    now = datetime.now(timezone.utc)
    leagues = api("/v1/leagues")["leagues"]
    items, check, nuovi = [], [], 0
    for key, cc, rx, ex in WANTED:
        for l in find_league(leagues, cc, rx, ex):
            d = api(f"/v1/leagues/{l['id']}/matches?season={SEASON_START}%2F{int(SEASON_START) + 1}") or {}
            for m in d.get("matches") or []:
                try:
                    ko = datetime.fromisoformat(str(m.get("time_utc") or m.get("date")).replace("Z", "+00:00"))
                    if ko.tzinfo is None:
                        ko = ko.replace(tzinfo=timezone.utc)
                except Exception:
                    continue
                if not (now - timedelta(days=GIORNI) <= ko <= now):
                    continue
                if stato.get(m["id"]) == "f":
                    continue
                fid = find_fm(m, ko)
                if not fid:
                    continue
                fin = str(m.get("status")).lower() in FIN
                mo = api(f"/v1/matches/{m['id']}/momentum")
                time.sleep(PAUSE)
                pts = (mo or {}).get("points") or []
                p = [[q["minute"], q["value"]] for q in pts if q.get("minute") is not None and q.get("value") is not None]
                if len(p) < 4:
                    continue
                items.append((f"idx:mo/{fid}", {"t": now.isoformat(timespec="seconds"), "f": 1 if fin else 0, "p": p}))
                nuovi += 1
                if fin:
                    stato[m["id"]] = "f"
                    sh, sa = m.get("score_home"), m.get("score_away")
                    if sh is not None and sa is not None and len(check) < 60:
                        check.append((sum(v for _, v in p) / len(p), sh - sa))
    # controllo del segno: positivo = squadra di casa (media del momentum concorde con la differenza reti)
    if len(check) >= 8:
        conc = sum(1 for a, b in check if b != 0 and (a > 0) == (b > 0))
        tot = sum(1 for a, b in check if b != 0)
        print(f"controllo segno: {conc}/{tot} partite con momentum medio concorde alla differenza reti")
    print(f"momentum letti: {nuovi}")
    if items and os.environ.get("CLOUDFLARE_API_TOKEN") and os.environ.get("CF_ACCOUNT") and os.environ.get("CF_NAMESPACE"):
        from rose_livescore import kv_put
        ok = True
        for i in range(0, len(items), 40):
            ok = kv_put(items[i:i + 40]) and ok
        print("scritti su KV" if ok else "KV: scrittura non riuscita")
        if ok:
            json.dump(stato, open(STATO, "w"), separators=(",", ":"))
    else:
        print("senza token KV: niente scritto")


if __name__ == "__main__":
    main()
