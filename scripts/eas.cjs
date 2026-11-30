// Runs eas-cli with the owner's Expo token, read from the git-ignored root .env (EXPO_TOKEN).
// Nobody types or sees the token: it goes only into the environment of the eas-cli process.
//
//   node scripts/eas.cjs whoami
//   node scripts/eas.cjs init --non-interactive --force        (run inside apps/mobile or pass --cwd)
//   node scripts/eas.cjs update:configure --non-interactive
//
// `--cwd <dir>` as the first two arguments chooses the folder; the default is apps/mobile.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');

/** EXPO_TOKEN from the shell, else from the root .env. Never printed. */
function expoToken() {
  if (process.env.EXPO_TOKEN) return process.env.EXPO_TOKEN;
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return null;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*EXPO_TOKEN\s*=\s*(.+?)\s*$/.exec(line);
    if (match) return match[1].replace(/^['"]|['"]$/g, '');
  }
  return null;
}

module.exports = { expoToken };

if (require.main === module) {
  const args = process.argv.slice(2);
  let cwd = path.join(root, 'apps', 'mobile');
  if (args[0] === '--cwd' && args[1]) {
    cwd = path.resolve(args[1]);
    args.splice(0, 2);
  }
  const token = expoToken();
  if (!token) {
    process.stderr.write('EXPO_TOKEN is not set in the shell or in the root .env.\n');
    process.exit(1);
  }
  const result = spawnSync('npx', ['eas-cli@latest', ...args], {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      EXPO_TOKEN: token,
      EAS_NO_VCS: '1',
      EXPO_NO_TELEMETRY: '1',
      NODE_OPTIONS: '--dns-result-order=ipv4first --use-system-ca',
    },
  });
  process.exit(result.status ?? 1);
}
