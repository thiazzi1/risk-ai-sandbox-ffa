#!/usr/bin/env bash
# Runs everything on a rented machine, start to finish, and can be run again after any interruption.
#   MAX_HOURS=10 nohup bash pod.sh > pod.log 2>&1 &
#   SMOKE_ONLY=1 STOP_WHEN_DONE=0 bash pod.sh        just the self-test, about 5-10 minutes
# First a self-test runs every stage in miniature with the real network, so a fault shows up in minutes, not hours.
# STOP_WHEN_DONE=1 (the default) stops the machine at the end, on failure, or after MAX_HOURS. The files stay on /workspace,
# and a stopped machine still charges a little for storage until it is deleted.
set -uo pipefail
cd "$(dirname "$0")"
GAMES=${GAMES:-8000}; MAX_HOURS=${MAX_HOURS:-10}; OUT=${OUT:-runs/ffa3}; REPO=${REPO:-/workspace/risk-ai-sandbox-ffa}; EXTRA=${EXTRA:-}
say() { echo "$(date +%T) $*"; }
finish() {
  code=$?; trap - EXIT TERM; say "finished with code $code"; mkdir -p "$OUT"
  tar czf results.tgz "$OUT"/log.txt "$OUT"/state.json "$OUT"/best.pt "$OUT"/start.pt "$OUT"/latest.pt config.json meta.json net.py tempers.json repo_version.txt pod.log 2>/dev/null
  # the best net on its own, half precision, cut into pieces small enough to read back through exec-pod
  [ -f "$OUT/best.pt" ] && python3 export.py "$OUT/best.pt" export && say "best net is in export/ ($(ls export/part* | wc -l) pieces)"
  if [ -n "${WATCH:-}" ]; then k=$(pgrep -P "$WATCH"); kill "$WATCH" 2>/dev/null; [ -n "$k" ] && kill $k 2>/dev/null; fi   # the timer first, then its sleep, or the timer thinks time is up
  if [ "${STOP_WHEN_DONE:-1}" = 1 ] && [ -n "${RUNPOD_POD_ID:-}" ]; then sync; sleep 60; runpodctl stop pod "$RUNPOD_POD_ID"; fi
  exit $code
}
trap finish EXIT
trap 'exit 124' TERM
( sleep "$(python3 -c "print(int($MAX_HOURS*3600))")"; echo "time limit reached"; kill -TERM $$; pkill -f train.py; pkill -f env.js ) & WATCH=$!

command -v node >/dev/null || { curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs; } || exit 1
[ "$(node -p 'parseInt(process.versions.node)')" -ge 18 ] || { say "node is too old"; exit 1; }
python3 -c "import torch, numpy; print('torch', torch.__version__, 'gpu', torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'NONE')" || exit 1
[ "${NEED_GPU:-1}" = 1 ] && { python3 -c "import torch,sys; sys.exit(not torch.cuda.is_available())" || { say "no GPU visible"; exit 1; }; }

# The cores and memory we are really given: a container often sees the whole host's.
read -r CORES MEMGB < <(python3 - <<'P'
import os
def rd(p):
    try: return open(p).read().split()
    except OSError: return None
n = len(os.sched_getaffinity(0)); q = rd('/sys/fs/cgroup/cpu.max')
if q and q[0] != 'max': n = min(n, int(q[0]) / int(q[1]))
else:
    a, b = rd('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'), rd('/sys/fs/cgroup/cpu/cpu.cfs_period_us')
    if a and b and int(a[0]) > 0: n = min(n, int(a[0]) / int(b[0]))
m = os.sysconf('SC_PAGE_SIZE') * os.sysconf('SC_PHYS_PAGES')
for p in ('/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes'):
    x = rd(p)
    if x and x[0] != 'max': m = min(m, int(x[0]))
print(max(1, int(n)), int(m / 2**30))
P
)
export CORES OMP_NUM_THREADS=2
say "$CORES cores, $MEMGB GB memory, $(df -BG --output=avail . | tail -1 | tr -d ' ') disk free"
[ "$MEMGB" -ge "${MIN_MEM:-48}" ] || { say "not enough memory"; exit 1; }

