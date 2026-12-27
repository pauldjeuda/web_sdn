#!/usr/bin/env bash
# Installe Open vSwitch depuis les dépôts de la distribution. Ne crée ni ne modifie aucun pont.
set -euo pipefail
# shellcheck source=./lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
parse_common_flags "$@"
need_root
if [[ $SKIP_SYSTEM -eq 1 ]]; then say "--skip-system : installation des paquets ignorée"; exit 0; fi

# Sur Ubuntu, la base d'Open vSwitch n'est accessible qu'à root. L'agent, sans privilège, y accède par le groupe « openvswitch ».
grant_ovs_access() {
  getent group openvswitch >/dev/null 2>&1 || run groupadd --system openvswitch
  write_file /etc/systemd/system/ovsdb-server.service.d/atelier-sdn.conf 0644 root:root <<'CONF'
[Service]
ExecStartPost=/bin/sh -c 'chgrp openvswitch /run/openvswitch/db.sock && chmod 0660 /run/openvswitch/db.sock'
CONF
  run systemctl daemon-reload
  # Base déjà démarrée : droits appliqués tout de suite, sans interrompre le réseau par un redémarrage.
  if [[ $DRY_RUN -eq 0 && -S /run/openvswitch/db.sock ]]; then chgrp openvswitch /run/openvswitch/db.sock; chmod 0660 /run/openvswitch/db.sock; fi
}

if command -v ovs-vsctl >/dev/null 2>&1; then grant_ovs_access; say "Open vSwitch déjà installé : $(ovs-vsctl --version | head -n 1)"; exit 0; fi
run apt-get -o DPkg::Lock::Timeout=600 update
DEBIAN_FRONTEND=noninteractive run apt-get -o DPkg::Lock::Timeout=600 install -y openvswitch-switch
run systemctl enable --now openvswitch-switch
grant_ovs_access
[[ $DRY_RUN -eq 1 ]] || ovs-vsctl --version | head -n 1
say "Open vSwitch installé. Aucun pont n'a été créé ni modifié."
