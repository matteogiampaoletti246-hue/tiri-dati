#!/usr/bin/env python3
"""Migliori Matchup: partite delle coppe nazionali (Coppa Italia, DFB Pokal, EFL Cup, FA Cup) dei prossimi giorni, con le medie attese di
angoli, cartellini, tiri, tiri in porta, falli e fuorigioco. Dall'archivio FotMob (arch/ e partite/), nessuna chiave.
Scrive matchup_coppe.json {days: {data: [partita]}} con la stessa forma di matchup_nazionali.json (l'app le unisce a angoli.json).
Copa del Rey fuori (richiesta 02/12/2026: turni con squadre di serie bassissime senza statistiche).

Regole (come Champions/Europa League in update_angoli.py, regola fissa 23/11/2026 + 29/11/2026 per le coppe nazionali):
- ogni squadra = (media nella coppa + media nel suo CAMPIONATO) / 2, per fatti e subiti; stagione in corso; sede (casa/trasferta) per angoli, tiri e
  tiri in porta, con fattore casa +15% / trasferta -15% (HOME_F/AWAY_F come update_angoli.py);
- HANDICAP del campionato della squadra (handicap_campionati.py: classifica dei campionati, top 5 nessuno; Serie B 0,65, Championship 0,80,
  2. Bundesliga 0,50...) SOLO su angoli, tiri e tiri in porta: fatti x h, subiti / h, solo sulla parte campionato;
- falli, fuorigiochi e cartellini: tutte le partite, MAI handicap ne' fattore casa.
Una squadra senza almeno MIN_LG partite di campionato con statistiche (squadre dilettantistiche) non ha medie: la partita non entra."""
import gzip, json, os
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from handicap_campionati import handicap_campionato, posizioni

ROME = ZoneInfo("Europe/Rome")
CUPS = {141: "Coppa Italia", 209: "DFB Pokal", 133: "EFL Cup", 132: "FA Cup"}
# Supercoppe (20/12/2026, regola fissa): partita secca tra squadre di campionato = partita di CAMPIONATO: medie solo dal campionato di ogni squadra
# (stagione in corso, sede casa/trasferta, +15% / -15%), nessuna coppa e nessun handicap (come le partite di campionato di update_angoli.py).
SUPERS = {222: "Supercoppa", 139: "Supercopa de España", 8924: "Super Cup", 207: "Trophée des champions", 188: "Super Cup", 237: "Super Cup", 166: "Super Cup", 266: "Super Cup"}
DAYS = 8
HOME_F, AWAY_F = 1.15, 0.85
MIN_LG = 3      # partite di campionato con statistiche per avere le medie di una squadra
MIN_G = 1


def load(p):
    if p.endswith(".gz"):
        return json.load(gzip.open(p, "rt", encoding="utf-8"))
    return json.load(open(p, encoding="utf-8"))


def pair(s, *keys):
    for k in keys:
        v = s.get(k)
        if isinstance(v, list) and len(v) == 2 and None not in v:
            try:
                return float(v[0]), float(v[1])
            except (TypeError, ValueError):
                pass
    return None


def rome_day(utc):
    return datetime.fromisoformat(utc.replace("Z", "+00:00")).astimezone(ROME).strftime("%Y-%m-%d")


def cards_1t(m):
    ev = m.get("e") or []
    if not ev:
        return None
    h = a = 0
    for e in ev:
        if e.get("type") == "Card" and (e.get("time") or 0) <= 45:
            if e.get("isHome"):
                h += 1
            else:
                a += 1
    return float(h), float(a)


def mean(v):
    v = [x for x in v if x is not None]
    return (sum(v) / len(v), len(v)) if v else (None, 0)


