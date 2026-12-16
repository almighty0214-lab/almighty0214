FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY runtime/ ./runtime/
COPY start.mjs ./
COPY licenses/ ./licenses/
USER node
EXPOSE 10000
CMD ["node", "start.mjs"]
