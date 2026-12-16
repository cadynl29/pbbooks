FROM node:22-alpine
WORKDIR /app
COPY package.json server.js seed.json ud-seed.json ./
COPY public ./public
COPY templates ./templates
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
RUN mkdir -p /data
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
