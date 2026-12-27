#!/usr/bin/env bash
# Laboratoire Open vSwitch en espace utilisateur (datapath « netdev ») : de vrais ovsdb-server et ovs-vswitchd,
# sans module noyau, sans systemd, dans un dossier temporaire. Sert à valider l'agent et le contrôleur contre un vrai OVS.
# Usage : ovs-userspace.sh start|stop|status|env      (dossier : SDN_LAB_DIR, défaut /tmp/sdn-lab)
# `env` affiche les variables à exporter pour que ovs-vsctl, l'agent et les tests parlent à CE OVS-là.
set -euo pipefail
dir=${SDN_LAB_DIR:-/tmp/sdn-lab}
command -v ovs-vswitchd >/dev/null 2>&1 || { echo "openvswitch-switch n'est pas installé (scripts/real/install-ovs.sh)." >&2; exit 1; }
export OVS_RUNDIR="$dir" OVS_LOGDIR="$dir" OVS_DBDIR="$dir"
schema=/usr/share/openvswitch/vswitch.ovsschema

case ${1:-status} in
  start)
    mkdir -p "$dir"
    [[ -f $dir/conf.db ]] || ovsdb-tool create "$dir/conf.db" "$schema"
    if [[ ! -S $dir/db.sock ]]; then
      ovsdb-server "$dir/conf.db" --remote="punix:$dir/db.sock" --pidfile="$dir/ovsdb-server.pid" \
        --log-file="$dir/ovsdb-server.log" --detach
      ovs-vsctl --no-wait --db="unix:$dir/db.sock" init
    fi
    if [[ ! -f $dir/ovs-vswitchd.pid ]] || ! kill -0 "$(cat "$dir/ovs-vswitchd.pid")" 2>/dev/null; then
      ovs-vswitchd "unix:$dir/db.sock" --pidfile="$dir/ovs-vswitchd.pid" --log-file="$dir/ovs-vswitchd.log" --detach --no-chdir
    fi
    echo "OVS espace utilisateur démarré dans $dir (datapath_type=netdev requis pour les ponts)."
    ;;
  stop)
    for name in ovs-vswitchd ovsdb-server; do
      if [[ -f $dir/$name.pid ]] && kill -0 "$(cat "$dir/$name.pid")" 2>/dev/null; then kill "$(cat "$dir/$name.pid")"; fi
    done
    echo "OVS espace utilisateur arrêté ($dir conservé ; le supprimer pour repartir de zéro)."
    ;;
  status)
    if [[ -S $dir/db.sock ]] && ovs-vsctl --timeout=3 --db="unix:$dir/db.sock" show >/dev/null 2>&1; then echo "actif ($dir)"; else echo "arrêté"; exit 1; fi
    ;;
  env)
    echo "export OVS_RUNDIR=$dir OVS_DBDIR=$dir OVS_LOGDIR=$dir OVS_DATAPATH_TYPE=netdev"
    ;;
  *) echo "usage : $0 start|stop|status|env" >&2; exit 2 ;;
esac
