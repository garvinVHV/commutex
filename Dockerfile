FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DB_PATH=/data/commutex.db
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .
# The database (alarms, push subscriptions, price reports) lives here. Mount a persistent volume at /data
# or everything is lost on every redeploy. (Runs as root so a freshly mounted volume is writable.)
RUN mkdir -p /data
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
