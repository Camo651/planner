FROM node:22 AS build

WORKDIR /workspace

COPY package*.json ./
COPY scripts ./scripts/
COPY planner-ui ./planner-ui/

RUN npm ci --include-workspace-root --workspace=@planner/ui
WORKDIR /workspace/planner-ui
RUN npm run build

FROM alpine:3.21
COPY --from=build /workspace/planner-ui/dist /ui
