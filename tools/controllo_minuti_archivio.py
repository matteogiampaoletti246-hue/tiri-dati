#!/usr/bin/env python3
"""Controllo a tappeto (13/12/2026): ogni giocatore in distinta (titolare, o subentrato con un cambio negli eventi) di una partita d'archivio deve avere
`minutes_played` in `p`, altrimenti Hit Rate, Calcolatore, profili e Partite lo scartano (caso Cunha-Coventry: 69' e 2 gol fuori dalle ultime 5).
Segnala anche gli id squadra non interi (h.id/a.id) e le partite alt con p senza nessun minuto. Uso: python3 tools/controllo_minuti_archivio.py [anno_inizio]
Esce con codice 1 se trova qualcosa nelle partite dal 2026 in poi."""
import gzip, json, glob, sys, collections
TOP = {47, 87, 55, 54, 53, 57, 61, 48, 86, 146, 71, 40, 64, 268, 112, 130, 230, 38, 59, 135, 42, 73, 10216, 77, 132, 133, 138, 10199}
anno = sys.argv[1] if len(sys.argv) > 1 else "2026"
tot = collections.Counter(); es = []
for f in sorted(glob.glob("partite/*/*.json.gz")):
    sk = f.split("/")[-1][:4]
    if sk < anno: continue
    try: o = json.load(gzip.open(f, "rt", encoding="utf-8"))
    except Exception: continue
    for mid, m in (o.get("m") or {}).items():
        h, a, P = m.get("h") or {}, m.get("a") or {}, m.get("p") or {}
        if not (h.get("st") and a.get("st")): continue
        tot["partite"] += 1
        for k in ("h", "a"):
            if isinstance((m.get(k) or {}).get("id"), str): tot["id_stringa"] += 1; es.append((f, mid, "id str"))
        if not any((v or {}).get("minutes_played") for v in P.values()):
            # competizioni senza statistiche per giocatore (nessuna fonte ha i tiri: non fanno pagina) non sono un errore; lo e' una partita alt o una partita dei primi campionati
            if m.get("alt") or int(f.split("/")[1]) in TOP: tot["partite_senza_nessun_minuto"] += 1; es.append((f, mid, "p senza minuti"))
            continue
        entrati = {str(s["swap"][0]["id"]) for s in (m.get("e") or []) if s.get("type") == "Substitution" and len(s.get("swap") or []) == 2 and s["swap"][0].get("id")}
        for L in (h, a):
            for r in (L.get("st") or []):
                tot["titolari"] += 1
                if "minutes_played" not in (P.get(str(r[0])) or {}): tot["titolari_senza_minuti"] += 1; es.append((f, mid, "titolare %s" % r[1]))
            for r in (L.get("sb") or []):
                if str(r[0]) in entrati and "minutes_played" not in (P.get(str(r[0])) or {}): tot["subentrati_senza_minuti"] += 1; es.append((f, mid, "subentrato %s" % r[1]))
print(dict(tot))
for e in es[:25]: print("  ", *e)
sys.exit(1 if any(tot[k] for k in ("id_stringa", "partite_senza_nessun_minuto", "titolari_senza_minuti", "subentrati_senza_minuti")) else 0)
