FROM node:24-bookworm-slim
WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
COPY package*.json ./
COPY compat/ compat/
RUN npm ci --omit=dev --ignore-scripts && \
    npx playwright install --with-deps firefox && \
    apt-get install -y --no-install-recommends xvfb xauth && \
    rm -rf /var/lib/apt/lists/* && npm cache clean --force && \
    mkdir -p /app/session && chown node:node /app/session && chmod 700 /app/session
COPY src/ src/
USER node
ENV HOST=0.0.0.0 PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1))"
CMD ["xvfb-run","-a","node","src/server.js"]
