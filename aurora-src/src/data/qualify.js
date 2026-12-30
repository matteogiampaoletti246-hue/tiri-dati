// Giocatore "qualificato" (30/12/2026, regola fissa): in classifica e per l'Affidabilita' contano solo i giocatori con almeno 4 partite da titolare
// oppure 360' sommando le partite della stagione. Le classifiche non hanno il dato "da titolare": 4 presenze con almeno 55' di media valgono 4 partite da titolare.
export const QUAL_MIN = 360;
export const isQualified = (minutes, apps) => {
  const m = Number(minutes) || 0;
  const a = Number(apps) || 0;
  return m >= QUAL_MIN || (a >= 4 && m / a >= 55);
};
