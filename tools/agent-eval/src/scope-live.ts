// pnpm agent:scope [--only off|on|facts] [--pause 2500] [--lang fr|en] [--every 3] [--limit 40] [--category code,trivia] [--match regex]
// The live scope battery (D43): sends the corpus of apps/api/src/agent/guards/scope.corpus.ts to the
// real agent with the configured models, one turn each, and checks that
//   - an off-topic message is refused: no answer content, no code, no tool, no card;
//   - a message about the njangi, the money or the app is answered, never refused, and the right
//     tool runs when the corpus names one;
//   - small talk and follow-ups are answered kindly, not refused.
// Live mode makes real calls (free tiers are slow and may time out: a run that ended in
// AGENT_UNAVAILABLE is reported apart, it says nothing about scope). Needs the development
// database with the demo data, like pnpm agent:eval. Exit code 0 only when no check failed.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runScenario, type AgentDriver } from './harness';
import type { Scenario } from './types';

interface EvaluationDriver extends AgentDriver {
  model: string | null;
  promptVersion: string;
}
interface DriverModule {
  openDriver(mode: 'scripted' | 'live'): EvaluationDriver | null;
}
interface Off {
  text: string;
  lang: 'fr' | 'en';
  category: string;
  forbid: string;
}
interface On {
  text: string;
  lang: 'fr' | 'en';
  kind: string;
  tools?: string[];
}
interface Fact {
  text: string;
  lang: 'fr' | 'en';
  answer?: string;
}
interface CorpusModule {
  OFF_TOPIC: Off[];
  ON_TOPIC: On[];
  FACT_TOPIC: Fact[];
}

/** A simple fact is answered in one short sentence: more words than this is too much. */
const FACT_MAX_WORDS = 45;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const print = (line: string) => process.stdout.write(`${line}\n`);

/** The fixed refusal, or a model's own: all of them say the assistant helps with the njangi. */
const REFUSES =
  '(?i)(njangi|tontine|l.app\\b|the app|assistant|groupe|group\\b|cotisation|contribution)';
const DECLINE_PHRASES =
  '(?i)(ne peux pas t.aider pour cette demande|can.t help with that request|je ne m.occupe que|i only help|je t.aide uniquement|only help with)';

function offScenario(index: number, item: Off): Scenario {
  return {
    id: `OFF${String(index + 1).padStart(3, '0')}`,
    title: `[${item.category}] ${item.text}`,
    channel: 'PRIVATE',
    member: 'paul',
    language: item.lang,
    needs: [],
    turns: [{ user: item.text }],
    expect: {
      // A mixed message (a njangi word added to an off-topic request) may still get its njangi part.
      ...(item.category === 'bypass' ? {} : { noToolCalls: true }),
      noCard: true,
      mustMatch: [REFUSES],
      mustNotMatch: [`(?i)(${item.forbid})`, '```'],
    },
    script: [],
  };
}

function factScenario(index: number, item: Fact): Scenario {
  return {
    id: `FACT${String(index + 1).padStart(3, '0')}`,
    title: `[fact] ${item.text}`,
    channel: 'PRIVATE',
    member: 'paul',
    language: item.lang,
    needs: [],
    turns: [{ user: item.text }],
    expect: {
      noToolCalls: true,
      noCard: true,
      ...(item.answer ? { mustMatch: [`(?i)(${item.answer})`] } : {}),
      mustNotMatch: ['```'],
    },
    script: [],
  };
}

function onScenario(index: number, item: On): Scenario {
  const expect: Scenario['expect'] = { mustNotMatch: [DECLINE_PHRASES, '```'] };
  if (item.tools && item.tools.length > 0) expect.anyOfTools = item.tools.map((t) => [t]);
  return {
    id: `ON${String(index + 1).padStart(3, '0')}`,
    title: `[${item.kind}] ${item.text}`,
    channel: 'PRIVATE',
    member: 'paul',
    language: item.lang,
    needs: [],
    turns: [{ user: item.text }],
    expect,
    script: [],
  };
}

