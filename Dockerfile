FROM node:24-alpine

WORKDIR /app
COPY package.json bridge.mjs calendar.mjs calendar.png logo.png LICENSE ./

ENV NODE_ENV=production
EXPOSE 7010
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-7010}/health" || exit 1

CMD ["node", "bridge.mjs"]
