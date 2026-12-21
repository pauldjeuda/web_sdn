# Installation par paquet Debian

Le paquet `sdn-platform` installe sur **un seul hôte Ubuntu 24.04** : l'interface web (nginx), l'API et le worker, le contrôleur OpenFlow os-ken, l'agent d'infrastructure, et l'outil `sdnctl`. **NON VALIDÉ EN ENVIRONNEMENT RÉEL** (libvirt/KVM, systemd, apt complet) : voir « Ce qui a été vérifié ».

## Obtenir le paquet
- Pipeline GitHub Actions, job `paquet-deb` → artefact `sdn-platform-deb` (onglet *Actions*, exécution la plus récente en succès).
- Ou le construire : `npm ci && npm run package:deb` → `dist-deb/sdn-platform_0.1.0_all.deb`.

## Prérequis
- Ubuntu 24.04, virtualisation matérielle (`/dev/kvm`), 8 Go de RAM.
- **Node.js ≥ 22** : le dépôt Ubuntu fournit Node 18, insuffisant. Installer Node 24 LTS (NodeSource ou archive officielle) *avant* le paquet, sinon `apt` refusera l'installation (dépendance `nodejs (>= 22)`).
- `mysql-server` 8 est installé comme dépendance (MariaDB n'est pas pris en charge : le schéma utilise des collations MySQL 8).

## Installer et démarrer
```bash
sudo apt install ./sdn-platform_0.1.0_all.deb
sudo sdnctl setup --host "$(hostname -f)" --admin-email vous@exemple.fr
```
`sdnctl setup` : génère les certificats mTLS (autorité, plateforme, agent, contrôleur) et un certificat HTTPS auto-signé ; installe et démarre Open vSwitch, libvirt, le contrôleur et l'agent ; crée la base `sdn` et ses deux comptes (mots de passe aléatoires, jamais affichés) ; écrit `/etc/sdn/platform.env` (0640) ; applique les migrations ; crée le compte administrateur ; configure nginx ; active `sdn-api` et `sdn-worker`. Le **mot de passe administrateur initial est affiché une seule fois** à la fin : notez-le, il devra être changé à la première connexion.

Interface : **https://\<hôte\>:8443** (le port 8080 redirige vers HTTPS). Le certificat est auto-signé : le navigateur demandera une exception. En production, remplacez `/etc/sdn/tls/server.{crt,key}` par un certificat de votre autorité puis `systemctl reload nginx`.

## Exploiter
```bash
sudo sdnctl status      # état de chaque service
sudo sdnctl check       # /api/v1/ready (doit annoncer le mode « real »)
sudo sdnctl contract    # contrat de l'agent et du contrôleur, avec écritures
sudo sdnctl restart     # relance contrôleur, agent, API, worker
journalctl -u sdn-api -u sdn-worker -u sdn-controller -u sdn-agent -f
```
Déposez ensuite une image qcow2 (par ex. `debian-12.qcow2`) dans `/var/lib/sdn/images/` puis suivez `docs/RECETTE-REELLE.md` (§ 6 et suivants).

## Où sont les choses
| Élément | Chemin |
|---|---|
| Code de la plateforme, interface web | `/opt/sdn/platform` |
| Sources, venv de l'agent et du contrôleur | `/opt/sdn/hypervisor`, `/opt/sdn/agent-venv`, `/opt/sdn/controller-venv` |
| Configuration et secrets | `/etc/sdn/` (`platform.env`, `agent.env`, `controller.env`, `adapter.token`, clés JWT, `pki-private/` réservé à root) |
| Données | `/var/lib/sdn`, base MySQL `sdn` |

Ports : web 8443 (8080 → redirection) ; contrôleur `127.0.0.1:8081` ; agent `127.0.0.1:8444` ; OpenFlow `6653` ; API `3000` (derrière nginx).

## Désinstaller
`sudo apt remove sdn-platform` arrête les services et retire le code. **Les données (base, `/etc/sdn`, `/var/lib/sdn`) ne sont jamais supprimées automatiquement**, même avec `purge`. Pour repartir de zéro : supprimer `/etc/sdn/platform.env`, la base `sdn` et les comptes MySQL `sdn_app`/`sdn_migrator`, puis relancer `sdnctl setup`.

## Ce qui a été vérifié
- Construction du paquet, contenu sans secret, installation (`dpkg -i`) et `sdnctl setup` complet dans un conteneur Ubuntu 24.04 (sans systemd ni KVM, base MySQL du conteneur) : certificats, base, migrations, administrateur, rendu nginx.
- Services lancés depuis l'arbre installé : `/api/v1/ready` → mode `real`, contrôleur `ok`, agent joint en mTLS ; interface servie par nginx (HTTPS, HSTS, CSP) et proxifiée vers l'API.
- **Non vérifié** : `apt install` avec résolution des dépendances, démarrage par systemd, libvirt/KVM, création de VM, mise à jour du paquet.
