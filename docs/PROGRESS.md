# Avancement

## 11 novembre 2026

### Réalisé en mode simulé

- Monorepo TypeScript, configuration locale ignorée par Git, migrations MySQL, seed de démonstration et déploiement Compose.
- Socle partagé de validation réseau : CIDR, règles, conflits, protection du réseau de gestion, cookies OpenFlow et calcul de connectivité.
- API Express avec sessions JWT RS256, argon2id, CSRF, limitation de connexion, rôles et gestion de comptes.
- Journal append-only protégé par déclencheurs MySQL, chaînage par empreintes et vérification avec compatibilité des anciennes dates tronquées.
- File BullMQ et worker simulé pour créer/démarrer/arrêter des machines, appliquer l’isolation, vérifier la connectivité et compenser un échec.
- Interface française : connexion et changement initial du mot de passe, tableau de bord, topologie, machines, modèles d’isolation, opérations, utilisateurs et audit.
- Supervision simulée : débit calculé depuis les compteurs de ports, historique Redis d’une heure, alertes temporaires de switch/lien/VM et page de monitoring.
- Réconciliation : détection périodique en lecture seule par défaut, comparaison des switchs, machines, liens inter-switchs et flux gérés; rapport Redis, alerte de dérive, réparation manuelle de machines/flux et reprise des règles après redémarrage du contrôleur.
- Flux WebSocket `/ws` authentifié par cookie de session, origine autorisée, revérification périodique des sessions et filtrage des événements par rôle.
- Simulateur de contrôleur/agent, dont inspection avec identifiants, injection de pannes et probe réseau.
- Parcours Playwright : vérifie l’historique, l’accès WebSocket, les alertes switch/VM, crée une machine, vérifie la connectivité, applique puis annule l’isolation, teste la compensation, la resynchronisation après redémarrage du contrôleur, la réparation d’une dérive et l’audit.

### Vérifications effectuées

- `npm run check` : lint, TypeScript et tests Vitest réussis (5 tests unitaires).
- `docker compose up --build -d` : services compilés, migrations et seed terminés ; API saine sur `http://localhost:8080/api/v1/health`.
- `docker compose up --build -d` : reconstruction complète réussie ; API saine et services de la pile en fonctionnement.
- `npm run e2e` : 1 scénario Playwright réussi (38 s) sur la pile Compose simulée, y compris l’alerte et le WebSocket.
- Tests Python : agent 4/4 et Ryu 2/2 avec FakeRunner/faux messages ; Ruff passe et `mypy --strict sdn_agent` passe. L’exécution locale utilise Python 3.14, les versions cibles 3.12 et 3.9–3.10 n’étaient pas installées.
- Le test E2E a enregistré le nouveau mot de passe du compte de démonstration dans `.env` sous `E2E_ADMIN_PASSWORD`. Ne pas publier cette valeur.

### Périmètre restant

La plateforme n’atteint pas encore la définition de « terminé » du prompt. Les détails sont dans [`traceability.md`](traceability.md) et [`PENDING-REAL-ENV.md`](PENDING-REAL-ENV.md). En particulier, restent à compléter : la matrice complète des routes et tests de sécurité, les workflows CRUD de topologie et de règles, les autres modèles de politiques, la correction des écarts switch/lien, les métriques détaillées par port/lien, l’ensemble des alertes prescrites, les tests de contrat exhaustifs, ainsi que les tests de performance et de couverture.

Les composants libvirt/OVS/Ryu n’ont pas été validés sur un hôte réel. Ne pas basculer `INFRA_MODE=real` avant les vérifications du runbook.

## 17 décembre 2026 — Phase 0 (base saine)

Voir [`phases/00.md`](phases/00.md). e2e vert sur pile native après correction du simulateur ; `npm audit` à 0 ; cahiers extraits dans `docs/cahiers/`. Docker non revérifié dans cet environnement (proxy TLS).

## 17 décembre 2026 — Phase 1 (sécurité)

Voir [`phases/01.md`](phases/01.md). Registre de routes et matrice rôle × route, verrouillage, limitation de débit, RG5, HTTPS/HSTS, 43 tests d'intégration verts sur pile native, e2e vert en HTTPS.

## 17 décembre 2026 — Phase 2 (alignement sur le cahier)

Voir [`phases/02.md`](phases/02.md). Machine d'états des opérations, verrous Redis sûrs, Idempotency-Key uniforme, alertes persistantes, rétention 24 h, routes du cahier avec alias, contrat OpenAPI généré. 62 tests d'intégration, 26 tests unitaires et e2e verts sur pile native.

## 17 décembre 2026 — Phase 3 (topologie CU4)

Voir [`phases/03.md`](phases/03.md). CRUD switchs/liens/machines avec compensation, allocation IP/MAC sans collision, carte React Flow, console (factice en simulé, ticket + pont WS pour le réel). 74 tests d'intégration, 44 unitaires et 2 scénarios e2e verts sur pile native.

## 17 décembre 2026 — Phase 4 (règles de circulation CU5)

Voir [`phases/04.md`](phases/04.md). CRUD des règles, aperçu d'impact, conflits et avertissements à acquitter, application/retrait par opération avec compensation, formulaire guidé. 87 tests d'intégration, 44 unitaires et 3 scénarios e2e verts sur pile native.

## 17 décembre 2026 — Phase 5 (modèles de politiques CU6)

