# ADR-003 — os-ken à la place de Ryu pour le contrôleur OpenFlow

- Statut : accepté (phase 0) ; mis en œuvre en phase 10 avec os-ken 5.0.0 épinglé, Python 3.12 (voir ADR-005)
- Contexte : le cahier de conception (diapo « Choix technologiques », 11) retient Ryu mais note qu'il n'est plus maintenu, « version figée ; os-ken en solution de repli ». Ryu 4.34 impose Python 3.9–3.10, alors que l'agent vise Python 3.12.
- Décision : utiliser **os-ken** (fork maintenu de Ryu, API compatible, 5.0.0 présent sur PyPI le 17 décembre 2026) pour l'application contrôleur. Le rôle « contrôleur Ryu » du cahier est conservé : topology_discovery, flow_manager, stats_collector, rest_api, sans logique métier.
- Conséquences : l'application reste isolée derrière `packages/shared/openapi/controller.yaml`, donc remplaçable. La version Python exacte d'os-ken sera épinglée et validée en phase 10 (point à vérifier : dernière version supportée). Les documents qui parlent de « Ryu » désignent le rôle, pas la bibliothèque.
- Écart assumé avec le cahier : le cahier présente os-ken comme repli ; on l'adopte d'emblée. Aucun contournement silencieux : cet ADR en fait foi.
- Statut de validation : validé face à un vrai Open vSwitch 3.3.9 en espace utilisateur (flux, meters, statistiques, découverte LLDP sur ports patch, déconnexion) ; **NON VALIDÉ EN ENVIRONNEMENT RÉEL** avec le datapath noyau.
