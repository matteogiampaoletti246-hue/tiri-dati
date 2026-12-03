#!/usr/bin/env python3
"""Foto di TUTTI i giocatori dei top 5 campionati (richiesta utente 03/12/2026).
Chi non ha la foto FotMob (foto_mancanti.json) e non l'ha ancora in KV (idx:ph) si cerca, nell'ordine:
  1) API-Football (segreto API_FOOTBALL_KEY): rosa attuale della squadra (/players/squads), foto media.api-sports.io;
  2) diretta.it: ricerca giocatore per nome + squadra (come foto_extra.py, ma senza il tetto di 12 ricerche);
  3) ESPN: rosa della squadra (headshot), quando c'e'.
Il giocatore si abbina SOLO per nome dentro la sua squadra (iniziale + cognome se la fonte abbrevia): mai a caso. La foto si tiene solo se l'indirizzo
risponde con un'immagine vera. Uscita: KV `idx:ph/<id % 100>` (dati di terzi, mai nel repository) + report/foto_top5.json (numeri e nomi senza foto)."""
import json, os, sys, time, urllib.request
from urllib.parse import quote
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools"))
import foto_extra as FE
import giocatori_diretta as D
from giocatori_pitch import norm, team_index, load_gz, find_player

KEY = os.environ.get("API_FOOTBALL_KEY", "")
ON = bool(os.environ.get("CLOUDFLARE_API_TOKEN"))
LEAGUES = {47: ("39", "eng.1"), 87: ("140", "esp.1"), 54: ("78", "ger.1"), 55: ("135", "ita.1"), 53: ("61", "fra.1")}
CALLS = [0]
LIMIT = int(os.environ.get("AF_LIMIT", "85"))
T0 = time.time()
MAXMIN = float(os.environ.get("MAX_MIN", "40"))


def af(path):
    if CALLS[0] >= LIMIT:
        return None
    CALLS[0] += 1
    try:
        req = urllib.request.Request("https://v3.football.api-sports.io" + path, headers={"x-apisports-key": KEY})
        j = json.load(urllib.request.urlopen(req, timeout=30))
        return j if not j.get("errors") or not isinstance(j.get("errors"), dict) or not j["errors"] else {"_err": j["errors"], "response": j.get("response") or []}
    except Exception as e:
        return {"_err": str(e)[:120], "response": []}


def pick(name, idx):
    """find_player, piu' prudente con i nomi abbreviati ("M. Santos"): stesso cognome E stessa iniziale."""
    p = find_player(name, idx)
    if p:
        return p
    t = norm(name)
    if len(t) >= 2 and len(t[0]) == 1:
        c = [v for k, v in idx.items() if k.split() and k.split()[-1] == t[-1] and k.split()[0][:1] == t[0]]
        if len(c) == 1:
            return c[0]
    return None


