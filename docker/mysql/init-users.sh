#!/bin/sh
set -eu
case "${DB_APP_USER}" in (*[!a-zA-Z0-9_]*|'') echo "DB_APP_USER must use letters, digits and underscores" >&2; exit 1;; esac
case "${DB_MIGRATOR_USER}" in (*[!a-zA-Z0-9_]*|'') echo "DB_MIGRATOR_USER must use letters, digits and underscores" >&2; exit 1;; esac
case "${DB_APP_PASSWORD}${DB_MIGRATOR_PASSWORD}" in (*[!a-zA-Z0-9_-]*|'') echo "Database passwords must use letters, digits, underscores or hyphens" >&2; exit 1;; esac
mysql --protocol=socket -uroot -p"${MYSQL_ROOT_PASSWORD}" <<SQL
CREATE USER IF NOT EXISTS '${DB_APP_USER}'@'%' IDENTIFIED BY '${DB_APP_PASSWORD}';
CREATE USER IF NOT EXISTS '${DB_MIGRATOR_USER}'@'%' IDENTIFIED BY '${DB_MIGRATOR_PASSWORD}';
GRANT ALL PRIVILEGES ON \`${MYSQL_DATABASE}\`.* TO '${DB_MIGRATOR_USER}'@'%' WITH GRANT OPTION;
SQL
