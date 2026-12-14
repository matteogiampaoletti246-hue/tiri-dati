#!/usr/bin/env python3
"""Arbitri designati letti dal web (siti ufficiali di leghe/federazioni, poi ricerca web e stampa) per i campionati principali.
Gira ogni 30 minuti (arbitri_web.yml). Per ogni partita dei prossimi giorni (giorni/*.json) cerca la pagina con le designazioni del TURNO GIUSTO:
- le pagine ufficiali (elenco notizie della lega + articoli "arbitri della giornata") e, se mancano, i risultati di una ricerca web fatta con le
  DATE VERE del weekend (es. "13 dicembre") su domini ufficiali o stampa nota;
- DATA CONTROLLATA: l'arbitro e' accettato solo se la data letta accanto alla partita (o, se la pagina non ne ha una per partita, una data della pagina)
  e' quella della partita (+-1 giorno). Pagine di altri turni, o la stessa coppia in un'altra data, vengono scartate (mai nomi inventati).
Scrive arbitri_web.json = {id partita FotMob: {n, src, u, d, at}} (letto da data/arbitriDesignati.js) e diag_arbitri_web.json (cosa e' stato provato).
Una designazione ufficiale non viene mai sostituita da una di stampa; se la fonte cambia l'arbitro (sostituzione) vince il nome nuovo."""
import base64, functools, datetime, glob, html as H, io, json, os, re, sys, time, unicodedata, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
os.chdir(ROOT)
OUT, DIAG = 'arbitri_web.json', 'diag_arbitri_web.json'
UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
NOW = datetime.datetime.now(datetime.timezone.utc)
TODAY = NOW.date()
T0 = time.time()
BUDGET = 55  # secondi di ricerca web per campionato: il giro intero resta sotto i ~9 minuti e il ciclo ogni pochi minuti
AHEAD = 8  # giorni in avanti (le designazioni escono da 1 a 5 giorni prima)

# campionati: id FotMob -> nome, pagine ufficiali (indirizzo, regex dei link agli articoli), domande di ricerca ({d} giorno, {m} mese nella lingua)
COMPS = {
    47: dict(n='Premier League', lang='en', seeds=[('https://www.premierleague.com/en/news', r'(?:match-officials-for-matchweek|referee-appointments)')],
             q=['site:premierleague.com match officials matchweek {d} {m}', 'Premier League referees appointed weekend {d} {m}'],
             qr=['Premier League referee appointments: Matchweek {r} officials', 'Premier League match officials for Matchweek {r} 2026/27']),
    55: dict(n='Serie A', lang='it', seeds=[], q=['site:90min.com designazioni arbitrali Serie A giornata {d} {m}', 'site:calciomercato.com arbitri Serie A designazioni {d} {m}', 'designazioni arbitrali Serie A {d} {m}'],
             qr=['Serie A le designazioni arbitrali della {r}ª giornata 2026/27', 'Serie A designazioni arbitrali {r} giornata fantacalcio', 'Serie A 2026-27 Designazioni {r}a giornata di andata arbitri.com']),
    54: dict(n='Bundesliga', lang='de', seeds=[('https://www.bundesliga.com/de/bundesliga/info/schiedsrichteransetzungen', None),
                                              ('https://www.bundesliga.com/de/bundesliga/news', r'schiedsrichter-ansetzungen-bundesliga')],
             q=['site:bundesliga.com Schiedsrichter Ansetzungen Spieltag {d}. {m}'], qr=['Bundesliga {r}. Spieltag Schiedsrichter Ansetzungen 2026/27']),
    53: dict(n='Ligue 1', lang='fr', seeds=[('https://ligue1.com/fr/articles', r'les-arbitres')],
             q=['site:ligue1.com les arbitres de la journée de Ligue 1 {d} {m}'], qr=["Les arbitres de la {r}e journée de Ligue 1 McDonald's", 'Ligue 1 arbitres {r}e journée 2026-2027 désignations']),
    87: dict(n='LaLiga', lang='es', seeds=[('https://rfef.es/es/noticias/competiciones-masculinas/primera-division', r'designaciones')],
             q=['site:rfef.es designaciones Primera División {d} de {m}'], qr=['LaLiga árbitros jornada {r} designaciones 2026/27']),
    57: dict(n='Eredivisie', lang='nl', seeds=[], q=['scheidsrechters Eredivisie aanduidingen {d} {m}'], qr=['Eredivisie speelronde {r} scheidsrechters aangewezen']),
    40: dict(n='Pro League', lang='fr', seeds=[], q=['arbitres Pro League désignations {d} {m}', 'scheidsrechters Jupiler Pro League {d} {m}'], qr=['Pro League speeldag {r} scheidsrechters aangeduid']),
    71: dict(n='Süper Lig', lang='tr', seeds=[], q=['Süper Lig hakemleri açıklandı {d} {m}'], qr=['Süper Lig {r}. hafta hakemleri açıklandı']),
    61: dict(n='Liga Portugal', lang='pt', seeds=[], q=['nomeações árbitros Liga Portugal jornada {d} {m}'], qr=['Liga Portugal jornada {r} nomeações árbitros']),
}
MONTHS = {
    'it': 'gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre',
    'en': 'january february march april may june july august september october november december',
    'fr': 'janvier février mars avril mai juin juillet août septembre octobre novembre décembre',
    'de': 'januar februar märz april mai juni juli august september oktober november dezember',
    'es': 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre',
    'nl': 'januari februari maart april mei juni juli augustus september oktober november december',
    'pt': 'janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro',
    'tr': 'ocak şubat mart nisan mayıs haziran temmuz ağustos eylül ekim kasım aralık',
}
OFFICIAL = ('premierleague.com', 'ligue1.com', 'fff.fr', 'bundesliga.com', 'dfb.de', 'rfef.es', 'laliga.com', 'aia-figc.it', 'legaseriea.it', 'knvb.nl',
            'proleague.be', 'kbvb.be', 'tff.org', 'fpf.pt', 'ligaportugal.pt', 'lfp.fr', 'dfl.de', 'eredivisie.nl')
