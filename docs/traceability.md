# Traçabilité

État au 17 décembre 2026 (mis à jour en phase 1 pour BF1, BF2, RG1, RG2, RG5, RG6). « Partiel » signifie que le socle ou un parcours représentatif existe, sans couvrir toute l’exigence du prompt.

| Exigence | Fichiers principaux | État et vérification |
|---|---|---|
| BF1 Authentification | `apps/api/src/app.ts`, `apps/api/src/access.ts`, `apps/api/src/ratelimit.ts` | Fait côté API (phase 1) : JWT RS256, argon2id, cookies, CSRF, verrouillage avant mot de passe, limitation par IP/compte, révocation de session. Tests : `auth.int.test.ts`. Renouvellement glissant de session non fait. |
| BF2 Rôles | `apps/api/src/access.ts`, `apps/web/src/App.tsx` | Fait côté API (phase 1) : registre unique, matrice rôle × route testée (`access.int.test.ts`). Masquage des actions par rôle dans l'interface non testé (phase 11). |
| BF3 Topologie | `apps/api/src/app.ts`, `services/simulator/src/server.ts` | Partiel : lecture comparant état voulu et observé. CRUD complet des hôtes, switches et liens à faire. |
| BF4 Visualisation en direct | `apps/web/src/App.tsx`, `apps/api/src/server.ts`, `apps/api/src/events.ts` | Partiel : SVG local, rafraîchissement périodique et événements WebSocket authentifiés pour métriques, alertes, topologie et opérations. React Flow et édition du graphe restent à faire. |
| BF5 Machines | `apps/api/src/app.ts`, `apps/api/src/worker.ts`, `services/simulator/src/server.ts` | Partiel : création, démarrage, arrêt et probe simulés ; la console retourne 409 en mode simulé. Console noVNC réelle et scénarios d’erreur supplémentaires à faire. |
| BF6 Règles OpenFlow | `packages/netmodel/src`, `apps/api/src/worker.ts` | Fait en phase 4 (CU5) : CRUD, brouillon/application/retrait par opération, UI guidée, tests `CU5 …` ; reste le retour arrière complet (phase 6) et la réapplication des règles désynchronisées (phase 9). |
| BF7 Modèles | `packages/netmodel/src/templates`, `apps/api/src/policies-routes.ts`, `apps/web/src/PoliciesPage.tsx` | Fait en phase 5 (CU6) : isolation (totale/groupe), pare-feu simple, limitation de débit (meters), catalogue en base, retrait/retour arrière, UI ; meters et pare-feu **non validés en environnement réel**. |
| BF8 Aperçu et contrôle (modèles : phase 5) | `apps/api/src/flows-routes.ts`, `apps/api/src/app.ts`, `packages/netmodel/src/conflicts.ts`, `packages/netmodel/src/reachability.ts` | Partiel : aperçu d’isolation, impact de connectivité, protection de gestion et conflits de règles ; tables exhaustives de cas et contrôles de tous les modèles à faire. |
| BF9 Retour arrière | `apps/api/src/app.ts`, `apps/api/src/worker.ts` | Partiel : aperçu et retour arrière pour l’application d’une politique ; restauration générale, annulation en cascade et échec de compensation à tester/compléter. |
| BF10 Supervision | `apps/api/src/monitoring.ts`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/web/src/App.tsx` | Partiel : échantillonnage 15 s des compteurs de ports, historique Redis d’une heure, alertes temporaires de switch/lien/VM, écran de supervision et flux WebSocket par rôle. Vérifié sur simulateur; séries par port/lien, compteurs réels et autres alertes restent à compléter. |
| BF11 Audit | `apps/api/src/audit.ts`, `apps/api/src/migrate.ts`, `docker/mysql/001-schema.sql` | Partiel : journal append-only, déclencheurs, privilèges MySQL et vérification de chaîne ; tests de sécurité de modification et de falsification à faire. Parcours E2E de vérification réussi. |
| BF12 Resynchronisation | `apps/api/src/reconciliation.ts`, `apps/api/src/app.ts`, `apps/api/src/worker.ts`, `apps/api/src/flows-routes.ts`, `apps/web/src/App.tsx`, `apps/web/src/FlowsPage.tsx` | Simulé : détection et réparation des switchs, liens, machines et flux gérés, éléments non gérés signalés sans modification, correction ciblée, réapplication d’une règle, historique. Tests `CU8 …` (`reconciliation.int.test.ts`, `reconciliation.spec.mjs`). Réparation sur OVS/libvirt réels **NON VALIDÉ EN ENVIRONNEMENT RÉEL**. |
| CU1–CU9 | `apps/web/src/App.tsx`, `apps/api/src/app.ts` | Partiel : certaines pages et le parcours E2E machine/isolation/annulation sont fonctionnels ; tous les parcours utilisateur du prompt ne sont pas couverts. |
| RG1–RG8 | `apps/api/src/app.ts`, `apps/api/src/access.ts`, `apps/api/src/worker.ts`, `apps/api/src/audit.ts`, `packages/netmodel/src` | RG1 : testée (phase 1). RG2 : testée (phase 1). RG5 : testée (phase 1, `RG5 …`). RG6 : refus d'accès et échecs de connexion journalisés ; falsification à tester (phase 8). RG4 : testée (phase 6, `RG4 …`). RG3, RG7, RG8 : implémentées par endroits, tests nommés à venir (phases 2, 9). |
| BNF sécurité, performance, fiabilité, utilisabilité | configuration, Compose, API, UI et scripts | Partiel : secrets locaux ignorés par Git, images Node non-root et plusieurs protections applicatives ; audits complets, mesure p95 < 5 s, charge, accessibilité et couverture ≥ 80 % à faire. |

## Vérifications présentes

- `packages/netmodel/test` : Vitest (11 tests unitaires dont 6 `RG5 …`) ; `services/simulator/test` (2) ; `apps/api/test/env-example.test.ts` (3, cohérence `.env.example`/`config.ts`).
- `npm run test:int` : 62 tests d'intégration contre une pile démarrée (pile native, HTTPS) : sécurité (phase 1) et cycle de vie des opérations, verrous, idempotence, alertes, alias (phase 2).
- `apps/api/test/operation-states.test.ts` (machine d'états RG7/RG8) et `apps/api/test/openapi.test.ts` (registre ↔ OpenAPI ↔ simulateur, `docs/api.md` généré).
- `apps/web/test/e2e/isolation.spec.mjs` : un parcours Playwright sur Compose simulé, incluant métriques, WebSocket, ouverture/résolution d’alerte, succès, retour arrière et compensation.
- `npm run check` : lint, typecheck et Vitest.
- `npm run e2e` : 1 test Playwright réussi.
- `services/agent/tests` : 23 tests (mêmes contrats sur backend mémoire et faux système réel, tests sur OVS réel en laboratoire) ; Ruff et `mypy --strict` passent (Python 3.12).
- `services/controller/tests` : 33 tests (traduction OpenFlow, cœur, REST, mTLS, processus os-ken réel avec commutateur filaire, laboratoire OVS réel) ; Ruff et mypy passent (Python 3.12).

La liste de validations réelles reste dans [`PENDING-REAL-ENV.md`](PENDING-REAL-ENV.md). Les opérations libvirt/KVM et le datapath noyau sur KVM/OVS sont explicitement non validés en environnement réel.

## Phase 2 — alignement sur le cahier de conception

| Exigence | Réalisation | Tests |
|---|---|---|
| Routes du cahier (`/topology/machines`, `/metrics`, `/alerts?statut=`) | `access.ts` (registre), alias `/machines…` supprimés en phase 11 (404) | `contrat.int.test.ts` |
| Idempotency-Key uniforme (mutations) | middleware `applyIdempotency` : rejeu, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_IN_PROGRESS`, secrets masqués | `contrat.int.test.ts` |
| Machine d'états des opérations (cahier §6.6) | `operation-states.ts`, `worker.ts` (`runOperation`) | `operation-states.test.ts`, `operations.int.test.ts` |
| RG7 retour arrière | échec → `retour_arriere` → `annulee`, ou `echec` si impossible | `operations.int.test.ts` (`RG7 …`) |
| RG8 verrou par élément | `locks.ts` (Lua compare-and-delete/renouvellement), `TARGET_BUSY` 409 (API) et `refusee` (worker) | `locks.int.test.ts`, `operations.int.test.ts` (`RG8 …`) |
| Alertes persistantes (CU3) | table `alertes` (migration 003), `alerts.ts` | `contrat.int.test.ts` |
| Rétention des métriques 24 h | `monitoring.ts`, `GET /metrics` | e2e, `contrat.int.test.ts` |
| Contrat OpenAPI unique | `scripts/gen-openapi.ts` → `api.yaml` + `docs/api.md` ; `controller.yaml`/`infra.yaml` complétés | `openapi.test.ts` |

