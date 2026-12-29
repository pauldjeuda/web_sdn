# ADR-006 — Service privilégié à catalogue fermé et installation sans terminal

## Contexte

La plateforme doit vérifier, installer et configurer ses ressources annexes sans ligne de commande. Installer un paquet ou démarrer un service exige root ; l'API, exposée au réseau, ne doit pas l'être.

## Décision

- Un service root distinct, `sdn-helper`, écoute une socket Unix (0660, groupe `sdn-platform`). Il n'accepte que `check`, `install` et `restart` suivis d'un identifiant de son catalogue compilé. Aucune commande, aucun paquet, aucune adresse n'est transmis par l'API.
- `sdn-firstboot` configure l'hôte après l'installation du paquet, réessaie seul en cas d'échec et applique les migrations après une mise à jour.
- Node est embarqué dans le paquet (version et empreinte figées), car Ubuntu 24.04 ne fournit que Node 18.
- Le premier administrateur se crée dans l'interface, une seule fois, et uniquement depuis l'hôte (adresse de bouclage). L'API n'écoute que sur 127.0.0.1 pour que cette adresse ne puisse pas être falsifiée.

## Conséquences

- Une API compromise peut installer ou redémarrer ce que prévoit le catalogue, rien d'autre.
- `sdn-helper` reste un service root : tout ajout au catalogue se relit comme du code privilégié.
- L'empreinte des images Debian vient du même site que l'image (HTTPS) : elle protège d'un téléchargement altéré, pas d'un site compromis.
- Sur un serveur sans écran, il faut un tunnel SSH pour créer l'administrateur.
