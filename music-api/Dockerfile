FROM node:22-alpine
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY api ./api
COPY server.cjs ./

ENV PORT=8787
ENV HOST=0.0.0.0
EXPOSE 8787
CMD ["node", "server.cjs"]
