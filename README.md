# Atelier SDN

Plateforme web pour **construire et piloter un réseau virtuel à la souris**, à la manière de Packet Tracer, mais avec de vrais composants : switchs [Open vSwitch](https://www.openvswitch.org/), machines virtuelles KVM et contrôleur OpenFlow 1.3.

![Éditeur de topologie : un switch sélectionné et ses liaisons](docs/images/topologie.png)

> **État du projet.** Tout fonctionne et est testé en **mode simulé**. L'installation du paquet a été vérifiée sur Ubuntu 24.04 dans un conteneur, avec création d'un switch dans un vrai Open vSwitch. En revanche, la création de machines virtuelles avec KVM est **NON VALIDÉE EN ENVIRONNEMENT RÉEL**. Lisez les [limites connues](#limites-connues) avant de vous y fier.

**Sommaire :** [Ce que l'on peut faire](#ce-que-lon-peut-faire) · [Installer](#installer-sur-votre-machine-linux) · [Utiliser](#utiliser-la-plateforme) · [Problèmes](#en-cas-de-problème) · [Désinstaller](#désinstaller) · [Limites](#limites-connues) · [Architecture](#comment-ça-marche) · [Développer](#développer)

## Ce que l'on peut faire

- **Topologie** : glisser des switchs et des machines sur une carte, les câbler, les régler, les supprimer.
- **Règles** : bloquer ou autoriser un trafic (qui, vers qui, quel protocole), avec aperçu de l'effet avant application.
- **Modèles** : isoler des machines, poser un pare-feu simple, limiter un débit.
- **Supervision** : débits en direct, alertes, écarts entre le réseau voulu et le réseau réel, correction en un clic.
- **Opérations** : historique de chaque action et retour arrière.
- **Utilisateurs et journal** : trois rôles (observateur, opérateur, administrateur) et un journal d’audit où toute altération est détectable.
- **Ressources** : la plateforme vérifie l'hôte et installe elle-même ce qui manque.

## Installer sur votre machine Linux

### 1. Vérifier la machine

| Il faut      | Détail                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------- |
| Système      | **Ubuntu 24.04, 64 bits (amd64)**. Les autres distributions ne sont pas prises en charge. |
| Mémoire      | 8 Go                                                                                      |
| Disque       | 20 Go libres                                                                              |
| Processeur   | Virtualisation activée dans le BIOS (VT-x chez Intel, AMD-V chez AMD)                     |
| Réseau       | Connexion Internet pendant l'installation                                                 |
| Ports libres | 8080 et 8443                                                                              |

Préférez une machine dédiée ou une machine de test : le paquet installe aussi MySQL, Redis, nginx, libvirt et Open vSwitch.

### 2. Télécharger le paquet

1. Connectez-vous à GitHub (obligatoire pour télécharger) et ouvrez l'onglet [**Actions**](https://github.com/pauldjeuda/web_sdn/actions/workflows/ci.yml?query=is%3Asuccess).
2. Cliquez sur l'exécution réussie (coche verte) la plus récente.
3. En bas de la page, dans **Artifacts**, cliquez sur **sdn-platform-deb**.
4. Décompressez l'archive `.zip` obtenue : elle contient `sdn-platform_0.1.0_amd64.deb`.

### 3. Installer

**À la souris.** Double-cliquez sur le fichier `.deb`, choisissez _Installer_ et saisissez votre mot de passe.

**Ou au terminal**, si le double-clic n'ouvre pas l'installeur ou si la machine n'a pas d'écran. Dans le dossier du fichier :

```bash
sudo apt update
```

```bash
sudo apt install ./sdn-platform_0.1.0_amd64.deb
```

Le `./` est indispensable. Les dépendances sont téléchargées automatiquement ; Node.js est fourni dans le paquet.

### 4. Ouvrir la plateforme

1. Ouvrez **Atelier SDN** dans le menu des applications, ou <https://localhost:8443>.
2. Le navigateur affiche un avertissement, car le certificat est créé sur votre machine : choisissez _Avancé_, puis _Continuer_ (_Accepter le risque_ dans Firefox).
3. Un écran montre l'avancement de la configuration (certificats, base de données, services). Il n'y a rien à faire ; en cas d'échec, une nouvelle tentative démarre seule.
4. **Créez votre compte administrateur** quand l'écran le propose (mot de passe de 12 caractères au moins). Par sécurité, cette étape n'est possible que depuis la machine elle-même.

### 5. Vérifier les ressources

Ouvrez la page **Ressources**. Les éléments manquants, dont l'image système Debian 12, sont téléchargés et configurés automatiquement. Attendez que l'hôte soit indiqué comme prêt avant de créer une machine.

Si la page signale KVM, activez la virtualisation dans le BIOS puis redémarrez : aucun logiciel ne peut le faire à votre place.

### Serveur sans écran

Depuis votre poste, ouvrez un tunnel, puis <https://localhost:8443> dans votre navigateur (remplacez `utilisateur` et `serveur`) :

```bash
ssh -L 8443:localhost:8443 utilisateur@serveur
```

Une fois l'administrateur créé, les autres postes du réseau accèdent à `https://ADRESSE-DU-SERVEUR:8443`.

## Utiliser la plateforme

### Construire un réseau

![Ajout d'une machine : icône déposée et panneau de configuration](docs/images/ajout-machine.png)

1. Ouvrez **Topologie**.
2. **Glissez un switch** depuis la barre du bas vers la carte, nommez-le, puis cliquez sur _Ajouter au réseau_.
3. **Glissez une machine** (poste léger, ordinateur ou serveur). Dans le panneau de droite, choisissez le switch de rattachement, les processeurs, la mémoire et le disque.
4. **Reliez** deux éléments, au choix : outil _Câble_ puis un clic sur chacun, prise jaune tirée de l'un à l'autre, ou liste _Relier à_ du panneau d'un switch.
5. **Cliquez sur un équipement** pour voir son état, le démarrer, l'arrêter, le débrancher ou le supprimer.

Rebrancher une machine allumée demande une confirmation : elle est arrêtée, rebranchée, puis redémarrée.

### Contrôler le trafic

- **Règles** : choisissez la machine source, la machine destination, puis le trafic à bloquer ou à autoriser. Vérifiez l'aperçu et appliquez.
- **Modèles** : choisissez _isolation_, _pare-feu_ ou _limitation de débit_, puis les machines concernées.

### Surveiller et corriger

![Page d'accueil](docs/images/accueil.png)

- **Accueil** résume l'état du réseau : équipements, débit, alertes, dernières opérations.
- **Supervision** montre le trafic. Si le réseau réel ne correspond plus à ce que vous avez demandé, un **écart** apparaît : _Corriger tous les écarts_ le rétablit.
- **Opérations** permet d'annuler une action, avec un aperçu de ce qui sera défait.

### Gérer les comptes

Dans **Utilisateurs**, un administrateur crée les comptes. Le mot de passe provisoire n'est affiché qu'une fois.

| Rôle           | Peut                                                 |
| -------------- | ---------------------------------------------------- |
| Observateur    | Consulter                                            |
| Opérateur      | Consulter et modifier le réseau                      |
| Administrateur | Tout, dont les comptes, le journal et les ressources |

## En cas de problème

| Symptôme                     | Solution                                                                  |
| ---------------------------- | ------------------------------------------------------------------------- |
| La page ne s'ouvre pas       | Attendez quelques minutes après l'installation, puis `sudo sdnctl status` |
| L'installation reste bloquée | Vérifiez Internet, puis lisez `journalctl -u sdn-firstboot`               |
| « Continuez sur l'hôte »     | Créez l'administrateur depuis la machine elle-même, ou par le tunnel SSH  |
| KVM signalé absent           | Activez VT-x ou AMD-V dans le BIOS                                        |
| Une ressource a échoué       | Page **Ressources**, bouton de nouvel essai ; le journal indique la cause |
| Un service est arrêté        | `sudo sdnctl restart`                                                     |

`sudo sdnctl check` vérifie que la plateforme répond et indique son mode. Détails : [`docs/INSTALLATION.md`](docs/INSTALLATION.md).

## Désinstaller

```bash
sudo apt remove sdn-platform
```

Vos données (`/etc/sdn`, `/var/lib/sdn` et la base MySQL `sdn`) sont conservées volontairement.

## Limites connues

- **Machines virtuelles réelles (KVM)** : création, démarrage et réseau jamais testés sur une vraie machine. La procédure de vérification est dans [`docs/RECETTE-REELLE.md`](docs/RECETTE-REELLE.md).
- **Machines KVM** : l'agent configure l'adresse IPv4 par cloud-init et fournit une console VNC via le pont WebSocket mTLS. Ces fonctions ne sont pas encore validées sur un hôte KVM réel.
- **Connexion console** : le compte `sdn` est créé dans chaque VM avec un mot de passe commun aux VM de l'hôte. Affichez-le sur l'hôte avec `sudo sdnctl vm-password`.
- Pas de routeur, ni de choix du port d'un switch. Poste léger, ordinateur et serveur sont la même machine Debian 12 avec des ressources différentes.
- Un seul hôte : pas de réseau réparti sur plusieurs serveurs.

La liste complète est dans [`docs/PENDING-REAL-ENV.md`](docs/PENDING-REAL-ENV.md).

## Comment ça marche

```mermaid
flowchart LR
  N[Navigateur] -->|HTTPS 8443| W[nginx + interface React]
  W --> A[API Node.js]
  A --> D[(MySQL)]
  A --> R[(Redis)]
  R --> K[Worker]
  K --> C[Contrôleur OpenFlow os-ken]
  K --> G[Agent d'infrastructure]
  C -->|OpenFlow 1.3| O[Open vSwitch]
  G --> O
  G --> L[libvirt / KVM]
```

Chaque action est enregistrée comme état **voulu**, exécutée par le worker, puis comparée à l'état **observé**. En mode simulé, un simulateur remplace le contrôleur et l'agent.

| Dossier                | Contenu                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `apps/web`, `apps/api` | Interface, API et worker                                                                                               |
| `packages/`            | Types partagés et logique réseau                                                                                       |
| `services/`            | Simulateur, contrôleur OpenFlow, agent d'infrastructure                                                                |
| `packaging/`           | Paquet Debian et outil `sdnctl`                                                                                        |
| `docs/`                | [Architecture](docs/architecture.md), [sécurité](docs/security.md), [API](docs/api.md), [avancement](docs/PROGRESS.md) |

## Développer

**Essayer en mode simulé avec Docker** (Docker, Node.js 24 et GNU Make) :

```bash
make up
```

Les clés, le certificat local et un `.env` aux secrets aléatoires sont créés au premier lancement. Notez le mot de passe administrateur affiché, puis ouvrez <https://localhost:8443>.

**Sans Docker** (Linux avec MySQL 8, Redis et nginx) :

```bash
scripts/native-stack.sh start
```

| Commande              | Rôle                                              |
| --------------------- | ------------------------------------------------- |
| `npm run check`       | Style, types et tests unitaires                   |
| `npm run test:int`    | Tests d'intégration (plateforme démarrée)         |
| `npm run e2e`         | Parcours dans le navigateur (plateforme démarrée) |
| `npm run package:deb` | Construire le paquet `.deb`                       |
| `make lab-test`       | Tester face à un vrai Open vSwitch, sans KVM      |

Le mode réel sans paquet est décrit dans [`docs/RECETTE-REELLE.md`](docs/RECETTE-REELLE.md).
