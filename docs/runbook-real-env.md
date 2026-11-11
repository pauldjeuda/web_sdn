# Runbook réel KVM / OVS / Ryu

**NON VALIDÉ EN ENVIRONNEMENT RÉEL.** Exécuter dans une machine Linux de test, avec accès console et sauvegarde de l’hôte.

1. Vérifier l’hôte : `bash scripts/real/check-host.sh`.
2. Installer KVM/libvirt/QEMU depuis les dépôts de la distribution, puis vérifier `virsh version` et `virsh list --all`.
3. Installer Open vSwitch puis vérifier `ovs-vsctl --version`.
4. Installer Ryu dans un environnement Python 3.9 ou 3.10 et vérifier `ryu-manager --version`.
5. Créer le réseau de gestion Linux : `sudo ip link add br-mgmt type bridge` puis affecter l’adresse de gestion ; ne pas attacher ce pont au contrôleur.
6. Lancer l’agent avec utilisateur système `sdnagent`, groupes limités et certificats mTLS ; restreindre sudo aux commandes explicitement requises.
7. Créer le pont de données `br-int` par l’agent avec `protocols=OpenFlow13`, contrôleur Ryu et `fail-mode=secure`.
8. Produire des certificats avec `bash scripts/real/gen-certs.sh`, les installer, puis tester TLS avant d’ouvrir les ports de gestion.
9. Déployer Ryu et l’agent, puis `CONTRACT_TARGET=real npm run contract --workspace=@sdn/simulator`.
10. Basculer `INFRA_MODE=real` seulement après contrats verts et exécuter le scénario de démonstration.

Partie Linux Networking : `ip -br link`, `bridge link`, `sysctl net.ipv4.ip_forward=1`, puis règles NAT `nftables` si l’accès extérieur est requis. `fail-mode=secure` conserve les flux installés et évite un basculement en commutation ouverte à la panne du contrôleur.
