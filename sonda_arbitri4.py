#!/usr/bin/env python3
"""Sonda arbitri 4 (21/12/2026): partite di oggi e domani su diretta.it, LiveScore, ESPN e OneFootball: in quale feed/pagina compare l'arbitro prima del fischio.
Scrive diag_arbitri4.json (solo diagnosi, nessun dato di terzi salvato oltre alle poche righe che nominano l'arbitro)."""
import json, re, sys, datetime, gzip, urllib.request
UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1"
FH = {"x-fsign": "SW9D1eZo", "User-Agent": UA, "Accept": "*/*", "Referer": "https://www.diretta.it/", "Origin": "https://www.diretta.it"}
RX = re.compile(r"arbitr|referee|schiedsrichter|árbitro|arbitre|official|\bRefs?\b|\bRf\b", re.I)
OUT = {"_at": datetime.datetime.utcnow().isoformat(timespec="minutes")}


def get(u, h=None):
    try:
        r = urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": UA, "Accept": "*/*", **(h or {})}), timeout=25).read()
        try: r = gzip.decompress(r)
        except Exception: pass
        return r.decode("utf8", "replace")
    except Exception as e:
        return "ERR " + str(e)[:80]


def hits(t, n=4, w=70):
    out = []
    for m in RX.finditer(t or ""):
        out.append(re.sub(r"\s+", " ", t[max(0, m.start() - w): m.end() + w]))
        if len(out) >= n: break
    return out


def rome_off(d):
    return 1  # dicembre = CET


# ---------- diretta.it
dd = OUT["diretta"] = {"giorni": {}, "partite": []}
picks = []
for off in (0, 1):
    txt = get(f"https://www.diretta.it/x/feed/f_1_{off}_1_it_1", FH)
    dd["giorni"][off] = {"kb": round(len(txt) / 1024), "inizio": txt[:60]}
    league = ""
    for chunk in txt.split("~")[1:]:
        f = dict(kv.split("÷", 1) for kv in chunk.split("¬") if "÷" in kv)
        if "ZA" in f: league = f["ZA"]
        if "AA" in f and f.get("AE"):
            picks.append((league, f))
want = [p for p in picks if re.search(r"^(INGHILTERRA: Premier League|SPAGNA: LaLiga|ITALIA: (Serie A|Supercoppa)|GERMANIA: Bundesliga|FRANCIA: Ligue 1|EUROPA|OLANDA: Eredivisie|PORTOGALLO: Liga)", p[0])]
OUT["diretta"]["leghe_viste"] = sorted(set(p[0] for p in picks))[:40]
want = (want or picks)[:10]
FEEDS = ["df_mi_1_", "dc_1_", "df_dos_1_", "df_sui_1_", "df_hh_1_", "df_li_1_", "df_st_1_", "df_os_1_", "df_ci_1_", "df_lc_1_", "df_pi_1_", "df_inf_1_"]
for lg, f in want:
    mid = f["AA"]; rec = {"lega": lg, "m": f"{f.get('AE')}-{f.get('AF')}", "id": mid, "feed": {}}
    for fe in FEEDS:
        t = get("https://www.diretta.it/x/feed/" + fe + mid, FH)
        rec["feed"][fe] = {"kb": round(len(t) / 1024, 1), "ref": hits(t, 2), "err": t[:50] if t.startswith("ERR") else None, "s": t[:160]}
    for pg in (f"https://www.diretta.it/partita/{mid}/", f"https://www.diretta.it/partita/{mid}/#/informazioni-partita"):
        t = get(pg)
        rec["feed"]["html " + pg[-30:]] = {"kb": round(len(t) / 1024, 1), "ref": hits(t, 3), "err": t[:50] if t.startswith("ERR") else None}
    dd["partite"].append(rec)
# ---------- ESPN (tutti i campionati principali)
es = OUT["espn"] = []
for lg in ("eng.1", "esp.1", "ita.1", "ger.1", "fra.1", "uefa.champions", "uefa.europa", "eng.2", "ned.1", "por.1"):
    for d in (0, 1):
        day = datetime.date.today() + datetime.timedelta(d)
        sb = get(f"https://site.api.espn.com/apis/site/v2/sports/soccer/{lg}/scoreboard?dates={day:%Y%m%d}")
        try: evs = json.loads(sb).get("events", [])
        except Exception: continue
        for ev in evs[:6]:
            sm = get(f"https://site.api.espn.com/apis/site/v2/sports/soccer/{lg}/summary?event={ev['id']}")
            try: j = json.loads(sm)
            except Exception: continue
            gi = (j.get("gameInfo") or {})
            es.append({"lg": lg, "m": ev.get("shortName"), "d": ev.get("date"), "officials": gi.get("officials"), "ref": [h for h in hits(sm, 2, 50)]})
# ---------- LiveScore
ls = OUT["livescore"] = []
for d in (0, 1):
    day = datetime.date.today() + datetime.timedelta(d)
    t = get(f"https://prod-cdn-public-api.livescore.com/v1/api/app/date/soccer/{day:%Y%m%d}/1?countryCode=GB&locale=en&MD=1")
    try: j = json.loads(t)
    except Exception: ls.append({"err": t[:80]}); continue
    n = 0
    for s in j.get("Stages", []):
        if not re.search(r"premier league|serie a|laliga|bundesliga|ligue 1|champions|europa|eredivisie|championship", (s.get("Snm") or "") + (s.get("CompN") or ""), re.I): continue
        for x in s.get("Events", [])[:3]:
            if n >= 8: break
            n += 1
            eid = x["Eid"]; rec = {"m": f"{(x.get('T1') or [{}])[0].get('Nm')}-{(x.get('T2') or [{}])[0].get('Nm')}", "eid": eid, "campi": {}}
            rec["campi"]["lista"] = hits(json.dumps(x), 2)
            for nm, u in (("scoreboard", f"scoreboard/soccer/{eid}?locale=en"), ("info", f"info/soccer/{eid}?locale=en"), ("details", f"details/soccer/{eid}?locale=en"), ("lineups", f"lineups/soccer/{eid}?locale=en"), ("incidents", f"incidents/soccer/{eid}?locale=en")):
                tt = get("https://prod-cdn-public-api.livescore.com/v1/api/app/" + u)
                rec["campi"][nm] = {"kb": round(len(tt) / 1024, 1), "ref": hits(tt, 2), "s": tt[:200]}
            ls.append(rec)
json.dump(OUT, open("diag_arbitri4.json", "w"), ensure_ascii=False, indent=1)
print("ok")