PRESS = ('90min.com', 'calciomercato.com', 'tuttomercatoweb.com', 'goal.com', 'virgilio.it', 'tuttosport.com', 'gazzetta.it', 'marca.com', 'as.com',
         'mundodeportivo.com', 'lequipe.fr', 'kicker.de', 'sport.es', 'skysports.com', 'bbc.co.uk', 'transfermarkt.it', 'ilmessaggero.it', 'corrieredellosport.it',
         'sportmediaset.it', 'sky.it', 'eurosport.it', 'ad.nl', 'nos.nl', 'voetbalprimeur.nl', 'hln.be', 'sporza.be', 'maisfutebol.iol.pt', 'record.pt', 'ojogo.pt', 'ntvspor.net',
         'fantacalcio.it', 'arbitri.com', 'diretta.it', 'flashscore.it', 'ilmattino.it', 'serieagoal.it', 'sportpress24.com', 'calciocasteddu.it')
SAMPLES = []
RANK = {'ufficiale': 3, 'espn': 2, 'stampa': 1}
DIAG_D = {'at': NOW.isoformat(timespec='minutes'), 'comp': {}}


@functools.lru_cache(maxsize=300000)
def norm(s):
    s = unicodedata.normalize('NFKD', re.sub('[–—−‑]', ' ', str(s or '')).replace('ı', 'i').replace('ß', 'ss')).encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


MON = {}
for lg, names in MONTHS.items():
    for i, w in enumerate(names.split(), 1):
        MON[norm(w)] = i
        MON[norm(w)[:3]] = i
STOP = {'fc', 'cf', 'sc', 'ac', 'afc', 'fk', 'sk', 'cd', 'ud', 'sd', 'sv', 'kv', 'club', 'de', 'cp', 'ssc', 'us', 'as', 'the', 'of', 'and', 'ca', '1', 'fsv', 'vfl', 'vfb', 'tsg', 'rc', 'ogc', 'as', 'ssd', 'ss', 'usc'}
ALIAS = [(r'\bpsg\b', 'paris saint germain'), (r'\bman\b', 'manchester'), (r'\butd\b', 'united'), (r'\bspurs\b', 'tottenham'), (r'\bwolves\b', 'wolverhampton'),
         (r'\binternazionale\b', 'inter'), (r'\bmunchen\b', 'munich'), (r'\bkoln\b', 'cologne'), (r'\bmonchengladbach\b', 'gladbach')]


@functools.lru_cache(maxsize=300000)
def twords(s):
    s = norm(s)
    for a, b in ALIAS:
        s = re.sub(a, b, s)
    return tuple(w for w in s.split() if w and w not in STOP)


def fetch(url, timeout=25, tag=None):
    st, txt = 0, None
    try:
        req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'it,en;q=0.8'})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            st = r.status
            raw = r.read(2_500_000)
            txt = raw.decode(r.headers.get_content_charset() or 'utf-8', 'replace')
    except urllib.error.HTTPError as e:
        st = e.code
    except Exception as e:  # noqa
        st = -1
    if tag is not None:
        tag.append({'u': url[:140], 'st': st, 'kb': round(len(txt or '') / 1024)})
    return txt


def fetch_pdf(url, tag=None):
    """testo di un PDF (le designazioni della RFEF sono in PDF allegati). Serve pypdf (installato dal workflow)."""
    st, txt = 0, None
    try:
        from pypdf import PdfReader
        req = urllib.request.Request(url, headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=30) as r:
            st = r.status
            raw = r.read(8_000_000)
        txt = '\n'.join((p.extract_text() or '') for p in PdfReader(io.BytesIO(raw)).pages)
    except Exception as e:  # noqa
        st = st or -1
        if tag is not None:
            tag.append({'u': url[:140], 'pdf_errore': str(e)[:80]})
    if tag is not None and txt is not None:
        tag.append({'u': url[:140], 'st': st, 'pdf_kb': round(len(txt) / 1024)})
    return txt


