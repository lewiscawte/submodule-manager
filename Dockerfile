FROM node:25-alpine

RUN apk add --no-cache git

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY public ./public

ENV DASHBOARD_DATA_DIR=/data
EXPOSE 4287

CMD ["node", "server/index.js"]
