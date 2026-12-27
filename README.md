# Atelier SDN

1. Installer Docker Desktop, Node.js 24 LTS et GNU Make.
2. Lancer `make up` ; les clés RSA, un certificat HTTPS local (`certs/`, via `scripts/gen-local-cert.sh`) et un `.env` local avec secrets aléatoires sont créés si nécessaire.
3. À la première création, conserver le mot de passe administrateur initial affiché par le script.
4. Ouvrir [https://localhost:8443](https://localhost:8443) (le HTTP sur le port 8080 redirige ; accepter ou approuver l’autorité `certs/ca.crt`) et se connecter avec `ADMIN_EMAIL` / le mot de passe local ; après l’E2E, il est dans `.env` sous `E2E_ADMIN_PASSWORD`.
5. Au premier accès, choisir un nouveau mot de passe.
6. Lancer `npm run e2e` pour rejouer le scénario machine, isolation, annulation et audit.
7. Voir la topologie simulée et parcourir les pages disponibles.
8. Sans Docker (pile native, Linux avec `mysqld`, `redis-server`, `nginx`) : `scripts/native-stack.sh start`, puis `npm run test:int` (tests de sécurité d’intégration) et `E2E_CHROMIUM_PATH=… npm run e2e`.

Le mode courant est simulé. Les composants KVM/OVS/os-ken sont **NON VALIDÉS EN ENVIRONNEMENT RÉEL** ; voir `docs/PENDING-REAL-ENV.md`.

## Passer en mode réel (KVM + Open vSwitch)
Suivre [`docs/RECETTE-REELLE.md`](docs/RECETTE-REELLE.md) : `make real-check`, `make real-plan`, installation (`scripts/real/install-all.sh`), contrat (`make real-contract`), démonstration (`make demo`). Le laboratoire `make lab` / `make lab-test` valide sans KVM la plateforme face à un vrai Open vSwitch en espace utilisateur.

## Installer sur un hôte Linux (paquet .deb)
Voir [`docs/INSTALLATION.md`](docs/INSTALLATION.md) : double-clic sur le `.deb`, puis « Atelier SDN » dans le menu des applications ; aucune ligne de commande. Le paquet est produit par `npm run package:deb` et par le job CI `paquet-deb`.
