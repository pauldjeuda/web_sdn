#!/usr/bin/env bash
# Installe les certificats mTLS générés par gen-certs.sh sur l'hôte hyperviseur (agent + contrôleur).
# Les fichiers platform.* (certificat CLIENT de la plateforme) ne sont JAMAIS installés ici : ils restent sur l'hôte de la plateforme.
# Usage : install-certs.sh [--dry-run] [--skip-system] [--etc DIR] SOURCE_DIR
set -euo pipefail
# shellcheck source=./lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
parse_common_flags "$@"
need_root
source_dir=${REMAINING[0]:-}
[[ -n $source_dir && -d $source_dir ]] || die "indiquer le dossier généré par gen-certs.sh"
for name in ca.crt agent.crt agent.key controller.crt controller.key; do
  [[ -r $source_dir/$name ]] || die "fichier manquant : $source_dir/$name"
done
target=$SDN_ETC/mtls
run install -d -m 0755 "$target"
run install -m 0644 "$source_dir/ca.crt" "$source_dir/agent.crt" "$source_dir/controller.crt" "$target/"
if [[ $SKIP_SYSTEM -eq 1 ]]; then
  run install -m 0600 "$source_dir/agent.key" "$source_dir/controller.key" "$target/"
else
  run install -m 0640 -o root -g sdnagent "$source_dir/agent.key" "$target/agent.key"
  run install -m 0640 -o root -g sdncontroller "$source_dir/controller.key" "$target/controller.key"
fi
say "Certificats installés dans $target. Copier platform.crt, platform.key et ca.crt sur l'hôte de la plateforme (mode 0600 pour la clé)."
