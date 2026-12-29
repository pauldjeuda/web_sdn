# Cahier_conception_Plateforme_SDN_corrige

## Diapositive 1

CAHIER DE CONCEPTION
Conception, développement et déploiement d'une
Plateforme Web de pilotage de réseaux virtualisés (SDN)
Rédigé par
DJEUDA TCHAPNGA PAUL HERVE
Octobre 2026

## Diapositive 2

TABLE DES MATIÈRES
01
INTRODUCTION
02
OBJECTIFS DE LA CONCEPTION
03
ARCHITECTURE GÉNÉRALE
04
ARCHITECTURE LOGIQUE (COUCHES)
05
CONCEPTION DES COMPOSANTS
06
DIAGRAMMES
07
BASE DE DONNÉES
08
COMMUNICATION
09
INTERFACE WEB
10
SÉCURITÉ
11
CHOIX TECHNOLOGIQUES
12
PACKAGING, DÉPLOIEMENT, TESTS
13
CONCLUSION
2

## Diapositive 3

1. INTRODUCTION
   Ce document constitue le cahier de conception de la plateforme Web SDN. Il fait suite au cahier d'analyse et décrit les choix d'architecture, les composants internes, les mécanismes techniques et les outils retenus.
   L'objectif de cette phase est de transformer les besoins identifiés (12 besoins fonctionnels et 9 cas d'utilisation) en une solution technique cohérente, modulaire et prête à être développée.
   Ce document répond à
   Quelles parties composent le système ?
   Comment communiquent-elles ?
   Où sont conservées les données ?
   Avec quels outils le construire ?
   3

## Diapositive 4

2. OBJECTIFS DE LA CONCEPTION
   1
   État voulu et état réel séparés
   Mémoriser ce que l'administrateur veut et le comparer en continu à ce qui existe.
   2
   Un seul point de pilotage
   Le contrôleur SDN central donne les ordres : on ne règle jamais chaque switch à la main.
   3
   Changements fiables
   Chaque modification est vérifiée avant, contrôlée après, et peut être annulée.
   4
   Couche de contrôle sécurisée
   Authentification, droits par rôle, échanges chiffrés et journal des actions.
   5
   Composants modulaires
   Des blocs indépendants et remplaçables, par exemple pour changer de contrôleur.
   6
   Installation simple
   Une livraison par conteneurs et scripts, pour démarrer en quelques commandes.
   4

## Diapositive 5

3. ARCHITECTURE GÉNÉRALE DU SYSTÈME
   3.1 Choix architectural
   La plateforme est un monolithe modulaire (un seul programme découpé en modules), associé à un agent installé sur chaque hôte KVM. Le pilotage du réseau est confié à un contrôleur SDN externe, Ryu, qui parle OpenFlow 1.3 aux switchs Open vSwitch.
   Plateforme
   Interface Web et API
   Base de données
   Orchestration
   Contrôleur SDN (Ryu)
   Installe les règles
   Découvre le réseau
   Mesure le trafic
   Agent d'infrastructure
   Crée les machines
   Crée les ponts et liens
   Relève l'état réel
   Si la plateforme s'arrête, le réseau continue de fonctionner : les règles sont déjà installées sur les switchs.
   5

## Diapositive 6

3.2 PRINCIPE DE FONCTIONNEMENT GLOBAL
1
Demande
L'administrateur fait une action dans l'interface Web.
2
Vérification
L'API contrôle les droits et la validité de la demande.
3
Enregistrement
L'état voulu est mémorisé et une opération est créée.
4
Exécution
L'orchestrateur envoie l'ordre à l'agent ou au contrôleur.
5
Application
Le contrôleur installe les règles ; l'agent configure KVM et Open vSwitch.
6
Contrôle
Le résultat est vérifié, journalisé et affiché en direct.
6

## Diapositive 7

4. ARCHITECTURE LOGIQUE (VUE EN COUCHES)
   1 Couche Interface
   Écrans de topologie, règles, supervision, administration (React)
   2 Couche API
   Routes REST, authentification, droits, WebSocket (Express)
   3 Couche Métier et orchestration
   Topologie, politiques, opérations, réconciliation, journal
   4 Couche Intégration
   Clients du contrôleur Ryu et de l'agent d'infrastructure
   5 Couche Infrastructure
   KVM / libvirt, Open vSwitch, Ryu, base de données, Redis
   7

