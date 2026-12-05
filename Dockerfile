FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs core.mjs knowledge.mjs storyteller.mjs engine.mjs cloud.mjs llm.mjs records.mjs ./
COPY dist ./dist
COPY scripts ./scripts
EXPOSE 3000
ENV PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    CLOUD_BRIDGE=0
# 房间、玩家档案与对局记录都在 /data，请挂载持久卷：docker run -v midnight-data:/data ...
VOLUME ["/data"]
USER node
CMD ["node", "server.mjs"]
