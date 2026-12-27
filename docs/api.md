# API REST — référence des routes

> Fichier **généré** par `npm run openapi` à partir de `apps/api/src/access.ts` (registre unique des routes). Ne pas modifier à la main.
> Contrat OpenAPI : `packages/shared/openapi/api.yaml` (API), `controller.yaml` et `infra.yaml` (adaptateurs partagés par le simulateur et le mode réel).

## Conventions

- Base : `/api/v1`. Authentification par cookie de session HttpOnly ; les mutations exigent l’en-tête `X-CSRF-Token` (double soumission).
- `Idempotency-Key` (8 à 80 caractères) est **obligatoire** sur les mutations marquées « oui » : une même clé avec le même corps rejoue la réponse d’origine (`Idempotent-Replayed: true`, mots de passe initiaux masqués) ; avec un corps différent → `422 IDEMPOTENCY_KEY_REUSED` ; requête identique encore en cours → `409 IDEMPOTENCY_IN_PROGRESS`.
- Erreurs : `{ "code": "…", "detail": "…" }`. Codes courants : `UNAUTHENTICATED` 401, `FORBIDDEN_ROLE` 403, `VALIDATION_FAILED` 422, `TARGET_BUSY` 409 (RG8), `RULE_PROTECTED_MANAGEMENT` 409 (RG5), `ACCOUNT_LOCKED` 423.
- Les opérations longues répondent `202` avec `operation_id` ; suivre `GET /operations/{id}` (statuts : `en_attente`, `validation`, `application`, `verification`, `appliquee`, `refusee`, `retour_arriere`, `annulee`, `echec`).
- Rôle minimal : `observateur` < `operateur` < `administrateur`.

## Routes

