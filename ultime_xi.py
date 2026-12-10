"""Ultime formazioni di ogni squadra (10/12/2026): file piccoli `lxi/<campionato>/<stagione>.json` {id squadra: [[data, modulo, [[id giocatore, nome, maglia, posizione] x11]] x3]},
ricavati da arch/ (calendario) e partite/ (formazioni delle partite finite). Il worker li legge per la formazione PROBABILE quando nessuna fonte ha i titolari:
prima apriva e decomprimeva l'intero archivio della stagione (5-10 MB di JSON) e superava il limite di calcolo (errore 1102 sulle partite del fine settimana)."""
import gzip, json, os, sys

KEEP = 3
def seasons(fm):
    d = f"partite/{fm}"
    names = sorted(n[:-8] for n in os.listdir(d) if n.endswith(".json.gz"))
    return names[-2:]

def build(fm, sk):
    try:
        A = json.load(open(f"arch/{fm}/{sk}.json"))
        P = json.load(gzip.open(f"partite/{fm}/{sk}.json.gz")).get("m", {})
    except Exception:
        return None
    out = {}
    fixes = [f for f in A.get("fix", []) if len(f) > 6 and f[6] and f[5]]
    fixes.sort(key=lambda f: str(f[4]), reverse=True)
    for f in fixes:
        rec = P.get(str(f[0]))
        if not rec:
            continue
        for side, tid in (("h", f[2]), ("a", f[3])):
            L = rec.get(side)
            st = L and L.get("st")
            if not st or len(st) != 11:
                continue
            lst = out.setdefault(str(tid), [])
            if len(lst) >= KEEP:
                continue
            lst.append([str(f[4]), L.get("f") or "", [[q[0], q[1], q[2], q[3]] for q in st]])
    return out

n = 0
for fm in sorted(os.listdir("partite")):
    if not os.path.isdir(f"partite/{fm}") or not fm.isdigit():
        continue
    for sk in seasons(fm):
        o = build(fm, sk)
        if not o:
            continue
        os.makedirs(f"lxi/{fm}", exist_ok=True)
        json.dump(o, open(f"lxi/{fm}/{sk}.json", "w"), separators=(",", ":"), ensure_ascii=False)
        n += 1
print("file scritti:", n)