def to_lines(h):
    h = re.sub(r'(?is)<(script|style|noscript|svg)\b.*?</\1>', ' ', h)
    h = re.sub(r'(?i)</(td|th)>', ' | ', h)
    h = re.sub(r'(?i)<br\s*/?>|</(p|div|li|tr|h[1-6]|section|article|ul|ol|table|header|footer)>', '\n', h)
    h = H.unescape(re.sub(r'<[^>]+>', ' ', h))
    return [re.sub(r'\s+', ' ', x).strip() for x in h.split('\n') if x.strip()]


WD = {}
for i, names in enumerate([
        'lunedi monday lundi montag lunes maandag segunda pazartesi', 'martedi tuesday mardi dienstag martes dinsdag terca sali',
        'mercoledi wednesday mercredi mittwoch miercoles woensdag quarta carsamba', 'giovedi thursday jeudi donnerstag jueves donderdag quinta persembe',
        'venerdi friday vendredi freitag viernes vrijdag sexta cuma', 'sabato saturday samedi samstag sabado zaterdag cumartesi',
        'domenica sunday dimanche sonntag domingo zondag pazar']):
    for w in names.split():
        WD[w] = i


def weekdays_in(line):
    return {WD[w] for w in norm(line).split() if w in WD}


def dates_in(line):
    """(anno|None, mese, giorno) letti in una riga: 13/12, 13.12., 13-12-2026, 13 dicembre 2026, Saturday 13th December, December 13, 2-nov."""
    out = set()
    for d, m, y in re.findall(r'(?<![\d:.])(\d{1,2})[/.\-](\d{1,2})(?:[/.\-]((?:20)?\d{2}))?(?![\d:])', line):
        if 1 <= int(m) <= 12 and 1 <= int(d) <= 31 and not re.search(r'(?:h|ore|ora|uhr|à)\s*' + d + r'[.]' + m, line, re.I):
            out.add((int(y) + (2000 if len(y) == 2 else 0) if y else None, int(m), int(d)))
    ln = norm(line)
    for d, w, y in re.findall(r'\b(\d{1,2})(?:st|nd|rd|th|o|er|de|e)?[\s\-]+(?:de\s+)?([a-z]{3,10})(?:\s+(?:de\s+)?(20\d\d))?\b', ln):
        if w in MON:
            out.add((int(y) if y else None, MON[w], int(d)))
    for w, d, y in re.findall(r'\b([a-z]{3,10})\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(20\d\d))?\b', ln):
        if w in MON:
            out.add((int(y) if y else None, MON[w], int(d)))
    return out


def resolve(dt, day):
    """(anno|None, mese, giorno) -> data vera: senza anno si prende l'anno che la avvicina di piu' alla partita."""
    y, m, d = dt
    best = None
    for yy in ([y] if y else [day.year - 1, day.year, day.year + 1]):
        try:
            c = datetime.date(yy, m, d)
        except ValueError:
            continue
        if best is None or abs((c - day).days) < abs((best - day).days):
            best = c
    return best


def near(dt, day, late=False):
    """la data letta e' ESATTAMENTE il giorno della partita (+1 solo se il calcio d'inizio UTC e' dopo le 21: li' in locale e' gia' il giorno dopo)."""
    r = resolve(dt, day)
    return r is not None and (r == day or (late and (r - day).days == 1))


def season_ok(text, day):
    """pagina della stagione giusta: se cita anni o stagioni (2025/26) almeno uno deve essere quello della partita (mai la pagina dell'anno scorso)."""
    fy = day.year if day.month >= 7 else day.year - 1
    seas = {int(a) for a, _b in re.findall(r'\b(20\d\d)\s*[/\-]\s*(\d{2,4})\b', text)}
    if seas:
        return fy in seas
    ys = {int(y) for y in re.findall(r'\b(20\d\d)\b', text)}
    return (not ys) or bool(ys & {day.year, fy, fy + 1})


DROP = {'real', 'club', 'deportivo', 'racing', 'borussia', 'bayer', 'eintracht', 'olympique', 'stade', 'rcd', 'ud', 'sporting'}


def has_team(words, team):
    tw = twords(team)
    if not tw:
        return None
    pos = []
    for t in tw:
        p = next((i for i, w in enumerate(words) if w == t or (len(t) >= 5 and len(w) >= 5 and w[:5] == t[:5])), None)
        if p is None:
            if t in DROP and len(tw) > 1:  # "Osasuna - Valladolid" per "Real Valladolid"
                continue
            return None
        pos.append(p)
    return min(pos) if pos else None


