# Installation par paquet Debian

Le paquet `sdn-platform` installe sur **un seul hôte Ubuntu 24.04** : l'interface web (nginx), l'API et le worker, le contrôleur OpenFlow os-ken, l'agent d'infrastructure, et l'outil `sdnctl`. **NON VALIDÉ EN ENVIRONNEMENT RÉEL** (KVM et machines virtuelles) : voir « Ce qui a été vérifié ».

## Installer, sans ligne de commande

1. **Télécharger** le paquet : GitHub, onglet _Actions_, dernière exécution réussie, artefact `sdn-platform-deb` (une archive contenant `sdn-platform_…_amd64.deb`).
2. **Double-cliquer** sur le fichier `.deb` et choisir _Installer_. Ubuntu demande votre mot de passe et télécharge les dépendances (Open vSwitch, libvirt, QEMU, MySQL, Redis, nginx). Node est fourni dans le paquet.
3. **Ouvrir « Atelier SDN »** dans le menu des applications (`https://localhost:8443`). L'écran montre l'avancement ; la configuration (certificats, base, services) se fait seule, et reprend seule après un échec (réseau coupé, par exemple).
4. **Créer votre compte administrateur** quand l'écran le propose. Pour des raisons de sécurité, cela n'est possible que depuis la machine elle-même.
5. La page **Ressources** s'ouvre si l'hôte n'est pas prêt. Ce qui manque est déjà en cours d'installation ; l'image Debian 12 est téléchargée et son empreinte vérifiée.

Le navigateur signale un certificat auto-signé à la première ouverture : accepter l'exception.

### Ce qui reste à faire à la main

- Activer la virtualisation (VT-x / AMD-V) dans le BIOS si la page Ressources le demande : aucun logiciel ne peut le faire.
- Fournir une machine **Ubuntu 24.04 (amd64)**, 8 Go de RAM, 20 Go libres.
- Sur un serveur sans écran : `sudo apt install ./sdn-platform_*_amd64.deb`, puis un tunnel `ssh -L 8443:localhost:8443 hôte` permet de créer l'administrateur depuis `https://localhost:8443`.

## La page Ressources

Elle vérifie le matériel (KVM, mémoire, disque), les logiciels (Open vSwitch, libvirt/QEMU, iperf3), les services (contrôleur, agent) et les images. Elle installe dans l'ordre des dépendances, affiche le journal, propose de réessayer, et redémarre un service. Une ressource dont une dépendance a échoué n'est pas tentée ; les autres continuent.

L'API n'a aucun droit sur le système. Elle s'adresse à `sdn-helper`, un service root joignable par une socket locale réservée à la plateforme, qui n'accepte que des identifiants de son catalogue : aucune commande, aucun paquet, aucune adresse ne peut lui être transmis. Toutes les actions sont journalisées.

## Accès depuis d'autres postes

Le nom et les adresses IP de l'hôte au moment de l'installation sont autorisés (`APP_EXTRA_ORIGINS` dans `/etc/sdn/platform.env`). Si l'adresse change, compléter cette liste.

## Dépannage en ligne de commande (facultatif)

`sudo sdnctl status | check | restart | contract`, `journalctl -u sdn-firstboot -u sdn-helper -u sdn-api`.

## Où sont les choses

| Élément                                    | Chemin                                                                                                                |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Code de la plateforme, interface web, Node | `/opt/sdn/platform`, `/opt/sdn/node`                                                                                  |
| Sources, venv de l'agent et du contrôleur  | `/opt/sdn/hypervisor`, `/opt/sdn/agent-venv`, `/opt/sdn/controller-venv`                                              |
| Configuration et secrets                   | `/etc/sdn/` (`platform.env`, `agent.env`, `controller.env`, `adapter.token`, clés JWT, `pki-private/` réservé à root) |
| Données                                    | `/var/lib/sdn`, base MySQL `sdn`                                                                                      |

Ports : web 8443 (8080 → redirection) ; contrôleur `127.0.0.1:8081` ; agent `127.0.0.1:8444` ; OpenFlow `6653` ; API `3000` (derrière nginx).

## Désinstaller

`sudo apt remove sdn-platform` arrête les services et retire le code. **Les données (base, `/etc/sdn`, `/var/lib/sdn`) ne sont jamais supprimées automatiquement**, même avec `purge`. Pour repartir de zéro : supprimer `/etc/sdn/platform.env`, la base `sdn` et les comptes MySQL `sdn_app`/`sdn_migrator`, puis relancer `sdnctl setup`.

## Ce qui a été vérifié

Voir [`phases/14.md`](phases/14.md) : installation complète par `apt` sous systemd dans un conteneur Ubuntu 24.04. **Non vérifié : KVM et création de machines, Open vSwitch avec le module noyau, téléchargement réel de l'image, double-clic dans le centre d'applications.**