[ -d "$REPO" ] || git clone -q https://github.com/thiazzi1/risk-ai-sandbox-ffa.git "$REPO" || exit 1
# the bots stay at the exact version this package was tested with
git -C "$REPO" checkout -q "$(cat repo_version.txt)" || { git -C "$REPO" fetch -q && git -C "$REPO" checkout -q "$(cat repo_version.txt)"; } || exit 1
get() { python3 -c "import json;v=json.load(open('config.json'))['$1'];print(','.join(v) if isinstance(v,list) else v)"; }
EXPERT=$(get expert); export MIN_IN=$(get min_in) MAX_ROUNDS=$(get max_rounds) HOLDOUT=$(get holdout) POOL=$(get pool) STRONG=$(get strong)
python3 - "$REPO" <<'P' || exit 1
import json, sys
c = json.load(open('config.json')); c['repo'] = sys.argv[1]; json.dump(c, open('config.json', 'w'), indent=2)
P
node env.js meta "$REPO" meta.json || exit 1

record() {   # record <folder> <games> <seed>: every core plays its share; finished shares are kept
  local dir=$1 n=$2 seed=$3 P=() W=$(( CORES > 1 ? CORES - 1 : 1 )) i p; mkdir -p "$dir"
  [ -f "$dir/starts.jsonl" ] && return 0
  [ -f "$dir/shares" ] && W=$(cat "$dir/shares") || echo "$W" > "$dir/shares"
  say "recording $n games of $EXPERT on $W cores"
  for i in $(seq 1 "$W"); do { [ -f "$dir/d$i.done" ] || { KEEP=${KEEP:-0.5} node env.js gen "$REPO" "$EXPERT" $(( (n + W - 1) / W )) $((seed + i * 10000019)) "$dir/d$i.bin" && touch "$dir/d$i.done"; }; } & P+=($!); done
  for p in "${P[@]}"; do wait "$p" || return 1; done
  cat "$dir"/d*.starts.jsonl > "$dir/starts.tmp" && mv "$dir/starts.tmp" "$dir/starts.jsonl"
}

if [ ! -f smoke.ok ]; then
  say "self-test"; rm -rf smoke; mkdir -p smoke
  record smoke/data $(( CORES > 12 ? 2 * CORES : 24 )) 777 || { say "SELF-TEST FAILED: recording"; exit 1; }
  node env.js replay "$REPO" "$EXPERT" 60 || { say "SELF-TEST FAILED: the net does not see what the recording says it saw"; exit 1; }
  python3 check.py "$(ls -S smoke/data/d*.bin | head -1)" || { say "SELF-TEST FAILED: check.py"; exit 1; }
  S="--out smoke/run --set data=smoke/data starts=smoke/data/starts.jsonl copy_epochs=1 match_games=24 match_floor=0.0 match_at=0.99 fix_rounds=1 fix_games=24 fix_epochs=1 games=48 gate_games=24 gate_solo=12 gate_every=1 snapshot_every=1 give_up_at=99 test_games=12 test_solo=12 $EXTRA"
  for st in copy match "league --rounds 2" test; do python3 train.py $st $S || { say "SELF-TEST FAILED: $st"; exit 1; }; done
  # starting again after an interruption must carry on, not start over
  python3 train.py league --rounds 3 $S | tee smoke/resume.txt; grep -q "from round 2" smoke/resume.txt && grep -q "round 3/3" smoke/resume.txt || { say "SELF-TEST FAILED: resuming"; exit 1; }
  if grep -q "BOT ERRORS" smoke/run/log.txt; then say "SELF-TEST FAILED: a bot crashed"; exit 1; fi
  python3 export.py smoke/run/best.pt smoke/export && touch smoke.ok && say "SELF-TEST PASSED" || { say "SELF-TEST FAILED: export"; exit 1; }
fi
[ "${SMOKE_ONLY:-0}" = 1 ] && exit 0

record data "$GAMES" 0 || exit 1
for st in copy match league; do python3 train.py $st --out "$OUT" ${EXTRA:+--set $EXTRA} || exit 1; done
[ -f "$OUT/best.pt" ] && { python3 train.py test --out "$OUT" ${EXTRA:+--set $EXTRA} || exit 1; }
say "all done"
