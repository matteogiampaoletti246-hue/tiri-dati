#!/usr/bin/env python3
"""Abbina le designazioni ufficiali (designazioni_ufficiali.json, raccolte da federazioni/leghe)
alle partite di giorni/*.json e scrive arbitri_ufficiali.json: {idFotMob: {n, src, at}}.
Letto dall'app in aurora-src/src/data/arbitriDesignati.js (dopo UEFA, prima di API-Football)."""
import json, glob, re, unicodedata, datetime
FULL = {'Marcenaro': 'Matteo Marcenaro', 'Mazzoni': 'Edoardo Mazzoni', 'Marinelli': 'Livio Marinelli', 'Zufferli': 'Luca Zufferli',
        'Di Loreto': 'Marco Di Loreto', 'Sacchi': 'Juan Luca Sacchi', 'Abisso': 'Rosario Abisso', 'Chiffi': 'Daniele Chiffi',
        'Doveri': 'Daniele Doveri', 'Bonacina': 'Kevin Bonacina',
        'M.J. Nagtegaal': 'Marc Nagtegaal', 'S.P.M. Teuben': 'Stan Teuben', 'J. Manschot': 'Jeroen Manschot', 'D.D. Makkelie': 'Danny Makkelie',
        'J.W.M. van der Laan': 'Jannick van der Laan', 'S. Gözübüyük': 'Serdar Gözübüyük', 'D.J. Higler': 'Dennis Higler', 'A. Bos': 'Alex Bos', 'J. Kooij': 'Joey Kooij'}
def norm(s):
    s = unicodedata.normalize('NFD', str(s).lower().replace('ı', 'i').replace('ß', 'ss'))
    return re.sub(r'[^a-z0-9 ]+', ' ', ''.join(c for c in s if unicodedata.category(c) != 'Mn')).split()
def same(a, b):
    A, B = ' '.join(norm(a)), ' '.join(norm(b))
    return bool(A and B and (A in B or B in A or set(norm(a)) & set(norm(b)) - {'fc', 'sc', 'ac', 'cf', 'cp'}))
src = json.load(open('designazioni_ufficiali.json', encoding='utf-8'))['d']
rows = []
for f in sorted(glob.glob('giorni/*.json')):
    for r in json.load(open(f, encoding='utf-8')).get('m') or []:
        rows.append(r)
now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='minutes')
out, miss = {}, []
for comp, h, a, ref, fonte in src:
    hit = next((r for r in rows if r[1] == comp and same(h, r[5]) and same(a, r[6]) and str(r[0]) not in out), None)
    if not hit:
        miss.append((h, a)); continue
    out[str(hit[0])] = {'n': FULL.get(ref, ref), 'src': fonte, 'at': now}
json.dump(out, open('arbitri_ufficiali.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
print(len(out), 'abbinate; senza partita:', miss)