def pair_at(lines, i, home, away):
    """la partita casa-ospite e' sulla riga i ("A - B") oppure casa sulla riga i e ospite sulla i+1: ritorna l'indice dell'ultima riga usata."""
    w1 = twords(lines[i])
    a1, b1 = has_team(w1, home), has_team(w1, away)
    if a1 is not None and b1 is not None:
        return i if a1 < b1 else None
    if a1 is not None and b1 is None and i + 1 < len(lines) and len(lines[i]) <= 45:
        w2 = twords(lines[i + 1])
        if has_team(w2, away) is not None and has_team(w2, home) is None and len(lines[i + 1]) <= 45:
            return i + 1
    return None


DESIGN_RE = re.compile(r"((?:[A-ZÀ-ÖØ-Þ][\wÀ-ÿ'’\-.]+)(?: [A-ZÀ-ÖØ-Þ][\wÀ-ÿ'’\-.]+){0,2})\s+(?:e'|è)?\s*designat[oa]\s+(?:per|a dirigere|alla)\b")
KW = r'(?:arbitro|arbitre principal|arbitre|referee|árbitro|arbitro principal|schiedsrichter|scheidsrechter|hakem|árbitro principal|arbitru)'
REF_RE = re.compile(r'(?i)\b' + KW + r'\b\s*(?:\([^)]*\))?\s*[:\-–]\s*([^;|\n]{2,60})')
SR_RE = re.compile(r'((?:Dr\.[ \t]+)?[A-ZÄÖÜ][\w.äöüßéèç\-]+(?:[ \t]+[A-ZÄÖÜ][\w.äöüßéèç\-]+){1,3})[ \t]*\(SR\)')
BUND_RE = re.compile(r'(?i)(?:FIFA-)?(?:DFB-)?Schiedsrichter\s+((?:Dr\.\s+)?[A-ZÄÖÜ][\wäöüßéè\-]+(?:\s+[A-ZÄÖÜ][\wäöüßéè\-]+){0,2})\s+(?:aus\s+\S+\s+)?(?:pfeift|leitet)')
CUT = re.compile(r'(?:\.\s+|\s+)(?:Assistants?|Assistenti|Assistant|Arbitres?\s+assistants?|Asistentes|Assistenten|Linesm\w+|VAR|AVAR|IV\b|IV:|4e|4th|Fourth|Vierter|Cuarto|Quarto|Quatri\w+).*$', re.I)


# parole che non stanno mai nel nome di un arbitro: titoli di link e di sezioni delle pagine ("INTER-TORINO LIVE", "Diretta", "Pagelle"...). 14/12/2026
NOT_NAME = re.compile(r'(?i)\b(?:live|diretta|streaming|video|cronaca|pagelle|formazioni|probabili|designazioni|highlights|news|notizie|calendario|classifica|risultati|tabellino|sky|dazn|giornata|matchday|lineups?|preview|report)\b')


def valid_name(s):
    """False per i testi che non sono un nome di persona (link "Inter-Torino Live", titoli di sezione)."""
    return bool(s) and not NOT_NAME.search(s)


def clean_name(s):
    if not valid_name(s):
        return None
    s = CUT.sub('', s).strip(' .,:;-–|')
    s = re.sub(r'\(.*?\)', '', s).strip()
    toks = s.split()
    if not 1 <= len(toks) <= 5 or len(s) > 45:
        return None
    if any(not re.match(r"^[A-ZÀ-ÖØ-Þ][\wÀ-ÿ'’\-.]*$", t) for t in toks):
        return None
    if all(t.isupper() and len(t) > 2 for t in toks):  # Benoît BASTIEN / MASSA
        s = ' '.join(t.capitalize() for t in toks)
    elif any(t.isupper() and len(t) > 3 for t in toks):
        s = ' '.join(t.capitalize() if t.isupper() else t for t in toks)
    return s


ROSTER = {}


def roster(fm):
    if fm not in ROSTER:
        try:
            ROSTER[fm] = list((json.load(open(f'arbitri2/{fm}.json', encoding='utf-8')).get('ref') or {}).keys())
        except Exception:
            ROSTER[fm] = []
    return ROSTER[fm]


def canon(name, fm):
    """nome completo come nell'archivio arbitri (cosi' le medie dell'arbitro si trovano): 'Perri' -> 'Matteo Perri', 'Sacchi J.L.' -> 'Juan Luca Sacchi'."""
    ros = roster(fm)
    nn = norm(name)
    for r in ros:
        if norm(r) == nn:
            return r
    toks = [t for t in re.split(r'[\s.]+', name) if t]
    inits = [t[0].lower() for t in toks if len(t) <= 2 and (t.isupper() or t.endswith('.'))]
    words = [norm(t) for t in toks if len(t) > 2 or not t.isupper()]
    words = [w for w in words if w]
    if not words:
        return name
    cand = [r for r in ros if all(w in norm(r).split() for w in words)]
    if len(cand) > 1 and inits:
        cand = [r for r in cand if all(any(p.startswith(i) for p in norm(r).split()) for i in inits)]
    return cand[0] if len(cand) == 1 else name


