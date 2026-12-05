FROM node:24.22.3-bookworm-slim
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data NODE_NO_WARNINGS=1
WORKDIR /app
# heif-convert: iPhone/iPad HEIC photos are stored as JPG
RUN apt-get update && apt-get install -y --no-install-recommends libheif-examples && rm -rf /var/lib/apt/lists/*
COPY server.js preview.js broker.js push.js sharelink.js package.json ./
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
ENV BIND_ADDRESS=0.0.0.0
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
