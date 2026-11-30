"""Handicap dei campionati nelle coppe nazionali (regola fissa 29/11/2026), stesso metodo di update_data.handicap ma sulla
CLASSIFICA DEI CAMPIONATI (non dei paesi): i primi 5 campionati senza handicap; dal 6° in poi scende di 0,05 ogni 3 posizioni,
da 0,85 fino al minimo 0,50 (dalla 27a posizione in poi). Posizioni in `classifica_campionati.json` (fonte nel file).
Un campionato non in classifica vale come 27a (minimo 0,50)."""
import json, os

_HERE = os.path.dirname(os.path.abspath(__file__))
H_START, H_STEP, H_FLOOR = 0.85, 0.05, 0.50
_POS = None


def posizioni():
    global _POS
    if _POS is None:
        with open(os.path.join(_HERE, "classifica_campionati.json"), encoding="utf-8") as f:
            _POS = {int(k): v for k, v in json.load(f)["posizioni"].items()}
    return _POS


def handicap_campionato(fm):
    """None per i primi 5; altrimenti il moltiplicatore (tiri fatti x h, subiti / h)."""
    rank = posizioni().get(int(fm), 99)
    if rank <= 5:
        return None
    tier = (rank - 6) // 3
    return round(max(H_FLOOR, H_START - H_STEP * tier), 2)