def main():
    miss = {str(x) for x in json.load(open("foto_mancanti.json")) if int(x) > 0}
    shards = {}
    if ON:
        from rose_livescore import kv_get
        for n in range(100):
            shards[n] = kv_get(f"idx:ph/{n}") or {}
    have = {k for s in shards.values() for k in s}
    todo = miss - have
    rep = {"giocatori_top5_senza_foto_fotmob": 0, "trovate": {}, "chiamate_api_football": 0, "senza_foto": []}
    new = {}
    idx = json.load(open("arch/index.json"))
    for fm, (afl, esl) in LEAGUES.items():
        sk = sorted(idx[str(fm)]["s"])[-1]
        arch = json.load(open(f"arch/{fm}/{sk}.json"))
        d = load_gz(f"partite/{fm}/{sk}.json.gz")
        tidx = team_index(fm, sk, d, arch)
        teams = arch.get("teams") or {}
        need = {t: {n: p for n, p in ix.items() if p in todo} for t, ix in tidx.items() if t in teams}
        need = {t: v for t, v in need.items() if v}
        rep["giocatori_top5_senza_foto_fotmob"] += sum(len(v) for v in need.values())
        if not need:
            continue
        print(fm, sk, "squadre con giocatori senza foto:", len(need), flush=True)
        # 1) API-Football
        if KEY:
            tl = af(f"/teams?league={afl}&season=2024")  # ids stabili; la stagione attuale non e' nel piano gratuito
            aft = [(x["team"]["id"], x["team"]["name"]) for x in (tl or {}).get("response", [])]
            if not aft:
                print("API-Football: nessuna squadra", (tl or {}).get("_err"), flush=True)
            for tid, nm in need.items():
                best = max(aft, key=lambda t: D.sim(teams[tid], t[1]), default=None)
                if not best or D.sim(teams[tid], best[1]) < 0.6:
                    continue
                sq = af(f"/players/squads?team={best[0]}")
                if sq and sq.get("_err"):
                    print("squads", teams[tid], sq["_err"], flush=True)
                for r in (sq or {}).get("response", []):
                    for p in r.get("players") or []:
                        pid = pick(p.get("name") or "", nm)
                        if pid and pid not in new and p.get("photo") and FE.is_img(p["photo"]):
                            new[pid] = p["photo"]; rep["trovate"]["api_football"] = rep["trovate"].get("api_football", 0) + 1
                need[tid] = {n: p for n, p in nm.items() if p not in new}
        # 3) ESPN
        try:
            el = json.load(urllib.request.urlopen(urllib.request.Request(f"https://site.api.espn.com/apis/site/v2/sports/soccer/{esl}/teams", headers={"User-Agent": "Mozilla/5.0"}), timeout=25))
            et = [(t["team"]["id"], t["team"]["displayName"]) for t in el["sports"][0]["leagues"][0]["teams"]]
        except Exception:
            et = []
        for tid, nm in need.items():
            if not nm:
                continue
            best = max(et, key=lambda t: D.sim(teams[tid], t[1]), default=None)
            if not best or D.sim(teams[tid], best[1]) < 0.6:
                continue
            try:
                ro = json.load(urllib.request.urlopen(urllib.request.Request(f"https://site.api.espn.com/apis/site/v2/sports/soccer/{esl}/teams/{best[0]}/roster", headers={"User-Agent": "Mozilla/5.0"}), timeout=25))
            except Exception:
                continue
            for p in ro.get("athletes") or []:
                hs = (p.get("headshot") or {}).get("href")
                pid = pick(p.get("displayName") or "", nm) if hs else None
                if pid and pid not in new and FE.is_img(hs):
                    new[pid] = hs; rep["trovate"]["espn"] = rep["trovate"].get("espn", 0) + 1
            need[tid] = {n: p for n, p in nm.items() if p not in new}
        # 2) diretta.it: ricerca per nome
        for tid, nm in need.items():
            for n, pid in nm.items():
                if pid in new or (time.time() - T0) / 60 > MAXMIN:
                    continue
                u = FE.dl_search(n, teams[tid])
                time.sleep(0.15)
                if u and FE.is_img(u):
                    new[pid] = u; rep["trovate"]["diretta"] = rep["trovate"].get("diretta", 0) + 1
                else:
                    rep["senza_foto"].append(f"{teams[tid]}: {n} ({pid})")
    rep["chiamate_api_football"] = CALLS[0]
    rep["nuove_totali"] = len(new)
    if new and ON:
        from rose_livescore import kv_put
        for pid, u in new.items():
            shards.setdefault(int(pid) % 100, {})[pid] = u
        items = [(f"idx:ph/{n}", shards[n]) for n in sorted({int(p) % 100 for p in new})]
        items.append(("idx:ph/ids", sorted(int(k) for sh in shards.values() for k in sh)))
        for i in range(0, len(items), 40):
            if not kv_put(items[i:i + 40]):
                sys.exit("scrittura KV fallita")
    os.makedirs("report", exist_ok=True)
    json.dump(rep, open("report/foto_top5.json", "w"), ensure_ascii=False, indent=1)
    print(json.dumps({k: v for k, v in rep.items() if k != "senza_foto"}, ensure_ascii=False), "senza foto:", len(rep["senza_foto"]))


if __name__ == "__main__":
    main()
