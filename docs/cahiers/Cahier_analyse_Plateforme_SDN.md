# Cahier_analyse_Plateforme_SDN


## Diapositive 1

CAHIER D'ANALYSE
Conception, développement et déploiement d'une
Plateforme Web de pilotage de réseaux virtualisés (SDN)
Rédigé par
DJEUDA TCHAPNGA PAUL HERVE
DZOUAKEU FESSI EMMANUELLA CINDY 
MONGUE YOSSI YVAN RAPHAEL 
Octobre 2026

## Diapositive 2

TABLE DES MATIÈRES
01
INTRODUCTION
02
DESCRIPTION DU CONTEXTE
03
BESOINS FONCTIONNELS
04
BESOINS NON FONCTIONNELS
05
ACTEURS ET RÔLES
06
DIAGRAMME DE CAS D'UTILISATION
07
DESCRIPTION DES CAS D'UTILISATION
08
CONTRAINTES TECHNIQUES
09
CONCLUSION

## Diapositive 3

I. INTRODUCTION
Ce document présente l'analyse du projet de plateforme Web SDN. Il explique, ce que le système doit faire, qui l'utilise et dans quelles limites techniques il fonctionne. Il sert de pont entre le cahier des charges (le « quoi et pourquoi ») et le cahier de conception (le « comment »).
Dans ce document
Les besoins du système
Les personnes qui l'utilisent
Les scénarios d'utilisation
Les contraintes techniques

## Diapositive 4

II. DESCRIPTION DU CONTEXTE
Dans un réseau classique, chaque équipement est réglé séparément, souvent en tapant des commandes. C'est long, source d'erreurs, et il est difficile d'avoir une vue d'ensemble.
Le SDN (Software Defined Networking) change cette logique : un contrôleur central donne les ordres à tous les équipements. La plateforme étudiée ajoute une interface Web, qui permet de créer le réseau virtuel et de le piloter sans ligne de commande.
À retenir
Un seul point de pilotage. Un réseau 100 % virtuel . Un langage commun, OpenFlow, pour les ordres.

## Diapositive 5

III. BESOINS FONCTIONNELS (1/2)
1
Authentification
Connexion par identifiant et mot de passe, session sécurisée.
2
Gestion des rôles
Droits différents selon le rôle : observateur, opérateur, administrateur.
3
Gestion de la topologie
Créer, modifier, supprimer machines, switchs et liens.
4
Visualisation en direct
Schéma du réseau mis à jour en temps réel, avec l'état de chaque élément.
5
Gestion des machines
Démarrer, arrêter et accéder à une machine virtuelle.
6
Règles de circulation
Créer des règles OpenFlow : laisser passer, bloquer, rediriger.

## Diapositive 6

III. BESOINS FONCTIONNELS (2/2)
7
Modèles de politiques
Appliquer des modèles prêts à l'emploi : isolation, pare-feu, limitation de débit.
8
Aperçu et contrôle
Aperçu avant application et détection des conflits entre règles.
9
Retour en arrière
Annuler une modification ou revenir automatiquement en cas d'échec.
10
Supervision
Suivre le trafic, l'état des équipements et recevoir des alertes.
11
Journal d'audit
Enregistrer qui a fait quoi et quand, sans pouvoir modifier ce journal.
12
Resynchronisation
Comparer le réseau voulu et le réseau réel, signaler et corriger les écarts.

## Diapositive 7

IV. BESOINS NON FONCTIONNELS
4.1 Sécurité
Connexion et échanges chiffrés (HTTPS)
Droits limités selon le rôle
Saisies vérifiées, actions journalisées
4.2 Performances
Modification appliquée en moins de 5 s
Schéma rafraîchi en continu
Faible consommation de ressources
4.3 Fiabilité
Le réseau continue si la plateforme s'arrête
Retour en arrière possible
Opérations sans effet en double
4.4 Facilité d'utilisation
Interface claire, en français
Utilisable sans ligne de commande
Messages d'erreur compréhensibles

## Diapositive 8

V. ACTEURS ET RÔLES
Observateur ( visiteur )
Consulte le schéma et la supervision
Ne peut rien modifier
Opérateur ( User )
Tout ce que fait l'observateur
Modifie la topologie et les règles
Annule une modification
Administrateur
Tout ce que fait l'opérateur
Gère les comptes et les droits
Consulte le journal d'audit
Contrôleur SDN (acteur système)
Reçoit les règles et les installe sur les switchs.
Hyperviseur KVM / Open vSwitch (acteur système)
Crée les machines et les switchs virtuels.

## Diapositive 9

