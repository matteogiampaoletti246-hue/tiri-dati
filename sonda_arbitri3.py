#!/usr/bin/env python3
"""Sonda arbitri 3 (12/12/2026): Ligue 1 di oggi/domani su ESPN, LiveScore, OneFootball, Diretta: dove compare l'arbitro e con quale campo."""
import json, re, sys, datetime, urllib.request
UA = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1", "Accept": "*/*", "Accept-Language": "en"}
OUT = {'_at': datetime.datetime.utcnow().isoformat(timespec='minutes')}
def get(u, raw=False, h=None):
    try:
        r = urllib.request.urlopen(urllib.request.Request(u, headers={**UA, **(h or {})}), timeout=25).read()
        try:
            import gzip; r = gzip.decompress(r)
        except Exception: pass
        t = r.decode('utf8', 'replace'); return t if raw else json.loads(t)
    except Exception as e:
        return None if raw else {'_err': str(e)[:90]}
def walk(o, p=''):
    if isinstance(o, dict):
        for k, v in o.items():
            q = f'{p}/{k}'
            if re.search(r'referee|official|arbitr|\bref\b', k, re.I) and v not in (None, '', [], {}): yield q, v
            yield from walk(v, q)
    elif isinstance(o, list):
        for i, v in enumerate(o[:60]): yield from walk(v, f'{p}[{i}]')
days = [(datetime.date.today() + datetime.timedelta(d)) for d in (0, 1)]
# ESPN
esp = OUT['espn'] = []
for d in days:
    sb = get(f'https://site.api.espn.com/apis/site/v2/sports/soccer/fra.1/scoreboard?dates={d:%Y%m%d}')
    for ev in (sb or {}).get('events', []) if isinstance(sb, dict) else []:
        sm = get(f'https://site.api.espn.com/apis/site/v2/sports/soccer/fra.1/summary?event={ev["id"]}')
        offs = ((sm or {}).get('gameInfo') or {}).get('officials') if isinstance(sm, dict) else None
        esp.append({'m': ev.get('shortName'), 'd': ev.get('date'), 'off': offs, 'ref': [(p, str(v)[:80]) for p, v in walk(sm)][:4]})
# LiveScore
ls = OUT['livescore'] = []
for d in days:
    j = get(f'https://prod-cdn-public-api.livescore.com/v1/api/app/date/soccer/{d:%Y%m%d}/1?countryCode=GB&locale=en&MD=1')
    for s in (j or {}).get('Stages', []) if isinstance(j, dict) else []:
        if 'ligue 1' not in (s.get('Snm') or '').lower() and 'ligue 1' not in (s.get('CompN') or '').lower(): continue
        for x in s.get('Events', []):
            eid = x['Eid']; rec = {'m': f"{(x.get('T1') or [{}])[0].get('Nm')}-{(x.get('T2') or [{}])[0].get('Nm')}", 'eid': eid, 'campi': {}}
            for nm, u in (('scoreboard', f'scoreboard/soccer/{eid}?locale=en'), ('info', f'info/soccer/{eid}?locale=en'), ('details', f'details/soccer/{eid}?locale=en'), ('lineups', f'lineups/soccer/{eid}?locale=en')):
                dj = get('https://prod-cdn-public-api.livescore.com/v1/api/app/' + u)
                rec['campi'][nm] = [(p, str(v)[:80]) for p, v in walk(dj)][:4] if isinstance(dj, dict) else dj
            ls.append(rec)
# OneFootball
of = OUT['onefootball'] = {}
t = get('https://onefootball.com/en/competition/ligue-1-7/fixtures', raw=True)
of['fixtures_kb'] = round(len(t or '') / 1024)
links = sorted(set(re.findall(r'/en/match/(\d+)', t or '')))[:30]
of['links'] = links[:10]
of['esempi'] = []
for mid in links[:12]:
    p = get(f'https://onefootball.com/en/match/{mid}', raw=True) or ''
    m = re.findall(r'"referee"\s*:\s*(\{[^}]{0,200}\}|"[^"]{0,60}")', p)
    nd = re.search(r'<title>([^<]{0,90})', p)
    of['esempi'].append({'id': mid, 'titolo': nd and nd.group(1), 'ref': m[:2], 'kb': round(len(p) / 1024), 'ha_referee': 'eferee' in p})
# Diretta / Flashscore
fs = OUT['diretta'] = {}
t = get('https://www.diretta.it/calcio/francia/ligue-1/', raw=True) or ''
fs['kb'] = round(len(t) / 1024); fs['ids'] = re.findall(r'AA÷([A-Za-z0-9]{8})', t)[:5] or re.findall(r'/partita/[^"\']{0,40}', t)[:5]
json.dump(OUT, open('diag_arbitri3.json', 'w'), ensure_ascii=False, indent=1)
print(json.dumps(OUT, ensure_ascii=False)[:3000])
