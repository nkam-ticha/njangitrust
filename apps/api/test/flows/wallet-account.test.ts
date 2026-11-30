// The wallet and the member's account (D44): deleting an account while the wallet holds money or an
// operation is running is refused, in both languages and on the developer path too; the personal
// data export carries the member's own wallet and nothing of anyone else.
import { dataExportSchema } from '@njangi/shared/contracts/account';
import { describe, expect, it } from 'vitest';
import { getPrisma } from '../../src/lib/prisma';
import { deleteAccountAsDeveloper } from '../../src/modules/account';
import { api } from '../helpers/client';
import { confirm, signUp, TEST_PIN } from '../helpers/factories';
import { realGroup } from '../helpers/money-flows';
import { useWalletMode } from '../helpers/wallet-env';
import { fundedUser, topUp, walletOf } from '../helpers/wallet-flows';

useWalletMode();

describe('deleting an account with a wallet', () => {
  it('is refused while the wallet holds money, then allowed once it is cashed out', async () => {
    const user = await fundedUser(5_000);
    const refused = await api(user).post('/v1/me/account-deletion');
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('DELETE_WALLET_HAS_MONEY');
    expect(refused.body.messageFr).toMatch(/portefeuille/);
    expect(refused.body.messageEn).toMatch(/wallet/);
    // The developer path goes through the same check.
    await expect(deleteAccountAsDeveloper(user.id, 'owner-console')).rejects.toMatchObject({
      code: 'DELETE_WALLET_HAS_MONEY',
    });

    const out = await api(user).post('/v1/me/wallet/cash-outs', { amount: 'ALL' });
    expect((await confirm(user, out.body.action.id)).body.action.status).toBe('DONE');
    expect((await walletOf(user)).balance).toBe(0);
    const card = await api(user).post('/v1/me/account-deletion');
    expect(card.status).toBe(201);
    expect((await confirm(user, card.body.action.id, TEST_PIN)).status).toBe(200);
    expect(
      (await getPrisma().user.findUniqueOrThrow({ where: { id: user.id } })).deletedAt,
    ).not.toBeNull();
  });

  it('is refused while a top-up or a cash-out is in flight', async () => {
    const user = await signUp();
    const wallet = await getPrisma().wallet.create({ data: { userId: user.id } });
    const open = await getPrisma().walletTopUp.create({
      data: { walletId: wallet.id, amount: 100, phoneSnapshot: user.paymentNumber, provider: 'x' },
    });
    try {
      const refused = await api(user).post('/v1/me/account-deletion');
      expect(refused.body.code).toBe('DELETE_WALLET_OPERATION_IN_PROGRESS');
      await expect(deleteAccountAsDeveloper(user.id, 'owner-console')).rejects.toMatchObject({
        code: 'DELETE_WALLET_OPERATION_IN_PROGRESS',
      });
    } finally {
      await getPrisma().walletTopUp.update({ where: { id: open.id }, data: { status: 'FAILED' } });
    }
    expect((await api(user).post('/v1/me/account-deletion')).status).toBe(201);
  });
});

describe('the personal data export (D34)', () => {
  it('holds my wallet and nothing of another member', async () => {
    const { groupId, admin, members } = await realGroup();
    const mine = admin;
    const other = members[0]!;
    await topUp(mine, 31_337);
    await topUp(other, 42_424);
    const dues = await api(other).get(`/v1/groups/${groupId}/me/dues`);
    const ids = (dues.body.dues as { id: string; roundNumber: number }[])
      .filter((d) => d.roundNumber === 1)
      .map((d) => d.id);
    const card = await api(other).post(`/v1/groups/${groupId}/payments`, { obligationIds: ids });
    expect((await confirm(other, card.body.action.id)).body.action.status).toBe('DONE');

    const res = await api(mine).get('/v1/me/data-export');
    expect(res.status).toBe(200);
    const doc = dataExportSchema.parse(res.body.export);
    expect(doc.wallet.entries.map((e) => [e.type, e.amount])).toEqual([['TOPUP', 31_337]]);
    expect(doc.wallet.topUps).toHaveLength(1);
    expect(doc.wallet.cashOuts).toEqual([]);
    const text = JSON.stringify(res.body);
    // Nothing of the other member's wallet, number or name.
    for (const secret of ['42424', other.phone, other.paymentNumber, other.name]) {
      expect(text).not.toContain(secret);
    }
    // No hash, no operation reference, no provider reference.
    for (const key of ['prevHash', '"hash"', 'refId', 'refType', 'providerRef', 'phoneSnapshot']) {
      expect(text).not.toContain(key);
    }
    // The other member's own export names their payment, and only theirs.
    const theirs = dataExportSchema.parse((await api(other).get('/v1/me/data-export')).body.export);
    expect(theirs.wallet.entries.map((e) => e.type)).toEqual(['TOPUP', 'GROUP_PAYMENT']);
    expect(theirs.wallet.entries[1]!.groupId).toBe(groupId);
    expect(JSON.stringify(theirs)).not.toContain('31337');
  });
});
