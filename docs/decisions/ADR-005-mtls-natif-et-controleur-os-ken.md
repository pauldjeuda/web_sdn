# ADR-005 — mTLS natif dans l'agent et le contrôleur, contrôleur os-ken autonome

- Statut : accepté (phase 10)
- Contexte : le cahier impose un chiffrement et une authentification mutuelle entre la plateforme et les adaptateurs. os-ken 5.0.0 (voir ADR-003) est une bibliothèque à base de threads : elle n'a ni `osken-manager`, ni application WSGI, ni eventlet, et n'analyse que les messages commutateur → contrôleur.
- Décision :
  1. **mTLS natif** : l'agent (uvicorn) et le contrôleur (serveur HTTP de la bibliothèque standard) exigent un certificat client signé par la CA du projet (`ssl.CERT_REQUIRED`) *et* le jeton d'adaptateur. Aucune passerelle intermédiaire. Le client de l'API (`adapter-client.ts`) présente `platform.crt`. Le simulateur reste en HTTP clair (développement uniquement) ; le mode réel refuse une URL non https.
  2. **Contrôleur os-ken autonome** : lanceur dédié (`python -m sdn_controller`) qui configure os-ken puis démarre l'application ; l'API REST est un `ThreadingHTTPServer` ; les multipart/barrières OpenFlow sont synchronisés par identifiant de transaction. Le flux de base est installé dans un thread dédié (l'installer dans le gestionnaire d'événements bloquait la boucle qui devait recevoir la réponse — interblocage trouvé face à un vrai OVS).
  3. **Laboratoire « réel partiel »** : Open vSwitch réel en espace utilisateur (datapath `netdev`, sans module noyau), contrôleur et agent réels, API et worker en `INFRA_MODE=real`, le tout en mTLS (`scripts/lab/real-lab.sh`). Il valide tout sauf libvirt/KVM et le datapath noyau.
- Conséquences : un seul jeu de certificats par déploiement (`scripts/real/gen-certs.sh`), clés en 0600 ; les jetons restent dans des fichiers, jamais dans les variables d'environnement ni les unités systemd. Le canal OpenFlow vers OVS reste en TCP clair (boucle locale uniquement).
- Écarts assumés : le cahier cite Ryu ; os-ken est adopté (ADR-003). Aucune passerelle TLS n'est ajoutée : moins de composants à exploiter.
- Statut de validation : validé face à un OVS réel en espace utilisateur ; **NON VALIDÉ EN ENVIRONNEMENT RÉEL** pour libvirt/KVM, le datapath noyau et le mTLS entre hôtes distincts.
