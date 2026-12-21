# Validations restantes

L’agent et l’application Ryu sont **NON VALIDÉS EN ENVIRONNEMENT RÉEL**. Les tests FakeRunner et messages OpenFlow factices ont réussi dans un venv Python 3.14 (agent : 4 tests ; Ryu : 2 tests ; Ruff passe ; mypy strict passe pour l’agent). Ce poste ne contient pas les versions ciblées par le projet (Python 3.12 pour l’agent, 3.9–3.10 pour Ryu) ; rejouer ces suites dans les versions ciblées avant intégration.

Les vérifications ci-dessous restent à réaliser sur un hôte Linux de test disposant des droits indiqués :

- [ ] Agent : `PYTHONPATH=services/agent pytest services/agent/tests -q` et `mypy --strict` sur Python 3.12, puis valider `virsh` et libvirt sur l’hôte KVM.
- [ ] Open vSwitch : lancer `sudo ovs-vsctl show` puis `sudo ovs-vsctl get bridge br-int protocols` et vérifier `OpenFlow13`.
- [ ] Flows OpenFlow : appliquer une règle de test et vérifier avec `sudo ovs-ofctl -O OpenFlow13 dump-flows br-int`.
- [ ] Ryu : rejouer `PYTHONPATH=services/ryu-app pytest services/ryu-app/tests -q` sous Python 3.9–3.10, puis démarrer `ryu-manager --observe-links sdn_platform_app/app.py`, connecter OVS et comparer `/switches`, `/links` et `/switches/<dpid>/stats/ports` aux ports réels.
- [ ] Meters : appliquer un meter OpenFlow puis inspecter `sudo ovs-ofctl -O OpenFlow13 meter-stats br-int`.
- [ ] noVNC : démarrer une VM, obtenir un ticket via `POST /api/v1/topology/machines/{id}/console` (mode `vnc`), ouvrir `/ws/console?ticket=…` depuis la page Topologie et vérifier le pont WebSocket authentifié vers l'agent (`/vms/{nom}/console`, à implémenter en phase 10) ; vérifier qu'un ticket ne sert qu'une fois et expire après 30 s.
- [ ] Liens entre switchs : vérifier que `PUT /infra/links/{nom}` crée bien deux ports patch OVS appairés (`pa-…`/`pb-…`) et que le contrôleur os-ken découvre le lien (LLDP).
- [ ] Création/suppression de bridge avec DPID imposé (`PUT/DELETE /infra/bridges/{nom}`, `other-config:datapath-id`) et rattachement d'une VM à chaud (`PUT/DELETE /infra/vms/{nom}/attachment`).
- [ ] Règles de circulation (phase 4) : appliquer une règle `drop` TCP depuis l'UI, vérifier avec `ovs-ofctl -O OpenFlow13 dump-flows <pont>` la présence du flux (cookie `0x…` de la règle) puis, depuis une VM, que le trafic est bloqué (`nc -zv`), enfin retirer la règle et vérifier la disparition du flux.
- [ ] Modèles de politiques (phase 5) : appliquer une limitation de débit à une VM, vérifier `ovs-ofctl -O OpenFlow13 dump-meters <pont>` puis mesurer le débit avec `iperf3` (doit rester sous la limite) ; appliquer un pare-feu « tout bloquer sauf TCP 80 » et vérifier avec `nc -zv` ; isolation de groupe entre deux VM de switchs différents (`ping`).
- [ ] Retour arrière (phase 6) : sur un hôte réel, annuler la création d'une machine (domaine libvirt supprimé), la suppression d'un switch (pont recréé) et une règle (`ovs-ofctl dump-flows`), avec et sans cascade.
- [ ] Supervision (phase 7) : sur OVS réel, générer du trafic (`iperf3`) entre deux VM et vérifier que `GET /metrics/ports` et `/metrics/links` reflètent le débit ; couper un lien (`ovs-vsctl del-port`) et vérifier la mise à jour en direct de la carte sans recharger.
- [ ] Journal (phase 8) : sur le déploiement réel, exporter le journal, conserver la signature, modifier un octet du fichier et vérifier le refus via `/audit/export/verify` ; vérifier que le compte applicatif ne peut ni modifier ni supprimer `journal_audit` (déclencheurs MySQL présents).
- [ ] mTLS : lancer `scripts/real/gen-certs.sh`, configurer client/serveur puis vérifier le handshake avec `openssl s_client`.
- [ ] Performance réelle : ajouter/valider le script de mesure, puis mesurer le p95 des opérations après déploiement ; cible < 5 000 ms.
- [ ] Multi-hôtes : vérifier les tunnels VXLAN/GRE avec `ip -d link show type vxlan` et `ip -d link show type gre` après implémentation du pilote.
- [ ] Virtualisation imbriquée : lancer `bash scripts/real/check-host.sh` dans l’hyperviseur cible.
- [ ] Contrats en mode réel : lancer `CONTRACT_TARGET=real npm run contract --workspace=@sdn/simulator` après déploiement Ryu et agent.
- [ ] Réconciliation (phase 9) : sur OVS/libvirt réels, supprimer un pont (`ovs-vsctl del-br`), un lien et une VM (`virsh undefine`), lancer « Corriger tous les écarts » et vérifier la recréation ; vérifier qu’un pont ou une VM non gérés ne sont jamais modifiés.

Les pilotes et routes réels ne couvrent encore qu’une partie des contrats. Ne pas basculer `INFRA_MODE=real` avant l’achèvement et la réussite de ces validations.
