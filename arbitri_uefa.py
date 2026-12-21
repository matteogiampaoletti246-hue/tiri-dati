#!/usr/bin/env python3
"""Arbitri designati dalla UEFA (fonte piu' veloce: li pubblica prima di FotMob, ESPN, LiveScore, 365Scores).
match.uefa.com (API pubblica del sito UEFA, nessuna chiave) per oggi e i 7 giorni dopo: Nations League, qualificazioni, amichevoli tra
nazionali europee, Champions/Europa/Conference League (anche femminili e giovanili). Ogni partita UEFA si abbina a una partita dell'archivio FotMob
(arch/<fm>/<stagione>.json) con lo stesso orario di inizio e squadre con lo stesso nome (nomi uguali, o tutte le parole di uno dentro l'altro, o
stesso inizio di parola: mai "Niger"/"Nigeria"). Scrive arbitri_uefa.json = {id partita FotMob: {n: arbitro, src: 'uefa', at}}.
Mai nomi inventati: senza arbitro UEFA (ruolo REFEREE) o senza abbinamento sicuro la partita resta fuori. Se la UEFA non risponde il file non si tocca."""
import html as htmlmod, json, os, re, sys, unicodedata, urllib.request
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.abspath(__file__))
os.chdir(ROOT)
OUT = "arbitri_uefa.json"
DAYS = 7
HDR = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mobile/15E148) AppleWebKit/605.1.15 Mobile Safari/604.1",
       "Origin": "https://www.uefa.com", "Referer": "https://www.uefa.com/", "Accept": "application/json"}
STOP = {"fc", "cf", "sc", "ac", "afc", "fk", "sk", "cd", "ud", "sd", "sv", "kv", "club", "de", "cp", "ssc", "us", "as", "the", "of", "and", "ca"}


def get(url):
    return json.load(urllib.request.urlopen(urllib.request.Request(url, headers=HDR), timeout=40))


# nomi che FotMob e UEFA scrivono in modo diverso (PSG / Paris Saint-Germain, Man United / Manchester United, Slavia Prague / Praha)
ALIAS = [(r"\bpsg\b", "paris saint germain"), (r"\bman\b", "manchester"), (r"\butd\b", "united"), (r"\bprague\b", "praha")]


def words(s):
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[^a-z0-9]+", " ", s)
    for a, b in ALIAS:
        s = re.sub(a, b, s)
    return [w for w in re.sub(r"[^a-z0-9]+", " ", s).split() if w and w not in STOP]


def same_team(a, b):
    wa, wb = words(a), words(b)
    if not wa or not wb:
        return False
    if wa == wb:
        return True
    sa, sb = set(wa), set(wb)
    if sa <= sb or sb <= sa:
        return True
    # Bayern Munchen / Bayern Munich: stesse prime 5 lettere di ogni parola del nome piu' corto
    short, long_ = (wa, wb) if len(wa) <= len(wb) else (wb, wa)
    return all(any(t[:5] == u[:5] for u in long_) for t in short) and all(len(t) >= 4 for t in short)


def strong(a, b):
    """Stessa squadra con nomi scritti diversi (UEFA "L. Red Imps" / FotMob "Lincoln Red Imps FC"): nome uguale o una parola distintiva (6+ lettere) in comune."""
    if same_team(a, b):
        return True
    return bool({w for w in words(a) if len(w) >= 6} & {w for w in words(b) if len(w) >= 6})


def person_name(p):
    tr = (p.get("translations") or {}).get("name") or {}
    return tr.get("EN") or p.get("name") or next(iter(tr.values()), "") or " ".join(x for x in (p.get("firstName"), p.get("lastName")) if x)


CC = {}  # nome arbitro -> codice paese a 3 lettere letto dalla UEFA (06/12/2026: FotMob 401, `update_ref_cc.py` non legge piu' la nazionalita')


def _cc_of(p):
    for k in ("countryCode", "nationalityCode", "country", "nationality"):
        v = p.get(k)
        if isinstance(v, dict):
            v = v.get("code") or v.get("countryCode") or v.get("id")
        if isinstance(v, str) and re.fullmatch(r"[A-Z]{3}", v.strip()):
            return v.strip()
    return None


