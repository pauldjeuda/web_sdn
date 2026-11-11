# API initiale

Préfixe : `/api/v1`. Les réponses sont JSON. Les mutations authentifiées exigent les cookies `sdn_session` et `sdn_csrf`, ainsi que l’en-tête `X-CSRF-Token`.

Routes actuellement disponibles : `GET /health`, `GET /ready`, `GET /version`, `GET /auth/csrf`, `POST /auth/login`, `GET /auth/me`, `POST /auth/logout`, `POST /auth/change-password`, `GET /topology`, `GET /metrics/summary`, `GET /operations`, `GET /flows`, `GET /policies/templates`.

Les erreurs sont accompagnées d’un code métier et d’un identifiant `X-Request-Id`. La couverture OpenAPI et les routes restantes sont à compléter.
