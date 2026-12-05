FROM node:22-alpine
WORKDIR /app
COPY server.js lib.js ./
COPY public ./public
USER node
CMD ["node", "server.js"]
