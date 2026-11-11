FROM mysql:8.4.7
COPY docker/mysql/init-users.sh /docker-entrypoint-initdb.d/001-users.sh
RUN chmod 0755 /docker-entrypoint-initdb.d/001-users.sh
