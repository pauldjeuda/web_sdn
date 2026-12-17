# Modèle de menace STRIDE

État au 17 décembre 2026. La plateforme est un point unique de contrôle du réseau et constitue une cible prioritaire. « Test » renvoie aux tests d'intégration `apps/api/test/int` (voir `docs/security.md`).

| Composant | Menaces principales | Mesures en place | Reste à faire |
|---|---|---|---|
| Navigateur | Usurpation, XSS, CSRF | CSP sans `unsafe-inline`, React, cookie `HttpOnly`/`SameSite=Strict`/`Secure`, CSRF double-submit, HTTPS + HSTS | tests navigateur de la CSP avec React Flow (phase 3) |
| API | Élévation de privilèges, déni de service, énumération de comptes | registre de routes + matrice rôle × route testée, verrouillage de compte avant mot de passe, limitation par IP/compte/utilisateur, réponses 401 identiques, refus journalisés | idempotence uniforme (phase 2) |
| Worker | Répudiation, commandes répétées | séparé de l'API, file BullMQ, verrou Redis par cible | verrou renouvelable et libération sûre (phase 2) |
| MySQL | Altération, divulgation | réseau privé Compose, privilèges minimaux, déclencheurs de journal en ajout seul | tests de falsification (phase 8) |
| Redis | Altération, déni de service | réseau privé Compose, TTL sur les compteurs | ACL, test de panne |
| Simulateur | Usurpation, altération | jeton porteur, réseau privé, injection de pannes réservée à l'administrateur et au mode simulé | tests de contrat (phase 11) |
| Agent | Exécution arbitraire, élévation | liste de binaires autorisés, argv sans shell, validation des noms | mTLS, durcissement systemd, tests complets (phase 10) |
| Contrôleur (os-ken, ex-Ryu) | Flux OpenFlow malveillants, déni de service | OpenFlow 1.3 en local seulement, règles de gestion protégées par RG5 | proxy mTLS et tests (phase 10) |
| Nginx | Interception, rétrogradation | TLS 1.2/1.3, redirection HTTP→HTTPS, HSTS, `X-Forwarded-For` écrasé | durcissement des suites de chiffrement après recette réelle |
