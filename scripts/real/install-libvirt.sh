#!/usr/bin/env bash
# Installe KVM, libvirt, qemu-img et genisoimage depuis les dépôts de la distribution.
set -euo pipefail
# shellcheck source=./lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
parse_common_flags "$@"
need_root
if [[ $SKIP_SYSTEM -eq 1 ]]; then say "--skip-system : installation des paquets ignorée"; exit 0; fi
if command -v virsh >/dev/null 2>&1 && command -v qemu-img >/dev/null 2>&1 && command -v genisoimage >/dev/null 2>&1; then say "libvirt déjà installé : $(virsh --version)"; exit 0; fi
run apt-get -o DPkg::Lock::Timeout=600 update
DEBIAN_FRONTEND=noninteractive run apt-get -o DPkg::Lock::Timeout=600 install -y qemu-kvm libvirt-daemon-system libvirt-clients qemu-utils genisoimage
run systemctl enable --now libvirtd
[[ $DRY_RUN -eq 1 ]] || virsh --version
say "libvirt installé. Aucun domaine n'a été créé ni modifié."
