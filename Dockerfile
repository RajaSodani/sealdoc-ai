# Images for the API, the worker and the web app. Build from the repository root:
#   docker build --build-arg APP=api -t sealdoc-api .
#   docker build --build-arg APP=worker -t sealdoc-worker .
#   docker build --build-arg APP=web --target web -t sealdoc-web .
ARG NODE_IMAGE=node:22-slim

FROM ${NODE_IMAGE} AS build
ARG APP
# The web app calls the API through its own /api route (see apps/web/src/app/api), so
# the browser sees one site. Baked in at build time, like every NEXT_PUBLIC_ value.
ARG NEXT_PUBLIC_API_URL=/api
RUN test -n "$APP" || (echo "Pass --build-arg APP=api, APP=worker or APP=web" && false)
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1 \
    NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@sealdoc/${APP}

# The web app: Next.js standalone server plus its static files.
FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production PORT=8080 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 8080
CMD ["node", "apps/web/server.js"]

# A self-contained folder: package.json "files" keeps just dist, plus production dependencies.
FROM build AS service-files
RUN pnpm --filter @sealdoc/${APP} deploy --prod --legacy /out

# The API or the worker (the default target).
FROM ${NODE_IMAGE} AS service
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=service-files --chown=node:node /out ./
USER node
EXPOSE 8080
CMD ["node", "--enable-source-maps", "dist/index.js"]
