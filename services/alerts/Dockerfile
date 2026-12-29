# Same base as the pointer and the keeper, pinned by digest for the same reason: see services/keeper/Dockerfile.
# No runtime dependencies: Telegram's API and X Layer's RPC are plain HTTPS, and storage is Node's own SQLite.
FROM node:26-slim@sha256:14bf3eac4bf209d906d3c41256597d3ab1f926b2e93a79e9bdfe1efd32454239

ENV TZ=UTC \
    NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8080

WORKDIR /app
COPY package.json ./
COPY src ./src

EXPOSE 8080
CMD ["node", "--experimental-strip-types", "src/main.ts"]
