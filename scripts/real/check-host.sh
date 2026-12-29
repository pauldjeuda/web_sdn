#!/usr/bin/env bash
# Vérifie qu'un hôte peut accueillir le mode réel. Lecture seule : ne modifie rien.
# Code de sortie : 0 = prêt ; 1 = au moins un prérequis bloquant manque.
set -u
blocking=0
ok() { printf '  [ok]       %s\n' "$*"; }
warn() { printf '  [absent]   %s\n' "$*"; }
fail() { printf '  [BLOQUANT] %s\n' "$*"; blocking=1; }

echo "Virtualisation matérielle"
count=0
if [[ -r /proc/cpuinfo ]]; then count=$(grep -c -E '(vmx|svm)' /proc/cpuinfo || true); fi
if [[ ${count:-0} -gt 0 ]]; then ok "indicateurs vmx/svm : $count"; else fail "aucun indicateur vmx/svm (activer VT-x/AMD-V ou la virtualisation imbriquée)"; fi
if [[ -c /dev/kvm ]]; then ok "/dev/kvm présent"; else fail "/dev/kvm absent (module kvm non chargé ?)"; fi

echo "Logiciels"
if command -v python3.12 >/dev/null 2>&1; then ok "python3.12 : $(python3.12 --version 2>&1)"; else fail "python3.12 absent (requis par l'agent et le contrôleur)"; fi
if command -v openssl >/dev/null 2>&1; then ok "openssl"; else fail "openssl absent"; fi
for tool in ovs-vsctl virsh qemu-img genisoimage; do
  if command -v "$tool" >/dev/null 2>&1; then ok "$tool : $("$tool" --version 2>&1 | head -n 1)"; else warn "$tool (sera installé par install-all.sh)"; fi
done

echo "Système"
if [[ -r /etc/os-release ]]; then ok "$(grep -m1 '^PRETTY_NAME=' /etc/os-release | cut -d= -f2- | tr -d '"')"; fi
if [[ ${EUID:-1} -eq 0 ]]; then ok "exécuté en root"; else warn "non root : l'installation demandera des droits root"; fi
exit "$blocking"
