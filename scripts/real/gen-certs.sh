#!/usr/bin/env bash
set -euo pipefail
umask 077
target=${1:-keys/mtls}
mkdir -p "$target"
openssl genrsa -out "$target/ca.key" 4096
openssl req -x509 -new -nodes -key "$target/ca.key" -sha256 -days 365 -subj '/CN=SDN Platform Development CA' -out "$target/ca.crt"
for identity in platform agent; do
  openssl genrsa -out "$target/$identity.key" 2048
  openssl req -new -key "$target/$identity.key" -subj "/CN=sdn-$identity" -out "$target/$identity.csr"
  openssl x509 -req -in "$target/$identity.csr" -CA "$target/ca.crt" -CAkey "$target/ca.key" -CAcreateserial -out "$target/$identity.crt" -days 365 -sha256
done
chmod 0600 "$target"/*.key
echo "Development certificates generated in $target. Protect the CA key and replace these certificates before production."
