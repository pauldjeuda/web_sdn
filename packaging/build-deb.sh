#!/usr/bin/env bash
# Construit le paquet Debian « sdn-platform » (interface web, API, worker, contrôleur, agent, scripts d'installation).
# Usage : bash packaging/build-deb.sh [--no-build]   → dist-deb/sdn-platform_<version>_all.deb
# Prérequis : npm ci déjà fait, dpkg-deb. Le paquet ne contient AUCUN secret : .env, clés et certificats sont exclus.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT=$PWD
VERSION=$(node -p "require('./package.json').version")
OUT=$ROOT/dist-deb
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
PKG=$STAGE/pkg
P=$PKG/opt/sdn/platform

[[ ${1:-} == --no-build ]] || npm run build
[[ -f apps/api/dist/server.js && -f apps/web/dist/index.html ]] || { echo "Build manquant : lancer npm run build." >&2; exit 1; }

install -d "$P/apps/api" "$P/apps/web" "$P/packages" "$P/docker/mysql" "$P/tools" "$PKG/opt/sdn/hypervisor" "$PKG/DEBIAN"

# Dépendances d'exécution uniquement, résolues depuis le verrou (installation reproductible).
cp package.json package-lock.json "$STAGE/"
for w in apps/api apps/web packages/shared packages/netmodel services/simulator; do mkdir -p "$STAGE/$w"; cp "$w/package.json" "$STAGE/$w/"; done
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)
# argon2 : binaire précompilé fourni par le paquet npm (ignore-scripts ne le désactive pas).
cp -a "$STAGE/node_modules" "$P/node_modules"
# Certaines dépendances sont installées au niveau de l'espace de travail (ex. apps/api/node_modules/ws) : à copier aussi.
for w in apps/api packages/shared packages/netmodel; do
  [[ -d $STAGE/$w/node_modules ]] && { install -d "$P/$w"; cp -a "$STAGE/$w/node_modules" "$P/$w/node_modules"; }
done
# Les liens d'espace de travail pointent vers les sources : on les remplace par les paquets construits.
rm -rf "$P/node_modules/@sdn"; install -d "$P/node_modules/@sdn"
for pkg in shared netmodel; do
  install -d "$P/packages/$pkg"; cp -a "packages/$pkg/dist" "packages/$pkg/package.json" "$P/packages/$pkg/"
  [[ -d packages/$pkg/openapi ]] && cp -a "packages/$pkg/openapi" "$P/packages/$pkg/"
  ln -s "../../packages/$pkg" "$P/node_modules/@sdn/$pkg"
done
cp -a apps/api/dist apps/api/package.json "$P/apps/api/"
cp package.json "$P/package.json"
cp -a apps/web/dist "$P/web"
cp apps/web/nginx.conf.template "$P/nginx.conf.template"
cp .env.example "$P/env.example"
cp docker/mysql/001-schema.sql "$P/docker/mysql/"
cp services/simulator/dist/contract-check.js "$P/tools/contract-check.js"
rm -rf "$P/apps/web"

# Hyperviseur : sources de l'agent et du contrôleur + scripts d'installation (les venv sont créés à « sdnctl setup »).
H=$PKG/opt/sdn/hypervisor
install -d "$H/services" "$H/scripts" "$H/deploy"
for svc in agent controller; do
  cp -a "services/$svc" "$H/services/$svc"
  find "$H/services/$svc" \( -name __pycache__ -o -name '*.egg-info' -o -name build -o -name tests -o -name Dockerfile -o -name .pytest_cache -o -name .mypy_cache -o -name .ruff_cache \) -prune -exec rm -rf {} +
done
cp -a scripts/real "$H/scripts/real"
cp -a deploy/systemd "$H/deploy/systemd"

install -D -m 0755 packaging/sdnctl "$PKG/usr/sbin/sdnctl"
install -D -m 0644 packaging/systemd/sdn-api.service "$PKG/lib/systemd/system/sdn-api.service"
install -D -m 0644 packaging/systemd/sdn-worker.service "$PKG/lib/systemd/system/sdn-worker.service"
install -d "$PKG/usr/share/doc/sdn-platform"
cp docs/RECETTE-REELLE.md docs/PENDING-REAL-ENV.md docs/runbook-real-env.md "$PKG/usr/share/doc/sdn-platform/"
cp README.md "$PKG/usr/share/doc/sdn-platform/README.md"

sed "s/@VERSION@/$VERSION/" packaging/debian/control.in >"$PKG/DEBIAN/control"
for script in postinst prerm postrm; do install -m 0755 "packaging/debian/$script" "$PKG/DEBIAN/$script"; done

# Garde-fou : le serveur et le worker doivent pouvoir charger toutes leurs dépendances depuis l'arbre du paquet.
(cd "$P/apps/api" && node --input-type=module -e "
for (const file of ['server', 'worker', 'migrate', 'bootstrap-real']) {
  const text = (await import('node:fs')).readFileSync('dist/' + file + '.js', 'utf8');
  for (const m of text.matchAll(/from '([^'./][^']*)'/g)) { try { await import(import.meta.resolve(m[1])); } catch (e) { if (e.code === 'ERR_MODULE_NOT_FOUND' || e.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') { console.error('Dépendance introuvable dans le paquet :', m[1], '(' + file + ')'); process.exit(1); } } }
}") || { echo "ERREUR : dépendances d'exécution manquantes dans le paquet." >&2; exit 1; }

# Garde-fou : aucun secret ni artefact de développement dans le paquet.
if find "$PKG" \( -name '.env' -o -name '*.key' -o -name '*.pem' -o -name 'jwt.*' -o -name '*.sqlite' \) -not -path '*/node_modules/*' | grep -q .; then
  echo "ERREUR : un fichier secret figure dans le paquet." >&2; find "$PKG" \( -name '.env' -o -name '*.key' -o -name '*.pem' -o -name 'jwt.*' \) -not -path '*/node_modules/*' >&2; exit 1
fi
SIZE=$(du -sk "$PKG" | cut -f1)
echo "Installed-Size: $SIZE" >>"$PKG/DEBIAN/control"
mkdir -p "$OUT"
find "$PKG" -type d -exec chmod 0755 {} +
dpkg-deb --root-owner-group -Zxz --build "$PKG" "$OUT/sdn-platform_${VERSION}_all.deb" >/dev/null
echo "Paquet : $OUT/sdn-platform_${VERSION}_all.deb ($(du -h "$OUT/sdn-platform_${VERSION}_all.deb" | cut -f1))"