def extract(lines, fx, others, fm, text, late=False):
    """arbitro della partita fx = (casa, ospite, data) in una pagina: (nome, data letta, motivo-scarto). La data e' SEMPRE controllata."""
    home, away, day = fx
    if not season_ok(text, day):
        return None, None, 'pagina di un\'altra stagione'
    pagedates = set()
    for ln in lines:
        pagedates |= dates_in(ln)
    res = [r for r in (resolve(p, day) for p in pagedates) if r]
    # pagina del turno: una data della pagina vicina alla partita (fine intervallo "dal 6 all'8 gennaio" o data di pubblicazione prima del weekend)
    page_ok = any(-4 <= (day - r).days <= 8 for r in res)
    why = 'partita non trovata'
    for i in range(len(lines)):
        j = pair_at(lines, i, home, away)
        if j is None:
            continue
        end = min(len(lines), j + 11)
        for k in range(j + 1, end):
            if any(pair_at(lines, k, h2, a2) is not None for h2, a2 in others):
                end = k
                break
        win = lines[i:end]
        ex, wd = set(), set()
        for ln in lines[i:j + 1]:  # solo la riga della partita: le righe dopo possono essere un'altra partita (altro giorno)
            ex |= dates_in(ln)
            wd |= weekdays_in(ln)
        if not ex and not wd and j + 1 < len(lines):
            ex, wd = dates_in(lines[j + 1]), weekdays_in(lines[j + 1])
        if not ex:  # titolo del giorno sopra ("Sabato 13 dicembre", "== sabato 2-nov"): breve, con UN giorno della settimana, mai data di pubblicazione
            for ln in lines[max(0, i - 6):i][::-1]:
                dd = dates_in(ln)
                if dd and len(ln) <= 60 and len(weekdays_in(ln)) == 1 and not re.search(r'(?i)publi|publish|aggiorn|update|mis à jour|aktualis|geplaatst|actualiz', ln):
                    ex = dd
                    break
        if ex:
            if not any(near(d, day, late) for d in ex):
                why = 'data diversa ' + ','.join(f'{d}/{m}' for _y, m, d in sorted(ex))
                continue
            found = resolve(sorted(ex)[0], day)
        elif wd:
            if day.weekday() not in wd and not (late and (day.weekday() + 1) % 7 in wd):
                why = f'giorno della settimana diverso ({sorted(wd)} invece di {day.weekday()})'
                continue
            if not page_ok:
                why = 'pagina senza date del turno'
                continue
            found = day
        elif page_ok:
            found = day
        else:
            why = 'nessuna data del turno nella pagina'
            continue
        txt = '\n'.join(win)
        name = None
        # frase che nomina l'arbitro nella riga stessa della partita ("Marchetti designato per Juventus-Monza di lunedi 14 dicembre"): vale solo se la riga dice proprio QUESTA partita
        md = DESIGN_RE.search(' '.join(lines[i:j + 1]))
        if md:
            name = clean_name(md.group(1))
        for m in ([] if name else REF_RE.finditer(txt)):
            name = clean_name(m.group(1))
            if name:
                break
        if not name:
            m = SR_RE.search(txt) or BUND_RE.search(txt)
            name = clean_name(m.group(1)) if m else None
        if not name:
            # formato AIA (Serie A): "UDINESE - FROSINONE Venerdi' 11/12 h. 20.45" e sotto, da solo e in maiuscolo, l'arbitro ("CALZAVARA", "SACCHI J.L.")
            for k in range(j + 1, min(len(lines), j + 4)):
                ln = lines[k]
                if dates_in(ln) or weekdays_in(ln):
                    break  # riga con giorno/data = intestazione di un'altra partita (es. l'elenco che parte da "UDINESE - FROSINONE Venerdi 11 dicembre"): il nome sotto non e' di questa
                if not valid_name(ln):
                    continue  # link "INTER-TORINO LIVE" o titolo di sezione: non e' un'intestazione di partita ne' un arbitro, si guarda la riga dopo
                if any(pair_at(lines, k, h2, a2) is not None for h2, a2 in others):
                    break  # e' l'intestazione della partita dopo (elenco "il programma"): il nome sotto non e' di questa partita
                if re.fullmatch(r"[A-ZÀ-ÖØ-Þ][A-ZÀ-ÖØ-Þ'’.\- ]{2,28}", ln) and len(ln.split()) <= 3 and ln.split()[0] not in ('VAR', 'AVAR', 'IV', 'ARBITRO', 'ASSISTENTI', 'ORE', 'DAZN', 'SKY') and valid_name(ln) and not any(pair_at([ln.title().replace(' Live', '')], 0, h2, a2) is not None for h2, a2 in others + [(home, away)]):
                    name = ' '.join(t if '.' in t else t.capitalize() for t in ln.split())
                    break
        if name:
            return canon(name, fm), found.isoformat() if found else None, None
        why = 'arbitro non indicato'
        SAMPLES.append(' / '.join(win[:7])[:420])
    return None, None, why


