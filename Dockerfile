FROM node:22-alpine
WORKDIR /app
# 服务端入口与根目录的门面模块
COPY package.json server.mjs core.mjs knowledge.mjs storyteller.mjs engine.mjs cloud.mjs llm.mjs records.mjs ./
# 门面模块转发到的共享模块（服务端运行与浏览器按 ES 模块加载都需要）
COPY core ./core
COPY rules ./rules
COPY ai ./ai
COPY editions ./editions
COPY dist ./dist
COPY scripts ./scripts
# 数据目录预先建好并交给 node 用户：首次挂载命名卷时 Docker 会沿用这里的属主，否则非 root 进程写不进去
RUN mkdir -p /data && chown node:node /data
EXPOSE 3000
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    CLOUD_BRIDGE=0
# 房间、玩家档案与对局记录都在 /data，请挂载持久卷：docker run -v midnight-data:/data ...
VOLUME ["/data"]
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.mjs"]
