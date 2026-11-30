# EXPECT has no runtime dependencies: the image is Node plus the source. No install step.
FROM node:24-alpine

ENV NODE_ENV=production \
    EXPECT_IN_DOCKER=1 \
    PORT=3000 \
    PROXY_PORT=3001 \
    SHOP_PORT=4000 \
    DATA_DIR=/data

WORKDIR /app
COPY package.json ./
COPY engine ./engine
COPY recorder ./recorder
COPY server ./server
COPY studio ./studio
COPY demo-shop ./demo-shop

# Recordings are kept in /data (a volume in docker-compose.yml). The app still runs if it is read-only.
RUN mkdir -p /data && chown -R node:node /data
USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.js"]
