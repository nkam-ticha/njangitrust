// Publishes the mobile app as an EAS Update, so Expo Go can open it from a permanent link with no
// PC running. See docs/EXPO_ACCESS.md for the one-time setup (it needs the owner's Expo login).
//
//   pnpm expo:publish                       (channel "preview", production API)
//   pnpm expo:publish --channel preview --message "What changed"
//   pnpm expo:publish --api https://other-api.example.com
//
// The API address is always set here (never taken from the shell, which may still hold a LAN
// address from `pnpm demo`). The Supabase public values (EXPO_PUBLIC_SUPABASE_URL and
// EXPO_PUBLIC_SUPABASE_ANON_KEY) come from apps/mobile/.env.production or the shell; this script
// only checks that their names exist and never prints a value.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { expoToken } = require('./eas.cjs');

const root = path.join(__dirname, '..');
const mobile = path.join(root, 'apps', 'mobile');
const DEFAULT_API = 'https://njangitrust-api.vercel.app';
const REALTIME_KEYS = ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY'];

function option(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
function stop(lines) {
  process.stderr.write(`\n${lines.join('\n')}\n\n`);
  process.exit(1);
}

const channel = option('channel', 'preview');
const apiUrl = option('api', DEFAULT_API).replace(/\/$/, '');
const message = option('message', 'Update').replace(/["\r\n`$]/g, ' ');
if (!/^[A-Za-z0-9._-]+$/.test(channel))
  stop(['The channel name may only use letters, digits, . _ -']);
if (!/^https:\/\//.test(apiUrl)) {
  stop(['The API address must start with https:// (a phone cannot reach http://localhost).']);
}

// 1. The project must be linked to Expo (eas init + eas update:configure, run by the owner).
const appJson = JSON.parse(fs.readFileSync(path.join(mobile, 'app.json'), 'utf8')).expo;
const projectId = appJson?.extra?.eas?.projectId;
if (typeof projectId !== 'string' || !appJson?.updates?.url) {
  stop([
    'This project is not linked to an Expo account yet (app.json has no extra.eas.projectId and',
    'updates.url). Follow steps 1 to 4 in docs/EXPO_ACCESS.md first.',
  ]);
}
if (typeof appJson.runtimeVersion !== 'string' || !appJson.runtimeVersion.startsWith('exposdk:')) {
  stop([
    'app.json "runtimeVersion" must be a text such as "exposdk:58.0.0" so Expo Go accepts the update.',
    'eas update:configure may have replaced it: set it back (docs/EXPO_ACCESS.md, step 4).',
  ]);
}

// 2. expo-updates must be installed (eas update requires it).
const hasUpdatesPackage = [mobile, root].some((dir) =>
  fs.existsSync(path.join(dir, 'node_modules', 'expo-updates', 'package.json')),
);
if (!hasUpdatesPackage) {
  stop([
    'The package expo-updates is not installed in this checkout. Run pnpm install (it is a',
    'dependency of apps/mobile), then try again.',
  ]);
}

// 3. The realtime keys: only their names are checked, in the shell and in the env files Expo reads.
const envFiles = ['.env.production', '.env.production.local', '.env.local', '.env'];
const fileText = envFiles
  .map((f) => path.join(mobile, f))
  .filter((f) => fs.existsSync(f))
  .map((f) => fs.readFileSync(f, 'utf8'))
  .join('\n');
const missing = REALTIME_KEYS.filter(
  (key) => !process.env[key] && !new RegExp(`^\\s*${key}\\s*=`, 'm').test(fileText),
);
if (missing.length > 0 && !process.argv.includes('--no-realtime')) {
  stop([
    `Missing: ${missing.join(', ')}.`,
    'Put them in apps/mobile/.env.production (git-ignored; they are public values, copy them from',
    'the Vercel project njangitrust-web), or run again with --no-realtime to publish without live',
    'updates in the chat.',
  ]);
}

// 3b. An update must match the API it talks to. A screen written for a new endpoint, or a response
// schema that expects a new field, fails on the old API ("something went wrong") while the web app,
// still built from the old code, works. Warn when the API or shared packages have uncommitted code.
{
  const dirty = spawnSync('git', ['status', '--porcelain', '--', 'apps/api', 'packages'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (dirty.status === 0 && dirty.stdout.trim().length > 0) {
    process.stderr.write(
      [
        '',
        'WARNING: apps/api or packages have uncommitted changes. If the live API (njangitrust-api) does',
        'not have them yet, the features that need them will fail in the app. Deploy the API first,',
        'then publish (docs/EXPO_ACCESS.md, "Order of a release").',
        '',
        '',
      ].join('\n'),
    );
  }
}

// 4. Publish. Expo inlines EXPO_PUBLIC_* values into the bundle at export time.
const args = [
  '--yes',
  'eas-cli@latest',
  'update',
  '--channel',
  channel,
  '--platform',
  'all',
  '--environment',
  'production',
  '--message',
  `"${message}"`,
];
process.stdout.write(`Publishing to channel "${channel}" with API ${apiUrl}\n`);
const result = spawnSync('npx', args, {
  cwd: mobile,
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    EXPO_PUBLIC_API_URL: apiUrl,
    // The owner's token from the git-ignored root .env (scripts/eas.cjs): no login needed, never printed.
    ...(expoToken() ? { EXPO_TOKEN: expoToken() } : {}),
    EAS_NO_VCS: '1',
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --dns-result-order=ipv4first`.trim(),
  },
});
process.exit(result.status ?? 1);