QUI A LE DROIT DE FAIRE QUOI
| Cas d'utilisation | Observateur | Opérateur | Administrateur |
| CU1 S'authentifier | Oui | Oui | Oui |
| CU2 Visualiser la topologie | Oui | Oui | Oui |
| CU3 Superviser le réseau | Oui | Oui | Oui |
| CU4 Gérer la topologie | Non | Oui | Oui |
| CU5 Définir une règle | Non | Oui | Oui |
| CU6 Appliquer un modèle | Non | Oui | Oui |
| CU7 Annuler une modification | Non | Oui | Oui |
| CU8 Gérer les utilisateurs | Non | Non | Oui |
| CU9 Consulter le journal | Non | Non | Oui |

## Diapositive 10

VI. DIAGRAMME DE CAS D'UTILISATION
Plateforme Web SDN
CU1 · S'authentifier
CU2 · Visualiser la topologie
CU3 · Superviser le réseau
CU4 · Gérer la topologie
CU5 · Définir une règle
CU6 · Appliquer un modèle
CU7 · Annuler une modification
CU8 · Gérer les utilisateurs
CU9 · Consulter le journal
Observateur
Opérateur
Administrateur
Hyperviseur KVM 
Contrôleur SDN
_Notes_: les traits interrompus (pointillés) représentent des interactions avec des acteurs secondaires (ou systèmes externes) qui sont sollicités par le système principal pour exécuter une tâche.

## Diapositive 11

VII. DESCRIPTION DES CAS D'UTILISATION
CU1 : S'authentifier
Acteur : Observateur, Opérateur, Administrateur
Description : L'utilisateur prouve son identité pour accéder à la plateforme avec les droits de son rôle.
Précondition : Le compte existe et est actif.
Postcondition : Une session sécurisée est ouverte et la connexion est enregistrée.
Scénario nominal
L'utilisateur ouvre la page de connexion.
Il saisit son identifiant et son mot de passe.
La plateforme vérifie ces informations.
Elle ouvre la session et affiche l'écran adapté à son rôle.
Si problème : Identifiants faux : accès refusé et tentative notée ; après 5 échecs, compte bloqué quelques minutes.

## Diapositive 12

VII. DESCRIPTION DES CAS D'UTILISATION
CU2 : Visualiser la topologie
Acteur : Tous les utilisateurs connectés
Description : Afficher le réseau sous forme de schéma : machines, switchs, liens et leur état (actif ou en panne).
Précondition : L'utilisateur est connecté.
Postcondition : Le schéma à jour est affiché, sans rien modifier au réseau.
Scénario nominal
L'utilisateur ouvre l'écran « Topologie ».
La plateforme lit l'état réel du réseau.
Le schéma s'affiche avec des couleurs d'état.
Il se met à jour tout seul à chaque changement.
Si problème : Contrôleur injoignable : dernier état connu affiché, avec un message d'alerte.

## Diapositive 13

VII. DESCRIPTION DES CAS D'UTILISATION
CU3 : Superviser le réseau
Acteur : Tous les utilisateurs connectés
Description : Suivre le trafic de chaque lien, l'état des équipements et les alertes (lien coupé, switch déconnecté).
Précondition : L'utilisateur est connecté ; le contrôleur fournit ses statistiques.
Postcondition : L'utilisateur connaît l'état du réseau et les alertes en cours.
Scénario nominal
Il ouvre l'écran « Supervision ».
La plateforme collecte régulièrement les statistiques.
Elle affiche les graphiques de trafic et l'état.
Elle signale toute anomalie par une alerte.
L'utilisateur filtre par période ou équipement.

## Diapositive 14

VII. DESCRIPTION DES CAS D'UTILISATION
CU4 : Gérer la topologie
Acteur : Opérateur, Administrateur (systèmes : hyperviseur, Open vSwitch)
Description : Créer, modifier ou supprimer machines, switchs et liens depuis le schéma, sans toucher aux équipements.
Précondition : Droit d'écriture ; l'hôte KVM est joignable.
Postcondition : Le réseau réel correspond au schéma demandé ; l'action est journalisée.
Scénario nominal
Il choisit l'action (ex. ajouter une machine).
Il remplit un formulaire simple.
La plateforme vérifie les données.
Elle crée l'élément avec KVM et Open vSwitch.
Le schéma est mis à jour.
Si problème : Une étape échoue : tout est annulé et un message explique la cause.

## Diapositive 15

VII. DESCRIPTION DES CAS D'UTILISATION
CU5 : Définir une règle de circulation
Acteur : Opérateur, Administrateur (système : contrôleur SDN)
Description : Créer une règle qui dit au switch quoi faire d'un type de trafic : laisser passer, bloquer ou rediriger.
Précondition : Droit d'écriture ; le switch est relié au contrôleur.
Postcondition : La règle est active sur le switch et enregistrée.
Scénario nominal
Il choisit le switch concerné.
Il décrit la règle : qui, vers qui, que faire.
La plateforme montre un aperçu et cherche les conflits.
L'utilisateur confirme.
Le contrôleur installe la règle (OpenFlow).
Si problème : Conflit ou règle dangereuse (coupe la gestion) : refus avec explication.

