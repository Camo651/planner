FROM node:22

WORKDIR /workspace

COPY package*.json ./
COPY scripts ./scripts/
COPY planner-common ./planner-common/
COPY planner-db ./planner-db/

RUN npm ci --include-workspace-root

WORKDIR /workspace/planner-db

CMD ["npm", "run", "migrate:up"]
