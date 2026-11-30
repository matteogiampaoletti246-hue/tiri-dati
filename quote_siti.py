"""Quote giocatore (tiri totali, tiri in porta, falli commessi e subiti) di Sisal e Sportium per le partite di Serie A.
Si apre un Chromium come una persona (nessuna protezione aggirata: se un sito blocca, la partita si salta e si scrive nel log).
I dati NON vanno nel repository (pubblico): stanno su Cloudflare KV, chiavi `quote/sisal` e `quote/sportium` (tools/rose_livescore.kv_put).
Uso: python3 quote_siti.py [sisal,sportium] [--solo-log]   (senza CLOUDFLARE_API_TOKEN stampa soltanto il riepilogo)"""
import os, sys, json, time, datetime
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools"))
from playwright.sync_api import sync_playwright

API = "https://betting.sisal.it/api/lettura-palinsesto-sport/palinsesto/prematch/"
LEGA_SISAL = os.environ.get("LEGA_SISAL", "1-209")   # Serie A
SIS_JS = r"""
async ([url, kind]) => {
  const r = await fetch(url); const ed = await r.json();
  if (kind === 'list') return ed;
  const o = {}, M = {"TIRI IN PORTA":"P","TIRI TOTALI":"T","FALLI COMMESSI":"C","FALLI SUBITI":"S"};
  for (const k in ed.infoAggiuntivaMap) {
    const a = ed.infoAggiuntivaMap[k], d = (a.descrizione||'').trim();
    if (/SOMMA FALLI/.test(d)) continue;
    const m = /^(.+?) U\/O (\d\.\d) (?:SOMMA )?(TIRI IN PORTA|TIRI TOTALI|FALLI COMMESSI|FALLI SUBITI)/.exec(d);
    if (!m) continue;
    const ov = (a.esitoList||[]).find(e => /^OVER/i.test(e.descrizione));
    if (!ov || !ov.quota) continue;
    const n = m[1].replace(/\./g,''), t = M[m[3]];
    (o[n] = o[n]||{})[t] = o[n][t]||{}; o[n][t][m[2]] = ov.quota/100;
  }
  return o;
}
"""
SP_TAB = {"T": "Tiri Totali Giocatore", "P": "Tiri in Porta Giocatore", "C": "Falli Commessi Giocatore", "S": "Falli Subiti Giocatore"}
SP_JS = r"""
() => {
  const t = document.body.innerText.split('\n').map(s=>s.trim()).filter(Boolean), d = {};
  for (let i=0;i<t.length-2;i++) {
    let r = /^(.+?) \(([^)]+)\) : (\d+) TIRI$/.exec(t[i]);
    if (r && /^\d+\.\d+$/.test(t[i+1])) { (d[r[1]] = d[r[1]]||[]).push(r[3]+':'+t[i+1]); continue; }
    r = /^(.+?) \(([^)]+)\) \w+ ALMENO (\d+) FALLI$/.exec(t[i]);
    if (r && t[i+1]==='SI') (d[r[1]] = d[r[1]]||[]).push(r[3]+':'+t[i+2]);
  }
  return d;
}
"""

def sisal(ctx):
    page = ctx.new_page()
    page.goto("https://www.sisal.it/scommesse-matchpoint", wait_until="domcontentloaded")
    page.wait_for_timeout(4000)
    lst = page.evaluate(SIS_JS, [API + "schedaManifestazione/0/" + LEGA_SISAL, "list"])
    out, partite = {}, []
    for av in lst.get("avvenimentoFeList", []):
        nome = " ".join((av.get("descrizione") or "").split())
        pal, cod = av.get("codicePalinsesto"), av.get("codiceAvvenimento")
        if " - " not in nome or not pal or not cod: continue
        partite.append(nome)
        try:
            d = page.evaluate(SIS_JS, [f"{API}v1/eventDetail/{pal}-{cod}", "event"])
            if d: out[nome] = {"data": str(av.get("data", ""))[:16], "g": d}
            print("Sisal", nome, len(d), "giocatori", flush=True)
        except Exception as e:
            print("Sisal ERRORE", nome, str(e)[:120], flush=True)
    page.close()
    return out, partite

def sportium(ctx, partite):
    out = {}
    for nome in partite:
        casa = nome.split(" - ")[0].strip()
        page = ctx.new_page()
        try:
            page.goto("https://sportium.it/scommesse/prematch/calcio/1/palinsesto/home", wait_until="domcontentloaded")
            page.wait_for_timeout(4000)
            page.get_by_text("Serie A", exact=True).first.click(); page.wait_for_timeout(3500)
            page.get_by_text(casa, exact=False).first.click(); page.wait_for_timeout(3500)
            page.evaluate("() => { const e=[...document.querySelectorAll('*')].find(x=>x.children.length==0&&x.textContent.trim()==='Giocatori'); if(e) e.click(); }")
            page.wait_for_timeout(1500)
            res = {}
            for k, label in SP_TAB.items():
                page.evaluate("l => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===l); if(b) b.click(); }", label)
                page.wait_for_timeout(2200)
                for n, v in page.evaluate(SP_JS).items():
                    res.setdefault(n, {})[k] = v
            if res: out[nome] = {"g": res}
            print("Sportium", nome, len(res), "giocatori", flush=True)
        except Exception as e:
            print("Sportium ERRORE", nome, str(e)[:120], flush=True)
        page.close()
    return out

def main():
    siti = (sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else "sisal,sportium").split(",")
    ora = datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%MZ")
    with sync_playwright() as p:
        br = p.chromium.launch(headless=True)
        ctx = br.new_context(viewport={"width": 1366, "height": 900}, locale="it-IT")
        res, partite = {}, []
        if "sisal" in siti:
            res["sisal"], partite = sisal(ctx)
        if "sportium" in siti:
            if not partite:
                _, partite = sisal(ctx)
            res["sportium"] = sportium(ctx, partite)
        br.close()
    for s, d in res.items():
        print("RIEPILOGO", s, len(d), "partite", sum(len(v["g"]) for v in d.values()), "giocatori", flush=True)
    if os.environ.get("CLOUDFLARE_API_TOKEN") and "--solo-log" not in sys.argv:
        from rose_livescore import kv_put
        ok = kv_put([(f"quote/{s}", {"agg": ora, "m": d}) for s, d in res.items() if d])
        print("KV scritto" if ok else "KV NON scritto", flush=True)

if __name__ == "__main__":
    main()