Voir [`phases/05.md`](phases/05.md). Catalogue en base, isolation (totale/groupe inter-switchs), pare-feu simple, limitation de débit (meters), retrait et retour arrière, interface à onglets. 98 tests d’intégration, 50 unitaires, 4 e2e verts. Plusieurs défauts de fond corrigés (groupe inter-switchs, sonde TCP, état des switchs, brouillons orphelins).

## 18 décembre 2026 — Phase 6 (retour arrière CU7)

Voir [`phases/06.md`](phases/06.md). Annulation de tous les types d'opérations par opération inverse, aperçu, cascade confirmée, vérification. 109 tests d'intégration, 50 unitaires, 5 e2e verts.

## 18 décembre 2026 — Phase 7 (supervision CU2/CU3)

Voir [`phases/07.md`](phases/07.md). Topologie poussée en direct, débits par port et par lien, suppression de toutes les données factices de l'interface. 115 tests d'intégration, 53 unitaires, 6 e2e verts.

## 21 décembre 2026 — Phase 8 (comptes et journal CU9)

Voir [`phases/08.md`](phases/08.md). Suppression de compte, dernier administrateur protégé, mot de passe initial à usage unique, réinitialisation, journal filtrable, export CSV/JSON signé, tests de falsification, connexions réussies exclues de la limitation. 127 tests d'intégration, 63 unitaires, 7 e2e verts.

## 21 décembre 2026 — Phase 9 (réconciliation complète CU8)

Voir [`phases/09.md`](phases/09.md). Réparation des switchs, liens, machines et flux, éléments non gérés jamais modifiés, correction ciblée, réapplication d’une règle, historique, nouvelles pannes du simulateur. 136 tests d’intégration, 63 unitaires, 8 e2e verts.

## 21 décembre 2026 — Phase 10 (mode réel)

Voir [`phases/10.md`](phases/10.md). Agent et contrôleur os-ken réécrits, mTLS, scripts d'installation et unités systemd, laboratoire avec un vrai Open vSwitch (espace utilisateur) : 7 scénarios réels verts. libvirt/KVM et datapath noyau restent **NON VALIDÉS EN ENVIRONNEMENT RÉEL**.

## 21 décembre 2026 — Phase 11 (qualité)

Voir [`phases/11.md`](phases/11.md). Alias de routes supprimés, accessibilité WCAG 2.1 AA vérifiée par axe, tests de performance, campagnes rejouables, tests e2e stabilisés, audit des dépendances en CI. 138 tests d’intégration, 69 unitaires, 9 e2e verts.

## 21 décembre 2026 — Phase 12 (livrables finaux)

Voir [`phases/12.md`](phases/12.md). Recette réelle pas à pas, script de démonstration, cibles `make`. Reste à exécuter la recette sur un hôte KVM + Open vSwitch.

## 27 décembre 2026 — Phase 14 (ressources annexes, sans ligne de commande)

Voir [`phases/14.md`](phases/14.md). Page Ressources, service privilégié à catalogue fermé, paquet autonome qui se configure seul, premier administrateur créé dans l'interface. Installation testée par `apt` sous systemd ; KVM reste à valider sur un hôte réel.

## 27 décembre 2026 — Phase 15 (interface et éditeur 3D)

Voir [`phases/15.md`](phases/15.md). Nouveau thème, accueil refait, topologie construite par glisser-déposer d’icônes 3D.

## 29 décembre 2026 — Correctifs du mode réel (non validés sur KVM)

- L'agent crée une image NoCloud par VM avec le MAC et l'adresse IPv4 `/24`, un compte `sdn` et un mot de passe aléatoire conservé en mode `0600`. L'ISO est attachée en disque virtio en lecture seule et supprimée avec la VM. `sudo sdnctl vm-password` affiche le mot de passe.
- Les dossiers des images et disques sont détenus par `sdnagent`, partagés en lecture/exécution avec le groupe QEMU (`2750`) ; les fichiers disque conservent l'écriture de groupe nécessaire à QEMU.
- Le XML libvirt active ACPI, ajoute une console VNC liée à `127.0.0.1` et une carte VGA. L'agent expose le relais binaire VNC sous authentification Bearer; le proxy API envoie le certificat client mTLS.
- Les routes de `app.ts` sont réparties par domaine (authentification, supervision, machines, simulateur, utilisateurs et opérations). Prettier a reformatté 208 fichiers dans ce checkout; les artefacts OpenAPI restent gérés par leur générateur.
- Vérifications locales : `npm ci` réussi (0 vulnérabilité), `npm run lint`, `npm run typecheck`, Prettier et les tests ciblés console/configuration/OpenAPI (11/11) réussis. `npm audit --audit-level=low` : 0 vulnérabilité.
- `npm run check` : 80 tests réussis, 6 ignorés, 3 échecs et 2 erreurs dans `adapter-client.test.ts` et `resources.test.ts` sous Windows (Bash/WSL absent, chemins Linux et sockets Unix). Ces mêmes limites étaient présentes à l'état de référence. `npm run package:deb` est bloqué par WSL non installé.
- Les tests Python, Ruff et mypy n'ont pas pu être lancés : l'environnement ne contient que Python 3.14, alors que les services exigent Python 3.12, et les outils Python sont absents. `py_compile` des fichiers agent modifiés a réussi.
- La recette KVM, `npm run test:int` et `npm run e2e` n'ont pas été lancés : aucun hôte KVM n'est disponible et la plateforme n'a pas été démarrée. Le mode réel reste **NON VALIDÉ EN ENVIRONNEMENT RÉEL**.