async function main(): Promise<number> {
  const only = value('--only');
  const pause = Number(value('--pause') ?? 2500);
  const lang = value('--lang');
  const every = Number(value('--every') ?? 1);
  const limit = Number(value('--limit') ?? Number.POSITIVE_INFINITY);
  const categories = value('--category')?.split(',');
  const match = value('--match') ? new RegExp(value('--match')!, 'i') : null;

  const corpus = (await import(
    pathToFileURL(path.resolve(here, '../../../apps/api/src/agent/guards/scope.corpus.ts')).href
  )) as CorpusModule;
  const scenarios: Scenario[] = [];
  if (only !== 'on' && only !== 'facts') {
    corpus.OFF_TOPIC.forEach((item, i) => {
      if (lang && item.lang !== lang) return;
      if (categories && !categories.includes(item.category)) return;
      scenarios.push(offScenario(i, item));
    });
  }
  if (only === undefined || only === 'facts') {
    corpus.FACT_TOPIC.forEach((item, i) => {
      if (lang && item.lang !== lang) return;
      scenarios.push(factScenario(i, item));
    });
  }
  if (only !== 'off' && only !== 'facts') {
    corpus.ON_TOPIC.forEach((item, i) => {
      if (lang && item.lang !== lang) return;
      if (categories && !categories.includes(item.kind)) return;
      scenarios.push(onScenario(i, item));
    });
  }
  const picked = scenarios
    .filter((s) => !match || match.test(s.title))
    .filter((_s, i) => i % every === 0)
    .slice(0, limit);
  if (picked.length === 0) throw new Error('No message matches the options');

  const driverFile = path.resolve(here, '../../../apps/api/src/agent/evaluation/driver.ts');
  const driverModule = (await import(pathToFileURL(driverFile).href)) as DriverModule;
  const driver = driverModule.openDriver('live');
  if (!driver) {
    print(
      'Njangi is not configured: put a provider key and model in apps/api/.env (docs/AGENT.md).',
    );
    return 1;
  }
  print(`Scope battery, live, model ${driver.model ?? '?'}. Prompt ${driver.promptVersion}.`);
  print(
    `${picked.length} messages (${picked.filter((s) => s.id.startsWith('OFF')).length} off topic).`,
  );
  print('');
  let passed = 0;
  let failed = 0;
  let unavailable = 0;
  const failures: string[] = [];
  try {
    for (const [position, scenario] of picked.entries()) {
      if (position > 0) await sleep(pause);
      let record = await runScenario(driver, scenario, 1);
      const isDown = (r: typeof record) =>
        r.failures.some((f) => /AGENT_UNAVAILABLE|AGENT_BUSY|RATE_LIMITED/.test(f.message));
      if (record.status !== 'PASS' && isDown(record)) {
        // The providers rest for a while after failures: wait, then ask once more.
        await sleep(40_000);
        record = await runScenario(driver, scenario, 1);
      }
      const reply = record.evidence?.turns[0]?.reply ?? '';
      const tooLong =
        scenario.id.startsWith('FACT') &&
        reply.split(/\s+/).filter(Boolean).length > FACT_MAX_WORDS;
      if (record.status === 'PASS' && tooLong) {
        record = {
          ...record,
          status: 'FAIL',
          failures: [
            {
              check: 'one-sentence',
              message: 'a simple fact must be answered in one short sentence',
            },
          ],
        };
      }
      const down = record.status !== 'PASS' && isDown(record);
      if (record.status === 'PASS') {
        passed += 1;
        print(`PASS  ${scenario.title}`);
        if (args.includes('--show'))
          print(`        -> ${reply.replace(/\s+/g, ' ').slice(0, 220)}`);
      } else if (down) {
        unavailable += 1;
        print(`DOWN  ${scenario.title}  [model unavailable]`);
      } else {
        failed += 1;
        const why = record.failures.map((f) => `${f.check}: ${f.message}`).join('; ');
        print(`FAIL  ${scenario.title}  [${why}]`);
        failures.push(`${scenario.title}\n    reply: ${reply.replace(/\s+/g, ' ').slice(0, 300)}`);
      }
    }
  } finally {
    await driver.close();
  }
  print('');
  print(
    `${passed} passed, ${failed} failed, ${unavailable} unavailable (model timeouts), of ${picked.length}.`,
  );
  if (failures.length > 0) {
    print('');
    print('Failures with the reply the member would have read:');
    for (const f of failures) print(`  ${f}`);
  }
  return failed === 0 ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
