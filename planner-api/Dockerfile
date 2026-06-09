FROM node:22

WORKDIR /workspace

COPY package*.json ./
COPY scripts ./scripts/
COPY planner-common ./planner-common/
COPY planner-db ./planner-db/
COPY planner-connectors ./planner-connectors/
COPY planner-ui ./planner-ui/
COPY planner-api ./planner-api/

RUN npm ci --include-workspace-root
RUN cd planner-ui && npm run build
RUN cd planner-api && npm run build

WORKDIR /workspace/planner-api
CMD ["npm", "run", "start:prod"]
