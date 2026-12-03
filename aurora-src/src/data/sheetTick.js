// La tendina giocatore calcola le sue schede dai dati della partita (formazioni, statistiche dei giocatori, mappa tiri). Quando questi arrivano
// DOPO l'apertura (03/12/2026: partita aperta dalle Partite del giocatore, la tendina compariva con voto e cartellino ma senza statistiche ne' mappa e
// non si aggiornava piu') chi carica i dati avvisa qui e la tendina si ricalcola.
import { useSyncExternalStore } from 'react';

let tick = 0;
let active = false; // tendina aperta: senza tendina nessun ricalcolo (la partita live aggiorna ogni secondo)
const subs = new Set();
export const setSheetActive = (v) => { active = !!v; };
export const sheetDataChanged = () => { if (!active) return; tick += 1; subs.forEach((f) => f()); };
export const useSheetTick = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => tick);
