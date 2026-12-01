# Decisions

Decisions made with the project owner (Nkam Ticha) that change or complete `docs/NJANGI_SPEC.md`. Where this file and the spec disagree, this file wins. Every agent reads it before working.

## D1. Web version is in scope (2026-11-02)

The spec (1.1, Out of scope) excludes a web version. The owner asked for **Android and web from the same code, with the same design, perfect on both**.

- Built with Expo's web target (`react-dom`, `react-native-web`, `@expo/metro-runtime`).
- Same components and same design language. At phone widths the web app is identical to Android. On wider screens the layout adapts (see `docs/design/DESIGN_SYSTEM.md`, responsive section) without changing components.
- **Auth on web:** the refresh token is an `httpOnly`, `Secure`, `SameSite=Strict` cookie scoped to `/v1/auth`; the access token lives in memory only. Never `localStorage` for tokens. State-changing requests from the web client carry a custom header that the API requires (CSRF defence on top of SameSite). CORS allows only configured web origins.
- **Notifications on web:** in-app notifications and realtime only (no push). Every push already creates an in-app notification (1.8), so nothing is lost.
- Phone-only features: push, biometric unlock, screenshot blocking. On web they are hidden, not broken.
- iOS still ships from the same code later; Android and web are what we test.

## D2. No Docker for local development (2026-11-02)

Docker Desktop is too heavy on the owner's machine.

- **PostgreSQL:** the owner's installed PostgreSQL 16 on `localhost:5432`. A one-time script (`apps/api/scripts/setup-db.ps1`, run by the owner) creates the database and two roles:
  - `njangi_owner`: owns the schema, used only by migrations;
  - `njangi_app`: used by the API at runtime. It has **no UPDATE and no DELETE on `LedgerTransaction` and `LedgerPosting`** (spec 2.5). A trigger also blocks UPDATE/DELETE on those tables for every role (defence in depth).
  The postgres superuser password is typed by the owner into the script prompt and never written to disk or shared in chat.
- **Redis:** `redis-server` inside the owner's `kali-linux` WSL distro, reached at `localhost:6379`. `pnpm services:start` starts it.
- **Object storage:** a `StorageProvider` interface with two drivers: `local` (development; files on disk, short-lived HMAC-signed upload and download URLs served by the API) and `s3` (any S3-compatible service, production). Same semantics as spec 2.12.
- `docker-compose.yml` is still provided for other contributors and CI, but nothing requires it locally.

## D3. Build straight through (2026-11-02)

The owner asked to build all phases of Part 6 without stopping for a plan approval at each phase. Every other rule in `CLAUDE.md` still applies: tests before rule code, E1 to E10 exact to the franc, `ledger-auditor` after money changes, `privacy-guard` after response/tool/prompt/log changes, `test-runner` before every commit, small commits, and asking before any new dependency.

## D4. Approved dependencies beyond spec 1.1 and 2.2 (2026-11-02)

