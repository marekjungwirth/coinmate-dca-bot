FROM node:24-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV DATA_DIR=/app/data \
    LOG_DIR=/app/logs

EXPOSE 3000

CMD ["node", "server.js"]
