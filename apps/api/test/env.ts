// The environment API tests run with: apps/api/.env, but pointed at njangitrust_test, with logs
// silenced, files in a temporary folder and rate-limit counters in memory.
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const TEST_ORIGIN = 'http://localhost:8081';

function databaseName(url: string): string {
  return new URL(url).pathname.replace(/^\//, '');
}

/** Refuses anything but a database whose name ends in `_test`: tests reset it. */
export function assertTestDatabase(url: string | undefined, variable: string): string {
  if (!url) throw new Error(`${variable} is missing from apps/api/.env`);
  if (!databaseName(url).endsWith('_test')) {
    throw new Error(`${variable} must point to a database whose name ends with _test`);
  }
  return url;
}

export function loadTestEnv(): Record<string, string> {
  const file = new URL('../.env', import.meta.url);
  if (existsSync(file)) process.loadEnvFile(file);
  const app = assertTestDatabase(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL');
  const owner = assertTestDatabase(
    process.env.TEST_MIGRATION_DATABASE_URL,
    'TEST_MIGRATION_DATABASE_URL',
  );
  return {
    NODE_ENV: 'test',
    // Logged to memory and scanned for phone numbers after each test (test/setup-privacy.ts).
    LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'debug',
    DATABASE_URL: app,
    MIGRATION_DATABASE_URL: owner,
    TEST_MIGRATION_DATABASE_URL: owner,
    STORAGE_DRIVER: 'local',
    STORAGE_LOCAL_DIR: path.join(tmpdir(), 'njangitrust-test-storage'),
    PAYMENT_PROVIDER: 'mock',
    // D44: the existing flows run through the operator (failure numbers 000/111, refusals); the
    // wallet tests switch to `wallet` themselves with withTestEnv (test/helpers/wallet-env.ts).
    GROUP_FUNDS: 'operator',
    // One fee schedule for every run, whatever a developer's apps/api/.env says: CI has no .env and
    // fell back to the default (a 500 FCFA send fee), so a 500 FCFA solidarity payout was refused
    // there as "not above the fee" while it passed on the developer's machine.
    FEE_SCHEDULE:
      '{"collection":0,"disbursement":0,"collectionPermille":20,"disbursementPermille":15}',
    DISBURSEMENT_REFUND_SECRET: 'test-operator-refund-secret-0123456789',
    // Tests never use the developer's model keys from apps/api/.env: the agent is off unless a
    // test installs a scripted model, so nothing here can reach a provider.
    OPENROUTER_API_KEY: '',
    OPENROUTER_API_KEYS: '',
    OPENROUTER_MODEL: '',
    GROQ_API_KEY: '',
    GROQ_API_KEYS: '',
    GROQ_MODEL: '',
    GOOGLE_AI_API_KEY: '',
    GOOGLE_AI_API_KEYS: '',
    GOOGLE_AI_MODEL: '',
    PUBLIC_BASE_URL: 'http://localhost:3000',
    WEB_ORIGINS: TEST_ORIGIN,
  };
}