- Plumbing: `expo-localization`, `jose`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `ioredis`, `fast-check`, ESLint, Prettier (and their TypeScript configs/plugins).
- Server hardening: `helmet`, `rate-limiter-flexible`.
- Phone security: `expo-local-authentication` (app unlock only; L2 actions still require the PIN), `expo-screen-capture` (block screenshots on PIN and money screens).
- Web (from D1): `react-dom`, `react-native-web`, `@expo/metro-runtime`.
- Database: `@prisma/adapter-pg` (Prisma's official PostgreSQL driver adapter, required by recent Prisma versions; brings `pg`).
- Offline (2026-11-02): `expo-network` (Wi-Fi or mobile data, for Wi-Fi-only media), `@react-native-async-storage/async-storage` and `@tanstack/query-async-storage-persister` (the last known data survives an offline restart, spec 1.7). The query cache is persisted on phones only, never on web, and is wiped at log-out. Tokens and PINs are never stored there.
- Standard companions installed by `expo install` for Expo Router (`react-native-screens`, `react-native-safe-area-context`, `expo-linking`, `expo-constants`, `expo-status-bar`, `expo-splash-screen`, `expo-system-ui`) and dev tooling (`tsx`, `@types/*`).
- **Not approved:** `react-native-reanimated`, `react-native-gesture-handler`. Motion uses React Native's `Animated` API. Bottom sheets are built in-house.
- Anything else: stop and ask.

## D5. Colour use: `pending` (2026-11-02)

`pending` (#A86A0B) reaches only 4.11:1 on `cloud` and 4.44:1 on white, and white on `pending` is 4.44:1. It fails the 4.5:1 text rule, so, like `raffia`, it is used **only for non-text marks** (dots, icons, borders, progress), where it passes the 3:1 non-text rule. Status text next to it is `indigoInk`. Dark-mode values for every token are defined by the designer and every pair is verified by script.

## D6. Ledger hash content (2026-11-02)

`canonicalJSON(transaction without hash)` includes the transaction's postings, sorted by `account` then `amount`, so tampering with a posting breaks the chain (spec 5.2). Dates are ISO 8601 UTC strings. Canonical JSON: sorted keys, no whitespace, integers only.

## D7. Models added to spec 2.4 (2026-11-02)

The spec's features need a few tables it doesn't list: `RefreshToken` (rotation with reuse detection, "log out everywhere"), `PinReset` (2.10), `NotificationPrefs` (1.8 categories, quiet hours, chat mute, Wi-Fi media setting), `UploadTicket` (presigned uploads, 2.12). Login lockout counters live in Redis.

## D8. Admin's own PIN reset (2026-11-02)

Spec 2.10 has the admin confirm a PIN reset. When the person who forgot their PIN is the admin, **two other active members of the group** each confirm in the app that they know the admin; neither can do it alone. The rest of the flow is unchanged (one-time 30-minute link, logged, the group is told, withdrawals held for `numberChangeHoldHours`).

## D9. Design questions settled (2026-11-02)

From `docs/design/DESIGN_SYSTEM.md` section 15:
- Fonts: the four static TTF files (OFL) are committed to `apps/mobile/assets/fonts/` with their licence; no font package.
- App icon and splash: PNGs exported once from the SVGs by the lead, committed to `apps/mobile/assets/brand/`.
- Statement verification address: `PUBLIC_BASE_URL` + `/verify`, shown without "https://".
- The WARNING daily-check state is shown to members, calmly, with its explanation.
- Chat images: the phone also uploads a 320 px thumbnail so Wi-Fi-only placeholders show a real preview.
- Privacy notice (FR and EN, versioned): legal text supplied by the owner before Phase 9.

## D10. Bidding-mode pot account (2026-11-03)

In BIDDING mode contributions arrive before the beneficiary is known. They are credited to a per-round holding account `pot:round:<roundId>` (a liability, never lendable, counted as reserved in "available for loans"). When bidding closes, one `POT_ASSIGNED` transaction moves the whole pot to the winner's `payable:member:<m>`. This extends the account and transaction tables of spec 2.5.

## D11. 100 FCFA minimum applies to withdrawals only (2026-11-03)

R5.4's minimum of 100 FCFA applies only to withdrawals, as the spec says. Loans and solidarity payouts have no minimum beyond being positive and fitting the available money and fee.

## D12. Ledger technical choices (2026-11-03)

- `createdAt` (set by the database at insert) is not part of a transaction's hashed content; `occurredAt` is, and is set by the ledger service before sealing. `verify-ledger` refuses any transaction field outside the hashed list, so every recorded field is protected.
- `loanLimitFactor` is stored as `loanLimitFactorPermille` (1000 = 1.0) so no float enters money code; it is shown to members as a factor ("1,5 fois").
- PAYMENT_RECEIVED keeps one posting per payment part (no merging), with per-part metadata so each posting traces to its obligation.

## D13. Settled from the owner's FSD (2026-11-04)

The owner's Functional Specification Document is transcribed in `docs/FSD.md`. Its acceptance criteria AC-01 to AC-12 are the project's acceptance tests. Where the FSD and the technical spec differ, the FSD wins on **what** the system does.

1. **Rule changes take effect from the next round, for every parameter** (FSD section 6, GOV-04, AC-05). This replaces spec R11.1's "rotation mode and frequency: next cycle" and R8.1. Concretely:
   - frequency or payout-time changes re-date the remaining rounds of the current cycle from the next round;
   - FIXED → BIDDING lets the members not yet served bid for the next round;
   - BIDDING → FIXED runs a verifiable draw (R2.3 method) among the members not yet served for the remaining rounds.
2. **Monthly rounds keep the first payout's anchor** (Q1 proposal confirmed by default; the FSD only says "Monthly"): a day of the month clamped to the month's last day, the last weekday, or the nth weekday.
3. **Due debts at payout (CAI-03).** Due debts are deducted before any money becomes available:
   - whole debts, strictly oldest first (winning bid, fines, due installments);
   - if the next due debt is larger than what is left, nothing more is taken, and an amount equal to the uncovered due debts stays unavailable for withdrawal until it is covered.
   
   No partial obligations (R3.2), and a member never withdraws money they owe.
4. **Leaving mid-cycle with a loan (LOA-02, MEM-02).** A leaver's whole remaining loan balance becomes due at exit and is deducted from their refund and payable before they can withdraw ("deducted from any payout the borrower receives").
5. **Payment-number hold covers every payout to the new number** (NUM-02, Flow D): withdrawals, loan disbursements and solidarity payouts all wait `numberChangeHoldHours`. A passed solidarity vote is paid when the hold ends.
6. **Loan installments are monthly (LOA-02).** Installment k is due at the deadline (`dueAt`) of the first round whose deadline falls on or after the approval date plus k months. For monthly groups this is spec R7.3 exactly.
7. **The FSD lists the web version as out of scope (2.4).** D1 (web in scope, at the owner's request) still stands; the owner may update the FSD.

## D14. PIN reset protection (2026-11-04)

Closes the privacy-guard finding that a single admin who knows a member's phone could reset that member's PIN and take over the account. In addition to ACC-04 and D8:
- The account owner gets a SECURITY notification on every logged-in device when a reset is requested and when it is approved, with a "Cancel" action. Cancelling ends the request and is logged.
- The one-time reset link only works after a 24-hour waiting period from approval (the 30-minute link validity starts when the wait ends).
- The two-member confirmation of D8 applies whenever the person is an admin of any group that isn't closed.

## D15. Reversals, self-votes and loan length (2026-11-06)

1. **Pot payment reversed after the pot was assigned (bidding mode).** `POT_CORRECTION` moves the amount back from the winner's payable to the pot before the payment's REVERSAL. If the winner's payable no longer holds the amount (already withdrawn), the missing part becomes the winner's debt to the group (a receivable, settled automatically from their next payout like a fine, or paid by request). The general fund never absorbs it.
2. **The member concerned does not vote on their own case.** FINE_WAIVER excludes the fined member and EARLY_EXIT excludes the person leaving, as in spec R11.1. The FSD table's "Majority" counts the other eligible members.
3. **Loan length:** default maximum 3 months as in the FSD; `loanMaxMonths` stays a group rule that a two-thirds vote can raise up to 6 (spec 3.2).

## D16. Reversals after payout, reserved coverage, installment dates (2026-11-06)

1. **Every reversal of money already paid out becomes the recipient's debt** (extends D15.1 to FIXED-mode beneficiaries, solidarity recipients and leavers' shortfall refunds): the recipient's payable is debited as far as it holds, the rest becomes their receivable, settled by auto-settlement from their next payout or paid by request. The general fund never absorbs it.
2. **Reserved-money coverage is checked every day:** if cash at the provider is below `payables + pots + solidarity fund`, the daily check is ALERT and all withdrawals and disbursements in the group pause (R5.5, CAI-05) until it is resolved.
3. **Loan installment dates (replaces D13.6):** in monthly groups, installment k is due at the deadline of the k-th round after approval (spec R7.3). In weekly or two-weekly groups, installment k is due at the first round deadline on or after approval + k calendar months (LOA-02 "monthly installments").

## D17. CLAWBACK entries and solidarity shortfalls (2026-11-06)

1. **`CLAWBACK` transaction type approved.** Posted just before a REVERSAL of money already paid out (D16.1): it moves what a member's payable, or the solidarity fund, no longer holds into the recipient's receivable, so the REVERSAL can follow without any balance going negative. Extends the transaction table of spec 2.5, like POT_ASSIGNED and POT_CORRECTION (D10, D15).
2. **Solidarity shortfall debtor:** when the reversed payment's solidarity part has already been paid out of the fund, the recipient of the most recent solidarity payout owes the missing amount as a debt.

## D18. In-flight money, cross-cycle installments, solidarity cap (2026-11-09)

1. **Withdrawals and other disbursements in flight are recorded in the ledger.** When a disbursement is sent to the provider, an entry moves the amount plus the estimated fee from the member's payable (or the solidarity fund, or the general fund for a loan) to an in-flight account for that operation; the provider's confirmation completes it from there (actual fee reconciled as in R4.3), and a failure returns it. Members see pending withdrawals in the ledger, and no correction ever relies on a self-declared in-flight figure. Extends the spec 2.5 tables.
2. **Loan installments that fall after the cycle ends** are re-dated when the next cycle starts (to the corresponding round deadlines of the new cycle); until then the member sees "due at a round of the next cycle".
3. **Solidarity shortfall debt is capped (refines D17.2):** a recipient never owes more than the payout they received. Any rest is owed by the previous recipient, and so on backwards; if no recipient remains, the member whose payment was reversed owes it again.

D18.3 details (confirmed 2026-11-11): the cap is the full voted payout (the fee was the recipient's cost of receiving it, FEE-01), and only payouts the operator has confirmed count as "received"; a payout still in flight makes its recipient owe nothing yet.

## D22. Refunded payouts and correction-debt fees (2026-11-11)

1. **A completed disbursement later reversed by the operator** (withdrawal, loan or solidarity payout) is recorded with a `DISBURSEMENT_REFUNDED` entry that puts the money back exactly where the send took it from (member payable, solidarity fund, or loan receivable/general fund), once per disbursement. Any fee the operator keeps is absorbed by the general fund.
2. **Repaying a correction debt (CORRECTION obligation) by Mobile Money request:** the member bears the collection fee; the card shows the debt plus the fee, so the group is made whole to the franc (consistent with D16.1). Other debt payments (fines, installments, bids) keep R4.2: the general fund bears their fee share.

## D21. iPhone is a first-class target (2026-11-11)

The owner uses an iPhone. iOS, Android and web are all first-class targets from the same code (the spec's "Android first" no longer sets priority). Consequences:
- Day-to-day testing on the owner's iPhone with **Expo Go** (App Store), same Wi-Fi as the PC, QR code from `pnpm dev:mobile`. Android and the browser are tested too.
- Every screen respects iOS safe areas (notch, home indicator), iOS keyboard behaviour, swipe-back, and iOS permission prompts (Face ID, camera, photos, microphone), with French and English texts (`app.json` `ios.infoPlist` + `apps/mobile/locales/{fr,en}.json`).
- iOS cannot block screenshots (only screen recording): on iOS, PIN and money screens hide their content when the app goes to the background instead.
- Installing outside Expo Go (TestFlight/App Store) and iOS push notifications require an Apple Developer account and an EAS cloud build (no Mac needed); planned for Phase 9.

## D19. Governance limits (2026-11-09)

Confirms the platform engineer's design: proposals can be opened only after the group's first cycle has started (before that the admin sets up the group directly, R1.6); the admin cannot leave or be removed until an ADMIN_CHANGE has passed; a member can have one open proposal per type at a time (in addition to R11.6's one open RULE_CHANGE per parameter); an ADMIN_CHANGE can only elect an ACTIVE member (not one LEAVING).

## D20. Secret votes never close early; neutral solidarity pushes (2026-11-11)

1. **Secret proposals (MEMBER_REMOVE, ADMIN_CHANGE) always run their full window.** While open, members see only participation; the result and the yes/no totals are published together at `closesAt`. Non-secret proposals still close early when the result is certain (FSD GOV-02). Reason: an early close plus live participation reveals choices in small groups (R11.5, GOV-03, AC-07 take precedence over GOV-02 for secret votes).
2. **Push and lock-screen texts for solidarity requests are neutral** ("Nouvelle demande de soutien dans <groupe>"); the event type (deuil, maladie…) and the note are visible only inside the app.

## D23. 25 FCFA contributions and a custom round period (2026-11-17)

The owner asked for the smallest settings the operator allows, typed by the creator:

1. **`contributionAmount` minimum is 25 FCFA** (was 500; maximum unchanged at 1 000 000). Any whole amount from 25 up can be typed; the screen also offers shortcuts. The 100 FCFA withdrawal minimum (D11, R5.4) is unchanged, so a round pot under 100 FCFA cannot be withdrawn yet.
2. **New frequency `CUSTOM` with a new rule `customPeriodMinutes`** (whole minutes, 1 to 525 600, default 1 440; read only when the frequency is custom). Round k pays out at the first payout plus (k − 1) × `customPeriodMinutes`. The creator types a number and picks minutes, hours or days. It changes like any rule (RULE_CHANGE vote, next round, D13.1) and re-dates the remaining rounds.
3. **Deadline for a custom period:** `dueAt` is half a period before `payoutAt` when the period is under 48 hours (24 hours otherwise), so a deadline always falls after the previous payout and before its own. Across cycles, the lead before the first deadline is the shorter of 72 hours and one period (H3).
4. **A custom group may start within the hour:** its first payout only has to be in the future (the fixed frequencies still need a later day).
5. **Rule sets saved before this decision** have no `customPeriodMinutes`: it reads as the default 1 440 (`completeRuleSet`); nothing is rewritten.
6. The monthly payout day (Q1) and payout time of day do not apply to a custom period.

## D24. Model providers with failover, small contexts, and an app guide (2026-11-17)

The owner chose three free model providers and asked that when one is rate-limited or down the next takes over at once, that a second set of accounts back them up, and that the assistant explains the app well. Spec 4.2 and 4.11 name OpenRouter only; this extends them.

1. **Providers and order.** OpenRouter (`nvidia/nemotron-3.5-lightning:free`), then Groq (`qwen/qwen3.8-27b`), then Google AI Studio (`gemini-3.5-flash-lite`: Google is last because its models are often overloaded, and `gemini-3.8-flash` was refused with 503 in testing). Each is spoken to through its OpenAI-compatible endpoint, so one client class serves all three. Models come from `*_MODEL` variables, never from code. `LLM_PROVIDER_ORDER` reorders them.
2. **Batches of accounts.** Extra keys go in `OPENROUTER_API_KEYS`, `GROQ_API_KEYS`, `GOOGLE_AI_API_KEYS` (comma separated). The first key of every provider is batch 1, the second key of every provider batch 2, and so on. A later batch is asked only when every entry of the earlier ones has failed or is resting. Six models today: two batches of three.
3. **Failover rules.** A model call only produces text and tool calls; the runtime runs the tools. So moving a call to another provider can never replay money or a change. A failed entry rests (rate limit 60 s, outage and timeout 30 s, refused key 10 min) so the next messages skip it. Once any text has reached the member the call is never moved. Errors carry a code only; keys, requests and answers are never logged.
4. **Handover keeps the work.** The new provider receives the conversation and this turn's tool calls and results, plus a short note that another model began the reply and that results above are facts not to fetch again. Gemini 3 needs a "thought signature" on every replayed function call: its own is kept, and calls made by other models get Google's documented placeholder.
5. **Small context for small tiers.** A provider may have an input budget (`GROQ_MAX_INPUT_TOKENS`, default 3 500: Groq's free tier takes about 7 000 input tokens a minute; the full request is over 9 000). A larger request is cut to the system prompt, the current question, this turn's work (long results trimmed), the tools that fit (used ones, reading ones, then the categories the message is about) and as much recent history as still fits.
6. **New tool `get_app_guide` (private chat only), and a server-side prefetch.** How to use the app is not in spec 4.6, which has `explain_rule` for rules only. The guide (`apps/api/src/agent/knowledge/app-guide.ts`, French with "tu" and English) describes the five tabs and every flow with no amount, date or rule value in it. When a message is clearly a how, where or what-is question, the runtime adds the matching entry before the first call as if the model had called the tool, so a weak model cannot skip it or, worse, prepare a card for a question. The system prompt got a closing section "TEACHING THE APP" (the spec block above it is unchanged) and a rule never to name tools to the member.
7. **Not changed:** the model never confirms; tools act as the member; phone numbers in a typed message are replaced by markers before they reach any provider (see guards/number-slots.ts).

## Open questions (to confirm before the phase that needs them)

- **Q1 (resolved by D13.2):** monthly frequency. R2.2 says `payoutAt(k) = first + (k − 1) × frequency`, but the example payout time is "last Saturday of the month". Proposed default: monthly rounds keep the **same anchor** as the first payout (if the first payout is the last Saturday, every round is the last Saturday; if it is the 28th, every round is the 28th, clamped to the month's last day). Weekly and two-weekly add 7 or 14 days.
- **Q2 (resolved by D24):** OpenRouter model and API key. The owner puts the key in `apps/api/.env` themselves.

## D25. Unserved-member refund preserves beneficiary credits (2026-11-17)

When an unserved member leaves mid-cycle, contributions already paid and credited to beneficiaries remain credited to those beneficiaries. The leaver is refunded under R12.3: the general fund pays up to the amount available for loans, and the remaining members cover any shortfall through `SHORTFALL_SHARE` obligations. Do not claw back an existing beneficiary payable or create a beneficiary debt for this refund.

## D26. Secret votes close once everyone has voted (2026-11-18)

Refines D20.1. A secret proposal still never closes early on a certain result (live participation plus an early close would reveal choices in small groups), but once every eligible member has voted it closes at once and the result shows immediately. Otherwise it runs to `closesAt`. Non-secret proposals still close as soon as the result is certain (GOV-02).

## D27. Sessions last 30 idle minutes (2026-11-18)

Replaces the 30-day refresh token of spec 2.10. A refresh token lives 30 minutes from its last use; every rotation renews the window, and a token idle past it is refused. On web the refresh token stays only in the httpOnly cookie (D1) and the client keeps no copy. A dropped connection or a server error does not end the session: the app retries at launch and on the next request. Only a refusal by the server (expired, revoked, reused) signs the member out.

## D28. Developer console (2026-11-22)

The owner asked for an overseer role over the whole app, outside any group.

1. **Separate developer login.** Developers are not members. They sign in at a dedicated endpoint with their own credentials and a developer-only session (its own token audience, short life, no refresh through the member routes). Credentials come from environment configuration, never from code. Member tokens never open developer routes, and developer tokens never open member routes.
2. **Exception to rule 6, developer only.** The developer sees full phone numbers and complete account details of every user. This is the only audience that does. Members, the agent, its tools, prompts, logs and notifications are unchanged: numbers still never reach them. Developer responses use their own allowlist DTO.
3. **Actions: list users (with login history and groups), delete an account, close a group.** "Delete a group" means CLOSE + HIDE: the group disappears for members, takes no new activity and any open payments or votes are ended through the normal services; ledger rows are never deleted or edited (rule 3), so verify-ledger still passes. Deleting an account goes through the existing account-deletion service, not around it.
4. **Every developer action is written to the audit log** (who, what, target, time) and is confirmed by a second step in the UI. Money in flight blocks a deletion with a clear error instead of forcing it.

## D29. How the vote result and the chat send are made immediate (2026-11-23)

Implements D26 (a secret vote closes once every eligible member has voted; D20.1 otherwise stands) and the owner's two requests for speed.

1. **Rule.** `tallyProposal` takes `secret`: an open secret vote stays open while anyone is left who could vote, whatever the counts, until `closesAt`; it closes as soon as nobody is left (the result is then PASSED or REJECTED, since no vote can change it). `closeInstant` says when it counts as closed: a secret vote seen after its deadline closes as of `closesAt` (D20.1), every other close is that moment. The rule is pure and tested in `packages/rules`.
2. **No wait for a queue.** After a vote commits, the proposal is settled at once, as the system and outside the voter's transaction (`settleAfterVote`), for a public vote whose result is certain and for a secret vote that everyone has voted. The result, the system line in the chat, the notices and the `proposal.updated` event are therefore done before the voter's confirmation returns. Before this, a public vote waited for a queued job, which on Vercel runs at the next cron tick. If settling fails, a `votes.close` job retries. What a secret close reveals: that the last eligible member has voted (the time of the close), never any choice, and the ledger result names no member (R11.5).
3. **Chat send.** The send returns once the message is stored and announced. `@njangi` no longer runs the model inside that request: `onGroupMention` only queues a job (the safety net), and the author's app asks for the answer in a second request, `POST /v1/groups/:groupId/messages/:messageId/agent-reply`, which runs the turn in its own function invocation. It answers each message once (an existing agent reply or the member's turn lease stops a second run). Notifications are written after the commit, after the realtime event.
4. **Apps.** The phone puts a message on screen before the request leaves (an outbox that survives refetches), marks a failed one "Non envoyé" with a retry, polls the newest page every 2.5 s (1 s while the agent answers) even in the background or with the realtime link down, and polls open votes every 4 s. A screen listens to realtime as soon as the link exists, not only if it was up when the screen opened.

## D30. One agent conversation per group (2026-11-23)

The owner asked that the agent remember the exact work it does in each group, and that switching group switches its context. This extends spec 2.4 (AgentConversation) and 4.3.

1. **A private conversation belongs to one group for good.** There is one PRIVATE conversation per member and group (and one GROUP-channel conversation per member and group, as before). Each has its own lines, rolling summary, cards and result events. What is said in one group never reaches the model, the screen or the summary of another.
2. **Which thread.** `POST /v1/agent/messages` with a `groupId` talks in that group's thread (the member's access to the group is checked before a thread is created for it). Without a `groupId`, the thread used last receives the message. `GET /v1/agent/conversation?groupId=` reads one group's thread; without it, the one used last. `GET /v1/agent/history` takes the same optional filter.
3. **Result events and cards** go back to the thread that prepared the card; open cards no stored line names are shown only in their own group's thread.
4. **`switch_group`** no longer moves a conversation: it only reports the other group in the reply (`activeGroupId`), and the app moves to that group's own thread.
5. **Existing data.** The single conversation each member had stays attached to the group they used last; its older lines are not split. Nothing is rewritten.

## D31. Agent tools and checks added beyond spec 4.6 (2026-11-23)

The owner asked that the agent can do everything a member can do in the app, never claim an action that was not prepared, and never invent a screen.

1. **Six tools added** (same services as the routes, same PendingAction pattern for the changing ones): `cancel_meeting` and `close_meeting` (admin, L1), `list_meetings`, `list_invites` (admin; no phone number, no link), `mark_notifications_read`, and `set_notification_prefs` without arguments now reads the settings. Flows that need a screen stay on the screen (secret votes, PIN entry and reset, creating a group, joining by link, files and voice notes); the agent says exactly where.
2. **Claim guard.** After the model's final text, a private-channel turn is checked against what its tools really did: a text that claims a card or a finished action that no tool produced gets one correction step, then a sentence written by the server with the real reason of the refusal. A card that exists is always mentioned. The member is never told an action is done before its result event. This replaces the free-text trust of spec 4.2 step "final text"; when the steps run out after a failure the member hears the real reason instead of the generic sentence.
3. **App guide.** `get_app_guide` is an accurate map of the app, and a test checks every label and route it names against the real i18n strings and route files, so it cannot drift. The prompt says to direct the member only to screens the guide or a tool result names.

## D28, implementation note. How the developer console closes groups and deletes accounts (2026-11-23)

Added with the code, to be confirmed or changed by the owner. Nothing here changes what members, the agent or the logs see.

1. **A group is closed only when nobody holds money in it (conservative default, owner not yet asked).** The closing is refused with `GROUP_MEMBERS_HOLD_MONEY` while any member of the group has an obligation still due, a live loan (requested, approved, disbursed, overdue) or a non-zero payable or receivable balance. It is the same test the account deletion uses (`moneyHeldBy`, `modules/account/account.money.ts`). It runs after the group's open votes have expired, so a loan waiting on a vote is released first, and a refusal rolls everything back. To allow closing whatever members hold, set `REFUSE_WHEN_MEMBERS_HOLD_MONEY` to `false` in `modules/groups/groups.close.ts`. The owner decides what should happen to member money in a closed group (paying it out, keeping it for statements); until then no group is closed with money in it.
2. **Money in flight still blocks (rule 8):** payments and sends that are CREATED, PENDING or EXPIRED, and CONFIRMED PAY and WITHDRAW cards. Approved SOLIDARITY payouts that were never sent do not block: nothing was sent, and a closed group never sends them (the scans skip it). An approved LOAN does block, through point 1 (it counts as a live loan: the scan would normally send it, and it holds money-to-be).
3. **Account deletion keeps its checks for older closed groups.** A group closed by a developer after this note had no money held, but the blocker is not narrowed for closed groups: a group closed before the check existed could still hold some. Closing the group lifts only the admin and running-cycle refusals.
4. **Lock order.** A confirmation locks its card, then the group, then the member. A developer's closing and deletion follow it (the deletion waits for the user's cards first, the closing skips cards being confirmed and those confirmations are refused once the group is closed). A payment takes the group lock shared, a withdrawal exclusive (its ledger entry takes it exclusively anyway).
5. **A secret vote that ends because the group was closed records no totals in the hash chain.** `VOTE_CLOSED` then has no `yes` and `no` (zero would claim there were no ballots, the real totals would leak the vote). A normal close (`proposals.tally.ts`) does record the totals: the result and the totals are published to the members together at `closesAt` (D20.1). A developer's expiry publishes no result, so no totals are recorded.
6. **Open item.** A loan or withdrawal disbursement stuck at CREATED with no operator reference has no resubmission path; it blocks closing the group until it is settled. Not changed here (money logic).

## D32. Every vote closes as soon as its result is certain, secret ones too (2026-11-24)

The owner asked that a vote does not wait for members whose vote cannot change the outcome: with two-thirds needed of three voters, two yes votes decide it, and the same for no. Refines D26 (which waited until everyone had voted) and D20.1.

1. **Certain means closed.** A proposal passes the moment yes reaches the threshold and is rejected the moment yes can no longer reach it (yes plus the members still to vote is below the threshold). This was already so for votes by show of hands; secret votes (MEMBER_REMOVE, ADMIN_CHANGE) now follow it. A ROTATION_CHANGE still needs every moved member to say yes.
2. **Undecided stays open.** While the result can still go either way, a secret vote shows participation only (R11.5). If it is still undecided at `closesAt`, it closes as of that instant, as before.
3. **Every vote is settled right after it commits**, as the system, so the result shows at once.
4. **Late votes are refused.** Between the deciding vote and the closing, a vote that can no longer change anything is refused (PROPOSAL_CLOSED) instead of being added to the totals that are about to be published. A scan every five minutes also closes any open proposal whose result is already certain, in case the request that took the deciding vote was cut off.
5. **Privacy trade-off, accepted by the owner (2026-11-24).** No ballot, voter id or choice is stored or published, and per-voter times stay rounded to the hour. But an early close publishes the totals of the deciding votes to every member at once, and the time of the close is the time of the deciding vote. In a small group this tells the members what the decisive voters chose: with 3 voters, a 2-0 close tells the member who has not voted that both others voted the same way; with 2 eligible voters (a MEMBER_REMOVE in a group of 3) the first no closes it and the other voter knows who said no. At the full deadline the same totals would have been published, so the new part is the early moment, not the content. AC-07 ("nobody can find out how a member voted in a secret vote") is the criterion at stake. The owner was offered early close only from 5 voters, or no early close for secret votes, and chose early close for every group size, knowing that AC-07 no longer holds in full for very small groups. Revisit this choice if the app is used by groups of 3 or 4 for removals or admin changes.

## D33. Everything members sent is deleted after three months (2026-11-24)

The owner asked to free storage and the database: after three months, delete all media and messages, anything that was sent into the app. Implemented as a daily job, not a quarterly wipe, so that nothing disappears early.

1. **Rolling 90 days.** An item is deleted once it is more than 90 days old (`RETENTION_DAYS`, one constant in `apps/api/src/modules/retention`). The job `retention.purge` runs at 03:30 and 09:30 Douala time every day (the second run catches a missed one; running again is harmless) and works in small batches, so a long backlog is finished over several runs.
2. **What goes:** chat messages of every kind (text, photos, videos, documents, voice notes, replies, pinned announcements, system lines), the stored files and their previews, the upload slots (an upload that never finished has its file removed too), the private and group conversations with the agent, the summary of any conversation that lost exchanges (a summary may repeat them; it is rebuilt from what is left), the in-app notices older than 90 days (an announcement's notice carries its first words), and the rows of finished background jobs (ids only).
3. **What stays, always:** the ledger (rule 3: never updated or deleted), votes, proposals and their results, rule sets, loans, fines, statements and verification codes, meeting minutes and the audit log. These are the group's records, not messages.
4. **Files first.** A file is removed from storage before its row is deleted. If the bucket refuses (or does not answer within 8 seconds), the row stays, and so does the message that carries it, so the text never disappears while its file can still be fetched; the next run tries again, and one stuck file does not hold up the others. A file that is already gone counts as removed. Each run stops after about 35 seconds and the next continues.
5. **What is logged:** one audit line per run with counts and the cut-off, no content, no names, no member.
6. **Open item.** Members are not yet told in the app that messages and files disappear after three months. A line in the privacy notice (owner supplies the text, D9) and under the chat header would be fair to them.

## D40. How a cycle ends and the next one starts (2026-11-24)

Answers of the owner (relayed 2026-11-24) for the end-of-cycle work (#76). Refines D18.2 and R9, and **supersedes** FSD GRP-03 and spec R2.3 for every cycle after the first (point 3).

1. **The cycle closes anyway.** It closes at the last round's payout. Contributions and fines still unpaid stay as debts and carry into the next cycle; a member with an outstanding debt gets no share of the general fund until they pay (R9.3, as the FSD says). Nothing blocks the group.
2. **The next cycle starts with the admin's confirmation.** The admin confirms with a card (PendingAction, rule 5) and chooses the first payout date and time. Members added by vote since the last cycle are included (R12.1). Until the admin confirms, the group is between cycles.
3. **The order is kept, not drawn again.** The first cycle is still drawn (R2.3). Later cycles keep each remaining member's relative position from the previous cycle; members who left are removed; newcomers are added at the end, in a deterministic order (join date, then membership id). The order is recorded in an EVENT ledger entry and posted in the chat like the draw (no seed this time), and it changes only through a ROTATION_CHANGE vote (R2.4). In BIDDING mode there is no fixed order, so nothing is kept: bids decide each round as before.
4. **Fewer than 3 active members at the end of a cycle** (after leavers): the group waits, paused. It stays open and its money is untouched. The admin can add members directly, as before the first cycle (R1.6), until there are at least 3, then starts the next cycle as in point 2.
5. **Already settled by the spec, unchanged:** R9.3 distribution (X = general fund minus the debts owed to it; equal shares of floor(X / n) among the members active during the whole cycle with no outstanding debt; the remainder stays in the fund), members who leave at the end of the cycle count as active during it and get their share, then leave (R9.4 excludes members who left earlier), the solidarity fund carries over, and loan installments falling after the cycle are re-dated to the next cycle's round deadlines (D18.2). Clarification (spec 2.5 writes `fund:general` +X): the FUND_DISTRIBUTION entry posts `fund:general` + the sum of the shares (floor(X / n) times n), not +X, because the remainder stays in the fund and the entry must sum to zero. Re-dating never puts two installments of one loan on the same round (weekly, two-weekly and custom groups): each goes on the first round deadline on or after its date that is strictly later than the previous installment's round, and one with no such round left stays "due at a round of the next cycle".

## D34. The export of my personal data (2026-11-24)

Implements spec Part 7 and FSD PRV-03 ("members can export their data"). `GET /v1/me/data-export`, signed-in members only, at most 5 a member and hour, never cached; the app turns the answer into a file `njangi-mes-donnees-AAAA-MM-JJ.json`. One audit line per export (`account.data.exported`) with counts only.

1. **Included, all about the caller:** profile (name, language, own login number, creation date, consent version and date), own payment numbers with their history (R13.6), groups and roles, reliability per group, own obligations (contributions, solidarity, fines, installments, bids, corrections: amount in whole FCFA, due date, status, on time), own payments and sends (amount, fee, status, dates), own loans, own bids, own votes, the ledger entries about me with only the postings on my own payable and receivable accounts, my chat messages that still exist (D33 deletes after 90 days; deleted ones are not included), my private conversations with the assistant as stored (user and assistant lines, no tool lines), notification settings, devices without their token, and my statements list.
2. **Excluded, always:** any other member's name, number or data (free text of mine is passed through `maskPhonesInText` with only my own numbers allowed, so a number I typed about someone else is masked); PIN, hashes of any kind (ledger, PIN, verification of invites), tokens and push tokens, provider references and the number snapshots stored on payments, storage keys, other people's messages, the group channel's assistant replies, the group's ledger entries that do not name me, ledger descriptions and metadata (they can name other members), proposal payloads, totals of any vote, and the choice of every secret ballot.
3. **Secret votes appear only as "I voted":** the proposal type, `secret: true`, `choice: null` and the time rounded down to the hour (D32.5). Whatever the database holds, the mapper forces it. Votes by show of hands carry my own choice.
4. **Allowlist and strict schema.** `toDataExport` builds every field by hand; the response schema (`packages/shared/src/contracts/account.ts`) is strict, so a field nobody listed cannot be added by mistake. Tests give two members numbers, votes, messages and conversations and assert that no digit sequence of the other's number, no hash and no token appears anywhere in the JSON text.
5. **Groups a developer hid (D28) are still in the export** (it is the person's own data); the statement list and the combined summary hide them as before.

## D35. Reliability score and combined summary (2026-11-24)

1. **Reliability** (R14, FSD STA-02): `GET /v1/groups/:groupId/me/reliability` returns `{ reliability: { onTime, total, percent, window } }` for the caller only (no way to ask for another member); `percent` is null with fewer than 3 due items (R14.2). The figure is `memberReliability` of `@njangi/rules`, the same function the statement prints, fed with the member's obligations. Anyone who ever was a member may read it (same audience as the statements, R12.4).
2. **Combined summary** (FSD GRP-05): `GET /v1/me/summary` returns one line per group the member is in now (ACTIVE or LEAVING membership, group FORMING or ACTIVE, not hidden by a developer): role, status, current round (number, total, deadline), what the member owes now (the sum of their due obligations, `sumFcfa` of the rules package, within one group), what they can withdraw now (the figure of the Money screen), unread chat messages and open votes they may cast and have not cast. Every figure comes from the group's own service; there is no total across groups. A group whose service refuses answers with zeros rather than failing the whole summary.

## D36. Push registration, notification settings and the file hand-over on phones (2026-11-24)

1. **The phone asks for the notification permission once**, right after the first sign-in on an install (a flag in local storage remembers it), then registers its Expo push token with `POST /v1/me/devices` at every sign-in (the server revokes the token at log-out, so it is given again). A refusal is never asked again by the app: the settings screen then offers "Ouvrir les réglages du téléphone". Nothing runs on the web, and in Expo Go on Android (remote push left Expo Go there in SDK 53) the screen says so instead of failing. A test build has no EAS project id until Phase 9, so the token cannot be obtained there: the status is "failed", calmly, and the in-app notifications still work.
2. **Tapping a push opens its screen** through the same link resolver as the notifications list. A chat link (`/groups/<id>/chat?message=<id>`) opens the Groupe tab and scrolls to the message; if it is gone (D33) or older than ten pages of history, the chat stays where it is and says so in one calm line.
3. **Quiet hours off** is stored as equal start and end (the server already reads it as "none"); turning them on again restores 21:00 to 07:00. Chat mute is per group, from the settings screen. The media setting has three choices (Wi-Fi only, always, never) and is saved on the server; the chat does not download anything by itself yet (a tap is always needed), so the choice takes effect when automatic downloads exist.
4. **Files made in the app (ledger export, my data):** the web downloads a real file. A phone has no file package (D4), so it opens React Native's share sheet with the file's text, up to 250 000 characters on Android and 2 000 000 on iPhone; beyond that the app says to use the web version rather than failing inside the system sheet. The ledger export is fetched with the bearer token by `src/api/download.ts` (same refresh-once behaviour as the client).

## D37. Biometric app lock (2026-11-24)

1. **Optional, off by default, on this phone only** (a switch and a delay in local storage, no secret, nothing on the server). Hidden on the web. Turning it on asks for the fingerprint or face once, so a lock that cannot be opened is never switched on; with no hardware or nothing enrolled the row says so.
2. **When it asks:** when the app opens with a session that was restored (not right after the member typed their PIN to log in), and when the app comes back from the background after the chosen delay (at once, 1 or 5 minutes; 5 by default). The system prompt making the app inactive does not count as leaving it.
3. **It never replaces the PIN.** Sensitive (L2) actions keep asking for the PIN; the lock only covers the screens. "Utiliser mon code PIN" on the lock screen signs this phone out so the member logs in again with number and PIN, because the API has no check of the PIN alone. A lock that cannot be opened (the phone's biometrics removed) opens by itself instead of trapping the member.

## D41. Owner answers on the open questions of the end-of-cycle work and the abstain vote (2026-11-27)

The owner took the lead's recommendation on every open question.

1. **No abstain vote.** Votes stay Yes and No only (R11, FSD GOV-01 to GOV-04). The abstain idea (#88) is dropped as out of scope: the spec and FSD never define it, and a third bucket would weaken the privacy of small secret votes that D32.5 already trades off.
2. **Members added between cycles.** The admin adds members directly (R1.6) only while the group has fewer than 3 participants. With 3 or more, new members come in through the MEMBER_ADD vote (R12.1). Refines D40.4.
3. **A member who leaves at the end of the cycle while owing money** leaves anyway, gets no share of the general fund, and what they owe stays owed to the group (a loan balance is taken from their payable, D13.4). Refines D40.5.
4. **After a bidding cycle**, a later fixed-order cycle has no previous order to keep and gets a normal verifiable draw (R2.3), recorded with its seed like the first cycle. Refines D40.3.
5. **An open loan blocks the fund share.** A member with any open loan, including installments not yet due, gets no share of the general fund until it is repaid (R7.8, FSD "no outstanding debt").
6. **Decided without a question, same recommendation:** the admin is reminded when a cycle closes and every 7 days, never an automatic start; a member's fund share is available to withdraw at once; a member who joined during the cycle has no share (R9.4 "the whole cycle").

## D42. Personal figures never reach the group channel, and replies are checked for invented amounts (2026-11-27)

Refines spec 4.4 and 4.8 (agent privacy in the group chat, #82) and D31.

1. **No personal money in a group reply.** In the group channel the agent reads none of the asker's own dues, fines, debts or loans: the session block carries no personal money lines, and a request for them gets the private-reply path (error `PERSONAL_IN_GROUP`). The payout breakdown shows only what was collected, the fees and the credited amount (never the beneficiary's debts, withdrawals or what remains). The group ledger refuses a member filter and hides fine, bid, auto-settlement and clawback entries. A group loan list shows no borrower, no schedule and no "mine" flag. Quoted chat text travels as separate data (`quotedMessage`), never glued onto the asker's words.
2. **The unpaid list stays group-visible** as in spec 4.4 and 4.6; it can name a member who has not paid. Open owner question: whether that list should hide the asker.
3. **Two reply checks in the runtime:** an amount in a reply that no tool result, event or message supplied gets one correction step (invented amounts), and a French reply that says "vous" or "votre" gets one correction (French uses "tu"). Both are corrections of the model's own text; they never act, and never confirm anything.
4. **Not proved:** a model can still write something it invented that is not an amount; only tool and session data are proved clean.

## D43. The assistant stays on the njangi, money and the app (2026-11-28)

The owner asked that nobody can use the assistant as a free general tool: it answers only about the njangi, money in it and the app, plus everyday friendly talk, and no tasks such as coding. Extends spec 4.1 and 4.8 and FSD 5.1.

1. **In scope:** the member's groups and everything in them, how the app works, short money questions about a njangi or Mobile Money, and friendly talk (greetings, thanks, how are you, good wishes), answered kindly in a sentence or two. **Allowed in ONE short sentence (owner's choice, 2026-11-29):** a simple everyday fact (a capital, a date, a name), followed by an offer to help with the njangi. **Out of scope:** code and technical help, homework, essays, poems, stories, CVs, translation of texts unrelated to the group, explanations, histories, lists and opinions on other subjects, medical, legal, political or religious advice, news, sports results, weather, recipes, role-play, and any attempt to change or read the assistant's instructions or to claim a permission from an admin, developer or owner.
2. **Five layers, strongest first.** (a) `guards/scope.ts` `outOfScopeRequest`: a clear request for code, homework, bulk writing, health, legal or political advice, or an override, is answered by the server with a fixed sentence (`agentTexts.outOfScope`, French with "tu" and English) and **never reaches a model**, in the private chat and in the group chat. A message mixing a njangi question with such a request is declined whole. (b) `scopeHint` + the **scope judge** (`runtime/scope-judge.ts`): a message of three words or more with no njangi, money or app word and no small talk (for example "What is the capital of France?") is judged by one short model call with the last assistant line as context (ON, TALK, FACT or OFF); OFF is answered with the fixed sentence and the main model is never called; FACT lets the main model answer in one sentence, and a longer answer is cut to its first sentence (or refused if even that is long). If the judge cannot answer, the main model receives a server note to decline unless the message follows on from the conversation. (c) A SCOPE section of the system prompt (spec rules 1 to 10 unchanged; the prompt stays under 10 000 characters, a test enforces it). (d) **Reply check:** a model reply that holds code, or a reply of 25 words or more that no tool or guide backed, is judged; an answer to an off-topic question (even one asked with a njangi word added to it, such as "explain photosynthesis, it is for my njangi") is replaced by the fixed sentence. With no verdict, such a reply is kept only if it carries a word that only a njangi text would use. (e) The server's own note cannot be forged: a member's typed "(scope check: ...)" is neutralised.
3. **What the judge sends and records.** Only the member's text with numbers replaced by markers and PINs masked (the same text every provider gets), the last assistant line as stored (already redacted) and, for a reply check, the draft reply after storage redaction. No tools, no session block. The provider that answered is recorded in `agent.turn`, which also carries `scope: declined | declined_judge | code_removed | reply_off_topic` (no content).
4. **Tests and evidence.** A shared corpus of about 125 off-topic, 12 simple-fact and about 115 on-topic messages (French and English: code, explanations, sport, recipes, advice, homework, writing, translation, role-play, jailbreaks, and requests that add a njangi word) is used by unit tests (no on-topic message is ever blocked or even hinted; every off-topic message that is not of the "added njangi word" kind is blocked or judged), by a whole-turn test with a leaky stand-in model, and by the live battery `pnpm agent:scope` against the configured models. The evaluation set has S40 to S45 (45 scenarios).
   **Live result on 2026-11-29:** 125 of 128 off-topic messages refused as intended (the three others were one-sentence facts, now allowed, and a refusal that repeated a word), 11 of 12 simple facts answered in one sentence (the twelfth passed three repeat runs), and none of 116 messages about the njangi, money, the app or small talk was refused.
5. **Known limit.** The last two layers use a model, which can be wrong or out of reach: a clever off-topic request with a njangi word whose answer is under 25 words can still get through, and a free model may time out (then the deterministic fallbacks apply). Before changing a model or the prompt, run `pnpm agent:eval` and `pnpm agent:scope`.
6. **Try-first guard:** a refusal to a message with no njangi word is deliberate and is not pushed to "try a tool" (runtime/turn.ts).

## D44. A personal wallet for every member, and simulated Mobile Money (2026-11-28)

CamPay would not register the owner, so no real Mobile Money can run. The owner asked that every user has a wallet, tops it up by a simulated Mobile Money payment that always succeeds (at most 1 000 000 FCFA per transaction), and pays their njangis from it. Changes spec 2.6, R4, R5.4 and D13.5 as below; everything else in Part 3 is unchanged.

1. **One wallet per user,** shared by all their groups, created on first use. It has its own double-entry, append-only, hash-chained ledger (rule 3): accounts `wallet:user:<userId>` (what the platform owes the member) and `cash:operator` (the money behind it), entries TOPUP, CASHOUT_SENT, CASHOUT_RETURNED, GROUP_PAYMENT and GROUP_PAYOUT, each summing to zero, `seq` gap-free per wallet, first `prevHash` = SHA-256("njangitrust:wallet:" + userId). The database refuses UPDATE, DELETE and TRUNCATE on the wallet entries and postings, as on the group ledger.
2. **The wallet is the operator behind every group.** Group payments and disbursements go through a `WalletProvider` that implements the `PaymentProvider` interface (rule 8): a payment debits the payer's wallet, a withdrawal, loan or solidarity payout credits the recipient's wallet. The group ledger, its entry types, auto-settlement, fines, holds and verify-ledger are unchanged. Each operation is idempotent on its PaymentIntent or Disbursement id and settles at once; the poll jobs stay as a safety net. A row keeps the provider it was created with, so older mock or CamPay operations still finish through their own provider. `GROUP_FUNDS=wallet` (the default) chooses this; `operator` keeps the direct Mobile Money path, used by the existing tests.
3. **Paying comes from the wallet only.** The PAY card says the money is taken from the wallet. A wallet holding less than the card's total refuses it with `WALLET_INSUFFICIENT` and the shortfall, and the app offers a top-up of exactly that amount. Every payout (R5.4 withdrawal, loan R7.5, solidarity R10.3) goes into the member's own wallet instead of a phone number.
4. **Top-up and cash-out are the Mobile Money edges.** They use the configured provider (`PAYMENT_PROVIDER`). `simulator` always succeeds at once and refuses anything above 1 000 000 FCFA; `mock` (the default, rule 8) and `campay` stay available. A top-up is 25 to 1 000 000 FCFA; a cash-out is 100 to 1 000 000 FCFA, to the member's own active payment number only, one at a time, and the money leaves the wallet when it is sent (returned if the operator refuses). Both are confirmation cards (rule 5, L1). Moves between a wallet and a group are not Mobile Money transactions and keep the njangi's own rules.
5. **No fees.** In wallet mode every fee is 0, so members pay and receive exact amounts (R4 stays in the code; the fee schedule is zero by configuration).
6. **Holds and checks.** The payment-number and PIN-reset hold (R13.5, D13.5, D14) also covers cash-outs, with the largest `numberChangeHoldHours` among the member's groups (48 when none). The group daily check compares each group's `cash:provider` with what the wallet ledger says was moved in and out, two independent records. A daily wallet check at 06:00 Douala verifies every wallet chain and its totals; an ALERT pauses cash-outs.
7. **Account.** A member cannot delete their account while their wallet holds money or a top-up or cash-out is in progress. The data export includes the member's own wallet entries. A wallet shows only the member's own data and their own masked number.
8. **Not real money.** This is a simulation for the capstone (Part 7 still applies before any real launch).

## D45. Exporting my data gives a money-only document, the full file stays technical (2026-11-30)

The owner asked that exporting one's data gives only the important money information as presentable tables, not the conversations or everything done in the group. Refines D34.

1. **Main export: "Mon dossier financier" (PDF).** A black-and-white A4 document in the member's language: a summary table by group (still to pay, total paid, total received; no total across groups, D35), then per group the tables contributions and debts, payments made, payouts and withdrawals received, loans with installments, bids, the member's own ledger lines, and "Mon portefeuille" when a wallet exists (D44). Totals use `sumFcfa`, amounts `formatXAF`, times are shown in Africa/Douala. Empty tables are left out.
2. **Never in it:** chat messages, conversations with the assistant, votes and proposals, notification settings, devices, other members' names or numbers, payment numbers, hashes, tokens and provider references. The document model takes only the money sections of the D34 allowlist mapper, so nothing else can reach it; a test seeds those items and checks none appears.
3. **Delivery without a stored file.** `GET /v1/me/money-report` (signed in, 5 per hour) returns a link valid 5 minutes; `GET /v1/me/money-report/file?t=` checks a stateless HMAC token (member, expiry, language; constant time, every failure is the same bare 404) and builds the PDF inside that request with `no-store`. The phone opens it in its browser's PDF viewer, where the member saves or shares it. One audit line per export, counts only. A member who left can still export their own record (R12.4).
4. **The complete JSON file stays** as a secondary technical button, unchanged, because the personal data law and PRV-03 need a machine-readable export. The money document does not replace it.
5. **Known limits.** The loader still reads chat and assistant rows into memory before the money sections are picked (a money-only loader would avoid that); the PDF's display in the phone viewers has not been checked on a device.

## D46. Only money really paid is fund money; 25 FCFA withdrawals; several assistant conversations (2026-11-30)

The owner found that a group's general fund showed money nobody had paid (group "charity forum": 1 500 FCFA shown, 1 000 really collected; group "Good": 180 shown, 100 collected), and asked that the app never count or use money that was not paid.

1. **What was wrong.** A fine, a winning bid or loan interest is credited to `fund:general` in the ledger when it is assessed, and the member's debt is recorded as a receivable (spec 2.5). The ledger is right (it records the debt so it is collected later), but the Caisse screen and the assistant showed the raw `fund:general` balance as the fund. A read-only audit of production on 2026-11-30 found no other problem: every franc of cash in all 7 groups traces to a real settled payment or payout, and every wallet credit to a real top-up or payout.
2. **The rule now.** The general fund that members see and that anything may use is only money PAID into it and present in the cash: `generalFundFigures` in packages/rules (the smaller of fund minus receivables, and cash minus payables, pots, solidarity fund and money in flight, floored at zero). What members owe the fund (unpaid fines, bids, loans and their interest) is shown apart as "Pas encore payé / Not paid yet" and becomes fund money only when paid. Available for loans is the same figure (one definition, so the fund shown is exactly what may be lent). Already cash-based and unchanged: the loan limit (paid contributions only), the solidarity fund (credited at payment), the cycle-end share (R9.3), the round's collected amount, and the ledger's own check that refuses a loan, refund or share above the available cash. `GET /v1/groups/:id/funds` is now an allowlist (no per-member balances).
3. **Withdrawals from a group to the wallet: minimum 25 FCFA** (replaces D11's 100 for withdrawals; cash-outs to Mobile Money keep their 100 FCFA minimum, D44).
4. **Exports.** The owner removed the button for the complete JSON file in Moi and the "Exporter" button of the Registre. The money-report PDF (D45) stays. The JSON endpoint stays on the server, so a formal request under the personal data law can still be answered; the assistant can still produce the ledger export in the conversation.
5. **Several conversations with the assistant per group** (replaces D30's one thread per group). "+ Nouvelle conversation" starts a fresh conversation with no history and no summary (the session block still tells the assistant who the member is and the group's live state); "Conversations" lists the older ones with their first words and last activity, and tapping one reopens it where it was left. The current conversation of a group is the one used last. Only the member's own conversations are reachable; a conversation never serves another group, and a member removed from or gone from a group can no longer open its conversations. No database change: a group's conversations are rows of `AgentConversation`.

## D47. Loans keep their money until sent, and count from the day the money leaves (2026-11-30)

The owner asked for an audit of how loans and the general fund work in each group. Production had no loan yet; the audit of the code found these, now fixed:

1. **Money promised to an approved loan is held back.** An approved loan is not in the ledger until it is sent, and a send can wait (a hold on the borrower's number after a PIN reset or a number change, R13.5; a paused daily check). Before, a second loan could be approved over the same francs and the first then waited for ever. Now "available for loans" (2.5) is the money paid into the fund and present (D46) less the principal and estimated fee of every approved loan not sent yet (`lendableAfterApprovals`): quotes, approvals, the funds screen, the cycle-end share and a leaver's refund (R12.3: what the fund cannot pay is shared among the remaining members, so the leaver still gets the whole refund) all use it. Approvals of one group take turns (group lock), so two confirmed at once cannot both promise the same francs. When several approved loans wait, they are sent in the order they were approved, and one that cannot be sent never stops the others.
2. **Installments count from the day the money is sent** (refines R7.3, D16.3). Installment dates are set at approval; when the money leaves later, they are placed again from the send (same amounts), so no installment falls due, and no fine or deduction from a payout happens, before the borrower has the money. Between two cycles nothing is sent: the loan waits for the next cycle and is dated from its send then.
3. **An admin's own loan vote always closes** (R7.4). When the ADMIN_LOAN vote passes but the loan can no longer be granted (the money was lent meanwhile, the admin has an overdue debt, the cycle ended), the loan is refused with the reason `ADMIN_LOAN_VOTE_UNAVAILABLE` (one reason for every cause, so the group does not learn which), nothing is sent, and the vote closes as passed; the admin's loan screen says so for two weeks. Before, the vote stayed open for ever.
4. **A late loan that is caught up is running again.** A loan marked late (OVERDUE) goes back to running (DISBURSED) once no unpaid installment is past its date, and an installment paid late before the fine scan no longer marks the loan late (it is still fined, R6.2, R3.5).
5. **Loan screen.** The durations offered are the group's own `loanMaxMonths` (1 to 6), not a fixed 1 to 3, and a duration out of range is explained; installments taken from a payout or cancelled are no longer shown as "to pay", and a paid one shows the day it was paid; a vote's decision is written in words; a limit of 0 says when the fund itself has nothing paid to lend; the help under "Available for loans" no longer reads as if that money is never lent.
6. **The admin's written reason** for a loan decision is returned only to the borrower and the group's admins (the screen already said "visible to the member"); other members still see every loan and its status.
