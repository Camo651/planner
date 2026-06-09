import { execSync } from 'child_process';
import { existsSync } from 'fs';

function buildIfExists(dir, command) {
  if (existsSync(dir)) {
    console.log(`Building ${dir}...`);
    try {
      execSync(command, { stdio: 'inherit' });
    } catch (error) {
      console.error(`Failed to build ${dir}:`, error.message);
    }
  }
}

buildIfExists('planner-common', 'npm run build:common:once');
buildIfExists('planner-db', 'npm run build:db:once');