## Phase 3 — CU4 topologie complète

| Exigence | Réalisation | Tests |
|---|---|---|
| Créer/supprimer **switchs** | `topology-routes.ts`, `topology-ops.ts` (`creer_switch`, `supprimer_switch` ; refus si non vide) | `topologie.int.test.ts` (`CU4 …`) |
| Créer/supprimer **liens** (sans doublon ni boucle) | `topology-rules.ts`, opérations `creer_lien`/`supprimer_lien`, ports patch `pa-…`/`pb-…` | `topology-rules.test.ts`, `topologie.int.test.ts` |
| Supprimer/modifier/rattacher une **machine** | opérations `supprimer_machine`, `modifier_machine` (ressources, rattachement), machine arrêtée exigée | `topologie.int.test.ts` |
| Suppression **avec compensation** | `compensateTopology` (RG4) ; échec simulé → `annulee` et élément rétabli | `RG7 échec de création de switch…`, `RG7 échec de suppression de machine…` |
| **Quotas** | 20 machines et 16 switchs par hôte (`QUOTA_EXCEEDED`) | `topologie.int.test.ts`, `env-example.test.ts` |
| IP/MAC **sans collision** par hôte | `allocation.ts` ; verrou de ligne sur l'hôte ; unicité des éléments actifs (migration 004) | `allocation.test.ts`, `CU4 créations simultanées…` |
| **React Flow** : positions, glisser-déposer, états en couleur, mini-carte, auto-disposition | `TopologyEditor.tsx`, `topology-layout.ts`, `PUT /topology/positions` | `topology-layout.test.ts`, e2e `topologie.spec.mjs` |
| **Console** : ticket à usage unique, pont WS authentifié, RBAC ; console factice explicite en simulé | `POST /topology/machines/{id}/console`, `console-proxy.ts`, `/ws/console`, `MachineConsole.tsx` (noVNC) | `console-proxy.test.ts`, `topologie.int.test.ts` (console, RBAC, WS sans ticket), e2e |

