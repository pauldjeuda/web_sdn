#!/usr/bin/env bash
# Installe Open vSwitch depuis les dépôts de la distribution. Ne crée ni ne modifie aucun pont.
set -euo pipefail
# shellcheck source=./lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
parse_common_flags "$@"
need_root
if [[ $SKIP_SYSTEM -eq 1 ]]; then say "--skip-system : installation des paquets ignorée"; exit 0; fi
if command -v ovs-vsctl >/dev/null 2>&1; then say "Open vSwitch déjà installé : $(ovs-vsctl --version | head -n 1)"; exit 0; fi
run apt-get update
DEBIAN_FRONTEND=noninteractive run apt-get install -y openvswitch-switch
run systemctl enable --now openvswitch-switch
[[ $DRY_RUN -eq 1 ]] || ovs-vsctl --version | head -n 1
say "Open vSwitch installé. Aucun pont n'a été créé ni modifié."
