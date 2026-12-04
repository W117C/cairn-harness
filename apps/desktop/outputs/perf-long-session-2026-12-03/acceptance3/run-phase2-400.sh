#!/bin/zsh
set -u
cd /Users/ze/Downloads/Cairn/cairn/apps/desktop
BASE=outputs/perf-long-session-2026-12-03/acceptance3
LOG=$BASE/perf-phase2-load.log
for n in 1 2; do
  echo "=== BEFORE 400-$n $(date '+%F %T') ===" >> "$LOG"
  uptime >> "$LOG"
  echo -n "loadavg " >> "$LOG"; sysctl -n vm.loadavg >> "$LOG"
  ps -axo pid,comm,args | grep -E '(vitest|electron|tsc)' | grep -v grep >> "$LOG" || echo "competing=NONE" >> "$LOG"
  env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/performance-smoke.cjs "$BASE/run-400-$n.json" 400 40 > "$BASE/run-400-$n.out" 2>&1
  code=$?
  echo "EXIT_400_$n=$code" >> "$LOG"
  node -e 'const j=require(process.argv[1]);console.log(JSON.stringify({turns:j.turns,openMs:j.openMs,p95:j.frameMs.p95,max:j.frameMs.max,startupMs:j.startupMs,dom:j.dom.nodes,errors:j.errors.length,budgets:j.budgets}))' "$BASE/run-400-$n.json" >> "$LOG" 2>&1 || echo "NO_JSON_400_$n" >> "$LOG"
done