## CU7 — Retour arrière (phase 6)

| Exigence | Implémentation | Tests |
|---|---|---|
| Aperçu, cascade, vérification | `rollback*.ts`, `worker.ts` (`processRollback`) | `apps/api/test/int/rollback.int.test.ts` (`CU7 …`, `RG4 …`) |
| Interface | `OperationsPage.tsx` | `retour-arriere.spec.mjs` |

## CU2/CU3 — Supervision (phase 7)

| Exigence | Implémentation | Tests |
|---|---|---|
| Débits par port et par lien, historique 24 h | `port-rates.ts`, `metrics-routes.ts`, `monitoring.ts` | `port-rates.test.ts`, `supervision.int.test.ts` (`CU2 …`, `CU3 …`) |
| Topologie en direct (WebSocket) | `monitoring.ts` (`topology.changed`), `App.tsx` | `supervision.int.test.ts` (lien coupé) |
| Aucune donnée factice | `App.tsx`, `app.ts` (`/topology`) | `supervision.int.test.ts`, `supervision.spec.mjs` |

## CU9 / RG6 — Comptes et journal (phase 8)

| Exigence | Implémentation | Tests |
|---|---|---|
| Suppression, réinitialisation, dernier administrateur | `accounts-routes.ts`, `account-rules.ts` | `comptes.int.test.ts`, `account-rules.test.ts` (`CU9 …`) |
| Mot de passe initial affiché une fois | `app.ts` (`redactSecrets`), `UsersPage.tsx` | `comptes.int.test.ts`, `comptes.spec.mjs` |
| Journal filtrable, export signé | `audit.ts`, `audit-export.ts`, `audit-routes.ts` | `journal.int.test.ts` (`RG6 …`) |
| Falsification détectée | `audit-chain.ts`, déclencheurs `journal_audit_no_*` | `audit-integrity.test.ts` (`RG6 …`), `journal.int.test.ts` |
| Limitation des connexions (échecs seulement) | `ratelimit.ts` (`refund`) | `comptes.int.test.ts` (`RG1 …`) |

## Phase 10 — mode réel

| Exigence | Réalisation | Statut |
|---|---|---|
| Agent d'infrastructure conforme à `infra.yaml` | `services/agent` (backends mémoire/réel, pilotes OVS et libvirt, mTLS) | OVS validé en espace utilisateur ; libvirt non validé en réel |
| Contrôleur os-ken (ADR-003/005) | `services/controller` (traduction, cœur, REST mTLS, découverte de liens, meters, statistiques) | Validé face à OVS réel (espace utilisateur) |
| Plateforme en `INFRA_MODE=real` | `adapter-client.ts`, `config.ts`, `topology-ops.ts`, `worker.ts` | `apps/api/test/lab/real-lab.lab.test.ts` : 7 scénarios (pont, lien, flux, dérives, recréation, suppression) |
| Installation reproductible | `scripts/real/install-*.sh`, `deploy/systemd/*` | Exécutée avec `--skip-system` ; hôte réel non validé |
| Contrat d'adaptateur | `services/simulator/src/contract-check.ts` | 30 vérifications : simulateur, agent mémoire (mTLS), laboratoire |

## Phase 11 — qualité

| Exigence | Réalisation | Test |
|---|---|---|
| Suppression des alias de routes | `access.ts`, `app.ts` | `contrat.int.test.ts` (404 sur `/machines`) |
| Accessibilité WCAG 2.1 AA | contrastes corrigés (`styles.css`) | `accessibilite.spec.mjs` (axe, toutes les pages) |
| Performance (p95 lectures < 500 ms, opérations < 5 s) | — | `perf.int.test.ts` |
| Pas de pollution entre campagnes | `global-teardown.ts` | campagne d'intégration rejouable sur la même base |
| Dépendances sans vulnérabilité haute | `npm audit`, `pip-audit` (job CI `audit`) | CI |

## Phase 12 — livrables

| Livrable | Fichier | Vérification |
|---|---|---|
| Recette en environnement réel | `docs/RECETTE-REELLE.md` | relue contre les scripts (`real-check`, `real-plan` exécutés) |
| Démonstration de bout en bout | `scripts/demo.ts` (`make demo`) | exécutée sur la pile simulée : 9 étapes réussies |
| Cibles d'exploitation | `Makefile` (`real-check`, `real-plan`, `real-contract`, `demo`, `audit`, `lab*`) | `make -n` et exécution de `demo`, `real-check`, `real-plan` |
