#!/bin/bash
# 发布收口接力链：顺序执行，前一道红就停，不自动跳过。
# 每道输出落同名 *.log，退出码汇总进 run.log。
set -u
cd /Users/ze/Downloads/Cairn/cairn || exit 99
OUT=outputs/release-close-2026-12-11
run_step() {
  local name="$1"; shift
  local log="$OUT/$name.log"
  echo "[chain] START $name $(date '+%H:%M:%S')" >> "$OUT/run.log"
  "$@" > "$log" 2>&1
  local code=$?
  echo "[chain] $name exit=$code $(date '+%H:%M:%S')" >> "$OUT/run.log"
  tail -6 "$log" >> "$OUT/run.log"
  echo "---" >> "$OUT/run.log"
  if [ "$code" -ne 0 ]; then
    echo "[chain] STOP: $name 红，链停在此处，不继续跑后续门" >> "$OUT/run.log"
    exit 1
  fi
}

# 等核心判卷（test:capped）跑完并读它的 CORE_EXIT
echo "[chain] waiting for core test (test:capped) ..." >> "$OUT/run.log"
for i in $(seq 1 90); do
  if grep -q "CORE_EXIT=" "$OUT/core-test.log" 2>/dev/null; then break; fi
  sleep 10
done
CORE=$(grep "CORE_EXIT=" "$OUT/core-test.log" 2>/dev/null | tail -1 | cut -d= -f2)
echo "[chain] core test:capped exit=${CORE:-UNKNOWN} $(date '+%H:%M:%S')" >> "$OUT/run.log"
tail -12 "$OUT/core-test.log" >> "$OUT/run.log"
echo "---" >> "$OUT/run.log"
if [ "${CORE:-1}" != "0" ]; then
  echo "[chain] STOP: core test 红" >> "$OUT/run.log"
  exit 1
fi

# 桌面全量（第二道重的，独占窗口）
run_step desktop-verify env CAIRN_UI_ELECTRON=1 pnpm --dir apps/desktop verify

# 深门四道（CI deep 面同源）
run_step deep-gates pnpm gates --only=tools-check,supervisor-check,plugins-check,map-check

# 认证面剩下没在六道便宜门里跑过的（head-cert 会全量重跑一遍；这里先把 CI fast 面补齐的剩余道单独证绿）
run_step cert-rest pnpm gates --only=no-progress-check,prune-check,fork-check,compaction-check,autonomy-check,sandbox:check,security-check,provider:check,routing-check,model-surface-check,prefix-churn-check,prompt-surface-check,replay-determinism-check,cost-per-progress-check,web-fetch-check,gym-check,head-import-check,module-wiring-check,e2e,renderer-layer-check

echo "[chain] ALL GREEN $(date '+%H:%M:%S')" >> "$OUT/run.log"
echo "CHAIN_ALL_GREEN"
