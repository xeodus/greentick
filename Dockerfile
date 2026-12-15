FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY web ./web
RUN npm run build

FROM node:24-bookworm-slim AS bot
WORKDIR /app
ENV NODE_ENV=production GREENTICK_BIND=0.0.0.0 GREENTICK_STATE=/data/greentick.sqlite PORT=3000
RUN mkdir -p /data && chown node:node /data
COPY --chown=node:node package.json *.ts *.json ./
COPY --chown=node:node config ./config
USER node
CMD ["node", "bot.ts"]

FROM bot AS console
COPY --from=build --chown=node:node /app/dist ./dist
EXPOSE 3000
CMD ["node", "service.ts"]
