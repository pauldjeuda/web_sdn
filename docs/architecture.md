# Architecture

Le dépôt est un monorepo npm. `packages/shared` expose les formats communs, `packages/netmodel` contient la logique pure de règles et de chemins, `services/simulator` implémente les points de terminaison REST simulés, `apps/api` fournit l’API et `apps/web` l’interface React.

En mode simulé, le navigateur passe par Nginx vers l’API ; l’API appelle le simulateur via deux clients dédiés. Le mode réel doit remplacer les URL d’adaptateurs par Ryu et l’agent sans changer les services métier. Le réseau de gestion `br-mgmt` doit rester séparé des ponts OpenFlow de données (`br-int`).

L’API a actuellement l’authentification de base et les routes de lecture de topologie/KPI. Le worker, les opérations, les migrations complètes, la persistance de la topologie, l’audit et les événements WebSocket sont encore à construire.
