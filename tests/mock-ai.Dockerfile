FROM node:24-bookworm-slim
COPY mock-ai.mjs /mock-ai.mjs
USER node
CMD ["node", "/mock-ai.mjs"]
