# Recette en environnement réel (KVM + Open vSwitch)

**Objectif.** Faire passer la plateforme du mode simulé au mode réel sur **un hôte Linux** et cocher chaque vérification. Tout ce qui est exécutable sans KVM a déjà été validé (laboratoire avec un vrai Open vSwitch en espace utilisateur : `make lab-test`, 7/7). Cette recette couvre ce qui **n'a jamais été exécuté** : libvirt/KVM, le datapath noyau d'Open vSwitch, les unités systemd, le mTLS entre machines.

> Statut au moment de la livraison : **NON VALIDÉ EN ENVIRONNEMENT RÉEL** pour tout ce qui figure dans les cases ci-dessous. Ne rien déclarer « validé » avant d'avoir coché la case et noté le résultat réel dans la colonne « Constat » (§ 9).

## 0. Prérequis

- Un hôte **Ubuntu 24.04** (Python 3.12 et MySQL 8 requis ; Debian/MariaDB non pris en charge) avec virtualisation matérielle (ou imbriquée), 8 Go de RAM, 40 Go de disque, accès console, sauvegarde ou instantané de la machine.
- Droits `sudo` (les scripts d'installation s'exécutent en root ; rien n'est lancé sans que vous l'ayez demandé).
- Node.js 24 LTS, Python 3.12, MySQL 8 et Redis (ou Docker), Nginx — comme pour la pile native (`scripts/native-stack.sh`).
- Le dépôt cloné sur l'hôte, `npm ci` exécuté.

## Voie rapide : le paquet `.deb`

```bash
sudo apt install ./sdn-platform_*_amd64.deb        # ou double-clic ; tout le reste se configure seul
sudo sdnctl check                                  # /api/v1/ready : mode real
```

