FROM node:24-bookworm-slim
WORKDIR /app/server
RUN apt-get update && apt-get install -y --no-install-recommends libudev1 ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY server/package*.json ./
RUN npm ci --omit=dev --ignore-scripts && node -e "require('usb'); require('ws')"
COPY *.js index.html studio.css /app/
COPY assets/payloads.* /app/assets/
COPY armada/*.js /app/armada/
COPY server/*.cjs server/index.html server/remote.* ./
ENV HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
CMD ["node","server.cjs"]