RND = {}


def round_of(fm, mid):
    """numero del turno (giornata) di una partita, dall'archivio arch/<fm>/<stagione piu' recente>.json; None se il turno non e' un numero."""
    if fm not in RND:
        RND[fm] = {}
        try:
            fs = sorted(f for f in glob.glob(f'arch/{fm}/20*.json') if re.fullmatch(r'\d{4}(?:-\d{4})?\.json', os.path.basename(f)))
            if fs:
                for x in json.load(open(fs[-1], encoding='utf-8')).get('fix') or []:
                    if str(x[1]).isdigit():
                        RND[fm][str(x[0])] = int(x[1])
        except Exception:
            pass
    return RND[fm].get(str(mid))


def upcoming():
    """partite dei prossimi giorni dei campionati in COMPS: [(idFotMob, fm, casa, ospite, data UTC, orario)]."""
    out = []
    for k in range(-1, AHEAD + 1):
        day = (TODAY + datetime.timedelta(days=k)).isoformat()
        try:
            g = json.load(open(f'giorni/{day}.json', encoding='utf-8'))
        except Exception:
            continue
        for r in g.get('m') or []:
            try:
                fm = int(r[1])
            except Exception:
                continue
            if fm in COMPS and r[8] in ('n', 'l', None) and re.fullmatch(r'\d{5,9}', str(r[0])):
                try:
                    dt = datetime.datetime.fromisoformat(str(r[2]).replace('Z', '+00:00'))
                except Exception:
                    continue
                out.append((str(r[0]), fm, r[5], r[6], dt.date(), dt))
    return out


def bing_target(u):
    """i risultati di Bing sono link di reindirizzamento (bing.com/ck/a?...&u=a1<base64 dell'indirizzo>): si decodifica l'indirizzo vero."""
    if 'bing.com/ck/a' in u:
        m = re.search(r'[?&]u=a1([A-Za-z0-9_\-]+)', H.unescape(u))
        if not m:
            return None
        b = m.group(1)
        try:
            return base64.urlsafe_b64decode(b + '=' * (-len(b) % 4)).decode('utf-8', 'replace')
        except Exception:
            return None
    return u if u.startswith('http') and 'bing.com' not in u and 'microsoft.com' not in u else None


ESPN = {47: 'eng.1', 55: 'ita.1', 54: 'ger.1', 53: 'fra.1', 87: 'esp.1', 57: 'ned.1', 40: 'bel.1', 71: 'tur.1', 61: 'por.1'}


def jget(url):
    try:
        return json.loads(fetch(url, timeout=20) or 'null')
    except Exception:
        return None


def espn_refs(fm, fxs, tag):
    """ESPN (data esplicita di ogni partita): scoreboard del giorno -> partita con le stesse squadre (casa/ospite) e lo stesso giorno -> summary con gameInfo.officials."""
    slug, out = ESPN.get(fm), {}
    if not slug:
        return out
    for day in sorted({f[4] for f in fxs} | {f[4] + datetime.timedelta(days=1) for f in fxs if f[5].hour >= 21}):
        sb = jget(f'https://site.api.espn.com/apis/site/v2/sports/soccer/{slug}/scoreboard?dates={day:%Y%m%d}')
        evs = (sb or {}).get('events') or []
        tag.append({'espn': slug, 'giorno': day.isoformat(), 'eventi': len(evs)})
        for mid, _fm, h, a, d0, dt in [f for f in fxs if f[4] == day or (f[5].hour >= 21 and f[4] + datetime.timedelta(days=1) == day)]:
            for ev in evs:
                comp = ((ev.get('competitions') or [{}])[0])
                cs = {c.get('homeAway'): ((c.get('team') or {}).get('displayName') or '') for c in comp.get('competitors') or []}
                if not (cs.get('home') and cs.get('away')):
                    continue
                if has_team(twords(cs['home']), h) is None or has_team(twords(cs['away']), a) is None:
                    continue
                try:
                    evd = datetime.datetime.fromisoformat(str(ev.get('date')).replace('Z', '+00:00')).date()
                except Exception:
                    continue
                if evd != d0:  # stessa partita, STESSO GIORNO (mai la partita di un altro turno)
                    continue
                sm = jget(f'https://site.api.espn.com/apis/site/v2/sports/soccer/{slug}/summary?event={ev.get("id")}')
                offs = ((sm or {}).get('gameInfo') or {}).get('officials') or []
                ref = next((o.get('fullName') or o.get('displayName') for o in offs if 'referee' in str((o.get('position') or {}).get('name', '')).lower() and 'assistant' not in str((o.get('position') or {}).get('name', '')).lower() and 'video' not in str((o.get('position') or {}).get('name', '')).lower()), None) or (offs[0].get('fullName') if offs and not any('position' in o for o in offs) else None)
                if ref:
                    out[mid] = canon(str(ref).strip(), fm)
                break
    return out


