# Same base as the keeper, pinned by digest for the same reason: the VPS's containerd image store re-resolves a
# bare tag at build time, which would change Node in the same step as a code change. See services/keeper/Dockerfile.
FROM node:26-slim@sha256:14bf3eac4bf209d906d3c41256597d3ab1f926b2e93a79e9bdfe1efd32454239

ENV TZ=UTC \
    NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8080

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src

EXPOSE 8080
CMD ["node", "--experimental-strip-types", "src/main.ts"]
