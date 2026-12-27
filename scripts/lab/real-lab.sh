#!/usr/bin/env bash
# Laboratoire « réel partiel » : la plateforme en INFRA_MODE=real face à un VRAI Open vSwitch (espace utilisateur),
# au contrôleur os-ken et à l'agent réels, reliés en HTTPS mTLS. Seul libvirt/KVM manque (pas de machines virtuelles).
# Prérequis : pile native démarrée (MySQL + Redis : scripts/native-stack.sh start), openvswitch-switch, python3.12, .env.
# Usage : real-lab.sh up | down | status | test
# Tout vit dans $SDN_LAB_DIR (défaut /tmp/sdn-real-lab) ; base MySQL « sdn_lab », Redis base 1 : la pile de développement est intacte.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LAB="${SDN_REAL_LAB_DIR:-/tmp/sdn-real-lab}"
NATIVE="${SDN_NATIVE_DIR:-/tmp/sdn-native}"
OVS_DIR="$LAB/ovs"
LAB_API_PORT=3100; CONTROLLER_REST=18080; CONTROLLER_OFP=16653; AGENT_PORT=18443
cmd="${1:-status}"

say() { printf '[lab] %s\n' "$*"; }
wait_port() { for _ in $(seq 1 90); do (echo >"/dev/tcp/127.0.0.1/$1") 2>/dev/null && return 0; sleep 1; done; echo "Port $1 indisponible" >&2; return 1; }
spawn() { local name=$1; shift; (nohup "$@" >"$LAB/logs/$name.log" 2>&1 & echo $! >"$LAB/$name.pid"); }
descendants() { local child; for child in $(pgrep -P "$1" 2>/dev/null); do descendants "$child"; echo "$child"; done; }
stop_one() { # arrête le processus lancé ET toute sa descendance (npm -> sh -> node survivrait sinon)
  local pid="$LAB/$1.pid" p
  if [[ -f $pid ]]; then
    p="$(cat "$pid")"
    # shellcheck disable=SC2046
    kill $(descendants "$p") "$p" 2>/dev/null || true
    rm -f "$pid"
  fi
}

# shellcheck disable=SC1090
service_env() { # $1 = fichier d'environnement du service ; le jeton est injecté sans être écrit dans les journaux
  set -a; . "$1"; set +a
  export ADAPTER_TOKEN; ADAPTER_TOKEN="$(cat "$LAB/etc/adapter.token")"
}

api_env() {
  set -a; . "$ROOT/.env"; set +a
  export NODE_ENV=development INFRA_MODE=real API_PORT=$LAB_API_PORT DB_HOST=127.0.0.1 DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true DB_NAME=sdn_lab REDIS_URL=redis://127.0.0.1:6379/1
  export CONTROLLER_URL="https://localhost:$CONTROLLER_REST" INFRA_URL="https://localhost:$AGENT_PORT"
  export ADAPTER_TOKEN; ADAPTER_TOKEN="$(cat "$LAB/etc/adapter.token")"
  export ADAPTER_CA_PATH="$LAB/etc/mtls/ca.crt" ADAPTER_CERT_PATH="$LAB/client/platform.crt" ADAPTER_KEY_PATH="$LAB/client/platform.key"
  export OVS_CONTROLLER_TARGET="tcp:127.0.0.1:$CONTROLLER_OFP" VM_WAIT_MS=20000
  export APP_BASE_URL="http://127.0.0.1:$LAB_API_PORT" COOKIE_SECURE=false TRUST_PROXY_HOPS=0
  export JWT_PRIVATE_KEY_PATH="$ROOT/keys/jwt.key" JWT_PUBLIC_KEY_PATH="$ROOT/keys/jwt.pub"
  export RATE_LIMIT_LOGIN_IP_MAX=1000 RATE_LIMIT_API_PER_MIN=6000 RATE_LIMIT_MUTATIONS_PER_MIN=1200
}

