# Atelier SDN

1. Installer Docker Desktop, Node.js 24 LTS et GNU Make.
2. Lancer `make up` ; les clés RSA et un `.env` local avec secrets aléatoires sont créés si nécessaire.
3. À la première création, conserver le mot de passe administrateur initial affiché par le script.
4. Ouvrir [http://localhost:8080](http://localhost:8080) et se connecter avec `ADMIN_EMAIL` / le mot de passe local ; après l’E2E, il est dans `.env` sous `E2E_ADMIN_PASSWORD`.
5. Au premier accès, choisir un nouveau mot de passe.
6. Lancer `npm run e2e` pour rejouer le scénario machine, isolation, annulation et audit.
7. Voir la topologie simulée et parcourir les pages disponibles.

Le mode courant est simulé. Les composants KVM/OVS/Ryu sont **NON VALIDÉS EN ENVIRONNEMENT RÉEL** ; voir `docs/PENDING-REAL-ENV.md`.