La configuration automatique remplace les §§ 2 à 5 ci-dessous (image comprise). Les ports locaux sont alors : contrôleur `127.0.0.1:8081`, agent `127.0.0.1:8444` (l'interface web occupe 8080/8443). Reprendre au § 6.

## 1. Vérifier l'hôte (lecture seule)

```bash
make real-check
```

- [ ] Aucune ligne `[BLOQUANT]` (KVM présent : `/dev/kvm`, Python 3.12).
- [ ] Voir ce que l'installation ferait : `make real-plan` (aucune modification).

## 2. Générer les certificats mTLS

```bash
SDN_CERT_HOSTS="$(hostname -f),127.0.0.1" bash scripts/real/gen-certs.sh ./certs-real
```

- [ ] Les clés `*.key` sont en mode 0600 ; **ne pas les versionner** (`certs-real/` est à garder hors Git).

## 3. Installer les services de l'hyperviseur

```bash
sudo bash scripts/real/install-all.sh --certs ./certs-real
```

Installe Open vSwitch, libvirt/QEMU, le contrôleur os-ken et l'agent (venv dans `/opt/sdn`, configuration dans `/etc/sdn`, jeton dans `/etc/sdn/adapter.token`, unités systemd durcies).

- [ ] `sudo systemctl enable --now openvswitch-switch libvirtd sdn-controller sdn-agent`
- [ ] `systemctl is-active sdn-controller sdn-agent` → `active` ×2.
- [ ] `sudo ovs-vsctl show` répond ; `virsh list --all` répond.
- [ ] `systemd-analyze security sdn-agent sdn-controller` : exposition raisonnable (noter le score).
- [ ] Désinstallation testée sur une machine jetable : `sudo bash scripts/real/uninstall.sh` (`--purge-data` efface les données).

Attention : **les scripts d'installation écrivent `0.0.0.0` par défaut** (mTLS et jeton restent exigés) et les ports 8080/8443, qui sont ceux de l'interface web. Sur un hôte unique, régler `CONTROLLER_REST_HOST=127.0.0.1`, `CONTROLLER_REST_PORT=8081`, `AGENT_HOST=127.0.0.1`, `AGENT_PORT=8444` dans `/etc/sdn/*.env` (ce que fait `sdnctl setup`) et adapter `CONTROLLER_URL`/`INFRA_URL`/`REAL_AGENT_PORT`. Pour une plateforme sur une autre machine, régler `CONTROLLER_REST_HOST` / `AGENT_HOST` dans `/etc/sdn/*.env`, ouvrir le pare-feu pour la seule machine de la plateforme, puis redémarrer les unités.

## 4. Fournir une image de machine

Déposer au moins une image qcow2 nommée comme l'image demandée par l'API (par défaut `debian-12`) dans `IMAGES_DIR` (`/var/lib/sdn/images`) :

```bash
sudo install -o sdnagent -m 0640 debian-12.qcow2 /var/lib/sdn/images/debian-12.qcow2
```

- [ ] Un `qemu-img info` de l'image fonctionne ; AppArmor/SELinux n'empêche pas libvirt de lire le dossier (`journalctl -u libvirtd`).

## 5. Configurer et démarrer la plateforme en mode réel

Dans `.env` (jamais versionné) :

```
INFRA_MODE=real
CONTROLLER_URL=https://127.0.0.1:8081
INFRA_URL=https://127.0.0.1:8444
REAL_AGENT_PORT=8444
ADAPTER_CA_PATH=<chemin>/certs-real/ca.crt
ADAPTER_CERT_PATH=<chemin>/certs-real/platform.crt
ADAPTER_KEY_PATH=<chemin>/certs-real/platform.key
OVS_CONTROLLER_TARGET=tcp:127.0.0.1:6653
VM_WAIT_MS=60000
ADAPTER_TOKEN=<contenu de /etc/sdn/adapter.token>
```

Puis, sur une **base neuve** (le mode réel refuse la topologie de démonstration) :

```bash
scripts/native-stack.sh start      # ou la pile de votre choix
npm run bootstrap:real             # administrateur + hôte en mode « reel »
```

- [ ] `curl -sk https://localhost:8443/api/v1/ready` → mode `real`, contrôleur et agent `ok`.
- [ ] Une API configurée avec une URL `http://` ou sans CA **refuse de démarrer** (comportement attendu).

## 6. Contrat des adaptateurs

```bash
make real-contract
```

- [ ] 30 vérifications réussies (écriture comprise).
- [ ] Un client sans certificat est refusé : `curl -sk https://127.0.0.1:8443/health` échoue (poignée de main TLS).

## 7. Parcours fonctionnel (interface, https://localhost:8443)

Cocher après observation réelle. Commandes de contrôle côté hôte entre crochets.

**Réseau et machines**

- [ ] Créer un switch → [`sudo ovs-vsctl show` : pont `sdn…`, `protocols=OpenFlow13`, `fail_mode=secure`, contrôleur connecté ; DPID = celui de la plateforme].
- [ ] Relier deux switchs → [deux ports patch appairés `pa-…`/`pb-…`] et, dans « Topologie », le lien apparaît (découverte LLDP du contrôleur sur ports patch noyau).
- [ ] Créer et démarrer deux machines → vérifier `ip -4 a` dans chaque VM : l'adresse de l'interface web est configurée par NoCloud, sur le bon MAC, en `/24` sans passerelle.
- [ ] Connexion console → le bouton « Console » ouvre le flux noVNC par WebSocket mTLS ; se connecter en `sdn` avec le mot de passe affiché par `sudo sdnctl vm-password`. Confirmer qu'un accès sans ticket ou sans certificat est refusé et que VNC écoute uniquement sur `127.0.0.1`.
- [ ] Arrêter, redémarrer puis supprimer une machine → elle atteint `shutoff`, puis `virsh list --all`, `virsh domiflist <nom>` et le répertoire `/var/lib/sdn/disks` ne montrent aucun domaine, disque ou ISO cloud-init orphelin ; noter la durée de démarrage et ajuster `VM_WAIT_MS`.
- [ ] Rattacher une machine arrêtée à un autre switch → [port déplacé].

**Règles et politiques**

- [ ] Règle « bloquer TCP 80 vers une machine » → [`sudo ovs-ofctl -O OpenFlow13 dump-flows <pont>` : flux avec le cookie de la règle] puis, depuis une machine, `nc -zv` échoue ; retirer la règle → le flux disparaît et `nc` réussit.
- [ ] Limitation de débit → [`ovs-ofctl -O OpenFlow13 dump-meters <pont>`] ; `iperf3` reste sous la limite.
- [ ] Isolation de groupe entre deux machines de switchs différents → `ping` bloqué.

**Retour arrière et réconciliation**

- [ ] Annuler la création d'une machine (aperçu, confirmation) → domaine libvirt supprimé.
- [ ] `sudo ovs-vsctl del-br <pont>` → la supervision signale l'écart ; « Corriger tous les écarts » recrée le pont **et** ses règles.
- [ ] `sudo virsh undefine <nom>` → écart `MANQUANT` machine corrigé.
- [ ] Un pont ou un flux créé à la main (hors plateforme) est signalé `NON_GERE` et **jamais** modifié.

**Supervision et journal**

- [ ] `iperf3` entre deux machines → les débits par port et par lien augmentent dans « Supervision » ; couper un lien (`ovs-vsctl del-port`) met la carte à jour sans rechargement.
- [ ] Journal : exporter, modifier un octet du fichier, `POST /audit/export/verify` refuse ; le compte applicatif ne peut ni modifier ni supprimer `journal_audit`.

## 8. Démonstration automatique et performance

```bash
make demo        # topologie → machine → règle → réconciliation → retour arrière → nettoyage
```

- [ ] `make demo` réussit en mode réel (nécessite une image de machine, § 4) ; relever la durée de chaque étape.
- [ ] Performance : le p95 d'une opération (création de switch, de machine) doit rester **< 5 000 ms** ; mesure : `npm run test:int -- perf` (adapter si besoin la durée de démarrage de VM).
- [ ] Multi-hôtes (VXLAN/GRE) : **non implémenté** — hors périmètre de cette recette.

## 9. Constats (à remplir)

| Section | Case                  | Résultat (OK / KO) | Date | Observations |
| ------- | --------------------- | ------------------ | ---- | ------------ |
| 3       | Services actifs       |                    |      |              |
| 6       | Contrat 30/30         |                    |      |              |
| 7       | Machines libvirt      |                    |      |              |
| 7       | Flux OpenFlow noyau   |                    |      |              |
| 7       | Réconciliation réelle |                    |      |              |
| 8       | Démonstration         |                    |      |              |

## En cas d'échec

1. Journaux : `journalctl -u sdn-controller -u sdn-agent -u openvswitch-switch -u libvirtd --since "10 min ago"`.
2. Isoler le composant : `make real-contract` indique si le défaut vient de l'agent ou du contrôleur.
3. Reproduire sans libvirt avec le laboratoire (`make lab`, `make lab-test`) pour savoir si c'est KVM ou la logique.
4. Reporter le constat dans `docs/PENDING-REAL-ENV.md` (case non cochée + observation) ; **ne jamais** désactiver un test pour passer au vert.