up() {
  [[ -S $NATIVE/mysql/mysql.sock ]] || { echo "La pile native doit être démarrée (scripts/native-stack.sh start)." >&2; exit 1; }
  mkdir -p "$LAB/logs"
  SDN_LAB_DIR="$OVS_DIR" bash "$ROOT/scripts/lab/ovs-userspace.sh" start >/dev/null
  # Base recréée à chaque « up » : les ponts d'une exécution précédente (mêmes dpid) seraient des fantômes qui perturbent le contrôleur.
  for bridge in $(ovs-vsctl --db="unix:$OVS_DIR/db.sock" list-br 2>/dev/null); do ovs-vsctl --db="unix:$OVS_DIR/db.sock" --if-exists del-br "$bridge"; done
  if [[ ! -f $LAB/etc/mtls/ca.crt ]]; then
    say "certificats mTLS"
    bash "$ROOT/scripts/real/gen-certs.sh" "$LAB/certs" >/dev/null
    bash "$ROOT/scripts/real/install-certs.sh" --skip-system --etc "$LAB/etc" "$LAB/certs" >/dev/null
    mkdir -p "$LAB/client"; install -m 0600 "$LAB/certs/platform.key" "$LAB/certs/platform.crt" "$LAB/client/"
  fi
  stop_one controller; stop_one agent
  if true; then # réinstallé à chaque « up » : le laboratoire teste toujours le code courant
    say "installation de l'agent et du contrôleur (scripts/real/install-*.sh --skip-system)"
    for step in controller agent; do bash "$ROOT/scripts/real/install-$step.sh" --skip-system --prefix "$LAB/opt" --etc "$LAB/etc" --state "$LAB/var" --units "$LAB/units" >/dev/null; done
  fi
  export OVS_RUNDIR="$OVS_DIR" OVS_DBDIR="$OVS_DIR" OVS_LOGDIR="$OVS_DIR"
  stop_one controller; stop_one agent
  sed -i "s#^CONTROLLER_REST_PORT=.*#CONTROLLER_REST_PORT=$CONTROLLER_REST#; s#^CONTROLLER_OFP_PORT=.*#CONTROLLER_OFP_PORT=$CONTROLLER_OFP#; s#^CONTROLLER_REST_HOST=.*#CONTROLLER_REST_HOST=127.0.0.1#" "$LAB/etc/controller.env"
  sed -i "s#^AGENT_PORT=.*#AGENT_PORT=$AGENT_PORT#; s#^AGENT_HOST=.*#AGENT_HOST=127.0.0.1#" "$LAB/etc/agent.env"
  ( service_env "$LAB/etc/controller.env"; spawn controller "$LAB/opt/controller-venv/bin/python" -m sdn_controller )
  ( service_env "$LAB/etc/agent.env"; export OVS_DATAPATH_TYPE=netdev CONTROLLER_TARGET="tcp:127.0.0.1:$CONTROLLER_OFP"; spawn agent "$LAB/opt/agent-venv/bin/python" -m sdn_agent )
  wait_port $CONTROLLER_REST; wait_port $AGENT_PORT

  say "base sdn_lab et migrations"
  # shellcheck disable=SC1091
  eval "$(set -a; . "$ROOT/.env"; set +a; printf 'DB_MIGRATOR_USER=%q' "$DB_MIGRATOR_USER")"
  # shellcheck disable=SC2031
  mysql --no-defaults -uroot --socket="$NATIVE/mysql/mysql.sock" <<SQL
DROP DATABASE IF EXISTS sdn_lab;
CREATE DATABASE sdn_lab CHARACTER SET utf8mb4;
GRANT ALL PRIVILEGES ON sdn_lab.* TO '${DB_MIGRATOR_USER}'@'%' WITH GRANT OPTION;
SQL
  redis-cli -n 1 flushdb >/dev/null
  ( api_env; cd "$ROOT/apps/api" && npm run migrate >"$LAB/logs/migrate.log" 2>&1 )
  ( api_env; cd "$ROOT" && REAL_AGENT_PORT=$AGENT_PORT npm run bootstrap:real >"$LAB/logs/bootstrap.log" 2>&1 )
  ( api_env; cd "$ROOT" && npm run build >"$LAB/logs/build.log" 2>&1 )
  stop_one api; stop_one worker
  ( api_env; cd "$ROOT"; spawn api npm run start --workspace=@sdn/api; spawn worker npm run worker --workspace=@sdn/api )
  wait_port $LAB_API_PORT
  say "laboratoire prêt : API http://127.0.0.1:$LAB_API_PORT (INFRA_MODE=real), journaux dans $LAB/logs"
}

down() {
  for name in worker api agent controller; do stop_one "$name"; done
  pkill -f "sdn_controller|sdn_agent" 2>/dev/null || true
  SDN_LAB_DIR="$OVS_DIR" bash "$ROOT/scripts/lab/ovs-userspace.sh" stop >/dev/null || true
  say "laboratoire arrêté (dossier conservé : $LAB)"
}

status() { for n in controller agent api worker; do if [[ -f $LAB/$n.pid ]] && kill -0 "$(cat "$LAB/$n.pid")" 2>/dev/null; then echo "$n : en cours"; else echo "$n : arrêté"; fi; done; }

case "$cmd" in
  up) up ;;
  down) down ;;
  status) status ;;
  test)
    export OVS_RUNDIR="$OVS_DIR" OVS_DBDIR="$OVS_DIR" OVS_LOGDIR="$OVS_DIR" SDN_TEST_BASE="http://127.0.0.1:$LAB_API_PORT" SDN_LAB=1
    cd "$ROOT" && npx vitest run --config vitest.lab.config.ts ;;
  *) echo "usage : $0 up|down|status|test" >&2; exit 2 ;;
esac
