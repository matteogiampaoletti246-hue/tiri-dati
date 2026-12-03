#!/usr/bin/env bash
# Motore degli aggiornamenti (03/12/2026): i cron di GitHub ("*/5", "*/10") partivano 1-3 volte al giorno invece di ogni 5-10 minuti
# (risultati.py fermo dalle 07:50 del 2/12, dopo_partita dalle 07:19: la partita Liverpool-Sunderland della sera non era mai entrata nell'hit rate).
# Qui un solo lavoro resta acceso ~5 ore e 40 e fa da solo il giro: risultati (giorni/arch) ogni ~2 minuti, controllo "partita finita?" e,
# se serve, avvia l'aggiornamento completo (hit rate, calcolatore, indici). A fine turno rilancia se stesso (workflow_dispatch non e' limitato dai cron).
set -u
END=$(( $(date +%s) + ${MOTORE_SECONDI:-20400} ))
git config user.name "github-actions"
git config user.email "github-actions@users.noreply.github.com"
SAVE="dopo_partita.json dopo_partita_diag.json diag_storico.json match storico.json arbitri.json stadi.json player_keys.json stats_ex.json squadre_ex.json ruoli.json aurora_indice.json ali.json falli"
push() {
  for i in 1 2 3 4 5; do git pull -q --rebase --autostash && git push -q && return 0; sleep $((i*3)); done
  return 1
}
N=0
while [ "$(date +%s)" -lt "$END" ]; do
  N=$((N+1))
  git pull -q --rebase --autostash 2>/dev/null || true
  # 1) risultati di ieri, oggi, domani; ogni ora anche i 7 giorni dopo (orari e rinvii)
  if [ $((N % 30)) -eq 1 ]; then export DAYS="-2..7"; else export DAYS="-1..1"; fi
  timeout 240 python3 risultati.py > /tmp/ris.log 2>&1 || tail -3 /tmp/ris.log
  git add giorni arch 2>/dev/null || true
  if ! git diff --staged --quiet; then git commit -q -m "Risultati competizioni aggiunte (motore)" && push || true; fi
  # 2) partita finita? (cancello di dopo_partita.py)
  : > /tmp/gate.out
  GITHUB_OUTPUT=/tmp/gate.out timeout 120 python3 dopo_partita.py > /tmp/gate.log 2>&1 || tail -3 /tmp/gate.log
  tail -1 /tmp/gate.log
  GO=$(grep '^go=' /tmp/gate.out | tail -1 | cut -d= -f2); GO2=$(grep '^go2=' /tmp/gate.out | tail -1 | cut -d= -f2); LG=$(grep '^lg=' /tmp/gate.out | tail -1 | cut -d= -f2)
  if [ "${GO2:-0}" = "1" ]; then gh workflow run dopo_partita_dati.yml --ref main -f ids="$LG" || true; fi
  if [ "${GO:-0}" = "1" ]; then
    MAX_MIN=8 timeout 900 python3 update_storico.py || true
    MAX_MIN=8 timeout 900 python3 update_players.py || true
    for s in update_stats_ex.py falli_coppie.py aurora_indice.py update_ali.py; do timeout 600 python3 $s || true; done
  fi
  for f in $SAVE; do [ -e "$f" ] && git add "$f"; done
  if ! git diff --staged --quiet; then git commit -q -m "Aggiornamento dopo partita (motore)" && push || true; fi
  sleep 100
done
echo "turno finito: il motore si rilancia"
gh workflow run motore.yml --ref main || true
