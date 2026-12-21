#!/usr/bin/env bash
# Génère une autorité de certification locale et les certificats mTLS de la plateforme.
#   platform   : certificat CLIENT présenté par l'API/worker à l'agent et au contrôleur
#   agent      : certificat SERVEUR de l'agent d'infrastructure
#   controller : certificat SERVEUR de l'API du contrôleur
# Usage : gen-certs.sh [dossier] ; variable SDN_CERT_HOSTS = noms/IP supplémentaires (séparés par des virgules).
# Les clés privées restent dans le dossier (mode 0600) ; ne jamais les versionner.
set -euo pipefail
umask 077
target=${1:-keys/mtls}
hosts=${SDN_CERT_HOSTS:-}
days=${SDN_CERT_DAYS:-365}
mkdir -p "$target"

alt_names() {
  local index=1 entry names="DNS.1 = localhost"$'\n'"IP.1 = 127.0.0.1"$'\n'
  local dns=1 ip=1
  for entry in ${hosts//,/ }; do
    if [[ $entry =~ ^[0-9.]+$ ]]; then ip=$((ip + 1)); names+="IP.$ip = $entry"$'\n'
    else dns=$((dns + 1)); names+="DNS.$dns = $entry"$'\n'; fi
    index=$((index + 1))
  done
  printf '%s' "$names"
}

openssl genrsa -out "$target/ca.key" 4096 2>/dev/null
openssl req -x509 -new -nodes -key "$target/ca.key" -sha256 -days "$days" \
  -subj '/CN=SDN Platform Local CA' -out "$target/ca.crt"

issue() {
  local identity=$1 usage=$2 sans=$3
  openssl genrsa -out "$target/$identity.key" 2048 2>/dev/null
  openssl req -new -key "$target/$identity.key" -subj "/CN=sdn-$identity" -out "$target/$identity.csr"
  {
    echo "basicConstraints = CA:FALSE"
    echo "keyUsage = digitalSignature, keyEncipherment"
    echo "extendedKeyUsage = $usage"
    if [[ -n $sans ]]; then echo "subjectAltName = @alt"; echo "[alt]"; printf '%s' "$sans"; fi
  } > "$target/$identity.ext"
  openssl x509 -req -in "$target/$identity.csr" -CA "$target/ca.crt" -CAkey "$target/ca.key" \
    -CAcreateserial -out "$target/$identity.crt" -days "$days" -sha256 -extfile "$target/$identity.ext" 2>/dev/null
  rm -f "$target/$identity.csr" "$target/$identity.ext"
}

issue platform clientAuth ""
issue agent serverAuth "$(alt_names)"
issue controller serverAuth "$(alt_names)"
chmod 0600 "$target"/*.key
chmod 0644 "$target"/*.crt
echo "Certificats générés dans $target (validité ${days} jours). Protéger ca.key et remplacer ces certificats avant toute mise en production."
