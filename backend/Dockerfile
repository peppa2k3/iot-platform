FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
WORKDIR /app
COPY package*.json .
RUN npm ci --omit=dev
COPY src src
ENV NODE_OPTIONS=--max-old-space-size=96
USER 1000:1000
HEALTHCHECK --interval=20s --timeout=4s CMD wget -qO /dev/null http://127.0.0.1:3000/api/health || exit 1
CMD ["node","src/index.js"]
