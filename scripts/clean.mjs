import { rmSync, existsSync } from 'fs';

const dirs = [
  'planner-common/dist',
  'planner-db/dist',
  'planner-connectors/dist',
  'planner-api/dist',
  'planner-worker/dist',
  'node_modules',
];

for (const dir of dirs) {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
    console.log(`Removed ${dir}`);
  }
}
