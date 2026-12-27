# ADR-002 — CSP stricte et dessin de topologie provisoire

> **Remplacé par [ADR-004](ADR-004-react-flow-csp.md)** (phase 3).

## Contexte

Le document demande une CSP sans `unsafe-inline` et un canevas React Flow. React Flow positionne ses nœuds avec des styles calculés dans le DOM, incompatibles avec cette politique de style stricte.

## Décision

Le premier écran dessine la topologie avec un SVG et des classes CSS locales. La CSP de Nginx conserve `style-src 'self'` sans `unsafe-inline`.

## Conséquences

Le graphe reste consultable, mais le déplacement des nœuds, le câblage, la mini-carte interactive, l’auto-disposition et l’enregistrement des positions ne sont pas disponibles. Une implémentation interactive doit conserver la politique CSP ou faire l’objet d’une décision de sécurité explicite.