## Diapositive 8

5. CONCEPTION DES COMPOSANTS
   5.1 Nature des composants
   API Plateforme
   Écrite en TypeScript (Node.js, Express)
   Un seul code découpé en modules, lancé en deux processus : API et worker
   S'appuie sur MySQL et Redis
   Agent d'infrastructure
   Écrit en Python
   S'exécute sur chaque hôte KVM
   Seul à piloter libvirt et Open vSwitch
   Application Ryu
   Écrite en Python, OpenFlow 1.3
   Installe les règles, mesure le trafic
   Expose une API REST à la plateforme
   8

## Diapositive 9

5.2 MODULES INTERNES DE L'API
| Module | Rôle |
| auth | Connexion, sessions, jetons et verrouillage de compte |
| users | Comptes, rôles et droits |
| topology | Machines, switchs, liens (état voulu) |
| flows | Règles, modèles de politiques, conflits et aperçu |
| operations | Opérations, statuts, verrous et retour arrière |
| reconciler | Comparaison de l'état voulu et de l'état réel |
| monitoring | Statistiques, alertes, temps réel |
| audit | Journal d'audit non modifiable |
Chaque module est indépendant et ne communique avec les autres que par des services internes bien définis.
9

## Diapositive 10

5.3 MODULES DE L'AGENT D'INFRASTRUCTURE
| Module | Rôle |
| api | Reçoit les ordres authentifiés de la plateforme |
| validator | Contrôle les noms et paramètres reçus |
| libvirt_driver | Crée, démarre et arrête les machines (KVM) |
| ovs_driver | Crée les ponts, ports et liens (Open vSwitch) |
| executor | Lance les actions et les défait en cas d'échec |
| inspector | Relève l'état réel de l'hôte |
| logger | Journal local de l'agent |
10

## Diapositive 11

5.4 MODULES DE L'APPLICATION RYU
| Module | Rôle |
| topology_discovery | Découvre les switchs et les liens |
| flow_manager | Installe et supprime les règles OpenFlow |
| stats_collector | Collecte les compteurs de trafic |
| rest_api | Expose ces fonctions à la plateforme |
Ryu ne contient aucune logique métier : il exécute les ordres reçus. Les décisions restent dans la plateforme, ce qui permet de remplacer le contrôleur plus tard.
11

## Diapositive 12

5.5 MÉCANISMES DE FIABILITÉ
1
Un changement à la fois (RG8)
Un élément en cours de modification est verrouillé ; une autre demande est refusée.
2
Aucun effet en double
Chaque demande porte une clé : envoyée deux fois, elle n'est exécutée qu'une fois.
3
Vérification (RG3)
Après application, l'état réel est relu : règle présente, machine dans l'état attendu.
4
Retour arrière (RG4)
L'état précédent est mémorisé avant le changement et rétabli en cas d'échec.
5
Réconciliation (RG7)
Comparaison toutes les 30 s ; tout écart est signalé, puis corrigé sur demande.
6
Accès de gestion (RG5)
Les règles visant les adresses ou les ports de gestion sont refusées avant envoi.
4

## Diapositive 13

6. DIAGRAMMES
   1
   Architecture
   Vue d'ensemble des composants et de leurs liens.
   2
   Séquence : règle
   Appliquer une règle de circulation (CU5).
   3
   Séquence : machine
   Créer une machine virtuelle (CU4).
   4
   Données
   Les entités principales et leurs liens.
   5
   Déploiement
   Où s'exécute chaque composant.
   6
   États d'une opération
   Les étapes de vie d'un changement.
   12

## Diapositive 14

6.1 DIAGRAMME D'ARCHITECTURE
Navigateur Web
(React)
API et worker
Node.js / Express
MySQL
Redis
HTTPS + WebSocket
Contrôleur Ryu
Agent d'infrastructure
REST (mTLS)
HTTPS (mTLS)
Hôte KVM
Open vSwitch
(ponts)
Machines virtuelles
(KVM)
OpenFlow
libvirt
13
ovs-vsctl

