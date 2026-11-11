# API

Préfixe HTTP : `/api/v1`. Les réponses sont JSON. Les mutations authentifiées exigent les cookies `sdn_session` et `sdn_csrf`, ainsi que l’en-tête `X-CSRF-Token`. Les routes HTTP authentifiées utilisent le rôle du compte courant; les événements temps réel appliquent aussi le rôle minimum associé à chaque type d’événement.

## Routes principales

- Authentification : `GET /auth/csrf`, `POST /auth/login`, `GET /auth/me`, `POST /auth/logout`, `POST /auth/change-password`.
- Réseau : `GET /topology`, `GET /flows`, `GET /policies/templates`.
- Supervision : `GET /metrics/summary`, `GET /metrics/history?minutes=60`, `GET /alerts`, `GET /reconciliation`, `POST /reconciliation/run`, `POST /reconciliation/fix`.
- Opérations : `GET /operations` et les routes de création, annulation et retour arrière de l’API (la spécification OpenAPI ne les décrit pas encore toutes).
- Santé : `GET /health`, `GET /ready`, `GET /version`.

`minutes` est un entier compris entre 1 et 60. L’API conserve les échantillons dans Redis pendant une heure et renvoie les mesures observées pour les machines actives, switchs connectés, règles actives et débit agrégé. Les alertes actives de switch déconnecté, de lien indisponible et de machine voulue démarrée mais arrêtée expirent si la collecte n’est plus rafraîchie pendant deux minutes.

`POST /reconciliation/run` compare immédiatement ponts/switchs, machines, liens inter-switchs et règles OpenFlow gérées. Il enregistre le rapport 24 heures dans Redis et met à jour `statut_sync`. `NON_GERE` reste informatif. `POST /reconciliation/fix` exige `Idempotency-Key` et crée une opération `reconcilier`; le worker corrige les machines et règles gérées. Les écarts de switch/lien restent affichés si leur correction n’est pas implémentée. Le worker relance la détection à l’intervalle configuré; `AUTO_CORRECT_DRIFT=false` par défaut. Si le contrôleur redémarre, les règles gérées manquantes/divergentes sont remises via une opération si `AUTO_RESYNC_ON_RECONNECT=true`.

## Événements temps réel

Le navigateur se connecte en WebSocket à `/ws` sur la même origine. Le serveur exige un en-tête `Origin` égal à `APP_BASE_URL` et le cookie de session `sdn_session`; les sessions expirées, révoquées ou nécessitant un changement de mot de passe sont refusées. Le serveur vérifie à nouveau la session toutes les 30 secondes. Le flux ne reçoit que les événements permis par le rôle courant.

Les messages WebSocket ont la forme `{event, ts, data}`. Le rôle minimum reste dans l’enveloppe interne Redis et n’est transmis qu’aux sessions autorisées. Types actuellement émis :

- `metrics.updated` : dernier échantillon collecté (observateurs et rôles supérieurs).
- `alert.raised`, `alert.cleared` : transitions des alertes (observateurs et rôles supérieurs).
- `topology.changed` : une opération réseau est terminée, avec les cibles changées (observateurs et rôles supérieurs).
- `operation.updated` : création et évolution d’une opération (opérateurs et administrateurs).
- `session.ready` : envoyé à la connexion WebSocket; la charge contient `expires_at`.
- `session.revoked` : envoyé avant fermeture si la session est révoquée pendant la connexion.

Les erreurs HTTP utilisent un code métier et un identifiant `X-Request-Id`. Le contrat HTTP est dans [`packages/shared/openapi/api.yaml`](../packages/shared/openapi/api.yaml). Les adaptateurs de contrôleur et d’infrastructure ont leurs contrats propres.
