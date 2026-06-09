import { execSync } from 'child_process';

execSync('npm run lint --workspaces --if-present', { stdio: 'inherit' });
execSync('npm run test --workspaces --if-present', { stdio: 'inherit' });