## Diapositive 15

6.2 SÉQUENCE : APPLIQUER UNE RÈGLE (CU5)
Interface
API
Orchestrateur
Contrôleur Ryu
Switch OVS

1. Demande un aperçu
2. Aperçu et conflits
3. Confirme la règle
4. Crée l'opération
5. Demande l'installation
6. FlowMod (OpenFlow)
7. Règle relue : présente
8. Statut : appliquée
9. Mise à jour en direct
   Règle refusée : « refusée ». Échec : retour arrière, puis « annulée » (« échec » s'il est impossible).
   14

## Diapositive 16

6.3 SÉQUENCE : CRÉER UNE MACHINE (CU4)
Interface
API
Orchestrateur
Agent hôte
KVM / OVS

1. Demande de création
2. Valide et enregistre
3. Ordre de création
4. libvirt + ovs-vsctl
5. État relu : conforme
6. Résultat
7. Statut : appliquée
8. Mise à jour en direct
   Échec : l'agent défait ce qui a été créé, puis « annulée » (« échec » s'il n'y parvient pas).
   15

## Diapositive 17

6.4 DIAGRAMME DES DONNÉES
UTILISATEUR
id, nom, email, rôle, état
mot de passe haché, verrouillage
OPÉRATION
id, type, cible, statut, dates
état précédent, clé unique
JOURNAL_AUDIT
id, action, auteur
avant, après, date
HÔTE
id, nom, adresse
état
SWITCH
id, nom, dpid, état
hôte_id
LIEN
id, extrémité A
extrémité B, état
MACHINE
id, nom, état, MAC, IP
hôte_id, switch_id
RÈGLE_FLUX
id, switch_id, modèle_id
critères, action, priorité
MODÈLE_POLITIQUE
id, nom
description, paramètres
réalise
génère
héberge
relie
issue de
tourne sur
porte
16
1 — N
1 — N
1 — N
1 — N
1 — N
1 — N
1 — N

## Diapositive 18

6.5 DIAGRAMME DE DÉPLOIEMENT
Poste de l'utilisateur
Navigateur Web
(React)
Serveur plateforme (Docker)
Nginx (HTTPS)
API Node.js / Express
MySQL
Redis (files de tâches)
Hôte KVM (Linux)
Agent d'infrastructure
Contrôleur Ryu
Open vSwitch
libvirt / KVM
Machines virtuelles
1
2
3
1 = HTTPS (443) 2 = mTLS vers l'agent 3 = REST vers Ryu, par un proxy mTLS
Dans l'hôte, Ryu pilote Open vSwitch en OpenFlow 1.3, en local uniquement.
17

## Diapositive 19

6.6 DIAGRAMME D'ÉTATS D'UNE OPÉRATION
En attente
Validation
Application
Vérification
Appliquée
Refusée
Retour arrière
Annulée
invalide ou conflit
échec
écart constaté
réussi
Chaque changement de statut est enregistré dans le journal d'audit.
18
Échec
retour impossible

## Diapositive 20

7. CONCEPTION DE LA BASE DE DONNÉES
   | Table | Contenu principal |
   | utilisateurs | Comptes, mot de passe haché, rôle, état, verrouillage |
   | hotes | Hôtes KVM déclarés (nom, adresse, état) |
   | switches | Switchs virtuels (hôte, nom, identifiant OpenFlow, état) |
   | machines | Machines virtuelles (switch, nom, état, ressources, MAC, IP) |
   | liens | Liens entre switchs ou machines |
   | regles_flux | Règles voulues (switch, critères, action, priorité, politique d'origine) |
   | modeles_politiques | Catalogue de modèles et leurs paramètres |
   | operations | Type, cible, statut, auteur, horaires, état précédent, clé unique |
   | alertes | Alertes ouvertes et résolues (type, élément, dates) |
   | journal_audit | Qui, quoi, quand, avant, après |
   L'état voulu est en base ; l'état réel est lu auprès de l'hôte et du contrôleur. Les mesures de trafic sont gardées 24 h dans Redis.
   19

## Diapositive 21

8. CONCEPTION DE LA COMMUNICATION
   8.1 Choix techniques
   API REST en JSON sur HTTPS
   Échanges entre le navigateur et la plateforme : simples, standards, faciles à tester.
   WebSocket
   Le serveur pousse les changements vers l'écran sans que l'utilisateur recharge la page.
   OpenFlow 1.3
   Langage standard entre le contrôleur et les switchs Open vSwitch (connexion TCP).
   HTTPS authentifié (mTLS)
   La plateforme et l'agent se reconnaissent mutuellement par certificats.
   20

## Diapositive 22

8.2 POINTS D'ACCÈS : CONNEXION ET TOPOLOGIE
| Méthode | Route | Rôle minimal | Usage |
| POST | /auth/login | Public | Se connecter |
| POST | /auth/logout | Observateur | Se déconnecter |
| GET | /topology | Observateur | Lire le schéma du réseau |
| POST | /topology/machines | Opérateur | Créer une machine |
| POST | /topology/machines/{id}/start, /stop | Opérateur | Démarrer, arrêter |
| GET | /topology/machines/{id}/console | Opérateur | Accéder à la machine |
| PATCH, DELETE | /topology/machines/{id} | Opérateur | Modifier, supprimer |
| POST | /topology/switches | Opérateur | Créer un switch |
| PATCH, DELETE | /topology/switches/{id} | Opérateur | Modifier, supprimer |
| POST | /topology/links | Opérateur | Créer un lien |
| DELETE | /topology/links/{id} | Opérateur | Supprimer un lien |
21

## Diapositive 23

8.2 POINTS D'ACCÈS : RÈGLES ET SUIVI
| Méthode | Route | Rôle minimal | Usage |
| POST | /flows/preview | Opérateur | Aperçu d'une règle |
| POST | /flows | Opérateur | Appliquer une règle |
| DELETE | /flows/{id} | Opérateur | Retirer une règle |
| GET | /policies/templates | Observateur | Catalogue de modèles |
| POST | /policies/preview, /apply | Opérateur | Prévisualiser, appliquer |
| GET | /operations | Opérateur | Historique des changements |
| GET | /operations/{id}/rollback-preview | Opérateur | Voir l'effet d'une annulation |
| POST | /operations/{id}/rollback | Opérateur | Annuler une modification |
| GET | /metrics, /alerts | Observateur | Trafic et alertes |
| POST | /reconciliation/run | Opérateur | Comparer voulu et réel |
| GET, POST, PATCH, DELETE | /users | Administrateur | Gérer les comptes |
| GET | /audit, /audit/export | Administrateur | Consulter, exporter le journal |
21
Toutes les routes sont préfixées par /api/v1.

## Diapositive 24

8.3 ÉCHANGES ET MESSAGES
Une opération
Identifiant
Type et cible
Paramètres
Statut et auteur
Clé contre les doublons
Une réponse de l'API
Code HTTP clair
Message lisible
Détail de l'erreur
Lien vers l'opération
Événements en direct
topology.changed
metrics.updated
alert.raised
alert.cleared
operation.updated
22

## Diapositive 25

9. CONCEPTION DE L'INTERFACE WEB
   9.1 Objectifs
   Visualiser
   Un schéma du réseau en direct, avec l'état de chaque élément.
   Contrôler
   Créer, modifier et annuler sans ligne de commande, dans une interface en français.
   Superviser
   Suivre le trafic et recevoir les alertes.
   Auditer
   Retrouver qui a fait quoi et quand.
   23

## Diapositive 26

9.2 ARCHITECTURE WEB
Backend : API REST
Express (TypeScript) expose les fonctions de la plateforme en HTTPS et diffuse les événements par WebSocket.
Frontend : application React
React, TypeScript, Vite et Tailwind CSS. React Flow dessine le schéma et permet de relier les éléments par glisser-déposer.
La session repose sur un cookie httpOnly : aucun jeton n'est conservé dans le stockage du navigateur.
24

## Diapositive 27

9.3 ÉCRANS PRINCIPAUX
Connexion
Identifiant et mot de passe, messages d'erreur clairs.
Topologie
Schéma éditable, état en couleurs, ajout et accès aux machines.
Règles et modèles
Création de règles, catalogue de modèles, aperçu avant application.
Supervision
Trafic, état des équipements, alertes, filtres par période.
Utilisateurs
Comptes et rôles, réservé à l'administrateur.
Journal
Filtres, détail avant et après, export.
25
Historique
Changements passés, aperçu et annulation.

## Diapositive 28

10. CONCEPTION DE LA SÉCURITÉ (1/2)
    Authentification
    Mots de passe hachés, JWT en cookie httpOnly, blocage après 5 échecs, anti-CSRF.
    Droits par rôle
    Observateur, opérateur, administrateur : vérifiés à chaque requête.
    Échanges chiffrés
    HTTPS partout, certificats mutuels vers l'agent.
    Entrées contrôlées
    Validation stricte ; aucune commande n'est assemblée par concaténation de texte.
    Secrets protégés
    Variables d'environnement, jamais dans le code ni en clair en base.
    Traçabilité
    Journal d'audit où l'on ne peut qu'ajouter des lignes.
    26

## Diapositive 29

10. CONCEPTION DE LA SÉCURITÉ (2/2)
    1
    Réseau de gestion séparé
    Le trafic d'administration passe par un pont distinct de celui des machines virtuelles.
    2
    Règles protégées
    Refus de toute règle qui touche la gestion, même par un critère trop large.
    3
    Aperçu avant application
    L'utilisateur voit l'effet d'une règle avant de la valider.
    4
    Retour arrière
    L'état précédent est gardé. Si un changement en dépend, on propose d'annuler la suite.
    27

## Diapositive 30

11. CHOIX TECHNOLOGIQUES (1/2)
    KVM / libvirt
    Virtualisation imposée ; libvirt offre une interface simple pour créer et piloter les machines.
    Open vSwitch
    Switch virtuel imposé, compatible OpenFlow et pilotable par commandes.
    OpenFlow 1.3
    Langage standard, bien pris en charge par Open vSwitch et Ryu.
    Ryu
    Contrôleur Python simple, mais plus maintenu : version figée ; os-ken en solution de repli.
    Node.js, Express, TypeScript
    Technologies déjà maîtrisées ; bien adaptées aux nombreux échanges réseau.
    React, Vite, Tailwind CSS
    Interface dynamique et rapide à construire ; React Flow pour le schéma.
    28

## Diapositive 31

11. CHOIX TECHNOLOGIQUES (2/2)
    MySQL et Sequelize
    Base relationnelle fiable pour l'état voulu, les comptes et le journal.
    Redis et BullMQ
    File de tâches pour les opérations longues, comme la création d'une machine.
    Python (agent)
    Bibliothèques libvirt et Open vSwitch disponibles nativement.
    Docker Compose
    Lance toute la plateforme avec une seule commande.
    Linux (Debian ou Ubuntu)
    Système natif de KVM et d'Open vSwitch.
    Git et VS Code
    Suivi des versions et environnement de développement.
    29

## Diapositive 32

12. PACKAGING ET DÉPLOIEMENT
    La plateforme est livrée sous forme de conteneurs, et l'hôte KVM reçoit un script d'installation.
    Images Docker
    API et worker, interface (Nginx), MySQL et Redis.
    Fichier docker-compose
    Démarre l'ensemble avec une commande.
    Script d'installation de l'hôte
    KVM/libvirt, Open vSwitch, Ryu et agent.
    Configuration et guide
    Fichier de paramètres et guide pas à pas.
    30

## Diapositive 33

12. STRATÉGIE DE TESTS
    Tests unitaires
    Modules de l'API et traduction des modèles en règles.
    Tests d'intégration
    API, base de données, agent et Ryu sur un petit réseau de test.
    Scénarios de recette
    Les 9 cas d'utilisation ; une modification appliquée en moins de 5 s.
    Tests de sécurité
    Droits par rôle, saisies malveillantes, sessions.
    31

## Diapositive 34

13. CONCLUSION
    Ce cahier de conception définit une solution robuste, modulaire et sécurisée, qui répond aux besoins identifiés dans la phase d'analyse. Il constitue une base solide pour la phase de développement, de tests et de déploiement de la plateforme Web SDN.
    Modulaire
    Des composants indépendants.
    Fiable
    Changements vérifiés et annulables.
    Sécurisé
    Accès contrôlés, actions tracées.
    32
