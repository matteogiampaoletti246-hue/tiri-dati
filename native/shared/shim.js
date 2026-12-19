// Il livello dati del sito (aurora-src/src/data e lib, copiato in app/src dalla CI) gira tale e quale in nativo:
// gli serve solo questo punto di partenza dei file dati e un localStorage in memoria.
global.document = global.document || { baseURI: 'https://matteogiampaoletti246-hue.github.io/tiri-dati/aurora/' };
if (typeof global.localStorage === 'undefined') {
  const m = {};
  global.localStorage = { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } };
}
// Il livello dati del sito registra qualche ascoltatore di eventi della pagina (visibilita', aggiornamento archivi): in nativo non esistono, si ignorano.
const noop = () => {};
const doc = global.document;
if (typeof doc.addEventListener !== 'function') { doc.addEventListener = noop; doc.removeEventListener = noop; }
if (doc.visibilityState === undefined) doc.visibilityState = 'visible';
if (typeof global.addEventListener !== 'function') { global.addEventListener = noop; global.removeEventListener = noop; }
if (typeof global.dispatchEvent !== 'function') global.dispatchEvent = noop;

// Decompressione dei file .json.gz (partite di stagione, falli): Hermes non ha DecompressionStream. fflate e' puro JS.
import { Gunzip, DecodeUTF8 } from 'fflate';
// A FETTE (19/12/2026, "Calcolatore a scatti"): gunzipSync+strFromU8 su un archivio di partite (2 MB compressi, 12 MB di testo) tenevano il thread JS
// fermo per secondi in Hermes (banner, tendine e grafico congelati). Ora si decomprime a pezzetti da 4 KB cedendo il thread ogni ~4 ms: tocchi, timer e
// animazioni continuano. Solo il JSON.parse finale (codice nativo, una frazione del costo) resta in un colpo.
const yieldNow = () => new Promise((r) => setTimeout(r, 0));
globalThis.__gunzip = async (u8) => {
  const parts = [];
  const dec = new DecodeUTF8((t) => { parts.push(t); });
  const gz = new Gunzip((c, last) => dec.push(c, last));
  const STEP = 4 * 1024;
  let t0 = Date.now();
  for (let i = 0; i < u8.length; i += STEP) {
    const end = Math.min(u8.length, i + STEP);
    gz.push(u8.subarray(i, end), end >= u8.length);
    if (Date.now() - t0 > 4) { await yieldNow(); t0 = Date.now(); }
  }
  await yieldNow();
  return JSON.parse(parts.join(''));
};
