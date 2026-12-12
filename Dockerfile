# Image for the API and the worker. Build from the repository root:
#   docker build --build-arg APP=api -t sealdoc-api .
#   docker build --build-arg APP=worker -t sealdoc-worker .
ARG NODE_IMAGE=node:22-slim

FROM ${NODE_IMAGE} AS build
ARG APP
RUN test -n "$APP" || (echo "Pass --build-arg APP=api or APP=worker" && false)
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@sealdoc/${APP}
# A self-contained folder: package.json "files" keeps just dist, plus production dependencies.
RUN pnpm --filter @sealdoc/${APP} deploy --prod --legacy /out

FROM ${NODE_IMAGE}
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 8080
CMD ["node", "--enable-source-maps", "dist/index.js"]
