# Validations restantes

Les composants du tableau ci-dessous sont **NON VALIDÉS EN ENVIRONNEMENT RÉEL**. Les commandes sont à lancer sur un hôte Linux de test disposant des droits indiqués.

- [ ] Agent : exécuter `PYTHONPATH=services/agent pytest services/agent/tests -q` avec un FakeRunner, puis valider `virsh` et libvirt sur l’hôte KVM.
- [ ] Open vSwitch : lancer `sudo ovs-vsctl show` puis `sudo ovs-vsctl get bridge br-int protocols` et vérifier `OpenFlow13`.
- [ ] Flows OpenFlow : appliquer une règle de test et vérifier avec `sudo ovs-ofctl -O OpenFlow13 dump-flows br-int`.
- [ ] Découverte LLDP/statistiques Ryu : démarrer `ryu-manager --observe-links sdn_platform_app/app.py`, connecter OVS et comparer les routes `/switches`, `/links` et `/switches/<dpid>/stats/ports` aux ports réels.
- [ ] Messages OpenFlow factices : exécuter `PYTHONPATH=services/ryu-app pytest services/ryu-app/tests -q` avant de connecter les switchs réels.
- [ ] Meters : appliquer un meter OpenFlow puis inspecter `sudo ovs-ofctl -O OpenFlow13 meter-stats br-int`.
- [ ] noVNC : démarrer une VM, obtenir un ticket via `/api/v1/machines/{id}/console` et vérifier le proxy WebSocket authentifié.
- [ ] mTLS : lancer `scripts/real/gen-certs.sh`, configurer client/serveur puis vérifier le handshake avec `openssl s_client`.
- [ ] Performance réelle : lancer `npm run perf` après le déploiement et mesurer le p95 des opérations ; la cible est < 5 000 ms.
- [ ] Multi-hôtes : vérifier les tunnels VXLAN/GRE avec `ip -d link show type vxlan` et `ip -d link show type gre` après implémentation du pilote.
- [ ] Virtualisation imbriquée : lancer `bash scripts/real/check-host.sh` dans l’hyperviseur cible.
- [ ] Contrats en mode réel : lancer `CONTRACT_TARGET=real npm run contract --workspace=@sdn/simulator` après déploiement Ryu et agent.

L’agent et l’application Ryu fournis ne couvrent encore qu’une partie des contrats. N’effectuer aucun basculement réel avant l’achèvement des éléments ci-dessus.