| Méthode | Chemin | Rôle minimal | Idempotency-Key | Succès | Description |
|---|---|---|---|---|---|
| `GET` | `/api/v1/health` | public | non | 200 | Vivacité de l’API. |
| `GET` | `/api/v1/ready` | public | non | 200 | Disponibilité de la base, du contrôleur et de l’agent. |
| `GET` | `/api/v1/version` | public | non | 200 | Nom et version de l’API. |
| `GET` | `/api/v1/auth/csrf` | public | non | 200 | Émet le jeton CSRF (cookie et corps). |
| `POST` | `/api/v1/auth/login` | public | non | 200 | Ouvre une session (cookie HttpOnly). |
| `GET` | `/api/v1/auth/me` | observateur | non | 200 | Compte connecté. |
| `POST` | `/api/v1/auth/logout` | observateur | non | 200 | Ferme la session et révoque les sessions du compte. |
| `POST` | `/api/v1/auth/change-password` | observateur | non | 200 | Change le mot de passe. |
| `GET` | `/api/v1/topology` | observateur | non | 200 | Schéma du réseau : état voulu, état observé et écarts. |
| `GET` | `/api/v1/topology/machines` | observateur | non | 200 | Liste des machines (état voulu et observé). |
| `POST` | `/api/v1/topology/machines` | operateur | oui | 202 | Créer une machine (opération asynchrone). |
| `POST` | `/api/v1/topology/machines/:id/start` | operateur | oui | 202 | Démarrer une machine (opération asynchrone). |
| `POST` | `/api/v1/topology/machines/:id/stop` | operateur | oui | 202 | Arrêter une machine (opération asynchrone). |
| `GET` | `/api/v1/topology/switches` | observateur | non | 200 | Liste des switchs (état voulu). |
| `POST` | `/api/v1/topology/switches` | operateur | oui | 202 | Créer un switch (opération asynchrone). |
| `DELETE` | `/api/v1/topology/switches/:id` | operateur | oui | 202 | Supprimer un switch vide (opération asynchrone, compensable). |
| `GET` | `/api/v1/topology/links` | observateur | non | 200 | Liste des liens entre switchs. |
| `POST` | `/api/v1/topology/links` | operateur | oui | 202 | Créer un lien entre deux switchs (refuse doublons et boucles). |
| `DELETE` | `/api/v1/topology/links/:id` | operateur | oui | 202 | Supprimer un lien (opération asynchrone, compensable). |
| `DELETE` | `/api/v1/topology/machines/:id` | operateur | oui | 202 | Supprimer une machine (opération asynchrone, compensable). |
| `PATCH` | `/api/v1/topology/machines/:id` | operateur | oui | 202 | Modifier les ressources d’une machine arrêtée. |
| `POST` | `/api/v1/topology/machines/:id/attach` | operateur | oui | 202 | Rattacher une machine arrêtée à un autre switch. |
| `PUT` | `/api/v1/topology/positions` | operateur | oui | 200 | Enregistrer les positions des nœuds de la carte. |
| `POST` | `/api/v1/topology/machines/:id/console` | operateur | non | 200 | Ouvre la console : ticket VNC à usage unique, ou console factice explicite en mode simulé. |
| `GET` | `/api/v1/flows` | observateur | non | 200 | Règles de circulation voulues, avec leur état de synchronisation. |
| `GET` | `/api/v1/flows/:id` | observateur | non | 200 | Détail d’une règle de circulation. |
| `POST` | `/api/v1/flows` | operateur | oui | 201 | Crée une règle manuelle en brouillon (conflits bloquants refusés, avertissements à acquitter). |
| `PATCH` | `/api/v1/flows/:id` | operateur | oui | 200 | Modifie une règle en brouillon. |
| `DELETE` | `/api/v1/flows/:id` | operateur | oui | 202 | Supprime un brouillon, ou retire une règle appliquée par opération. |
| `POST` | `/api/v1/flows/:id/apply` | operateur | oui | 202 | Applique une règle brouillon sur le switch (opération). |
| `POST` | `/api/v1/flows/:id/reapply` | operateur | oui | 202 | Réapplique une règle désynchronisée (écart observé) sur son switch (opération). |
| `POST` | `/api/v1/flows/preview` | operateur | non | 200 | Aperçu d’une règle : conflits et protection de la gestion (RG5). |
| `GET` | `/api/v1/policies/templates` | observateur | non | 200 | Catalogue des modèles de politiques. |
| `GET` | `/api/v1/policies/instances` | observateur | non | 200 | Modèles de politiques actuellement appliqués. |
| `DELETE` | `/api/v1/policies/instances/:id` | operateur | oui | 202 | Retire un modèle appliqué (opération asynchrone). |
| `POST` | `/api/v1/policies/preview` | operateur | non | 200 | Aperçu d’un modèle de politique. |
| `POST` | `/api/v1/policies/apply` | operateur | oui | 202 | Applique un modèle de politique (opération asynchrone). |
| `GET` | `/api/v1/connectivity/probe` | observateur | non | 200 | Sonde de connectivité entre deux machines. |
| `GET` | `/api/v1/operations` | operateur | non | 200 | Historique des opérations. |
| `GET` | `/api/v1/operations/:id` | operateur | non | 200 | Détail d’une opération. |
| `GET` | `/api/v1/operations/:id/rollback-preview` | operateur | non | 200 | Effet d’une annulation. |
| `POST` | `/api/v1/operations/:id/rollback` | operateur | oui | 202 | Annule une opération (opération asynchrone). |
| `GET` | `/api/v1/metrics` | observateur | non | 200 | Résumé et historique du trafic (24 h). |
| `GET` | `/api/v1/metrics/summary` | observateur | non | 200 | Indicateurs courants. |
| `GET` | `/api/v1/metrics/history` | observateur | non | 200 | Historique des mesures sur une fenêtre. |
| `GET` | `/api/v1/metrics/ports` | observateur | non | 200 | Débit instantané (rx/tx) et compteurs de chaque port de switch. |
| `GET` | `/api/v1/metrics/ports/history` | observateur | non | 200 | Historique de débit d’un port (dpid, port_no, fenêtre ≤ 24 h). |
| `GET` | `/api/v1/metrics/links` | observateur | non | 200 | Débit mesuré de chaque lien dans les deux sens. |
| `GET` | `/api/v1/alerts` | observateur | non | 200 | Alertes ouvertes ou résolues. |
| `GET` | `/api/v1/reconciliation` | observateur | non | 200 | Dernier rapport de comparaison voulu / réel. |
| `POST` | `/api/v1/reconciliation/run` | operateur | non | 202 | Compare immédiatement l’état voulu et l’état réel. |
| `GET` | `/api/v1/reconciliation/history` | observateur | non | 200 | Historique des comparaisons (50 dernières). |
| `POST` | `/api/v1/reconciliation/fix` | operateur | oui | 202 | Corrige tous les écarts corrigeables, ou ceux choisis (`cibles`), par opération asynchrone. |
| `GET` | `/api/v1/users` | administrateur | non | 200 | Liste des comptes. |
| `POST` | `/api/v1/users` | administrateur | oui | 201 | Crée un compte (mot de passe initial affiché une fois). |
| `PATCH` | `/api/v1/users/:id` | administrateur | oui | 200 | Modifie le rôle ou l’état d’un compte. |
| `POST` | `/api/v1/users/:id/reset-password` | administrateur | oui | 200 | Réinitialise le mot de passe d’un compte (nouveau mot de passe initial affiché une fois). |
| `DELETE` | `/api/v1/users/:id` | administrateur | oui | 204 | Supprime (anonymise) un compte ; le dernier administrateur actif est protégé. |
| `GET` | `/api/v1/setup/status` | public | non | 200 | Première installation : indique si le premier administrateur reste à créer. |
| `POST` | `/api/v1/setup/admin` | public | non | 201 | Crée le premier administrateur (une seule fois, depuis l’hôte lui-même). |
| `GET` | `/api/v1/resources` | administrateur | non | 200 | Ressources annexes de l’hôte : état, dépendances et dernière tâche. |
| `POST` | `/api/v1/resources/install` | administrateur | oui | 202 | Installe et configure les ressources manquantes, dans l’ordre des dépendances. |
| `POST` | `/api/v1/resources/:id/restart` | administrateur | oui | 202 | Redémarre le service associé à une ressource. |
| `GET` | `/api/v1/audit` | administrateur | non | 200 | Journal d’audit filtrable (auteur, action, résultat, cible, opération, dates) avec pagination par curseur. |
| `GET` | `/api/v1/audit/export` | administrateur | non | 200 | Export CSV ou JSON du journal filtré, signé (HMAC-SHA256, en-tête X-Audit-Signature). |
| `POST` | `/api/v1/audit/export/verify` | administrateur | non | 200 | Vérifie la signature d’un export du journal. |
| `GET` | `/api/v1/audit/verify` | administrateur | non | 200 | Vérifie la chaîne d’empreintes du journal. |
| `POST` | `/api/v1/simulator/faults` | administrateur | oui | 201 | Injecte une panne (mode simulé uniquement). |
| `DELETE` | `/api/v1/simulator/faults/:id` | administrateur | oui | 204 | Retire une panne simulée. |
