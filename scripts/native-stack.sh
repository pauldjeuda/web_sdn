#!/usr/bin/env bash
# Pile native SANS Docker (développement et recette dans un environnement sans démon Docker).
# Démarre MySQL, Redis, simulateur, API, worker et Nginx (page statique + proxy) depuis le dépôt.
# Prérequis : mysqld, redis-server, nginx, node, .env et keys/ (voir `node scripts/bootstrap-env.mjs`
# et `node scripts/gen-keys.mjs`). Usage : scripts/native-stack.sh start|stop|restart-app|status
# NON VALIDÉ EN ENVIRONNEMENT RÉEL : MySQL local peut être 8.0 alors que la cible est 8.4.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN="${SDN_NATIVE_DIR:-/tmp/sdn-native}"
cmd="${1:-status}"
mkdir -p "$RUN"/{mysql,redis,logs,nginx}

load_env() { set -a; # shellcheck disable=SC1091
  . "$ROOT/.env"; set +a
  export DB_HOST=127.0.0.1 DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true REDIS_URL=redis://127.0.0.1:6379 \
    CONTROLLER_URL=http://127.0.0.1:9000/controller INFRA_URL=http://127.0.0.1:9000/infra \
    JWT_PRIVATE_KEY_PATH="$ROOT/keys/jwt.key" JWT_PUBLIC_KEY_PATH="$ROOT/keys/jwt.pub" \
    APP_BASE_URL="https://localhost:8443" COOKIE_SECURE=true \
    TRUST_PROXY_HOPS="${TRUST_PROXY_HOPS:-1}" RATE_LIMIT_LOGIN_IP_MAX="${RATE_LIMIT_LOGIN_IP_MAX:-1000}" \
    RATE_LIMIT_API_PER_MIN="${RATE_LIMIT_API_PER_MIN:-6000}" RATE_LIMIT_MUTATIONS_PER_MIN="${RATE_LIMIT_MUTATIONS_PER_MIN:-1200}"; }

spawn() { local name="$1"; shift
  (cd "$ROOT/${WORKDIR:-.}" && nohup "$@" >"$RUN/logs/$name.log" 2>&1 & echo $! >"$RUN/$name.pid"); }

wait_port() { for _ in $(seq 1 60); do (echo >"/dev/tcp/127.0.0.1/$1") 2>/dev/null && return 0; sleep 1; done
  echo "Port $1 indisponible" >&2; return 1; }

start_web() {
  [ -f "$RUN/nginx.pid" ] && kill "$(cat "$RUN/nginx.pid")" 2>/dev/null && sleep 1 || true
  (cd "$ROOT" && npm run build --workspace=@sdn/web >"$RUN/logs/web-build.log" 2>&1)
  "$ROOT/scripts/gen-local-cert.sh" --dir "$RUN/certs" >/dev/null
  sed -e "s#resolver .*##" -e "s#set \$api_server .*#set \$api_server http://127.0.0.1:3000;#" \
      -e "s#/usr/share/nginx/html#$ROOT/apps/web/dist#" -e "s#/etc/nginx/certs#$RUN/certs#" \
      -e 's#\${PUBLIC_HTTPS_PORT}#8443#' "$ROOT/apps/web/nginx.conf.template" >"$RUN/nginx/site.conf"
  cat >"$RUN/nginx/nginx.conf" <<NGX
pid $RUN/nginx.pid; error_log $RUN/logs/nginx-error.log; daemon on;
events {}
http { include /etc/nginx/mime.types; access_log $RUN/logs/nginx-access.log;
  client_body_temp_path $RUN/nginx/body; proxy_temp_path $RUN/nginx/proxy; fastcgi_temp_path $RUN/nginx/fc;
  uwsgi_temp_path $RUN/nginx/uw; scgi_temp_path $RUN/nginx/sc;
  include $RUN/nginx/site.conf; }
NGX
  nginx -c "$RUN/nginx/nginx.conf" >/dev/null 2>&1 </dev/null
  wait_port 8443
}

