#!/usr/bin/env bash
# Installe tout l'hyperviseur : vérification de l'hôte, OVS, libvirt, contrôleur, agent. Idempotent.
# Usage : install-all.sh [--dry-run] [--skip-system] [--prefix DIR] [--etc DIR] [--state DIR] [--units DIR] [--certs DIR]
# Avec --certs DIR (dossier produit par gen-certs.sh) les certificats sont aussi installés.
set -euo pipefail
here=$(dirname "${BASH_SOURCE[0]}")
certs=""
args=()
while [[ $# -gt 0 ]]; do
  if [[ $1 == --certs ]]; then shift; certs=${1:-}; else args+=("$1"); fi
  shift || true
done
bash "$here/check-host.sh" || echo "[sdn] avertissement : vérification de l'hôte non concluante (voir ci-dessus)" >&2
bash "$here/install-ovs.sh" "${args[@]}"
bash "$here/install-libvirt.sh" "${args[@]}"
bash "$here/install-controller.sh" "${args[@]}"
bash "$here/install-agent.sh" "${args[@]}"
if [[ -n $certs ]]; then bash "$here/install-certs.sh" "${args[@]}" "$certs"; fi
echo "[sdn] Étapes suivantes : docs/RECETTE-REELLE.md (démarrage des services, contrats, scénario de démonstration)."
