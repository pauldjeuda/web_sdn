#!/usr/bin/env bash
# Fonctions communes aux scripts d'installation du mode réel. À sourcer, jamais à exécuter seul.
# Options communes : --dry-run (affiche sans rien modifier), --prefix DIR, --skip-system (ni utilisateurs, ni systemd, ni apt).
# shellcheck shell=bash

DRY_RUN=0
SKIP_SYSTEM=0
SDN_PREFIX=${SDN_PREFIX:-/opt/sdn}
SDN_ETC=${SDN_ETC:-/etc/sdn}
SDN_STATE=${SDN_STATE:-/var/lib/sdn}
SDN_UNITS=${SDN_UNITS:-/etc/systemd/system}
REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
export REPO_ROOT

say() { printf '[sdn] %s\n' "$*"; }
die() { printf '[sdn] ERREUR : %s\n' "$*" >&2; exit 1; }

parse_common_flags() {
  REMAINING=()
  while [[ $# -gt 0 ]]; do
    case $1 in
      --dry-run) DRY_RUN=1 ;;
      --skip-system) SKIP_SYSTEM=1 ;;
      --prefix) shift; [[ $# -gt 0 ]] || die "--prefix attend un dossier"; SDN_PREFIX=$1 ;;
      --etc) shift; [[ $# -gt 0 ]] || die "--etc attend un dossier"; SDN_ETC=$1 ;;
      --state) shift; [[ $# -gt 0 ]] || die "--state attend un dossier"; SDN_STATE=$1 ;;
      --units) shift; [[ $# -gt 0 ]] || die "--units attend un dossier"; SDN_UNITS=$1 ;;
      *) REMAINING+=("$1") ;;
    esac
    shift
  done
}

# Exécute une commande, ou l'affiche seulement en mode --dry-run.
run() {
  if [[ $DRY_RUN -eq 1 ]]; then printf '[dry-run] %s\n' "$*"; else "$@"; fi
}

need_root() {
  if [[ $SKIP_SYSTEM -eq 0 && $DRY_RUN -eq 0 && $EUID -ne 0 ]]; then
    die "exécuter avec les droits root sur un hôte de test dédié (ou utiliser --dry-run / --skip-system)."
  fi
}

# Installe un fichier depuis stdin : write_file CHEMIN MODE [PROPRIÉTAIRE:GROUPE]
write_file() {
  local path=$1 mode=$2 owner=${3:-}
  if [[ $DRY_RUN -eq 1 ]]; then printf '[dry-run] écrire %s (mode %s)\n' "$path" "$mode"; cat >/dev/null; return 0; fi
  mkdir -p "$(dirname "$path")"
  local temporary
  temporary=$(mktemp "$path.XXXXXX")
  cat >"$temporary"
  chmod "$mode" "$temporary"
  if [[ -n $owner && $SKIP_SYSTEM -eq 0 ]]; then chown "$owner" "$temporary"; fi
  mv "$temporary" "$path"
}

require_python312() {
  command -v python3.12 >/dev/null 2>&1 || die "python3.12 est requis (Ubuntu 24.04 ou Debian 13 recommandés)."
}

# Génère un jeton aléatoire UNE fois ; ne l'affiche jamais. Renvoie le chemin du fichier.
ensure_token() {
  local file=$SDN_ETC/adapter.token
  if [[ -s $file ]]; then say "jeton existant conservé ($file)"; return 0; fi
  if [[ $DRY_RUN -eq 1 ]]; then say "[dry-run] générer $file"; return 0; fi
  mkdir -p "$SDN_ETC"
  (umask 077; openssl rand -hex 32 >"$file")
  if [[ $SKIP_SYSTEM -eq 0 ]]; then getent group sdn >/dev/null 2>&1 || groupadd --system sdn; chown root:sdn "$file"; chmod 0640 "$file"; fi
  say "jeton généré dans $file (non affiché)"
}

system_user() {
  local name=$1
  [[ $SKIP_SYSTEM -eq 1 ]] && { say "--skip-system : utilisateur $name ignoré"; return 0; }
  getent group sdn >/dev/null 2>&1 || run groupadd --system sdn
  if id "$name" >/dev/null 2>&1; then say "utilisateur $name déjà présent"; return 0; fi
  run useradd --system --home-dir "$SDN_STATE/$name" --no-create-home --shell /usr/sbin/nologin --groups sdn "$name"
}

add_to_group_if_exists() {
  local user=$1 group=$2
  [[ $SKIP_SYSTEM -eq 1 ]] && return 0
  if getent group "$group" >/dev/null 2>&1; then run usermod -a -G "$group" "$user"; else say "groupe $group absent : ignoré"; fi
}
