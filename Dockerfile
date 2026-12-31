FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
RUN mkdir /data && chown node /data
VOLUME /data
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
