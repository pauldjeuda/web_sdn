# Versions épinglées

Référence relevée le 11 novembre 2026. Les versions directes sont épinglées dans les manifests npm et `services/*/pyproject.toml`.

| Composant         |                                                     Version |
| ----------------- | ----------------------------------------------------------: |
| Node.js           |                                                 24.22.2 LTS |
| Express           |                                                       5.3.0 |
| TypeScript        |                                                       5.9.3 |
| Zod               |                                                       4.6.7 |
| React / React DOM |                                                      19.3.1 |
| Vite              |                                                       8.3.8 |
| Sequelize         |                                                      6.37.8 |
| mysql2            |                                                      3.24.6 |
| Umzug             |                                                       3.8.2 |
| ESLint            |                                                     10.14.0 |
| Vitest            |                                                       5.1.0 |
| MySQL             |                                                       8.4.7 |
| Redis             |                                                       7.4.3 |
| Python agent      |                                                     3.12.12 |
| FastAPI           |                                                     0.168.2 |
| os-ken            | 5.0.0 (Python 3.12), remplace Ryu — voir ADR-003 et ADR-005 |
| ws                |                                                      8.23.3 |
| pytest            |                                                       9.2.0 |

Node 24 est une branche LTS ; React 19 et Express 5 sont documentés comme versions stables par leurs éditeurs. Pour une mise à jour, vérifier les notes officielles de Node, React, Express, Vite, MySQL, Redis et Ryu, puis verrouiller à nouveau les dépendances avec le lockfile.
