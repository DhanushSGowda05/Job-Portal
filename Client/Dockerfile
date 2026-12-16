# ---- Stage 1: Build the React/Vite app ----
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

# These are build-time args because Vite bakes env vars into the
# bundle at build time, not at container runtime.
ARG VITE_BACKEND_URL=
ARG VITE_CLERK_PUBLISHABLE_KEY
ENV VITE_BACKEND_URL=$VITE_BACKEND_URL
ENV VITE_CLERK_PUBLISHABLE_KEY=$VITE_CLERK_PUBLISHABLE_KEY

RUN npm run build

# ---- Stage 2: Serve the built static files with Nginx ----
FROM nginxinc/nginx-unprivileged:1.29-alpine@sha256:0c79d56aee561a1d81c63f00eee5fb5fe29279560cdc55e91425133104c7fbe6

COPY --from=build --chown=nginx:nginx /app/dist /usr/share/nginx/html

# Custom nginx config for SPA routing (so /apply-job/123 etc. work on refresh)
COPY nginx.conf /etc/nginx/conf.d/default.conf

USER 101

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1

CMD ["nginx", "-g", "daemon off;"]
