# ADR-001 — Monorepo et contrats partagés

## Contexte

Le dépôt de départ était vide. Le simulateur, l’API et l’interface doivent partager des formats de données stricts.

## Décision

Créer un monorepo npm avec des workspaces TypeScript. Les schémas et valeurs métier sont regroupés dans `packages/shared`; le moteur de paquets et de connectivité, pur, est dans `packages/netmodel`. Le premier socle d’exécution utilise MySQL/Redis en conteneurs et un simulateur HTTP.

## Conséquences

Les contrats sont partagés par import. Le mode réel, les migrations complètes, les opérations asynchrones et plusieurs modules applicatifs restent des travaux identifiés dans `docs/PENDING-REAL-ENV.md` et `docs/PROGRESS.md`.
