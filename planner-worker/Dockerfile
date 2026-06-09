FROM node:22

WORKDIR /workspace

COPY package*.json ./
COPY scripts ./scripts/
COPY planner-common ./planner-common/
COPY planner-db ./planner-db/
COPY planner-connectors ./planner-connectors/
COPY planner-worker ./planner-worker/

RUN npm ci --include-workspace-root

WORKDIR /workspace/planner-worker
RUN npm run build

CMD ["npm", "run", "start:prod"]
