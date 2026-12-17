FROM node:24.22.2-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/netmodel/package.json ./packages/netmodel/package.json
COPY services/simulator/package.json ./services/simulator/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN npm ci
COPY packages ./packages
COPY apps ./apps
COPY services/simulator ./services/simulator
COPY tsconfig.base.json tsconfig.json ./
RUN npm run build --workspace=@sdn/web

FROM nginxinc/nginx-unprivileged:1.29.3-alpine
COPY apps/web/nginx.conf.template /etc/nginx/templates/default.conf.template
ENV PUBLIC_HTTPS_PORT=8443 NGINX_ENVSUBST_FILTER=^PUBLIC_
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080 8443