## Diapositive 16

VII. DESCRIPTION DES CAS D'UTILISATION
CU6 : Appliquer un modèle de politique
Acteur : Opérateur, Administrateur (système : contrôleur SDN)
Description : Appliquer un ensemble de règles prêt à l'emploi : isolation de machines, pare-feu simple, limitation de débit.
Précondition : Droit d'écriture ; les machines visées existent.
Postcondition : Les règles du modèle sont actives et peuvent être annulées.
Scénario nominal
Il choisit un modèle dans le catalogue.
Il indique les machines concernées.
La plateforme crée les règles et montre un aperçu.
Après confirmation, le contrôleur les applique.
Elle vérifie que le résultat attendu est obtenu.
Si problème : Vérification échouée : retour automatique à l'état précédent.

## Diapositive 17

VII. DESCRIPTION DES CAS D'UTILISATION
CU7 : Annuler une modification
Acteur : Opérateur, Administrateur
Description : Revenir à l'état du réseau avant une modification récente, en cas d'erreur ou de comportement inattendu.
Précondition : Une modification récente figure dans l'historique.
Postcondition : Le réseau est revenu à l'état précédent ; l'annulation est journalisée.
Scénario nominal
Il ouvre l'historique des modifications.
Il choisit celle à annuler.
La plateforme montre ce qui va changer.
Après confirmation, elle rétablit l'état précédent.
Elle vérifie le résultat.
Si problème : Une modification ultérieure en dépend : on propose d'annuler aussi la suite.

## Diapositive 18

VII. DESCRIPTION DES CAS D'UTILISATION
CU8 : Gérer les utilisateurs et les droits
Acteur : Administrateur
Description : Créer des comptes, attribuer un rôle (observateur, opérateur, administrateur), désactiver ou supprimer un compte.
Précondition : Connecté en tant qu'administrateur.
Postcondition : Comptes et droits à jour ; le changement est journalisé.
Scénario nominal
Il ouvre l'écran « Utilisateurs ».
Il crée un compte ou en choisit un.
Il attribue un rôle.
Il valide.
Les droits s'appliquent à la prochaine connexion.
Si problème : Impossible de supprimer le dernier administrateur.

## Diapositive 19

VII. DESCRIPTION DES CAS D'UTILISATION
CU9 : Consulter le journal d'audit
Acteur : Administrateur
Description : Retrouver qui a fait quoi et quand : connexions, modifications du réseau, annulations.
Précondition : Connecté en administrateur ; la journalisation est active.
Postcondition : Le journal est consulté ou exporté, sans pouvoir être modifié.
Scénario nominal
Il ouvre l'écran « Journal ».
Il filtre par date, utilisateur ou type d'action.
Il consulte le détail (avant et après).
Il exporte le journal si besoin.

## Diapositive 20

RÈGLES DE GESTION
RG1 : Tout accès à la plateforme exige une connexion.
RG2 : Chaque action n'est permise que si le rôle l'autorise.
RG3 : Toute modification est vérifiée avant, puis contrôlée après application.
RG4 : Si une étape échoue, le réseau revient à son état précédent.
RG5 : Une règle qui couperait l'accès de gestion est refusée.
RG6 : Toute action est inscrite dans un journal non modifiable.
RG7 : Le schéma affiché doit correspondre au réseau réel ; tout écart est signalé.
RG8 : Deux modifications simultanées sur un même élément sont interdites.

## Diapositive 21

VIII. CONTRAINTES TECHNIQUES
Système d'exploitation
Linux récent (Debian ou Ubuntu) sur l'hôte qui exécute KVM.
Matériel
Processeur avec virtualisation (VT-x ou AMD-V) et 16 Go de mémoire conseillés.
Outils obligatoires
KVM/libvirt, Open vSwitch, OpenFlow 1.3 et un contrôleur SDN (ex. Ryu).
Réseau
Réseau de gestion séparé du réseau des machines virtuelles.

## Diapositive 22

IX. CONCLUSION
La plateforme Web SDN répond à un besoin concret : créer et piloter un réseau virtualisé depuis une simple page Web, sans régler chaque équipement. Ce cahier d'analyse précise ce que le système doit faire, pour qui et sous quelles contraintes. Il servira de base à la phase de conception détaillée, puis au développement.
Simple
Une interface claire, sans commandes.
Centralisé
Un seul point de pilotage.
Sûr
Droits, vérifications et journal.
