# PreFlight agent image (public, Docker Hub).
# Build context is the pentest/ folder. Use deploy/publish-agent.sh to build and push a versioned multi-arch image.
FROM node:22-alpine

LABEL org.opencontainers.image.title="PreFlight agent" \
      org.opencontainers.image.description="Runs API security probes against a local app and uploads the raw responses to PreFlight" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production
WORKDIR /app

# No npm dependencies: the agent uses Node's built-in fetch.
# The agent only sends requests and records responses. The detection rules live in the backend.
COPY agent/package.json ./package.json
COPY agent/probes.js ./probes.js
COPY agent/agent.js ./agent.js

USER node
ENTRYPOINT ["node", "agent.js"]
