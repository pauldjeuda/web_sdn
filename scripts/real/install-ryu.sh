#!/usr/bin/env bash
set -euo pipefail
if ! command -v python3.10 >/dev/null 2>&1; then echo "Python 3.10 is required by the pinned Ryu package." >&2; exit 1; fi
python3.10 -m venv /opt/sdn/ryu-venv
/opt/sdn/ryu-venv/bin/pip install --upgrade pip
/opt/sdn/ryu-venv/bin/pip install 'ryu==4.34'
/opt/sdn/ryu-venv/bin/ryu-manager --version
echo "Ryu installed in /opt/sdn/ryu-venv. Configure its REST listener on the management network only."
