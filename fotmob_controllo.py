"""Ogni 3 ore: prova se FotMob risponde di nuovo (stessa richiesta normale che fa l'app, nessun aggiramento).
Scrive fotmob_stato.json; il worker torna da solo a FotMob appena risponde (FM_DOWN scade dopo 40 s)."""
import json, time, urllib.request, urllib.error, datetime
W = "https://scalperlab-live.matteo-giampaoletti04.workers.dev"
UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1"
def prova(url):
    t = time.time()
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"}), timeout=20)
        return {"http": r.status, "ms": int((time.time() - t) * 1000)}
    except urllib.error.HTTPError as e:
        return {"http": e.code, "ms": int((time.time() - t) * 1000)}
    except Exception as e:
        return {"http": 0, "err": str(e)[:80]}
dirette = prova("https://www.fotmob.com/api/data/matchDetails?matchId=4506700")
ora = datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%MZ")
try:
    old = json.load(open("fotmob_stato.json"))
except Exception:
    old = {}
su = dirette["http"] == 200
out = {"ora": ora, "su": su, "diretto": dirette, "da": old.get("da") if su == old.get("su") else ora}
json.dump(out, open("fotmob_stato.json", "w"), indent=1)
print(out)
