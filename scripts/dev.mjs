#!/usr/bin/env node
// Runs the backend and frontend dev servers from the repository root.
// Usage: npm run dev -- [--setup] [--migrate] [--backend | --frontend]
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HELP = `Usage: npm run dev -- [options]

  -s, --setup      Install both packages and create missing .env files, then exit
  -m, --migrate    Apply pending Prisma migrations and seed before starting
  -b, --backend    Start only the backend
  -f, --frontend   Start only the frontend
  -h, --help       Show this help`;

const { values: opt } = parseArgs({
  options: {
    setup: { type: 'boolean', short: 's' },
    migrate: { type: 'boolean', short: 'm' },
    backend: { type: 'boolean', short: 'b' },
    frontend: { type: 'boolean', short: 'f' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (opt.help) {
  console.log(HELP);
  process.exit(0);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const pkgs = { backend: '\x1b[36m', frontend: '\x1b[35m' };

// shortcut: plain `npm` needs a shell on Windows; add `shell: true` there if anyone needs it.
function run(pkg, args) {
  const { status } = spawnSync('npm', args, { cwd: root + pkg, stdio: 'inherit' });
  if (status !== 0) {
    console.error(`\n✗ npm ${args.join(' ')} failed in ${pkg}/`);
    process.exit(status ?? 1);
  }
}

if (opt.setup) {
  for (const pkg of Object.keys(pkgs)) {
    run(pkg, ['install']);
    const env = `${root}${pkg}/.env`;
    if (!existsSync(env)) {
      copyFileSync(`${env}.example`, env);
      console.log(`Created ${pkg}/.env from .env.example`);
    }
  }
  console.log('\nSetup done. Fill in backend/.env, then run: npm run dev -- --migrate');
  process.exit(0);
}

if (opt.migrate) {
  run('backend', ['run', 'prisma:generate']);
  run('backend', ['run', 'db:deploy']);
}

const targets = opt.backend ? ['backend'] : opt.frontend ? ['frontend'] : Object.keys(pkgs);
const children = targets.map((pkg) => {
  const child = spawn('npm', ['run', 'dev'], { cwd: root + pkg, stdio: ['inherit', 'pipe', 'pipe'] });
  const tag = `${pkgs[pkg]}[${pkg === 'backend' ? 'api' : 'web'}]\x1b[0m `;
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => console.log(tag + line));
  }
  // One server dying stops the other, so a crash is never hidden in the scrollback.
  child.on('exit', (code) => {
    for (const other of children) if (other !== child) other.kill('SIGTERM');
    process.exitCode ||= code ?? 0;
  });
  return child;
});
