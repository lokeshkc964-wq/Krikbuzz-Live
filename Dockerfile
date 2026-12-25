FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY redis-hub.mjs redis-events.mjs wicket-push.mjs storage.mjs commentary.mjs server-mobile.mjs ./
COPY public-mobile ./public-mobile
ENV PORT=3000 DATA_DIR=/app/data NODE_ENV=production
RUN mkdir -p /app/data && chown -R node:node /app
USER node
EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node","server-mobile.mjs"]