def referee_of(m):
    for r in m.get("referees") or []:
        if str(r.get("role", "")).upper() == "REFEREE":
            n = person_name(r.get("person") or {}).strip()
            if n:
                cc = _cc_of(r.get("person") or {}) or _cc_of(r)
                if cc:
                    CC[n] = cc
                return n
    return None


# Pagina ufficiale "Chi e' l'arbitro?" della UEFA: elenca TUTTE le partite della giornata insieme, spesso ore prima che l'API match.uefa.com
# mostri il ruolo REFEREE (07/12/2026: Aston Villa-PSG, Man United-Leipzig, Bayern-Slavia e Slovan-Shakhtar mancavano nell'API ma erano in pagina).
PAGES = ["https://www.uefa.com/uefachampionsleague/news/02a9-218880e7a2aa-96adf63aa534-1000--who-is-the-referee-which-officials-are-in-charge-of-the-uefa/"]
MONTHS = {m: i + 1 for i, m in enumerate("january february march april may june july august september october november december".split())}
DAYRE = re.compile(r"(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?")
LINERE = re.compile(r"([^\n|()]+?)\s+vs\.?\s+([^\n|()]+?)(?:\s[\u2013\u2014-]\s|:\s)\s*([^\n|()]+?)\s*\(([A-Z]{3})\)")


def page_refs(url, year):
    """[(data 'YYYY-MM-DD' del titolo, casa, ospite, arbitro, paese)] letti dalla pagina; [] se non risponde o il formato cambia."""
    req = urllib.request.Request(url, headers={**HDR, "Accept": "text/html"})
    raw = urllib.request.urlopen(req, timeout=40).read().decode("utf-8", "ignore")
    raw = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", raw)
    raw = re.sub(r"(?i)<br\s*/?>|</(p|li|h\d|div|tr|section|article)>", "\n", raw)
    txt = htmlmod.unescape(re.sub(r"<[^>]+>", " ", raw)).replace("\xa0", " ")
    txt = re.sub(r"[ \t]+", " ", txt)
    heads = list(DAYRE.finditer(txt))
    out = []
    for i, h in enumerate(heads):
        mo = MONTHS.get(h.group(2).lower())
        if not mo:
            continue
        seg = txt[h.end(): heads[i + 1].start() if i + 1 < len(heads) else len(txt)]
        day = f"{int(h.group(3) or year):04d}-{mo:02d}-{int(h.group(1)):02d}"
        for m in LINERE.finditer(seg):
            hn, an, ref, cc = (x.strip(" \n-\u2013\u2014") for x in m.groups())
            if hn and an and ref:
                out.append((day, hn, an, ref, cc))
    return out


def uefa_matches(day):
    out, off = [], 0
    while True:
        data = get(f"https://match.uefa.com/v5/matches?fromDate={day}&toDate={day}&limit=100&offset={off}")
        ms = data if isinstance(data, list) else data.get("matches") or data.get("data") or []
        out += ms
        if len(ms) < 100:
            return out
        off += 100


def fixtures_window(lo, hi):
    """Partite FotMob da giocare nella finestra: (utc 'YYYY-MM-DDTHH:MM', id, casa, ospite)."""
    idx = json.load(open("arch/index.json", encoding="utf-8"))
    res = []
    for fm, e in idx.items():
        for sk in (e.get("s") or [])[:2]:
            p = f"arch/{fm}/{sk}.json"
            if not os.path.exists(p):
                continue
            try:
                cal = json.load(open(p, encoding="utf-8"))
            except Exception:
                continue
            teams = cal.get("teams") or {}
            for r in cal.get("fix") or []:
                if len(r) < 5 or not r[4] or r[5]:
                    continue
                d = r[4][:10]
                if lo <= d <= hi:
                    res.append((r[4][:16], str(r[0]), teams.get(str(r[2]), ""), teams.get(str(r[3]), "")))
    return res


