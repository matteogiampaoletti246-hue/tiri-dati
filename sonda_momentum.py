#!/usr/bin/env python3
"""Sonda MOMENTUM (7/12/2026): FotMob non c'e' piu'. Quali fonti hanno una serie nel tempo (momentum/pressione/grafico)? Scrive diag_momentum.json.
Stampa e salva SOLO struttura (nomi dei campi, conteggi, 3 punti d'esempio), mai risposte grezze di terzi."""
import json, os, re, time, urllib.request, urllib.error
from datetime import datetime, timedelta, timezone

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36", "Accept": "application/json"}
KEY = os.environ.get("PITCHAPI_KEY", "")
PAT = re.compile(r"moment|pressure|graph|chart|dominan|trend|attack|intens|danger|timeline|probab", re.I)

def get(url, hdr=None, t=30):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=hdr or UA), timeout=t) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, None
    except Exception as e:
        return 0, None

def scan(o, path="", out=None, d=0):
    out = [] if out is None else out
    if d > 7 or len(out) > 40:
        return out
    if isinstance(o, dict):
        for k, v in o.items():
            p = f"{path}.{k}"
            if PAT.search(str(k)):
                n = len(v) if isinstance(v, (list, dict)) else None
                ex = json.dumps(v if not isinstance(v, list) else v[:3], ensure_ascii=False, default=str)[:160]
                out.append([p, type(v).__name__, n, ex])
            scan(v, p, out, d + 1)
    elif isinstance(o, list) and o:
        scan(o[0], path + "[]", out, d + 1)
    return out

res = {"adesso_utc": datetime.now(timezone.utc).isoformat()}
days = [(datetime.now(timezone.utc) - timedelta(days=i)) for i in (0, 1, 2)]

# ---- ESPN
esp = {}
for lg in ("ita.1", "eng.1", "esp.1", "ger.1", "uefa.champions"):
    for dd in days:
        st, j = get(f"https://site.api.espn.com/apis/site/v2/sports/soccer/{lg}/scoreboard?dates={dd:%Y%m%d}")
        evs = (j or {}).get("events") or []
        fin = [e for e in evs if (e.get("status") or {}).get("type", {}).get("state") in ("post", "in")]
        if fin:
            e = fin[0]
            st2, s = get(f"https://site.api.espn.com/apis/site/v2/sports/soccer/{lg}/summary?event={e['id']}")
            esp = {"lega": lg, "partita": e.get("name"), "http": st2, "chiavi": list((s or {}).keys()), "serie": scan(s)}
            break
    if esp:
        break
res["espn"] = esp

# ---- 365Scores
S = "https://webws.365scores.com/web/"
q = "appTypeId=5&langId=1&timezoneName=Europe/Rome&userCountryId=1"
s365 = {}
for dd in days:
    ds = f"{dd:%d/%m/%Y}"
    st, j = get(f"{S}games/allscores/?{q}&startDate={ds}&endDate={ds}&sports=1")
    gs = [g for g in (j or {}).get("games", []) if g.get("statusGroup") in (3, 4) or g.get("gameTime", 0) > 0]
    gs = [g for g in gs if g.get("homeCompetitor") and g.get("awayCompetitor")]
    if gs:
        g = gs[0]
        st2, gj = get(f"{S}game/?{q}&gameId={g['id']}&topBookmaker=0")
        s365 = {"partita": f"{g['homeCompetitor'].get('name')} - {g['awayCompetitor'].get('name')}", "http": st2, "chiavi": list(((gj or {}).get("game") or {}).keys())[:60], "serie": scan(gj)}
        extra = {}
        for ep in ("games/stats/?{q}&games={id}", "game/stats/?{q}&gameId={id}", "games/chart/?{q}&gameId={id}", "game/chart/?{q}&gameId={id}", "game/trends/?{q}&gameId={id}",
                   "game/statistics/?{q}&gameId={id}", "game/events/?{q}&gameId={id}", "game/momentum/?{q}&gameId={id}", "game/shotchart/?{q}&gameId={id}"):
            u = S + ep.format(q=q, id=g["id"])
            s3, jj = get(u)
            extra[ep.split("?")[0]] = {"http": s3, "serie": scan(jj)[:8] if jj else None, "chiavi": list(jj.keys())[:20] if isinstance(jj, dict) else None}
            time.sleep(0.5)
        s365["altri"] = extra
        break
res["s365"] = s365

# ---- LiveScore
LS = "https://prod-cdn-public-api.livescore.com/v1/api/app/"
ls = {}
for dd in days:
    st, j = get(f"{LS}date/soccer/{dd:%Y%m%d}/1?countryCode=IT&locale=en")
    stages = (j or {}).get("Stages") or []
    ev = next((e for sg in stages for e in sg.get("Events", []) if e.get("Eps") in ("FT", "HT") or "'" in str(e.get("Eps"))), None)
    if ev:
        eid = ev["Eid"]
        out = {}
        for nm, u in (("scoreboard", f"{LS}scoreboard/soccer/{eid}?locale=en"), ("incidents", f"{LS}incidents/soccer/{eid}?locale=en"), ("statistics", f"{LS}statistics/soccer/{eid}?locale=en"),
                      ("commentary", f"{LS}commentary/soccer/{eid}?locale=en"), ("momentum", f"{LS}momentum/soccer/{eid}?locale=en"), ("graph", f"{LS}graph/soccer/{eid}?locale=en")):
            s3, jj = get(u)
            out[nm] = {"http": s3, "serie": scan(jj)[:8] if jj else None, "chiavi": list(jj.keys())[:20] if isinstance(jj, dict) else None}
            time.sleep(0.5)
        ls = {"eid": eid, "esiti": out}
        break
res["livescore"] = ls

# ---- PitchAPI
pit = {}
if KEY:
    H = {"X-API-KEY": KEY, "User-Agent": "tiri-dati/1.0"}
    B = "https://api.pitchapi.com"
    try:
        from update_data import BASE as B2
        B = B2
    except Exception:
        pass
    st, lg = get(B + "/v1/leagues", H)
    L = ((lg or {}).get("data") or {}).get("leagues", [])
    for l in L[:12]:
        s3, j = get(f"{B}/v1/leagues/{l['id']}/matches?season=2026%2F2027", H)
        M = ((j or {}).get("data") or {}).get("matches", [])
        fin = [m for m in M if str(m.get("status")).lower() in ("finished", "ft", "full_time", "ended")]
        if fin:
            m = fin[-1]
            s4, mo = get(f"{B}/v1/matches/{m['id']}/momentum", H)
            d = (mo or {}).get("data", mo)
            pts = (d or {}).get("points") if isinstance(d, dict) else None
            pit = {"lega": l.get("name"), "http": s4, "chiavi": list(d.keys()) if isinstance(d, dict) else type(d).__name__, "n_punti": len(pts) if isinstance(pts, list) else None,
                   "esempio": json.dumps(pts[:4], default=str)[:300] if isinstance(pts, list) else None, "stato_esempio": m.get("status")}
            break
else:
    pit = {"nota": "PITCHAPI_KEY assente"}
res["pitchapi"] = pit
json.dump(res, open("diag_momentum.json", "w"), ensure_ascii=False, indent=1)
print(json.dumps(res, ensure_ascii=False)[:3000])
# run
