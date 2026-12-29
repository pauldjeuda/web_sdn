# Cahier_des_charges_Plateforme_SDN

## Diapositive 1

CAHIER DES CHARGES
Conception, développement et déploiement d'une
Plateforme Web de pilotage de réseaux virtualisés (SDN)
Rédigé par
DJEUDA TCHAPNGA PAUL HERVE
MONGUE YOSSI YVAN RAPHAEL
Octobre 2026
Sous la supervision de  
M. NGUIMBUS Emmanuel

## Diapositive 2

TABLE DES MATIÈRES
I
INTRODUCTION
II
CONTEXTE ET PROBLÉMATIQUE
III
SOLUTION
IV
OBJECTIFS
V
PÉRIMÈTRE FONCTIONNEL
VI
EXIGENCES ET ARCHITECTURE
VII
LIVRABLES
VIII
ÉCHÉANCIER
IX
BUDGET
X
CONCLUSION

## Diapositive 3

INTRODUCTION
Les réseaux sont partout : sites Web, messagerie, services en ligne… tout circule par un réseau d'ordinateurs et d'équipements reliés entre eux.
Le problème : dans un réseau classique, chaque équipement se règle séparément, à la main. Plus le réseau grandit, plus c'est long et risqué.
Une autre approche, le SDN (Software Defined Networking, « réseau piloté par logiciel ») : on commande tout le réseau depuis un seul point central.
Notre projet : construire l'outil Web qui rend ce pilotage simple, visuel et sûr.

## Diapositive 4

DESCRIPTION DU CONTEXTE

## Diapositive 5

DESCRIPTION DU CONTEXTE
1
Réglage manuel
Chaque équipement doit être configuré un par un, souvent en tapant des commandes. C'est long.
2
Risque d'erreurs
Une simple faute de frappe sur un seul équipement peut couper toute une partie du réseau.
3
Peu de souplesse
Ajouter une machine ou changer une règle oblige à refaire le travail sur plusieurs équipements.
4
Pas de vue d'ensemble
Il est difficile de voir d'un coup d'œil comment le réseau est organisé et ce qui s'y passe.

## Diapositive 6

PROBLÉMATIQUE

## Diapositive 7

PROBLÉMATIQUE
Comment permettre à un administrateur de définir et de faire évoluer dynamiquement la topologie et le comportement d'un réseau virtualisé à partir d'une interface Web, sans intervenir directement sur chaque équipement du réseau ?
En termes simples : comment créer et modifier un réseau, depuis une simple page Web, sans régler chaque appareil un par un ?
Topologie = le plan du réseau (quels éléments existent et qui est relié à qui).
Comportement = les règles de circulation (qui a le droit de parler à qui, et comment).

## Diapositive 8

SOLUTION PROPOSÉE

## Diapositive 9

SOLUTION PROPOSÉE
Ce que nous construisons : une plateforme Web SDN, c'est-à-dire un site que l'administrateur ouvre dans son navigateur.
Ce qu'il peut y faire : dessiner son réseau, le régler, le programmer et le surveiller, sans taper de commandes.
Comment : la plateforme s'appuie sur un contrôleur SDN central qui transmet les ordres aux switchs virtuels.
Pour qui : des administrateurs, mais aussi des étudiants ou des débutants peu familiers avec les lignes de commandes.

## Diapositive 10

COMMENT ÇA MARCHE
Administrateur

1. Utilise une page Web, sans ligne de commande.
   Plateforme Web
2. Reçoit la demande, la vérifie et l'enregistre.
   Contrôleur SDN
3. Traduit la demande en ordres OpenFlow.
   Réseau virtualisé
4. Machines KVM reliées par des switchs Open vSwitch.
   L'administrateur ne parle qu'à la plateforme : le reste se fait automatiquement.

## Diapositive 11

OBJECTIFS

## Diapositive 12

OBJECTIF GÉNÉRAL
Développer une plateforme Web SDN permettant de visualiser, configurer, programmer et superviser dynamiquement un réseau virtualisé à travers un contrôleur centralisé.
Visualiser
Voir le plan du réseau et son état.
Configurer
Régler le réseau depuis la page Web.
Programmer
Définir des règles de circulation.
Superviser
Suivre le trafic et les pannes.

## Diapositive 13

OBJECTIFS SPÉCIFIQUES
1
Créer le réseau
Ajouter, relier et supprimer machines et switchs virtuels.
2
Voir le réseau
Afficher le plan en direct, avec l'état de chaque élément.
3
Régler le comportement
Décider qui peut parler à qui, sans toucher aux équipements.
4
Programmer
Appliquer des règles OpenFlow et des modèles prêts à l'emploi.
5
Superviser
Suivre le trafic, repérer les pannes, garder un historique.
6
Protéger
Réserver l'accès aux personnes autorisées et tracer chaque action.

## Diapositive 14

PÉRIMÈTRE FONCTIONNEL

## Diapositive 15

FONCTIONNALITÉS ATTENDUES
Créer, modifier et supprimer machines virtuelles, switchs et liens.
Afficher le plan du réseau en temps réel.
Créer et modifier des règles de circulation (flux OpenFlow).
Appliquer des modèles prêts à l'emploi : isolation, pare-feu simple, limitation de débit.
Superviser le trafic, l'état des éléments et les pannes.
Gérer les comptes et les droits d'accès.
Journaliser toutes les actions.
Exemple concret
L'administrateur ajoute trois machines, les relie à un switch, vérifie qu'elles communiquent, puis en isole une en un clic.

## Diapositive 16

