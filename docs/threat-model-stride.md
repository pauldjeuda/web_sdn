# Modèle de menace STRIDE (initial)

La plateforme est un point unique de contrôle du réseau et constitue une cible prioritaire.

| Composant | Menaces principales | Mesures actuelles | Travail / test à faire |
|---|---|---|---|
| Navigateur | Usurpation, XSS | CSP, React, CSRF double-submit | tests XSS/CSRF et parcours navigateur |
| API | Élévation de privilèges, déni de service | JWT RS256, rôles, Helmet, limites de corps | matrice de droits et tests de débit |
| Worker | Répudiation, commandes répétées | séparé en conteneur | file BullMQ, verrous et test de reprise |
| MySQL | Altération, divulgation | réseau privé Compose | migrations, privilèges minimum, triggers audit |
| Redis | Altération, déni de service | réseau privé Compose | ACL, TTL, tests de verrou et de file |
| Simulateur | Usurpation, altération | jeton porteur, réseau privé | tests de contrat et injection de pannes |
| Agent | Exécution arbitraire, élévation | allow-list de binaires, argv sans shell, validation des noms | tests FakeRunner et durcissement systemd/mTLS |
| Ryu | Flux OpenFlow malveillants, déni de service | OpenFlow 1.3, flux de base | validation des messages, tests factices, écoute gestion seulement |
