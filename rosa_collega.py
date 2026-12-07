#!/usr/bin/env python3
"""Rose: id FotMob ai giocatori che hanno solo l'id interno (negativo, da ESPN/LiveScore), senza rete (07/12/2026).
Con FotMob fuori uso (401) la ricerca di rose_espn.py non trova nessuno e i giocatori restano con id negativo: niente foto, niente profilo, niente carriera
(es. Aissa Mandi del Lille, presente con id FotMob nella rosa di un'altra squadra). Qui si abbinano alle righe con id FotMob di TUTTE le rose:
  - stesse parole del nome (in qualsiasi ordine, senza accenti ne' apostrofi: N'Dicka = Ndicka) oppure stesse lettere unite (Del Prato = Delprato);
  - paese uguale (ignoto da una parte va bene, ma almeno uno dei due dati deve esserci da entrambe) ed eta' uguale +-1 ;
  - un SOLO id FotMob possibile: se i candidati sono piu' d'uno non si indovina.
Se la stessa rosa ha gia' quell'id FotMob la riga negativa e' un doppione e si toglie. Scrive rosa/*.json e rose.json; report/rosa_collega_stato.json.
Si lancia DOPO rose_espn.py (che rifa le righe negative a ogni giro)."""
import json, os, sys, unicodedata, re
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rose_tutte as R

ROOT = R.ROOT
_TR = str.maketrans({"ł": "l", "Ł": "l", "ø": "o", "Ø": "o", "đ": "d", "Đ": "d", "ı": "i", "İ": "i", "æ": "ae", "Æ": "ae", "œ": "oe", "þ": "th", "ð": "d", "ß": "ss"})


def words(s):
    s = unicodedata.normalize("NFD", str(s or "").translate(_TR).lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return [w for w in re.sub(r"[^a-z]+", " ", s).split() if w]


def keys(name):
    w = words(name)
    if not w:
        return []
    return ["".join(w), " ".join(sorted(w))] if len(w) > 1 else ["".join(w)]


def compat(a, b):
    """paese e eta' non in contrasto (valore ignoto = va bene)"""
    na, nb = a[4], b[4]
    sure = 0
    if na and nb:
        if unicodedata.normalize("NFD", str(na)).lower() != unicodedata.normalize("NFD", str(nb)).lower():
            return False
        sure += 1
    ea, eb = a[5], b[5]
    try:
        if ea is not None and eb is not None:
            if abs(int(ea) - int(eb)) > 1:
                return False
            sure += 1
    except Exception:
        pass
    return sure >= 1   # servono paese o eta' noti da entrambe le parti: il solo nome ("Jose Mendoza") non basta


def main():
    rosa = R.shards_load()
    try:
        rose = json.load(open(os.path.join(ROOT, "rose.json"), encoding="utf-8"))
    except Exception:
        rose = {}
    pos = defaultdict(dict)   # chiave nome -> {id FotMob: riga}
    for v in list(rosa.values()) + list(rose.values()):
        for r in v.get("p") or []:
            if isinstance(r[0], int) and r[0] > 0:
                for k in keys(r[1]):
                    if len(k) >= 5:
                        pos[k][r[0]] = r

    def link(r):
        cand = {}
        for k in keys(r[1]):
            for i, x in pos.get(k, {}).items():
                if compat(r, x):
                    cand[i] = x
        return next(iter(cand)) if len(cand) == 1 else None

    st = {"negativi": 0, "collegati": 0, "doppioni_tolti": 0, "ambigui_o_assenti": 0}
    cache = {}

    def fix(rows):
        out, have = [], {r[0] for r in rows if isinstance(r[0], int) and r[0] > 0}
        for r in rows:
            if not (isinstance(r[0], int) and r[0] < 0):
                out.append(r)
                continue
            st["negativi"] += 1
            if r[0] not in cache:
                cache[r[0]] = link(r)
            fid = cache[r[0]]
            if not fid:
                st["ambigui_o_assenti"] += 1
                out.append(r)
            elif fid in have:
                st["doppioni_tolti"] += 1
            else:
                st["collegati"] += 1
                have.add(fid)
                out.append([fid] + list(r[1:]))
        return out

    for v in rosa.values():
        if v.get("p"):
            v["p"] = fix(v["p"])
    for v in rose.values():
        if v.get("p"):
            v["p"] = fix(v["p"])
    R.shards_save(rosa)
    with open(os.path.join(ROOT, "rose.json"), "w", encoding="utf-8") as f:
        json.dump(rose, f, ensure_ascii=False, separators=(",", ":"))
    os.makedirs(os.path.join(ROOT, "report"), exist_ok=True)
    json.dump(st, open(os.path.join(ROOT, "report", "rosa_collega_stato.json"), "w"), indent=1)
    print(st)


if __name__ == "__main__":
    main()
