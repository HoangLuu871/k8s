# Multi-stage-ish minimal image. Runs as non-root to satisfy the pod securityContext.
FROM node:20-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js ./
ENV PORT=8080
EXPOSE 8080
# node:alpine ships a non-root "node" user (uid 1000)
USER 1000
CMD ["node", "server.js"]
