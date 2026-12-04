#!/bin/zsh
set -u
cd /Users/ze/Downloads/Cairn/cairn/apps/desktop
BASE=outputs/perf-long-session-2026-12-03/acceptance3
LOG=$BASE/perf-phase2-load.log
for n in 1 2 3 4 5; do
  # 等上一轮的 profile-cleanup 子进程退出，确保每次开跑时无 electron/vitest/tsc。
  for i in {1..30}; do
    if ! ps -axo comm,args | grep -E '(vitest|electron|tsc)' | grep -v grep >/dev/null; then break; fi
    sleep 0.5
  done
  echo "=== BEFORE 800-$n $(date '+%F %T') ===" >> "$LOG"
  uptime >> "$LOG"
  echo -n "loadavg " >> "$LOG"; sysctl -n vm.loadavg >> "$LOG"
  ps -axo pid,comm,args | grep -E '(vitest|electron|tsc)' | grep -v grep >> "$LOG" || echo "competing=NONE" >> "$LOG"
  env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/performance-smoke.cjs "$BASE/run-800-$n.json" 800 40 > "$BASE/run-800-$n.out" 2>&1
  code=$?
  echo "EXIT_800_$n=$code" >> "$LOG"
  node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log(JSON.stringify({turns:j.turns,openMs:j.openMs,p95:j.frameMs.p95,max:j.frameMs.max,startupMs:j.startupMs,dom:j.dom.nodes,errors:j.errors.length,budgets:j.budgets}))' "$BASE/run-800-$n.json" >> "$LOG" 2>&1 || echo "NO_JSON_800_$n" >> "$LOG"
done
