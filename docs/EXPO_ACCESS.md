# Open NjangiTrust on a phone without the PC

## Status (2026-11-29)

Done: the Expo project `@nkam-tichas-team/njangitrust` exists (id `70f23c0a-c0d6-4a05-95b9-075c7451dcb0`, written into `app.json`), the first update is published on the `preview` channel (runtime `exposdk:58.0.0`, iOS and Android), and the permanent Expo Go QR is `docs/qr/njangitrust-expo-go.png` (link `exp://u.expo.dev/70f23c0a-c0d6-4a05-95b9-075c7451dcb0?runtime-version=exposdk%3A58.0.0&channel-name=preview`, the same link Expo's own QR service gives). The update is served without any login. The owner's Expo token is in the git-ignored root `.env` (`EXPO_TOKEN`); `node scripts/eas.cjs <command>` and `pnpm expo:publish` read it, nobody types it. The first update was published without the two Supabase public values (chat updates then arrive by polling every few seconds, no live push): to add live updates, put `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` in `apps/mobile/.env.production` and run `pnpm expo:publish` again. To release a new version of the app code: `pnpm expo:publish --message "What changed"`; the QR does not change.


Two permanent ways. The first works today. The second needs your Expo account and one new package.

| | Web app on the home screen | Expo Go with a permanent link |
|---|---|---|
| Works today | Yes | After the steps below |
| Needs an Expo account | No | Yes (free), for you and for each tester |
| Needs the PC on | No | No |
| Push, Face ID lock, screenshot block | Not on the web (D1) | Phone features available; push never on Android in Expo Go (D36) |
| QR file | `docs/qr/njangitrust-web.png` | `docs/qr/njangitrust-expo-go.png` (you save it, step 8) |

## 1. Web app (works today, no account)

1. Show or print `docs/qr/njangitrust-web.png` (also `.svg`). It opens <https://njangitrust-web.vercel.app>.
2. iPhone: scan with the Camera app, open the link in **Safari**, tap Share, then **Add to Home Screen**.
3. Android: scan with the Camera app, open the link in **Chrome**, then menu, **Install app** (or **Add to Home screen**).

The code never changes while that address stays the same. To make it again: `pnpm qr:web`.

## 2. Expo Go with a permanent link

How it works: you publish the app to Expo's servers (an EAS Update). Expo Go opens it from
`exp://u.expo.dev/<projectId>?runtime-version=exposdk%3A58.0.0&channel-name=preview`. That address
always serves the newest update on the `preview` channel, so one QR code keeps working after every
new publish and while your PC is off. The app talks to the production API
(<https://njangitrust-api.vercel.app>).

### Dependency

`expo-updates` (version ~58.0.23, the one `expo install` picks for SDK 58) is installed in `apps/mobile`
(approved by the owner on 2026-11-28). Expo's `eas update` needs it in the project. `eas-cli` is not
installed: every command below uses `npx eas-cli@latest`.

### Steps (you do these, in order)

1. Create a free account at <https://expo.dev/signup>. Remember the username.
2. In PowerShell, in `apps\mobile`, sign in: `npx eas-cli@latest login`. Type the password only in
   that window. Check with `npx eas-cli@latest whoami`.
3. Nothing to do: `expo-updates` is already installed.
4. In `apps\mobile` run `npx eas-cli@latest init`, then `npx eas-cli@latest update:configure`. They
   write `extra.eas.projectId`, `owner` and `updates.url` into `app.json` (and may create `eas.json`).
   Then open `app.json` and check that `"runtimeVersion"` is still `"exposdk:58.0.0"`. If the tool
   replaced it, put it back: Expo Go only accepts a runtime version of that form (it must match the
   SDK of `expo` in `package.json`; change it together with any SDK upgrade).
5. Create `apps\mobile\.env.production` (git-ignored) with the two public Supabase values, copied from
   the Vercel project `njangitrust-web` (Settings, Environment Variables):
   `EXPO_PUBLIC_SUPABASE_URL=...` and `EXPO_PUBLIC_SUPABASE_ANON_KEY=...`. They are public by design.
   Without them the chat does not update live. Never put a secret key here.
6. Publish from the repository root: `pnpm expo:publish`. It sets the production API address
   itself, checks the setup and runs `eas update` on the channel `preview`. Add a note with
   `pnpm expo:publish --message "What changed"`.
7. Check on <https://expo.dev>: your project, **Updates**. The new update is listed.
8. Make the permanent QR. Take the `projectId` from `app.json` (`extra.eas.projectId`) and run, from
   the repository root:

   ```powershell
   node scripts/make-qr.cjs "exp://u.expo.dev/<projectId>?runtime-version=exposdk%3A58.0.0&channel-name=preview" docs/qr/njangitrust-expo-go M
   ```

   This writes `docs/qr/njangitrust-expo-go.png` and `.svg`. Keep them in `docs/qr/`. (Expo's own
   page for an update also shows a QR, and `https://qr.expo.dev/eas-update?projectId=<projectId>&runtimeVersion=exposdk%3A58.0.0&channel=preview`
   returns the same link as an image.)

### How a tester opens it

1. Install **Expo Go** from the App Store or Google Play (the version must be SDK 58).
2. Create or use a free Expo account and sign in inside Expo Go (profile icon). iPhones with Expo Go
   SDK 57 or newer require this.
3. iPhone: scan the QR with the Camera app and tap **Open in Expo Go**. Android: open Expo Go, tap
   **Scan QR code**.
4. Sign in to NjangiTrust with the member's number and PIN.

If Expo Go says it cannot download the update, add the tester's Expo account to your project
(expo.dev, your project, Access) and try again. We could not test this with a real account, so the
exact access rule of Expo for private projects is not confirmed.

### Publishing a new version later

Run `pnpm expo:publish` again (step 6 only). The same QR and link serve the new version; testers see it
after they close and reopen the app in Expo Go. A change that needs a new native package needs a new
Expo Go SDK or a store build (D21, Phase 9), not an update.

### What this does not give

An update opened in Expo Go is the app's JavaScript only. Push notifications on Android do not work in
Expo Go (D36). Store builds (TestFlight, Google Play) need an Apple Developer account and an EAS build
(D21, Phase 9) and are separate from this page.

## Order of a release

Always: (1) apply database migrations, (2) deploy the API, (3) deploy the web app, (4) publish the Expo update. An app version that is newer than the API it talks to fails on the missing parts (a new endpoint, a new field in a strict response) and shows "something went wrong", while the web app, still built from the old code, seems fine. `pnpm expo:publish` warns when `apps/api` or `packages` have uncommitted changes. Newly added fields of a response are read as optional where an older server must still work (for example the `wallet` section of the data export).

