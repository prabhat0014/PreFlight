# PreFlight backend API.
# Build context is this folder (backend/). Fargate runs linux/amd64, so build for that platform
# (required on Apple Silicon):
#   docker buildx build --platform linux/amd64 -t <dockerhub-user>/preflight-api:<version> --push .
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

# RDS CA bundle, used to verify the database certificate (DB_SSL=verify, the default).
ADD --chmod=0444 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /etc/ssl/rds-global-bundle.pem

COPY server.js ./
COPY src ./src

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
