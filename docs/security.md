# Sécurité — contrôles réellement en place

État au 17 décembre 2026 (phase 1). Chaque contrôle renvoie au test qui le vérifie. Les tests d'intégration (`npm run test:int`) ciblent une pile démarrée ; ils ont été exécutés sur la pile native (`scripts/native-stack.sh`) — **pas** sur Docker Compose dans cet environnement (voir `docs/phases/00.md`).

## Authentification (RG1)

- Mots de passe : argon2id. Le mot de passe initial est affiché une seule fois à la création ; changement forcé à la première connexion.
- Session : JWT RS256 en cookie `HttpOnly; SameSite=Strict; Path=/` (+ `Secure` si `COOKIE_SECURE=true`, valeur par défaut). Aucun jeton dans le corps ni dans le stockage du navigateur. Test : `auth.int.test.ts › le cookie de session…`.
- Révocation : un compteur `token_version` par compte. Il est incrémenté à la déconnexion, au changement de mot de passe et à la désactivation du compte ; les anciens cookies sont refusés (API et WebSocket). Tests : « sessions révoquées », `websocket.int.test.ts`.
- Verrouillage (CU1) : après `LOGIN_MAX_FAILURES` (5) échecs, le compte est bloqué `LOGIN_LOCK_MINUTES` (15). **Le verrou est vérifié avant le mot de passe** ; pendant le blocage la réponse est identique (423, même message) avec un bon ou un mauvais mot de passe, et la tentative est journalisée (`auth.login_blocked`). Un compte expiré repart d'un compteur à zéro. Tests : `RG1 le verrou est vérifié avant le mot de passe…`, `RG1 le compte se déverrouille…`.
- Énumération : compte inexistant et mauvais mot de passe reçoivent la même réponse 401 (et le même temps de calcul argon2).

## Limitation de débit

- Connexion : par adresse IP (`RATE_LIMIT_LOGIN_IP_MAX`, 30) **et** par compte (`RATE_LIMIT_LOGIN_ACCOUNT_MAX`, 10) sur `RATE_LIMIT_LOGIN_WINDOW_SEC` (900 s). Les identifiants sont hachés dans Redis. Réponse 429 avec `Retry-After`, refus journalisé.
- API : par utilisateur (`RATE_LIMIT_API_PER_MIN`, 300) et pour les mutations (`RATE_LIMIT_MUTATIONS_PER_MIN`, 60). Premier dépassement journalisé.
- Adresse du client : `TRUST_PROXY_HOPS` (1 derrière Nginx). Nginx **écrase** `X-Forwarded-For` par l'adresse réelle ; un en-tête forgé par le client est ignoré. Test : `derrière Nginx, l'adresse journalisée est celle du client…`.

## Droits (RG2)

- Registre unique `apps/api/src/access.ts` : méthode, chemin, rôle minimal. Le middleware refuse (404) toute route absente du registre avant tout gestionnaire, puis 401 sans session, 403 si le rôle est insuffisant (refus journalisé `acces.refuse`).
- Tests : `access.int.test.ts` compare le registre aux routes Express (dans les deux sens) et appelle **chaque route avec chaque rôle**.
- `/simulator/faults` : administrateur uniquement et 404 hors mode simulé.

## CSRF, origine, en-têtes

- Double-submit : cookie `sdn_csrf` + en-tête `X-CSRF-Token` sur toute mutation (et sur la connexion). Test : `toute mutation sans jeton CSRF…`.
- Origine : toute origine différente de `APP_BASE_URL` est refusée (API et WebSocket).
- En-têtes : Helmet (API) et Nginx (`Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, CSP `default-src 'self'` sans `unsafe-inline`). Nginx masque les en-têtes dupliqués de l'API.

## HTTPS

- Nginx écoute en HTTPS (TLS 1.2/1.3, port 8443) et redirige le HTTP (8080) vers HTTPS ; HSTS 1 an. Certificat local : `scripts/gen-local-cert.sh` (autorité locale + certificat `localhost`, `certs/` ignoré par Git). **NON VALIDÉ EN ENVIRONNEMENT RÉEL** pour Docker Compose : validé uniquement avec le même modèle Nginx hors conteneur.
- Attention : HSTS sur `localhost` est mémorisé par le navigateur pendant un an.
- mTLS vers l'agent et le contrôleur : phase 10.

## Règle de gestion RG5

- `protectsManagement` refuse toute règle bloquante (drop ou redirection) qui : recouvre un CIDR de gestion (y compris `0.0.0.0/0`, `/8`), cible un port de gestion, contient une adresse illisible, ou est **trop large** (aucun critère visant une machine, un port d'entrée ou une adresse). CIDR et ports viennent de `MANAGEMENT_CIDRS` / `MANAGEMENT_PORTS`. Tests : `packages/netmodel/test` (`RG5 …`) et `rg5.int.test.ts`.

## Idempotence et verrous (phase 2)

- Toute mutation exige `Idempotency-Key` ; le cache de rejeu (Redis, 24 h) est par utilisateur, lié à l'empreinte méthode + chemin + corps, et **ne conserve jamais** le mot de passe initial d'un compte créé.
- Les verrous par élément (RG8) utilisent un jeton propre au détenteur : renouvellement et libération par scripts Lua compare-and-pexpire / compare-and-delete, de sorte qu'un verrou expiré puis repris par un tiers n'est jamais supprimé.
- Le middleware d'authentification ne convertit en 401 que les jetons invalides ; toute autre panne (base, Redis) est une erreur 500 journalisée, pas une fausse « session invalide ».

## Saisies

- Validation Zod stricte (champs inconnus refusés), noms de machines contraints par expression régulière, requêtes SQL paramétrées, aucune commande assemblée par concaténation. JSON mal formé → 400, corps > 256 ko → 413, sans trace ni chemin interne. Tests : `saisies.int.test.ts` (XSS, injection SQL/commande, chemin, débordement, mass assignment).

## WebSocket

- Refus sans session (401), origine absente ou étrangère (403), session révoquée (401). Les événements réservés aux opérateurs ne sont pas envoyés aux observateurs. Test : `websocket.int.test.ts`.

## Limites connues (voir `docs/traceability.md`)

- `Idempotency-Key` n'est pas encore appliquée à toutes les mutations : phase 2.
- Pas de suppression de compte, journal sans filtres ni export signé : phase 8.
- Révocation « distribuée » : uniquement via la base ; pas de liste de jetons.
- Jeton CSRF non lié à la session (double-submit simple).
- Clés JWT locales à `keys/` (hors Git). Aucun secret dans le dépôt.
