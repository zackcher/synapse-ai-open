FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates fonts-liberation && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml ./
RUN printf 'onlyBuiltDependencies:\n  - esbuild\n  - ffmpeg-static\n' > pnpm-workspace.yaml
RUN corepack enable && corepack prepare pnpm@10.11.0 --activate && pnpm install --frozen-lockfile
COPY src ./src
COPY cloudflare ./cloudflare
COPY scripts ./scripts
COPY samples ./samples
RUN node scripts/build-server.mjs && mkdir /data && chown node:node /data /app
USER node
ENV NODE_ENV=production SYNAPSE_DATA_DIR=/data PORT=8788
EXPOSE 8788
VOLUME ["/data"]
CMD ["node","server-dist/service.mjs"]
