// The wallet's own hash chain (D44). Same approach as the groups' ledger (D6): hash =
// SHA-256(prevHash + canonicalJSON(entry without hash)), postings sorted by account then amount.
// The chain is per wallet: seq starts at 1 with no gaps, and the first prevHash is
// SHA-256("njangitrust:wallet:" + userId). The postings of an entry are derived from its type and
// amount (walletPostings), never chosen by the caller.

import { canonicalJSON, sha256Hex, type JsonObject } from '../crypto';
import { sortPostings } from '../ledger/hash-chain';
import type { Posting } from '../ledger/types';
import { isFcfa, type Fcfa } from '../money';
import { WALLET_ENTRY_TYPES, walletDelta, walletPostings, type WalletEntryType } from './postings';

/** What a service asks the wallet ledger to append. Times are ISO 8601 UTC strings. */
export interface WalletEntryInput {
  id: string;
  type: WalletEntryType;
  /** Above zero; the direction comes from the type. */
  amount: Fcfa;
  /** The member's own group, for GROUP_PAYMENT and GROUP_PAYOUT. */
  groupId: string | null;
  /** The operation behind the entry: unique with the type, so an operation is booked once. */
  refType: string;
  refId: string;
  occurredAt: string;
  descriptionFr: string;
  descriptionEn: string;
  /** Integers, strings, booleans and null only (canonical JSON). */
  metadata: JsonObject;
}

/** A stored, hash-chained entry of one wallet. */
export interface WalletEntryRecord extends WalletEntryInput {
  userId: string;
  seq: number;
  postings: Posting[];
  prevHash: string;
  hash: string;
}

export type WalletProblemCode =
  | 'SEQ_GAP'
  | 'USER_MISMATCH'
  | 'PREV_HASH_MISMATCH'
  | 'HASH_MISMATCH'
  | 'MALFORMED_ENTRY'
  | 'POSTINGS_MISMATCH'
  | 'NOT_BALANCED'
  | 'NEGATIVE_BALANCE'
  | 'UNPAIRED_REVERSAL';

export interface WalletProblem {
  seq: number;
  code: WalletProblemCode;
  detail: string;
}

/** D44: prevHash of a wallet's first entry. */
export function walletGenesisHash(userId: string): string {
  return sha256Hex(`njangitrust:wallet:${userId}`);
}

/** The object that is hashed: every field except `hash`, postings sorted. */
function hashContent(entry: Omit<WalletEntryRecord, 'hash'>): JsonObject {
  return {
    id: entry.id,
    userId: entry.userId,
    seq: entry.seq,
    type: entry.type,
    amount: entry.amount,
    groupId: entry.groupId,
    refType: entry.refType,
    refId: entry.refId,
    occurredAt: entry.occurredAt,
    descriptionFr: entry.descriptionFr,
    descriptionEn: entry.descriptionEn,
    metadata: entry.metadata,
    postings: sortPostings(entry.postings).map((p) => ({ account: p.account, amount: p.amount })),
    prevHash: entry.prevHash,
  };
}

/** SHA-256(prevHash + canonicalJSON(entry without hash)). Throws on a non-canonical field. */
export function computeWalletEntryHash(entry: Omit<WalletEntryRecord, 'hash'>): string {
  return sha256Hex(entry.prevHash + canonicalJSON(hashContent(entry)));
}

function inputProblems(entry: WalletEntryInput): string[] {
  const problems: string[] = [];
  if (!(WALLET_ENTRY_TYPES as readonly string[]).includes(entry.type)) {
    problems.push(`unknown type ${String(entry.type)}`);
  }
  if (!isFcfa(entry.amount) || entry.amount <= 0) problems.push('amount must be above zero');
  for (const field of ['id', 'refType', 'refId', 'descriptionFr', 'descriptionEn'] as const) {
    if (typeof entry[field] !== 'string' || entry[field] === '') problems.push(`${field} is empty`);
  }
  const at = new Date(entry.occurredAt);
  if (Number.isNaN(at.getTime()) || at.toISOString() !== entry.occurredAt) {
    problems.push('occurredAt must be an ISO 8601 UTC string');
  }
  try {
    canonicalJSON(entry.metadata);
  } catch (error) {
    problems.push((error as Error).message);
  }
  return problems;
}

/**
 * D44: turns a valid entry into the next entry of the wallet's chain (next seq, derived postings,
 * prevHash, hash). Throws a RangeError if the entry is invalid; nothing invalid is ever sealed.
 * The balance is not known here: the service checks it under the wallet lock (validateWalletDebit).
 */
