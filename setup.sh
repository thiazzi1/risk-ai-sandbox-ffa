#!/usr/bin/env bash
# Sets a rented machine up for the benchmark and runs it. bash setup.sh <price per hour>
set -euo pipefail; cd "$(dirname "$0")"; t0=$(date +%s)
command -v node >/dev/null || { curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1; apt-get install -y nodejs >/dev/null 2>&1; }
R=/workspace/repo; [ -d $R ] || git clone -q https://github.com/thiazzi1/risk-ai-sandbox-ffa.git $R; git -C $R checkout -q "$(cat repo_version.txt)"
python3 - <<'P'
import json; c=json.load(open('config.json')); c['repo']='/workspace/repo'; json.dump(c,open('config.json','w'),indent=2)
P
python3 -c "import torch; assert torch.cuda.is_available(); print('torch', torch.__version__)"; echo "set up in $(( $(date +%s) - t0 ))s"; python3 bench.py "$1" "${2:-35}"; echo "ALL DONE in $(( $(date +%s) - t0 ))s"
