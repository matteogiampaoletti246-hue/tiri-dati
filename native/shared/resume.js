// Ritorno dal background: per i primi istanti il thread JS deve restare libero per il tocco.
// Tutto cio' che al ritorno aggiorna dati (Home, partita, Calcolatore) aspetta RESUME_CALM ms e parte dopo le interazioni in corso.
import { AppState } from 'react-native';
import { InteractionManager } from './afterInteractions';

export const RESUME_CALM = 2500;
let activeAt = 0;
AppState.addEventListener('change', (st) => { if (st === 'active') activeAt = Date.now(); });

// Battito: se il thread JS e' rimasto fermo piu' di 1,5 s (app sospesa da iOS) il ritorno si riconosce anche prima che arrivi l'evento AppState 'active'
// (i timer scaduti scattano al risveglio e prima partivano con justResumed() ancora falso: aggiornamenti pesanti a tocco morto, 2-3 s).
let lastBeat = Date.now();
setInterval(() => { const n = Date.now(); if (n - lastBeat > 1500) activeAt = n; lastBeat = n; }, 400);

// true finche' siamo nei primi istanti dopo il ritorno
export function justResumed() {
  const n = Date.now();
  if (n - lastBeat > 1500) { activeAt = n; lastBeat = n; }
  return n - activeAt < RESUME_CALM;
}

// esegue fn al ritorno in primo piano, dopo RESUME_CALM e quando il tocco/animazioni hanno finito; ritorna la funzione per annullare
export function onResumeCalm(fn) {
  let tm = null; let task = null;
  const sub = AppState.addEventListener('change', (st) => {
    if (st !== 'active') return;
    clearTimeout(tm); if (task && task.cancel) task.cancel();
    tm = setTimeout(() => { task = InteractionManager.runAfterInteractions(() => { task = null; fn(); }); }, RESUME_CALM);
  });
  return () => { sub.remove(); clearTimeout(tm); if (task && task.cancel) task.cancel(); };
}