export function sealWalletEntry(input: {
  userId: string;
  previous: Pick<WalletEntryRecord, 'seq' | 'hash'> | null;
  entry: WalletEntryInput;
}): WalletEntryRecord {
  const problems = inputProblems(input.entry);
  if (problems.length > 0) throw new RangeError(`invalid wallet entry: ${problems.join('; ')}`);
  const unsealed: Omit<WalletEntryRecord, 'hash'> = {
    ...input.entry,
    userId: input.userId,
    seq: input.previous ? input.previous.seq + 1 : 1,
    postings: sortPostings(
      walletPostings({ type: input.entry.type, userId: input.userId, amount: input.entry.amount }),
    ),
    prevHash: input.previous ? input.previous.hash : walletGenesisHash(input.userId),
  };
  return { ...unsealed, hash: computeWalletEntryHash(unsealed) };
}

/** L4: the entry type each giving-back type answers. */
const PAIRS: Partial<Record<WalletEntryType, WalletEntryType>> = {
  CASHOUT_RETURNED: 'CASHOUT_SENT',
  GROUP_PAYMENT_REVERSED: 'GROUP_PAYMENT',
};

const samePostings = (a: readonly Posting[], b: readonly Posting[]): boolean =>
  JSON.stringify(sortPostings(a)) === JSON.stringify(sortPostings(b));

/**
 * D44: checks one wallet's chain, entry by entry: seq continuity, owner, prevHash links, every hash,
 * postings derived from the type, each entry summing to zero, and the balance never below zero.
 * A change to any field of a stored entry is reported at exactly that seq.
 */
export function verifyWalletChain(
  userId: string,
  entries: readonly WalletEntryRecord[],
): WalletProblem[] {
  const out: WalletProblem[] = [];
  let prevStoredSeq = 0;
  let prevExpectedSeq = 0;
  let prevHash = walletGenesisHash(userId);
  let balance = 0;
  // L4: what a return or a reversal must answer, by the operation it gives back.
  const gives = new Map<string, WalletEntryRecord>();
  for (const entry of entries) {
    // Accept either continuation, so one renumbered or missing entry is reported once.
    const fromStored = prevStoredSeq + 1;
    const fromExpected = prevExpectedSeq + 1;
    let seq: number;
    if (entry.seq === fromStored || entry.seq === fromExpected) {
      seq = entry.seq;
    } else {
      seq = fromExpected;
      out.push({ seq, code: 'SEQ_GAP', detail: `expected seq ${seq}, found ${String(entry.seq)}` });
    }
    if (entry.userId !== userId) {
      out.push({ seq, code: 'USER_MISMATCH', detail: 'entry belongs to another wallet' });
    }
    if (entry.prevHash !== prevHash) {
      out.push({ seq, code: 'PREV_HASH_MISMATCH', detail: 'prevHash is not the previous hash' });
    }
    try {
      if (computeWalletEntryHash(entry) !== entry.hash) {
        out.push({ seq, code: 'HASH_MISMATCH', detail: 'stored hash does not match the content' });
      }
    } catch (error) {
      out.push({ seq, code: 'MALFORMED_ENTRY', detail: (error as Error).message });
    }
    try {
      if (!samePostings(entry.postings, walletPostings({ ...entry, userId }))) {
        out.push({
          seq,
          code: 'POSTINGS_MISMATCH',
          detail: 'postings are not those of the type and amount',
        });
      }
      balance += walletDelta(entry.type, entry.amount);
      if (balance < 0) {
        out.push({ seq, code: 'NEGATIVE_BALANCE', detail: 'the balance would be below zero' });
      }
    } catch (error) {
      out.push({ seq, code: 'MALFORMED_ENTRY', detail: (error as Error).message });
    }
    const original = PAIRS[entry.type];
    if (original) {
      const sent = gives.get(`${original}:${entry.refId}`);
      if (
        !sent ||
        sent.refType !== entry.refType ||
        sent.amount !== entry.amount ||
        sent.groupId !== entry.groupId
      ) {
        out.push({
          seq,
          code: 'UNPAIRED_REVERSAL',
          detail: 'a return or reversal needs an earlier entry of the same operation and amount',
        });
      }
    } else if (entry.type === 'CASHOUT_SENT' || entry.type === 'GROUP_PAYMENT') {
      gives.set(`${entry.type}:${entry.refId}`, entry);
    }
    if (entry.postings.reduce((sum, p) => sum + p.amount, 0) !== 0) {
      out.push({ seq, code: 'NOT_BALANCED', detail: 'postings do not sum to zero' });
    }
    prevStoredSeq = Number.isSafeInteger(entry.seq) ? entry.seq : seq;
    prevExpectedSeq = seq;
    prevHash = entry.hash;
  }
  return out;
}