HORS PÉRIMÈTRE
Réseaux physiques
Le projet ne gère pas de vrais câbles ni de vrais routeurs : uniquement un réseau virtuel.
Nouveau contrôleur
Nous utilisons un contrôleur SDN existant, nous n'en créons pas un nouveau.
Grande échelle
Le projet vise un réseau de taille raisonnable sur un ordinateur, pas un opérateur télécom.
Mise en production
Il s'agit d'une plateforme fonctionnelle de démonstration, pas d'un service commercial.

## Diapositive 17

5. EXIGENCES NON-FONCTIONNELLES — SÉCURITÉ
   Connexion sécurisée : identifiant et mot de passe, session protégée.
   Droits par rôle : administrateur, opérateur ou lecteur.
   Échanges chiffrés : les composants communiquent de façon protégée (HTTPS/TLS).
   Journal d'audit : qui a fait quoi, et quand.
   Saisies vérifiées : on refuse les règles dangereuses ou mal écrites.

## Diapositive 18

5. EXIGENCES NON-FONCTIONNELLES — QUALITÉ
   Rapidité
   Une modification s'applique en moins de 5 secondes ; l'affichage se met à jour en continu.
   Fiabilité
   Si la plateforme s'arrête, le réseau déjà réglé continue de fonctionner. Retour en arrière possible.
   Simplicité
   Utilisable sans connaître les commandes, avec une interface claire en français.

## Diapositive 19

6. ARCHITECTURE — TECHNOLOGIES UTILISÉES
   | Technologie | À quoi elle sert |
   | KVM | Crée les machines virtuelles |
   | Linux Networking | Fournit les outils réseau de base |
   | Open vSwitch | Switch virtuel qui relie les machines |
   | OpenFlow | Langage pour donner des ordres aux switchs |
   | Contrôleur SDN (ex. Ryu) | Cerveau central qui pilote les switchs |
   | Web / API (Node.js, React) | Site de pilotage et échanges avec le contrôleur |
   | Base de données | Mémorise le réseau voulu, les règles et les actions |

## Diapositive 20

6. ARCHITECTURE — LES 4 COUCHES
   1 Interface Web
   ce que voit l'administrateur
   2 API et logique de la plateforme
   vérifie, enregistre, décide
   3 Contrôleur SDN (OpenFlow)
   envoie les ordres aux switchs
   4 Réseau virtualisé (KVM + Open vSwitch)
   les machines et leurs liaisons

## Diapositive 21

7. LIVRABLES
   Cahier des charges : ce document, qui explique ce que l'on construit et pourquoi.
   Cahier d'analyse : les besoins détaillés et les cas d'utilisation.
   Cahier de conception : le plan technique (architecture, base de données, API).
   Plateforme fonctionnelle : l'application Web avec son interface graphique.
   Guide d'installation et d'utilisation : comment la mettre en route et s'en servir.

## Diapositive 22

8. ÉCHÉANCIER
   Planning indicatif sur 7 semaines
   S1
   S2
   S3
   S4
   S5
   S6
   S7
   Analyse des besoins
   Cahier d'analyse
   Cahier de conception
   Mise en œuvre (développement)
   Tests, correction et clôture
   Phase 1 (S1–S3) : conception, architecture et planification
   Phase 2 (S4–S6) : développement et intégration
   Phase 3 (S7) : validation, optimisation et clôture

## Diapositive 23

RISQUES ET CONTRAINTES
Matériel adapté
KVM demande un ordinateur compatible avec la virtualisation : à vérifier dès la semaine 1.
Règle erronée
Une mauvaise règle peut couper le réseau : aperçu avant application et retour en arrière.
Trop de fonctions
Le temps est limité : on construit d'abord le socle, puis les options.
Plan différent du réel
Ce qui est affiché peut différer du réseau réel : comparaison régulière des deux.

## Diapositive 24

BUDGÉTISATION

## Diapositive 25

RESSOURCES NÉCESSAIRES — MATÉRIELLES
| Outils | Quantité | Description | Montant (FCFA) |
| Ordinateur portable | 2 | Linux, 16 Go de RAM, virtualisation | 600 000 (300 000 x 2) |
| Box internet | 1 | Box MTN | 25 000 |
| Forfait internet | 2 | Connexion mensuelle | 50 000 |
Montants estimatifs, à ajuster selon les prix réels.

## Diapositive 26

RESSOURCES NÉCESSAIRES — HUMAINES
| Employés | Salaire (mois) | Durée | Coût (FCFA) |
| Développeur front | 75 000 | 2 mois | 150 000 |
| Administrateur système | 150 000 | 2 mois | 300 000 |
| Testeur | 75 000 | 2 mois | 150 000 |

## Diapositive 27

RÉCAPITULATIF DU BUDGET
| Ressources | Coût (FCFA) |
| Développeur front | 150 000 |
| Administrateur système | 300 000 |
| Testeur | 150 000 |
| Ressources matérielles | 625 000 |
| Forfait internet | 50 000 |
| TOTAL | 1 275 000 |

## Diapositive 28

CONCLUSION
Ce projet répond à un besoin concret : rendre le pilotage d'un réseau virtualisé accessible à tous, depuis une simple page Web. Il pose aussi une base solide pour de futures évolutions (plusieurs ordinateurs hôtes, autres contrôleurs, règles plus avancées).
Simple
Une interface claire, sans lignes de commandes.
Centralisé
Un seul point pour tout le réseau.
Sécurisé
Accès contrôlés et actions tracées.

## Diapositive 29

Merci
POUR VOTRE AIMABLE ATTENTION
