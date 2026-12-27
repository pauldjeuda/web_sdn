#!/usr/bin/env bash
# Installe l'agent d'infrastructure : utilisateur dédié sans shell, venv Python 3.12, configuration, unité systemd durcie.
# Aucun sudo général n'est accordé : l'agent n'appelle que ovs-vsctl, virsh et qemu-img, via les groupes openvswitch et libvirt.
set -euo pipefail
# shellcheck source=./lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
parse_common_flags "$@"
need_root
require_python312
[[ $DRY_RUN -eq 1 ]] || command -v openssl >/dev/null 2>&1 || die "openssl est requis."

system_user sdnagent
add_to_group_if_exists sdnagent libvirt
add_to_group_if_exists sdnagent openvswitch
add_to_group_if_exists sdnagent kvm
run install -d -m 0755 "$SDN_PREFIX"
run python3.12 -m venv "$SDN_PREFIX/agent-venv"
run "$SDN_PREFIX/agent-venv/bin/pip" install --quiet --disable-pip-version-check "$REPO_ROOT/services/agent"
ensure_token
run install -d -m 0750 "$SDN_ETC"
run install -d -m 0755 "$SDN_STATE/images"
run install -d -m 2770 "$SDN_STATE/disks"
if [[ $SKIP_SYSTEM -eq 0 ]]; then
  run chown root:sdn "$SDN_ETC"
  # Images de base publiques : qemu (autre utilisateur que l'agent) doit pouvoir les lire.
  run chown root:sdnagent "$SDN_STATE/images"
  # Les disques sont créés par l'agent mais lus et écrits par qemu : groupe du démon qemu.
  qemu_group=$(getent group libvirt-qemu >/dev/null 2>&1 && echo libvirt-qemu || echo kvm)
  run chown sdnagent:"$qemu_group" "$SDN_STATE/disks"
fi

write_file "$SDN_ETC/agent.env" 0640 root:sdnagent <<ENV
# Configuration de l'agent. Le jeton est lu depuis ADAPTER_TOKEN_FILE par l'unité (jamais écrit ici).
AGENT_MODE=real
AGENT_HOST=${AGENT_HOST:-0.0.0.0}
AGENT_PORT=${AGENT_PORT:-8443}
IMAGES_DIR=$SDN_STATE/images
DISKS_DIR=$SDN_STATE/disks
AGENT_TLS_CERT=$SDN_ETC/mtls/agent.crt
AGENT_TLS_KEY=$SDN_ETC/mtls/agent.key
AGENT_TLS_CA=$SDN_ETC/mtls/ca.crt
ENV
sed "s#@PREFIX@#$SDN_PREFIX#g; s#@ETC@#$SDN_ETC#g; s#@STATE@#$SDN_STATE#g" "$REPO_ROOT/deploy/systemd/sdn-agent.service" | write_file "$SDN_UNITS/sdn-agent.service" 0644
if [[ $SKIP_SYSTEM -eq 0 ]]; then
  run systemctl daemon-reload
  say "Déposer au moins une image .qcow2 dans $SDN_STATE/images puis : systemctl enable --now sdn-agent"
fi
say "Agent installé dans $SDN_PREFIX/agent-venv."
