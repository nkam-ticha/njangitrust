// The agent's wallet tools on the real wallet services (D44, spec 4.5, 4.6): it reads the member's
// own wallet, prepares top-up and cash-out cards, and never moves money itself (rule 5). Private
// chat only; no phone number reaches the model (rule 7).
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { settleBackground } from '../../jobs/dispatch';
import { getPrisma } from '../../lib/prisma';
import { api, type TestUser } from '../../../test/helpers/client';
import { confirm, createGroup, signUp } from '../../../test/helpers/factories';
import { useWalletMode } from '../../../test/helpers/wallet-env';
import { registerAgentAdapters } from '../adapters';
import { agentApi, agentApp, scriptedAgent } from './helpers';

useWalletMode();

let member: TestUser;
let groupId: string;

const say = (text: string) => agentApi(member).post('/v1/agent/messages', { text, groupId });
const balance = async () => (await api(member).get('/v1/me/wallet')).body.wallet.balance as number;
const digitsOf = (phone: string) => phone.replace(/\D/g, '').slice(-9);

beforeAll(async () => {
  agentApp();
  member = await signUp();
  groupId = (await createGroup(member)).groupId;
});

beforeEach(() => registerAgentAdapters());

describe('one member never sees another member’s wallet (D44, rule 6)', () => {
  it('keeps the other member’s top-up, amount and number out of the tool result and history', async () => {
    const other = await signUp();
    const card = await api(other).post('/v1/me/wallet/top-ups', { amount: 7_777 });
    expect(card.status).toBe(201);
    expect((await confirm(other, card.body.action.id)).status).toBe(200);
    await settleBackground();
    expect((await api(other).get('/v1/me/wallet')).body.wallet.balance).toBe(7_777);

    const llm = scriptedAgent([{ toolCalls: [{ name: 'get_wallet' }] }, { text: 'Voilà.' }]);
    expect((await say('Mon portefeuille ?')).status).toBe(200);
    const results = llm.bodyTexts()[1]!;
    expect(results).not.toMatch(/7\D?777/);
    expect(results).not.toContain(digitsOf(other.phone));
    expect(results).not.toContain(other.name);

    const mine = await api(member).get('/v1/me/wallet/entries');
    expect(mine.status).toBe(200);
    const text = JSON.stringify(mine.body);
    expect(text).not.toMatch(/7\D?777/);
    expect(text).not.toContain(digitsOf(other.phone));
  });
});

describe('the wallet through the agent (D44)', () => {
  it('reads the own wallet formatted, without any phone number', async () => {
    const llm = scriptedAgent([{ toolCalls: [{ name: 'get_wallet' }] }, { text: 'Voilà.' }]);
    const res = await say('Combien il y a dans mon portefeuille ?');
    expect(res.status).toBe(200);
    expect(res.body.turn.toolCalls).toEqual([{ name: 'get_wallet', status: 'OK' }]);
    const results = llm.bodyTexts()[1]!;
    expect(results).toContain('FCFA');
    expect(results).toContain('canCashOutNow');
    expect(results).not.toContain(digitsOf(member.phone));
    expect(results).not.toMatch(/"balance":\s*\d/);
  });

  it('prepares a top-up card that moves nothing until the member confirms it', async () => {
    scriptedAgent([
      { toolCalls: [{ name: 'top_up_wallet', args: { amount: 5_000 } }] },
      { text: 'La carte est prête. Confirme-la dans l’application.' },
    ]);
    const before = await balance();
    const res = await say('Recharge mon portefeuille de 5000');
    expect(res.status).toBe(200);
    expect(res.body.turn.toolCalls).toEqual([{ name: 'top_up_wallet', status: 'OK' }]);
    const [action] = res.body.turn.actions as { id: string; status: string }[];
    expect(action?.status).toBe('PENDING');
    const stored = await getPrisma().pendingAction.findUniqueOrThrow({ where: { id: action!.id } });
    expect(stored).toMatchObject({ type: 'WALLET_TOP_UP', origin: 'AGENT', groupId: null });
    expect(await balance()).toBe(before);

    expect((await confirm(member, action!.id)).status).toBe(200);
    await settleBackground();
    expect(await balance()).toBe(before + 5_000);
  });

  it('refuses a top-up above the limit without preparing a card', async () => {
    scriptedAgent([
      { toolCalls: [{ name: 'top_up_wallet', args: { amount: 1_000_001 } }] },
      { text: 'Ce montant dépasse la limite.' },
    ]);
    const res = await say('Recharge mon portefeuille de 1 000 001');
    expect(res.status).toBe(200);
    const [call] = res.body.turn.toolCalls as { name: string; status: string }[];
    expect(call).toMatchObject({ name: 'top_up_wallet' });
    expect(call!.status).not.toBe('OK');
    expect(res.body.turn.actions).toEqual([]);
  });

  it('prepares a cash-out of everything to the own number, confirmed only by the member', async () => {
    scriptedAgent([
      { toolCalls: [{ name: 'cash_out_wallet', args: { all: true } }] },
      { text: 'La carte est prête.' },
    ]);
    const before = await balance();
    expect(before).toBeGreaterThanOrEqual(100);
    const res = await say('Retire tout vers Mobile Money');
    expect(res.status).toBe(200);
    const [action] = res.body.turn.actions as { id: string }[];
    const stored = await getPrisma().pendingAction.findUniqueOrThrow({ where: { id: action!.id } });
    expect(stored).toMatchObject({ type: 'WALLET_CASH_OUT', origin: 'AGENT' });
    expect(await balance()).toBe(before);

    expect((await confirm(member, action!.id)).status).toBe(200);
    await settleBackground();
    expect(await balance()).toBe(0);
  });
});
