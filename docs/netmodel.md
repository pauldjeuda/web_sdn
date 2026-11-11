# Moteur réseau

`packages/netmodel` regroupe des fonctions sans E/S : comparaison de CIDR, chevauchement/couverture des critères, validation de règles, détection de conflits, protection du trafic de gestion, cookies gérés, évaluation de chemin et compilateurs de modèles.

Les décisions de flux sont déterministes pour un ensemble de règles identique. Le calcul de chemin prend les règles simulées et la topologie actuelle ; les cartes de ports réelles et la correspondance complète des actions OpenFlow restent à parfaire.
