FROM node:22.23.5-alpine
WORKDIR /app
COPY package.json package-lock.json server.js ./
COPY public ./public
RUN mkdir -p /app/data && chown node:node /app/data
ENV PORT=3000 DATA_DIR=/app/data
EXPOSE 3000
USER node
CMD ["node", "server.js"]
