// Una sola foto per giocatore, ovunque (formazioni, finestre, banner, Profilo, Calcolatore, liste).
// Id FotMob -> foto: quella di PitchAPI (la piu' recente) dove l'abbiamo, altrimenti FotMob. Si riempie all'avvio da `data/players.js`.
const OVR = new Map();
export const hasFace = (fm) => OVR.has(String(fm));
export const setFace = (fm, url) => { if (fm != null && url) OVR.set(String(fm), url); };
// id negativo sotto -2 miliardi = giocatore solo ESPN (-(2e9 + id ESPN)): la foto e' quella ESPN, non esiste su FotMob (28/12/2026)
export const playerFace = (id) => OVR.get(String(id)) || (Number(id) < -2e9 ? `https://a.espncdn.com/i/headshots/soccer/players/full/${-2e9 - Number(id)}.png` : `https://images.fotmob.com/image_resources/playerimages/${id}.png`);

// Seconda possibilita' (03/12/2026): se la foto FotMob non esiste (404) si prova il worker (`/pf/<id>.png`: foto di diretta.it, API-Football, ESPN salvate in KV da
// foto_extra.py / foto_top5.py), anche quando l'elenco `idx:ph/ids` non e' arrivato in tempo all'avvio. Se anche questa manca resta la sagoma.
export const faceFallback = (uri) => {
  const m = /playerimages\/(\d+)\.png/.exec(String(uri || ''));
  return m ? `https://scalperlab-live.matteo-giampaoletti04.workers.dev/pf/${m[1]}.png` : null;
};
