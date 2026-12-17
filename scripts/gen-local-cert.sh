#!/usr/bin/env bash
# Génère une autorité locale et un certificat serveur pour l'accès HTTPS de développement/démonstration.
# Idempotent : ne régénère rien si les fichiers existent (sauf avec --force). Aucun secret n'est versionné (certs/ est ignoré).
# Usage : scripts/gen-local-cert.sh [--force] [--dir certs] [--host nom.dns]...
set -euo pipefail
dir="certs"; force=0; hosts=("localhost")
while [ $# -gt 0 ]; do
  case "$1" in
    --force) force=1;;
    --dir) dir="$2"; shift;;
    --host) hosts+=("$2"); shift;;
    -h|--help) sed -n '2,5p' "$0"; exit 0;;
    *) echo "Option inconnue : $1" >&2; exit 2;;
  esac
  shift
done
command -v openssl >/dev/null || { echo "openssl est requis." >&2; exit 1; }
if [ "$force" -eq 0 ] && [ -f "$dir/server.crt" ] && [ -f "$dir/server.key" ] && [ -f "$dir/ca.crt" ]; then
  echo "Certificats déjà présents dans $dir (utilisez --force pour les régénérer)."; exit 0
fi
umask 077; mkdir -p "$dir"
san="DNS:localhost,IP:127.0.0.1,IP:::1"
for h in "${hosts[@]:1}"; do san="$san,DNS:$h"; done
openssl req -x509 -newkey rsa:3072 -nodes -days 825 -subj "/CN=SDN Plateforme CA locale" \
  -keyout "$dir/ca.key" -out "$dir/ca.crt" -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
openssl req -newkey rsa:3072 -nodes -subj "/CN=localhost" -keyout "$dir/server.key" -out "$dir/server.csr" 2>/dev/null
printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n' "$san" >"$dir/server.ext"
openssl x509 -req -in "$dir/server.csr" -CA "$dir/ca.crt" -CAkey "$dir/ca.key" -CAcreateserial -days 397 -sha256 -extfile "$dir/server.ext" -out "$dir/server.crt" 2>/dev/null
rm -f "$dir/server.csr" "$dir/server.ext" "$dir/ca.srl"
chmod 0644 "$dir/ca.crt" "$dir/server.crt"; chmod 0644 "$dir/server.key"  # lisible par l'utilisateur non privilégié du conteneur Nginx ; certs/ n'est jamais versionné
echo "Certificats créés dans $dir (CA : $dir/ca.crt). Faites confiance à la CA pour supprimer l'avertissement du navigateur."
