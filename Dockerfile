FROM node:26-alpine

# Production by default: auth keys and API_KEY_PEPPER are required at start,
# and outbound http/private addresses stay off.
ENV NODE_ENV=production

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src/ ./src/
COPY sdk/ ./sdk/
COPY openapi/ ./openapi/
COPY examples/ ./examples/

# Files stay root-owned and read-only to the app; the process runs unprivileged.
USER node

EXPOSE 3000

CMD ["node", "src/server.js"]
