# ADR-004 — React Flow et CSP : `style-src-attr` limité aux attributs

Remplace [ADR-002](ADR-002-strict-csp-topology.md).

## Contexte

Le cahier demande une carte interactive (déplacement, câblage glisser-déposer, mini-carte, auto-disposition). React Flow positionne ses nœuds par des attributs `style` calculés (`transform`), que `style-src 'self'` bloque. La règle du projet est de ne **jamais** ouvrir `unsafe-inline` globalement.

## Décision

- La CSP garde `script-src 'self'` et `style-src 'self'` (aucun `<style>` ni script en ligne).
- Elle ajoute uniquement `style-src-attr 'unsafe-inline'` : autorisation limitée aux **attributs `style`** (pas aux balises `<style>` ni aux scripts). Un attribut `style` ne peut pas exécuter de code ; le risque résiduel est la modification d'apparence par une injection HTML, déjà contrée par l'échappement de React et `script-src 'self'`.
- `font-src 'self' data:` : la feuille de style produite par Vite embarque des polices en URI `data:` ; sans cette directive elles étaient bloquées (violation détectée par le test Playwright).
- Le test e2e `topologie.spec.mjs` échoue si le navigateur signale une violation de CSP.

## Conséquences

- Interface interactive conforme au cahier ; la surface d'attaque XSS n'augmente pas (scripts toujours bloqués en ligne).
- À revoir si React Flow ou un remplaçant permet de se passer d'attributs `style` en ligne.
