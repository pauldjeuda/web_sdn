# Avancement

## 11 novembre 2026

### Réalisé en mode simulé

- Monorepo TypeScript, configuration locale ignorée par Git, migrations MySQL, seed de démonstration et déploiement Compose.
- Socle partagé de validation réseau : CIDR, règles, conflits, protection du réseau de gestion, cookies OpenFlow et calcul de connectivité.
- API Express avec sessions JWT RS256, argon2id, CSRF, limitation de connexion, rôles et gestion de comptes.
- Journal append-only protégé par déclencheurs MySQL, chaînage par empreintes et vérification avec compatibilité des anciennes dates tronquées.
- File BullMQ et worker simulé pour créer/démarrer/arrêter des machines, appliquer l’isolation, vérifier la connectivité et compenser un échec.
- Interface française : connexion et changement initial du mot de passe, tableau de bord, topologie, machines, modèles d’isolation, opérations, utilisateurs et audit.
- Simulateur de contrôleur/agent, dont inspection avec identifiants, injection de pannes et probe réseau.
- Parcours Playwright : ajoute `vm7`, vérifie la connectivité, applique puis annule l’isolation, injecte une panne et vérifie l’audit.

### Vérifications effectuées

- `npm run check` : lint, TypeScript et tests Vitest réussis (5 tests unitaires).
- `docker compose up --build -d` : services compilés, migrations et seed terminés ; API saine sur `http://localhost:8080/api/v1/health`.
- `npm run e2e` : 1 scénario Playwright réussi sur la pile Compose simulée.
- Tests Python : agent 4/4 et Ryu 2/2 avec FakeRunner/faux messages ; Ruff passe et `mypy --strict sdn_agent` passe. L’exécution locale utilise Python 3.14, les versions cibles 3.12 et 3.9–3.10 n’étaient pas installées.
- Le test E2E a enregistré le nouveau mot de passe du compte de démonstration dans `.env` sous `E2E_ADMIN_PASSWORD`. Ne pas publier cette valeur.

### Périmètre restant

La plateforme n’atteint pas encore la définition de « terminé » du prompt. Les détails sont dans [`traceability.md`](traceability.md) et [`PENDING-REAL-ENV.md`](PENDING-REAL-ENV.md). En particulier, restent à compléter : la matrice complète des routes et tests de sécurité, les workflows CRUD de topologie et de règles, les autres modèles de politiques, les séries de métriques et alertes, WebSocket, la réconciliation, les contrats OpenAPI/contrat, ainsi que les tests de performance et de couverture.

Les composants libvirt/OVS/Ryu n’ont pas été validés sur un hôte réel. Ne pas basculer `INFRA_MODE=real` avant les vérifications du runbook.
