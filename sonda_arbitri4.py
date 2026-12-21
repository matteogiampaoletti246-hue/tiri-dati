#!/usr/bin/env python3
"""Sonda LiveScore (21/12/2026): com'e' fatta la riga di una partita nell'elenco del giorno (campi Pids/Esd/T1/T2) per abbinarla alle partite dell'app."""
import json, gzip, urllib.request, datetime
UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1"
def get(u):
    r = urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": UA}), timeout=25).read()
    try: r = gzip.decompress(r)
    except Exception: pass
    return json.loads(r.decode())
d = datetime.date.today()
j = get(f"https://prod-cdn-public-api.livescore.com/v1/api/app/date/soccer/{d:%Y%m%d}/1?countryCode=GB&locale=en&MD=1")
out = {"chiavi_giorno": list(j)[:12], "n_stage": len(j.get("Stages", [])), "esempi": []}
n = 0
for s in j.get("Stages", []):
    for x in s.get("Events", []):
        if any((t or {}).get("Nm") in ("Chelsea", "Athletic Club", "Wolfsburg W") for t in (x.get("T1") or [])):
            out["esempi"].append({"stage": {k: s.get(k) for k in ("Snm", "Cnm", "CompN")}, "ev": x})
        n += 1
out["n_eventi"] = n
json.dump(out, open("diag_arbitri4.json", "w"), ensure_ascii=False, indent=1)