start() {
  load_env
  if [ ! -d "$RUN/mysql/mysql" ]; then
    mysqld --no-defaults --initialize-insecure --datadir="$RUN/mysql" --user=mysql >"$RUN/logs/mysql-init.log" 2>&1
  fi
  mkdir -p /var/run/mysqld && chown mysql:mysql /var/run/mysqld "$RUN/mysql" 2>/dev/null || true
  spawn mysql mysqld --no-defaults --user=mysql --datadir="$RUN/mysql" --socket="$RUN/mysql/mysql.sock" \
    --port=3306 --bind-address=127.0.0.1 --mysqlx=OFF --log-bin-trust-function-creators=1
  for _ in $(seq 1 60); do mysqladmin --no-defaults -uroot --socket="$RUN/mysql/mysql.sock" ping >/dev/null 2>&1 && break; sleep 1; done
  mysql --no-defaults -uroot --socket="$RUN/mysql/mysql.sock" <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS '${DB_APP_USER}'@'%' IDENTIFIED BY '${DB_APP_PASSWORD}';
CREATE USER IF NOT EXISTS '${DB_MIGRATOR_USER}'@'%' IDENTIFIED BY '${DB_MIGRATOR_PASSWORD}';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_MIGRATOR_USER}'@'%' WITH GRANT OPTION;
SQL
  spawn redis redis-server --port 6379 --bind 127.0.0.1 --dir "$RUN/redis" --appendonly yes
  wait_port 6379
  (cd "$ROOT/apps/api" && npm run migrate >"$RUN/logs/migrate.log" 2>&1)
  (cd "$ROOT" && npm run seed:demo >"$RUN/logs/seed.log" 2>&1) || true
  WORKDIR=. SIMULATOR_PORT=9000 spawn simulator npm run start --workspace=@sdn/simulator
  wait_port 9000
  WORKDIR=. API_PORT=3000 spawn api npm run start --workspace=@sdn/api
  WORKDIR=. spawn worker npm run worker --workspace=@sdn/api
  wait_port 3000
  start_web
  wait_port 8443
  echo "Pile native démarrée : https://localhost:8443 (HTTP :8080 redirige ; CA : $RUN/certs/ca.crt) (journaux : $RUN/logs)"
}

# Arrête un processus et toute sa descendance (npm -> sh -> node) : sinon des serveurs orphelins survivent.
descendants() { local child; for child in $(pgrep -P "$1" 2>/dev/null); do descendants "$child"; echo "$child"; done; }
kill_tree() { local pid="$1"; # shellcheck disable=SC2046
  kill $(descendants "$pid") "$pid" 2>/dev/null || true; }

stop() {
  [ -f "$RUN/nginx.pid" ] && kill "$(cat "$RUN/nginx.pid")" 2>/dev/null || true
  for n in worker api simulator redis mysql; do
    [ -f "$RUN/$n.pid" ] && kill_tree "$(cat "$RUN/$n.pid")"
  done
}

kill_port() { for pid in $(ss -ltnp 2>/dev/null | grep ":$1 " | grep -o 'pid=[0-9]*' | cut -d= -f2); do kill "$pid" 2>/dev/null || true; done; }

# Reconstruit puis relance uniquement simulateur, API, worker et page web (MySQL et Redis restent en place).
restart_app() {
  load_env
  (cd "$ROOT" && npm run build >"$RUN/logs/build.log" 2>&1)
  (cd "$ROOT/apps/api" && npm run migrate >"$RUN/logs/migrate.log" 2>&1)
  kill_port 3000; kill_port 9000
  [ -f "$RUN/worker.pid" ] && kill_tree "$(cat "$RUN/worker.pid")"
  [ -f "$RUN/api.pid" ] && kill_tree "$(cat "$RUN/api.pid")"
  [ -f "$RUN/simulator.pid" ] && kill_tree "$(cat "$RUN/simulator.pid")"
  sleep 2
  WORKDIR=. SIMULATOR_PORT=9000 spawn simulator npm run start --workspace=@sdn/simulator
  wait_port 9000
  WORKDIR=. API_PORT=3000 spawn api npm run start --workspace=@sdn/api
  WORKDIR=. spawn worker npm run worker --workspace=@sdn/api
  wait_port 3000
  start_web
  echo "Application relancée."
}

status() { for n in mysql redis simulator api worker; do
  if [ -f "$RUN/$n.pid" ] && kill -0 "$(cat "$RUN/$n.pid")" 2>/dev/null; then echo "$n : en cours"; else echo "$n : arrêté"; fi; done; }

case "$cmd" in start) start;; restart-app) restart_app;; stop) stop;; status) status;; *) echo "Usage : $0 start|stop|restart-app|status" >&2; exit 2;; esac
