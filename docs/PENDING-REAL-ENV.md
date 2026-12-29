# Validations restantes

> Procédure pas à pas pour toutes les cases ci-dessous : [`RECETTE-REELLE.md`](RECETTE-REELLE.md). Cette liste est le registre du non-validé ; la recette est le mode d'emploi.

Phase 10 : l'agent, le contrôleur os-ken et la plateforme en `INFRA_MODE=real` ont été **validés face à un vrai Open vSwitch 3.3.9 en espace utilisateur** (datapath `netdev`) en mTLS (`scripts/lab/real-lab.sh test` : 7 scénarios ; agent 23 tests, contrôleur 33 tests dont tests sur OVS réel). Restent **NON VALIDÉS EN ENVIRONNEMENT RÉEL** : libvirt/KVM (cycle de vie des machines, testé uniquement avec un faux `virsh`), le datapath noyau d'OVS, AppArmor/SELinux sur les disques, les unités systemd sur un vrai hôte, le mTLS entre hôtes distincts.

Les vérifications ci-dessous restent à réaliser sur un hôte Linux de test disposant des droits indiqués :

- [ ] libvirt/KVM : créer, démarrer, arrêter, supprimer une VM par l'API (domaine XML, disque qcow2 depuis `IMAGES_DIR`, ISO cloud-init, `virsh domiflist`), rattacher/détacher une interface à chaud ; ajuster `VM_WAIT_MS` ; vérifier AppArmor et les permissions de `IMAGES_DIR` et `DISKS_DIR`. Seul un faux `virsh` a été exercé.
- [ ] Open vSwitch : lancer `sudo ovs-vsctl show` puis `sudo ovs-vsctl get bridge br-int protocols` et vérifier `OpenFlow13`.
- [ ] Flows OpenFlow : appliquer une règle de test et vérifier avec `sudo ovs-ofctl -O OpenFlow13 dump-flows br-int`.
- [ ] Contrôleur os-ken : sur l'hôte, `systemctl status sdn-controller`, connecter OVS (datapath noyau) et comparer `/switches`, `/links` et `/switches/<dpid>/stats/ports` aux ports réels ; vérifier la découverte LLDP sur de vrais ports patch noyau (validée seulement en espace utilisateur).
- [ ] Meters : appliquer un meter OpenFlow puis inspecter `sudo ovs-ofctl -O OpenFlow13 meter-stats br-int`.
- [ ] noVNC : démarrer une VM, obtenir un ticket via `POST /api/v1/topology/machines/{id}/console` (mode `vnc`), ouvrir `/ws/console?ticket=…` depuis la page Topologie et vérifier le pont WebSocket authentifié par jeton et mTLS vers l'agent (`/vms/{nom}/console`) ; vérifier qu'un ticket ne sert qu'une fois et expire après 30 s.
- [ ] Liens entre switchs : vérifier que `PUT /infra/links/{nom}` crée bien deux ports patch OVS appairés (`pa-…`/`pb-…`) et que le contrôleur os-ken découvre le lien (LLDP).
- [ ] Création/suppression de bridge avec DPID imposé (`PUT/DELETE /infra/bridges/{nom}`, `other-config:datapath-id`) et rattachement d'une VM à chaud (`PUT/DELETE /infra/vms/{nom}/attachment`).
- [ ] Règles de circulation (phase 4) : appliquer une règle `drop` TCP depuis l'UI, vérifier avec `ovs-ofctl -O OpenFlow13 dump-flows <pont>` la présence du flux (cookie `0x…` de la règle) puis, depuis une VM, que le trafic est bloqué (`nc -zv`), enfin retirer la règle et vérifier la disparition du flux.
- [ ] Modèles de politiques (phase 5) : appliquer une limitation de débit à une VM, vérifier `ovs-ofctl -O OpenFlow13 dump-meters <pont>` puis mesurer le débit avec `iperf3` (doit rester sous la limite) ; appliquer un pare-feu « tout bloquer sauf TCP 80 » et vérifier avec `nc -zv` ; isolation de groupe entre deux VM de switchs différents (`ping`).
- [ ] Retour arrière (phase 6) : sur un hôte réel, annuler la création d'une machine (domaine libvirt supprimé), la suppression d'un switch (pont recréé) et une règle (`ovs-ofctl dump-flows`), avec et sans cascade.
- [ ] Supervision (phase 7) : sur OVS réel, générer du trafic (`iperf3`) entre deux VM et vérifier que `GET /metrics/ports` et `/metrics/links` reflètent le débit ; couper un lien (`ovs-vsctl del-port`) et vérifier la mise à jour en direct de la carte sans recharger.
- [ ] Journal (phase 8) : sur le déploiement réel, exporter le journal, conserver la signature, modifier un octet du fichier et vérifier le refus via `/audit/export/verify` ; vérifier que le compte applicatif ne peut ni modifier ni supprimer `journal_audit` (déclencheurs MySQL présents).
- [ ] mTLS entre hôtes distincts : `SDN_CERT_HOSTS=… gen-certs.sh`, vérifier le handshake avec `openssl s_client -cert … -key … -CAfile …` et qu'un client sans certificat est refusé (validé en boucle locale uniquement).
- [ ] Installation : dérouler `scripts/real/install-all.sh --certs …` (hors `--skip-system`) sur un hôte vierge : paquets, utilisateur `sdn`, unités systemd durcies (`systemd-analyze security`), démarrage au boot, `uninstall.sh`.
- [ ] Mode réel : la sonde de connectivité renvoie 501 ; la console VNC est implémentée mais attend la recette sur hôte KVM.
- [ ] Performance réelle : ajouter/valider le script de mesure, puis mesurer le p95 des opérations après déploiement ; cible < 5 000 ms.
- [ ] Multi-hôtes : vérifier les tunnels VXLAN/GRE avec `ip -d link show type vxlan` et `ip -d link show type gre` après implémentation du pilote.
- [ ] Virtualisation imbriquée : lancer `bash scripts/real/check-host.sh` dans l’hyperviseur cible.
- [ ] Contrats en mode réel : `CONTRACT_MUTATE=1 npm run contract:real` avec `ADAPTER_*_PATH` après déploiement du contrôleur et de l'agent (30 vérifications validées sur le simulateur et sur le laboratoire).
- [ ] Réconciliation (phase 9) : sur OVS/libvirt réels, supprimer un pont (`ovs-vsctl del-br`), un lien et une VM (`virsh undefine`), lancer « Corriger tous les écarts » et vérifier la recréation ; vérifier qu’un pont ou une VM non gérés ne sont jamais modifiés.

Ne pas considérer le mode réel comme validé avant la réussite de ces cases.

- [ ] Phase 14 : double-cliquer sur le `.deb` sur un Ubuntu 24.04 de bureau, suivre la progression, créer l'administrateur, vérifier que la page Ressources télécharge l'image Debian 12 et passe à « L'hôte est prêt », puis créer et démarrer une machine.
- [ ] Machines utilisables en mode réel : l'agent configure l'adresse IPv4 par NoCloud, crée le compte `sdn`, conserve le mot de passe dans `/var/lib/sdn/disks/.vm-password` (0600), et fournit le pont console VNC protégé par le jeton et le mTLS. Ces changements restent **NON VALIDÉS EN ENVIRONNEMENT RÉEL** tant que la recette KVM ci-dessous n'a pas été exécutée.
