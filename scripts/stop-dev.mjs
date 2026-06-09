import { execSync } from 'node:child_process';

const PORTS = [3001, 8080];
const DEV_PROCESS_PATTERNS = [
  'tsx watch src/index.ts',
  'planner-api/node_modules/.bin/tsx',
  'planner-worker/node_modules/.bin/tsx',
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pidsOnPort(port) {
  try {
    const output = execSync(`lsof -ti tcp:${port}`, { encoding: 'utf8' }).trim();
    return output ? output.split('\n').filter(Boolean).map(Number) : [];
  } catch {
    return [];
  }
}

function pidsMatching(pattern) {
  try {
    const output = execSync(`pgrep -f "${pattern}"`, { encoding: 'utf8' }).trim();
    return output ? output.split('\n').filter(Boolean).map(Number) : [];
  } catch {
    return [];
  }
}

function killPid(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

function killPidTree(pid, signal) {
  if (!killPid(pid, signal)) {
    return;
  }
  try {
    const ppid = Number(execSync(`ps -o ppid= -p ${pid}`, { encoding: 'utf8' }).trim());
    if (ppid > 1) {
      killPid(ppid, signal);
    }
  } catch {
    // Parent already gone.
  }
}

const targets = new Set();

for (const port of PORTS) {
  for (const pid of pidsOnPort(port)) {
    targets.add(pid);
  }
}

for (const pattern of DEV_PROCESS_PATTERNS) {
  for (const pid of pidsMatching(pattern)) {
    targets.add(pid);
  }
}

if (targets.size === 0) {
  console.log('No planner dev processes found.');
  process.exit(0);
}

for (const pid of targets) {
  killPidTree(pid, 'SIGTERM');
  console.log(`Sent SIGTERM to ${pid}`);
}

await sleep(800);

for (const pid of [...targets]) {
  try {
    process.kill(pid, 0);
    killPidTree(pid, 'SIGKILL');
    console.log(`Force killed ${pid}`);
  } catch {
    // Already exited.
  }
}

for (const port of PORTS) {
  const remaining = pidsOnPort(port);
  if (remaining.length > 0) {
    console.error(`Port ${port} still in use by: ${remaining.join(', ')}`);
    process.exit(1);
  }
}

console.log('Dev ports cleared (3001, 8080).');
