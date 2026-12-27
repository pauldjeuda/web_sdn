#!/usr/bin/env bash
# Installe le contrôleur OpenFlow (os-ken) : utilisateur dédié, venv Python 3.12, configuration, unité systemd durcie.
# Les certificats mTLS doivent déjà exister (scripts/real/gen-certs.sh) dans $SDN_ETC/mtls.
set -euo pipefail
# shellcheck source=./lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
parse_common_flags "$@"
need_root
require_python312
[[ $DRY_RUN -eq 1 ]] || command -v openssl >/dev/null 2>&1 || die "openssl est requis."

system_user sdncontroller
run install -d -m 0755 "$SDN_PREFIX"
run python3.12 -m venv "$SDN_PREFIX/controller-venv"
run "$SDN_PREFIX/controller-venv/bin/pip" install --quiet --disable-pip-version-check "$REPO_ROOT/services/controller"
ensure_token
run install -d -m 0750 "$SDN_ETC"
run install -d -m 0750 "$SDN_STATE/controller"
if [[ $SKIP_SYSTEM -eq 0 ]]; then
  run chown root:sdn "$SDN_ETC"
  run chown sdncontroller:sdncontroller "$SDN_STATE/controller"
fi

write_file "$SDN_ETC/controller.env" 0640 root:sdncontroller <<ENV
# Configuration du contrôleur. Le jeton est lu depuis ADAPTER_TOKEN_FILE par l'unité (jamais écrit ici).
CONTROLLER_REST_HOST=${CONTROLLER_REST_HOST:-0.0.0.0}
CONTROLLER_REST_PORT=${CONTROLLER_REST_PORT:-8080}
CONTROLLER_OFP_HOST=${CONTROLLER_OFP_HOST:-0.0.0.0}
CONTROLLER_OFP_PORT=${CONTROLLER_OFP_PORT:-6653}
CONTROLLER_TLS_CERT=$SDN_ETC/mtls/controller.crt
CONTROLLER_TLS_KEY=$SDN_ETC/mtls/controller.key
CONTROLLER_TLS_CA=$SDN_ETC/mtls/ca.crt
CONTROLLER_STATE_FILE=$SDN_STATE/controller/etat.json
ENV
sed "s#@PREFIX@#$SDN_PREFIX#g; s#@ETC@#$SDN_ETC#g; s#@STATE@#$SDN_STATE#g" "$REPO_ROOT/deploy/systemd/sdn-controller.service" | write_file "$SDN_UNITS/sdn-controller.service" 0644
if [[ $SKIP_SYSTEM -eq 0 ]]; then
  run systemctl daemon-reload
  say "Démarrer après avoir installé les certificats : systemctl enable --now sdn-controller"
fi
say "Contrôleur installé dans $SDN_PREFIX/controller-venv."
