FROM node:24-bookworm-slim
COPY mock-oidc.mjs /mock-oidc.mjs
USER node
CMD ["node", "/mock-oidc.mjs"]
