# The practice bots, as a small always-on worker. Needs BOT_SEED and nothing else.
FROM node:22-slim
WORKDIR /uncross
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --chown=node app/lib/uncross app/lib/uncross
COPY --chown=node scripts scripts
USER node
# The worker exits when its connection dies or its logins get old, and starts again fresh.
CMD ["sh", "-c", "while true; do node scripts/bots.ts; sleep 5; done"]
