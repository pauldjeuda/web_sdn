#!/usr/bin/env bash
# Retire les services et fichiers installés par install-all.sh. Ne supprime NI les ponts OVS, NI les machines libvirt,
# NI les disques et images (données de l'utilisateur) : le préciser explicitement avec --purge-data.
set -euo pipefail
# shellcheck source=./lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
purge=0
parse_common_flags "$@"
for argument in "${REMAINING[@]}"; do [[ $argument == --purge-data ]] && purge=1; done
need_root
for service in sdn-agent sdn-controller; do
  if [[ $SKIP_SYSTEM -eq 0 ]]; then run systemctl disable --now "$service" || true; fi
  run rm -f "$SDN_UNITS/$service.service"
done
run rm -rf "$SDN_PREFIX/agent-venv" "$SDN_PREFIX/controller-venv"
run rm -f "$SDN_ETC/agent.env" "$SDN_ETC/controller.env"
if [[ $purge -eq 1 ]]; then
  say "--purge-data : suppression de $SDN_STATE et $SDN_ETC (jeton et certificats compris)"
  run rm -rf "$SDN_STATE" "$SDN_ETC"
else
  say "Données conservées : $SDN_STATE, $SDN_ETC/adapter.token, $SDN_ETC/mtls. Ponts et machines non touchés."
fi
if [[ $SKIP_SYSTEM -eq 0 ]]; then run systemctl daemon-reload; fi
