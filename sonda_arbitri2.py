#!/usr/bin/env python3
"""Sonda arbitri 2 (11/12/2026): per ogni partita dei 9 campionati dei prossimi giorni apre la pagina/dati della partita su FotMob, LiveScore,
OneFootball e ESPN e scrive diag_arbitri2.json: quale fonte ha GIA' l'arbitro. Solo diagnosi."""
import json, re, sys, time, datetime, urllib.request
sys.path.insert(0, '.')
UA = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1", "Accept": "application/json,text/html,*/*", "Accept-Language": "en"}
LG = {47: 'Premier League', 55: 'Serie A', 54: 'Bundesliga', 53: 'Ligue 1', 87: 'LaLiga', 57: 'Eredivisie', 40: 'Pro League', 71: 'Super Lig', 61: 'Liga Portugal'}
OUT = {'_at': datetime.datetime.utcnow().isoformat(timespec='minutes'), 'fonti': {}, 'campioni': {}}
T0 = time.time()


def get(url, raw=False, h=None, timeout=25):
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, headers={**UA, **(h or {})}), timeout=timeout).read()
        try:
            import gzip; r = gzip.decompress(r)
        except Exception:
            pass
        t = r.decode('utf8', 'replace')
        return t if raw else json.loads(t)
    except Exception as e:
        return {'_err': str(e)[:80]} if not raw else None


def walk(o, p=''):
    if isinstance(o, dict):
        for k, v in o.items():
            q = f'{p}/{k}'
            if re.search(r'referee|official|arbitr', k, re.I) and v not in (None, '', [], {}):
                yield q, v
            yield from walk(v, q)
    elif isinstance(o, list):
        for i, v in enumerate(o[:80]):
            yield from walk(v, f'{p}[{i}]')


def note(src, key, val):
    s = OUT['fonti'].setdefault(src, {'prove': 0, 'trovati': 0, 'esempi': [], 'errori': {}})
    if key == 'p': s['prove'] += 1
    elif key == 't':
        s['trovati'] += 1
        if len(s['esempi']) < 12: s['esempi'].append(val)
    elif key == 'e': s['errori'][val] = s['errori'].get(val, 0) + 1


fx = []
for dd in range(0, 4):
    d = datetime.date.today() + datetime.timedelta(days=dd)
    try:
        j = json.load(open(f'giorni/{d.isoformat()}.json'))
    except Exception:
        continue
    for m in j['m']:
        if m[1] in LG and m[8] == 'n':
            fx.append((m[0], m[1], m[2], m[5], m[6], d))
print(len(fx), 'partite')
ls_days = {}
for mid, fm, iso, hn, an, d in fx:
    if time.time() - T0 > 520: break
    tag = f'{LG[fm]}: {hn}-{an} {d}'
    # FotMob
    note('fotmob', 'p', 0)
    j = get(f'https://www.fotmob.com/api/data/matchDetails?matchId={mid}', h={'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mobile/15E148) AppleWebKit/605.1.15 Mobile Safari/604.1', 'Accept': 'application/json,*/*', 'Accept-Language': 'it'})
    if isinstance(j, dict) and '_err' in j: note('fotmob', 'e', j['_err'])
    else:
        hits = [(p, v) for p, v in walk(j) if 'ref' in p.lower()]
        txt = [str(v)[:80] for p, v in hits if isinstance(v, (str,)) or (isinstance(v, dict) and v.get('text'))]
        ok = [h for h in hits if (isinstance(h[1], dict) and h[1].get('text')) or (isinstance(h[1], str) and h[1])]
        if ok: note('fotmob', 't', f'{tag}: {ok[0][0]}={str(ok[0][1])[:70]}')
    # LiveScore
    note('livescore', 'p', 0)
    ymd = d.strftime('%Y%m%d')
    if ymd not in ls_days:
        ls_days[ymd] = get(f'https://prod-cdn-public-api.livescore.com/v1/api/app/date/soccer/{ymd}/1?countryCode=GB&locale=en&MD=1')
    evs = []
    for s in (ls_days[ymd] or {}).get('Stages', []) if isinstance(ls_days[ymd], dict) else []:
        for x in s.get('Events', []):
            t1, t2 = (x.get('T1') or [{}])[0], (x.get('T2') or [{}])[0]
            evs.append((x.get('Eid'), t1.get('Img') or '', t2.get('Img') or '', t1.get('Nm'), t2.get('Nm')))
    hid = re.search(r'', '')
    found = None
    for eid, i1, i2, n1, n2 in evs:
        if f'/{[None][0] or ""}' and False: pass
    # abbinamento per id stemma enet = id FotMob squadra
    ids = {m[0]: (m[3], m[4]) for m in json.load(open(f'giorni/{d.isoformat()}.json'))['m']}.get(mid)
    for eid, i1, i2, n1, n2 in evs:
        if ids and f'enet/{ids[0]}.png' in i1 and f'enet/{ids[1]}.png' in i2:
            found = eid; break
    if not found: note('livescore', 'e', 'partita non trovata')
    else:
        dj = get(f'https://prod-cdn-public-api.livescore.com/v1/api/app/scoreboard/soccer/{found}?locale=en')
        hits = [(p, v) for p, v in walk(dj)]
        if hits: note('livescore', 't', f'{tag}: {hits[0][0]}={str(hits[0][1])[:70]}')
        else: note('livescore', 'e', 'nessun campo arbitro')
        dj2 = get(f'https://prod-cdn-public-api.livescore.com/v1/api/app/info/soccer/{found}?locale=en')
        hits2 = [(p, v) for p, v in walk(dj2)] if isinstance(dj2, dict) else []
        note('livescore_info', 'p', 0)
        if hits2: note('livescore_info', 't', f'{tag}: {hits2[0][0]}={str(hits2[0][1])[:70]}')
    time.sleep(0.3)
OUT['secondi'] = round(time.time() - T0)
json.dump(OUT, open('diag_arbitri2.json', 'w'), ensure_ascii=False, indent=1)
print(json.dumps({k: {a: b for a, b in v.items() if a != 'esempi'} for k, v in OUT['fonti'].items()}, ensure_ascii=False))
