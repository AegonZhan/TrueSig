FROM node:24-slim
LABEL io.modelcontextprotocol.server.name="io.github.aegonzhan/truesig"

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHON_BIN=python3
COPY . /app
RUN chmod -R a-w /app
USER node

RUN test -r mcp/server.mjs && test -w /tmp \
    && python3 -I -B -c "import inspect, importlib.metadata"

CMD ["node", "mcp/server.mjs"]