def main():
    idx = load("arch/index.json")
    today = datetime.now(ROME).date()
    limit = today + timedelta(days=DAYS)
    hist = {}        # (id squadra, 'h'|'a') -> partite con le statistiche
    names, hcap, upcoming = {}, {}, []

    def add_rows(cal, par, kind, h_league):
        for r in cal.get("fix") or []:
            mid, hid, aid, utc = str(r[0]), str(r[2]), str(r[3]), r[4]
            m = par.get(mid)
            if not (m and r[5] and utc):
                continue
            s = m.get("s") or {}
            c, y, rd = pair(s, "corners"), pair(s, "yellow_cards"), pair(s, "red_cards") or (0.0, 0.0)
            sh, so = pair(s, "total_shots"), pair(s, "ShotsOnTarget")
            fo, of = pair(s, "fouls"), pair(s, "Offsides")
            if not (c or sh or fo or y):
                continue
            k1 = cards_1t(m)
            for side, i, tid in (("h", 0, hid), ("a", 1, aid)):
                j = 1 - i
                g = lambda p: (p[i], p[j]) if p else (None, None)
                hist.setdefault((tid, side), []).append({
                    "kind": kind, "d": utc, "c": g(c), "k": (y[i] + rd[i]) if y else None, "k1": k1[i] if k1 and y else None,
                    "s": g(sh), "t": g(so), "f": g(fo), "o": g(of)})
                if h_league is not None:
                    hcap[tid] = h_league

    for fm, label in list(CUPS.items()) + list(SUPERS.items()):
        sup = fm in SUPERS
        e = idx.get(str(fm))
        if not e or not e.get("s"):
            continue
        for sk in (e["s"][:2] if sup else e["s"][:1]):
            cal_p, par_p = f"arch/{fm}/{sk}.json", f"partite/{fm}/{sk}.json.gz"
            if not os.path.exists(cal_p) or not (sup or os.path.exists(par_p)):
                continue
            cal = load(cal_p)
            teams = cal.get("teams") or {}
            for t, n in teams.items():
                names[str(t)] = n
            if not sup:
                add_rows(cal, load(par_p).get("m", {}), "cup", None)
            for r in cal.get("fix") or []:
                utc = r[4]
                if not utc or r[5] or r[6] or r[8] or "/" in str(teams.get(str(r[2]), "")) + str(teams.get(str(r[3]), "")):
                    continue
                d = rome_day(utc)
                if str(today) <= d <= str(limit) and str(r[2]) in teams and str(r[3]) in teams:
                    upcoming.append({"id": str(r[0]), "h": str(r[2]), "a": str(r[3]), "date": d, "time": utc, "league": label, "fm": fm, "sk": sk, "sup": sup})
        sk = e["s"][0]
        cal = load(f"arch/{fm}/{sk}.json") if os.path.exists(f"arch/{fm}/{sk}.json") else {}
        teams = cal.get("teams") or {}
        # campionati dello stesso paese (nella classifica dei campionati): partite della stagione in corso, con l'handicap del campionato
        done = set()
        for lfm in sorted(posizioni()):
            le = idx.get(str(lfm))
            if lfm in CUPS or lfm in done or not le or le.get("c") != e.get("c") or not le.get("s"):
                continue
            done.add(lfm)
            lcal_p, lpar_p = f"arch/{lfm}/{le['s'][0]}.json", f"partite/{lfm}/{le['s'][0]}.json.gz"
            if not (os.path.exists(lcal_p) and os.path.exists(lpar_p)):
                continue
            lcal = load(lcal_p)
            hv = handicap_campionato(lfm) or 1.0
            for t, n in (lcal.get("teams") or {}).items():
                names.setdefault(str(t), n)
            add_rows(lcal, load(lpar_p).get("m", {}), "lg", hv)

    def rows(tid, side=None):
        return hist.get((tid, "h"), []) + hist.get((tid, "a"), []) if side is None else hist.get((tid, side), [])

    def col(rs, key, k):
        return [x[key][k] if isinstance(x[key], tuple) else None for x in rs]

    def n_lg(tid):
        return len([x for x in rows(tid) if x["kind"] == "lg"])

    def expect_cup(u, key, with_h):
        """(coppa + campionato)/2 per fatti e subiti, sede per sede; campionato con l'handicap (fatti x h, subiti / h)."""
        def side(tid, sd):
            rs = rows(tid, sd)
            if u.get("sup"):
                rs = [x for x in rs if x["kind"] == "lg"]
            h = hcap.get(tid, 1.0) if with_h else 1.0
            cup = [x for x in rs if x["kind"] == "cup"]
            lg = [x for x in rs if x["kind"] == "lg"]
            cf, nc = mean(col(cup, key, 0)); ca, _ = mean(col(cup, key, 1))
            lf, nl = mean(col(lg, key, 0)); la, _ = mean(col(lg, key, 1))
            fs = [v for v in (cf, None if lf is None else lf * h) if v is not None]
            as_ = [v for v in (ca, None if la is None else la / h) if v is not None]
            if not fs or not as_:
                return None
            return sum(fs) / len(fs), sum(as_) / len(as_), nc + nl
        H, A = side(u["h"], "h"), side(u["a"], "a")
        if not H or not A or min(H[2], A[2]) < MIN_G:
            return None
        return (H[0] + A[1]) / 2, (A[0] + H[1]) / 2, H[2], A[2]

    def expect_all(u, key):
        """falli / fuorigiochi: fatti + subiti, tutte le partite, nessun handicap."""
        hr, ar = rows(u["h"]), rows(u["a"])
        hf, n1 = mean(col(hr, key, 0)); ha, _ = mean(col(hr, key, 1))
        af, n2 = mean(col(ar, key, 0)); aa, _ = mean(col(ar, key, 1))
        if None in (hf, ha, af, aa) or min(n1, n2) < MIN_G:
            return None
        return (hf + aa) / 2, (af + ha) / 2, n1, n2

    days = {}
    for u in upcoming:
        if min(n_lg(u["h"]), n_lg(u["a"])) < MIN_LG:
            continue     # squadra senza campionato coperto: nessuna media affidabile
        e = {"id": u["id"], "date": u["date"], "time": u["time"], "league": u["league"], "home": names[u["h"]], "away": names[u["a"]],
             "hid": u["h"], "aid": u["a"], "fm": u["fm"], "sk": u["sk"]}
        for tag, key, gk in (("corners", "c", "games"), ("tiri", "s", "tiri_games"), ("sot", "t", "sot_games")):
            r = expect_cup(u, key, not u.get("sup"))
            if r:
                e.update({tag + "_home": round(r[0] * HOME_F, 1), tag + "_away": round(r[1] * AWAY_F, 1), gk: [r[2], r[3]]})
        for tag, key, gk in (("falli", "f", "falli_games"), ("off", "o", "off_games")):
            r = expect_all(u, key)
            if r:
                e.update({tag + "_home": round(r[0], 1), tag + "_away": round(r[1], 1), gk: [r[2], r[3]]})
        hk, hn = mean([x["k"] for x in rows(u["h"])]); ak, an = mean([x["k"] for x in rows(u["a"])])
        if hk is not None and ak is not None:
            e.update(cards=round(hk + ak, 1), cards_home=round(hk, 1), cards_away=round(ak, 1), games_k=[hn, an])
            h1, _ = mean([x["k1"] for x in rows(u["h"])]); a1, _ = mean([x["k1"] for x in rows(u["a"])])
            if h1 is not None and a1 is not None:
                e.update(cards_1t=round(h1 + a1, 1), cards_1t_home=round(h1, 1), cards_1t_away=round(a1, 1))
        if any(k in e for k in ("corners_home", "tiri_home", "sot_home", "falli_home", "off_home", "cards")):
            days.setdefault(u["date"], []).append(e)
    out = {"updated_at": datetime.now(ROME).isoformat(timespec="seconds"), "days": days}
    json.dump(out, open("matchup_coppe.json", "w"), ensure_ascii=False, separators=(",", ":"))
    print("matchup_coppe.json - giorni:", len(days), "- partite:", sum(len(v) for v in days.values()), "- squadre con storico:", len({k[0] for k in hist}))


if __name__ == "__main__":
    main()
