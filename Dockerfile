FROM node:22-alpine
WORKDIR /app
COPY server.js lib.js ./
COPY public ./public
RUN mkdir data && chown node data
USER node
CMD ["node", "server.js"]