def search(q, tag):
    """ricerca web (Bing, poi DuckDuckGo): indirizzi dei risultati su domini ufficiali o stampa nota."""
    urls = []
    t = fetch('https://www.bing.com/search?q=' + urllib.parse.quote(q) + '&setlang=it&count=20', tag=tag)
    for u in re.findall(r'<h2[^>]*>\s*<a[^>]+href="([^"]+)"', t or ''):
        v = bing_target(u)
        if v:
            urls.append(v)
    if not urls:
        t = fetch('https://html.duckduckgo.com/html/?q=' + urllib.parse.quote(q), tag=tag)
        for u in re.findall(r'uddg=([^&"\']+)', t or ''):
            urls.append(urllib.parse.unquote(u))
    res = []
    for u in urls:
        host = urllib.parse.urlparse(u).netloc.lower().removeprefix('www.')
        kind = 'ufficiale' if any(host == d or host.endswith('.' + d) for d in OFFICIAL) else 'stampa' if any(host == d or host.endswith('.' + d) for d in PRESS) else None
        if kind and u not in [x[0] for x in res]:
            res.append((u, kind))
    tag.append({'q': q[:100], 'risultati': len(urls), 'accettati': [x[0][:100] for x in res[:6]]})
    return res[:6]


def main():
    try:
        old = json.load(open(OUT, encoding='utf-8'))
    except Exception:
        old = {}
    fixtures = upcoming()
    out = {k: v for k, v in old.items() if not k.startswith('_') and valid_name(v.get('n')) and str(v.get('d', ''))[:10] >= (TODAY - datetime.timedelta(days=1)).isoformat()}   # i nomi non validi salvati prima (es. "Inter-torino Live") si scartano e si rileggono
    changed = 0
    cache = {}
    npages = 0
    for fm, c in COMPS.items():
        fxs = [f for f in fixtures if f[1] == fm]
        dg = DIAG_D['comp'][c['n']] = {'partite': len(fxs), 'trovate': 0, 'pagine': [], 'scartate': {}}
        if not fxs:
            continue
        days = sorted({f[4] for f in fxs if f[4] >= TODAY})
        # turni = giorni di gioco ravvicinati (weekend o infrasettimanale); si cerca per i primi due
        clusters = []
        for d in days:
            if not clusters or (d - clusters[-1][-1]).days > 2:
                clusters.append([d])
            else:
                clusters[-1].append(d)
        todo = [f for f in fxs if f[0] not in out or out[f[0]].get('pri') != 'ufficiale']
        pages = []  # (url, tipo, testo)
        for seed, lre in c['seeds']:
            t = fetch(seed, tag=dg['pagine'])
            if t is None:
                continue
            pages.append((seed, 'ufficiale', t, False))
            hrefs = []
            # indirizzi con parole chiave: dai link e anche dai dati incorporati nella pagina (Next.js: "/en/news/123/match-officials...")
            for l in re.findall(r'["\'(]((?:https?:)?/[^"\'\s<>()\\]*(?:arbitr|referee|official|schiedsrichter|designaci|ansetzung)[^"\'\s<>()\\]*)', t):
                u = urllib.parse.urljoin(seed, H.unescape(l))
                if u not in hrefs and not re.search(r'\.(?:png|jpe?g|svg|webp|css|js)(?:\?|$)', u):
                    hrefs.append(u)
            dg.setdefault('link_trovati', {})[urllib.parse.urlparse(seed).path[:60] or '/'] = [h[:110] for h in hrefs[:14]]
            if lre:
                links = [u for u in hrefs if re.search(lre, u)]
                for u in links[:6]:
                    if u not in cache and npages < 40:
                        cache[u] = fetch(u, tag=dg['pagine'])
                        npages += 1
                    if cache.get(u):
                        pages.append((u, 'ufficiale', cache[u], False))
                        for pl in re.findall(r'href="([^"#]+\.pdf[^"]*)"', cache[u])[:3]:
                            pu = urllib.parse.urljoin(u, H.unescape(pl))
                            if pu not in cache and npages < 40:
                                cache[pu] = fetch_pdf(pu, tag=dg['pagine'])
                                npages += 1
                            if cache.get(pu):
                                pages.append((pu, 'ufficiale', cache[pu], True))
        # ESPN: ha la data esplicita di ogni partita (fonte per i campionati le cui pagine ufficiali bloccano i server)
        for mid, n in espn_refs(fm, todo, dg['pagine']).items():
            cur = out.get(mid)
            if cur and RANK.get(cur.get('pri'), 0) > RANK['espn'] and cur['n'] != n:
                continue
            if not cur or cur['n'] != n:
                changed += 1
            fx = next(f for f in fxs if f[0] == mid)
            out[mid] = {'n': n, 'src': 'ESPN', 'pri': 'espn', 'u': 'espn.com', 'd': fx[4].isoformat(), 'at': NOW.isoformat(timespec='minutes')}
            dg['trovate'] += 1
        todo = [f for f in todo if f[0] not in out or out[f[0]].get('pri') != 'ufficiale']
        lang = c['lang']
        t_end = time.time() + BUDGET
        for cl in clusters[:2]:
            if time.time() > t_end:
                dg['tempo_esaurito'] = True
                break
            d0 = cl[0]
            rnd = next((round_of(fm, f[0]) for f in fxs if f[4] in cl and round_of(fm, f[0])), None)
            dg.setdefault('turni', {})[d0.isoformat()] = rnd
            if fm == 55 and rnd:  # Sky Sport: indirizzo prevedibile, pubblicato appena escono le designazioni
                for back in range(0, 7):
                    pd = TODAY - datetime.timedelta(days=back)
                    su = f'https://sport.sky.it/calcio/serie-a/{pd:%Y/%m/%d}/arbitri-serie-a-designazioni-giornata-{rnd}'
                    if su not in cache and npages < 60:
                        cache[su] = fetch(su, tag=dg['pagine'])
                        npages += 1
                    if cache.get(su):
                        pages.append((su, 'stampa', cache[su], False))
                        break
            qs = [(qt, False) for qt in c['q']] + ([(qt, True) for qt in c.get('qr', [])] if rnd else [])
            for qt, withr in qs:
                if time.time() > t_end:
                    dg['tempo_esaurito'] = True
                    break
                q = qt.format(d=d0.day, m=MONTHS[lang].split()[d0.month - 1], r=rnd or '') + ('' if withr else ' ' + str(d0.year))
                for u, kind in search(q, dg['pagine']):
                    if u not in cache and npages < 60:
                        cache[u] = fetch(u, tag=dg['pagine'])
                        npages += 1
                    if cache.get(u):
                        pages.append((u, kind, cache[u], False))
                time.sleep(1)
        seen = set()
        for u, kind, t, isplain in pages:
            if u in seen:
                continue
            seen.add(u)
            lines = to_lines(t)[:6000]
            dg.setdefault('righe', {})[urllib.parse.urlparse(u).path[-50:]] = len(lines)
            others = [(f[2], f[3]) for f in fxs]
            found_here = {}
            for mid, _fm, h, a, day, dt in todo:
                found_here[mid] = extract(lines, (h, a, day), [o for o in others if o != (h, a)], fm, t, dt.hour >= 21)
            cnt = {}
            for r_ in found_here.values():
                if r_[0]:
                    cnt[r_[0]] = cnt.get(r_[0], 0) + 1
            for mid, _fm, h, a, day, dt in todo:
                n, dd, why = found_here[mid]
                if n and cnt.get(n, 0) > 1:  # un arbitro non dirige due partite dello stesso turno: la pagina e' stata letta male, mai nomi sbagliati
                    n, why = None, 'stesso arbitro su piu partite'
                if not n:
                    if why == 'arbitro non indicato' and SAMPLES:
                        dg.setdefault('finestre', [])
                        if len(dg['finestre']) < 3:
                            dg['finestre'].append(f'{urllib.parse.urlparse(u).netloc}: {SAMPLES[-1]}')
                    if why and why != 'partita non trovata':
                        dg['scartate'][f'{h}-{a}'] = f'{why} ({urllib.parse.urlparse(u).netloc})'
                    continue
                cur = out.get(mid)
                if cur and RANK.get(cur.get('pri'), 0) > RANK[kind] and cur['n'] != n:
                    continue
                if not cur or cur['n'] != n or cur.get('pri') != kind:
                    changed += 1
                out[mid] = {'n': n, 'src': 'Sito ufficiale' if kind == 'ufficiale' else 'Stampa', 'pri': kind, 'u': u[:160], 'd': day.isoformat(), 'at': NOW.isoformat(timespec='minutes')}
                dg['trovate'] += 1
                dg['scartate'].pop(f'{h}-{a}', None)
            todo = [f for f in todo if f[0] not in out or out[f[0]].get('pri') != 'ufficiale']
        dg['secondi'] = round(time.time() - T0)
        if changed:  # salvataggio subito dopo ogni campionato: se un giro e' lento, le designazioni gia' trovate non aspettano
            out['_at'] = NOW.isoformat(timespec='minutes')
            json.dump(out, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
    if changed or not os.path.exists(OUT):
        out['_at'] = NOW.isoformat(timespec='minutes')
        json.dump(out, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
    json.dump(DIAG_D, open(DIAG, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(len(fixtures), 'partite;', changed, 'nuove/cambiate;', len([k for k in out if not k.startswith('_')]), 'in archivio')
    for n, d in DIAG_D['comp'].items():
        print(f"  {n}: {d['trovate']}/{d['partite']} arbitri, {len(d['pagine'])} pagine, scartate {len(d['scartate'])}")


if __name__ == '__main__':
    main()