def main():
    today = datetime.now(timezone.utc).date()
    lo, hi = str(today - timedelta(days=1)), str(today + timedelta(days=DAYS + 1))
    fx = fixtures_window(lo, hi)
    by_time = {}
    for t, mid, h, a in fx:
        by_time.setdefault(t, []).append((mid, h, a))
    old = {}
    if os.path.exists(OUT):
        try:
            old = json.load(open(OUT, encoding="utf-8"))
        except Exception:
            old = {}
    out, seen, nomatch = {}, 0, []
    for k in range(-1, DAYS + 1):
        day = str(today + timedelta(days=k))
        for m in uefa_matches(day):
            seen += 1
            name = referee_of(m)
            if not name and m.get("id") and k <= 4:
                try:
                    full = get(f"https://match.uefa.com/v5/matches/{m['id']}")
                    name = referee_of(full[0] if isinstance(full, list) else full)
                except Exception:
                    name = None
            if not name:
                continue
            ko = ((m.get("kickOffTime") or {}).get("dateTime") or "")[:16]
            hn = (m.get("homeTeam") or {}).get("internationalName") or ""
            an = (m.get("awayTeam") or {}).get("internationalName") or ""
            cands = by_time.get(ko, [])
            hits = [c for c in cands if same_team(hn, c[1]) and same_team(an, c[2])]
            if not hits:   # nomi scritti diversi: stesso orario e almeno una squadra riconosciuta, abbinamento unico (mai due partite possibili)
                hits = [c for c in cands if strong(hn, c[1]) and strong(an, c[2])]
            if not hits:
                hits = [c for c in cands if strong(hn, c[1]) or strong(an, c[2])]
            if len(hits) == 1:
                prev = old.get(hits[0][0])
                out[hits[0][0]] = {"n": name, "src": "uefa", "at": (prev or {}).get("at") if prev and prev.get("n") == name else datetime.now(timezone.utc).isoformat(timespec="seconds")}
            else:
                nomatch.append(f"{day} {hn}-{an} ({len(hits)} abbinamenti)")
    if not seen:
        print("la UEFA non ha dato partite: file invariato")
        sys.exit(0)   # nessuna partita UEFA in questi giorni (pausa invernale) non e' un errore
    # completa con la pagina ufficiale: arbitri che l'API non mostra ancora (mai sovrascrive quelli gia' letti dall'API)
    try:
        added = 0
        for url in PAGES:
            rows = page_refs(url, today.year)
            print(f"pagina UEFA: {len(rows)} arbitri letti")
            for day, hn, an, ref, cc in rows:
                d0 = datetime.strptime(day, "%Y-%m-%d").date()
                near = {str(d0 + timedelta(days=k)) for k in (-1, 0, 1)}
                hits = [c for t, mid, h, a in fx for c in [(mid, h, a)] if t[:10] in near and same_team(hn, h) and same_team(an, a)]
                if len(hits) != 1:
                    if lo <= day <= hi:
                        nomatch.append(f"{day} pagina {hn}-{an} ({len(hits)} abbinamenti)")
                    continue
                mid = hits[0][0]
                if mid in out:
                    continue
                prev = old.get(mid)
                out[mid] = {"n": ref, "src": "uefa", "at": (prev or {}).get("at") if prev and prev.get("n") == ref else datetime.now(timezone.utc).isoformat(timespec="seconds")}
                CC.setdefault(ref, cc)
                added += 1
        print(f"aggiunti dalla pagina UEFA: {added}")
    except Exception as ex:
        print("pagina UEFA non letta:", str(ex)[:120])
    json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    # nazionalita' degli arbitri (refcc.json, la legge l'app): nomi nuovi o senza paese, mai sovrascritti se gia' noti
    try:
        rc = json.load(open("refcc.json", encoding="utf-8")) if os.path.exists("refcc.json") else {}
        r = rc.setdefault("r", {})
        add = {n: c for n, c in CC.items() if not r.get(n)}
        if add:
            r.update(add)
            json.dump(rc, open("refcc.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
        print(f"nazionalita' arbitri dalla UEFA: {len(CC)} lette, {len(add)} nuove")
    except Exception as ex:
        print("refcc non aggiornato:", str(ex)[:100])
    print(f"{OUT}: {len(out)} arbitri su {seen} partite UEFA; senza abbinamento: {len(nomatch)}")
    for x in nomatch[:30]:
        print("  senza abbinamento:", x)


if __name__ == "__main__":
    main()
