# The Monthly Table

A community-run events calendar for Las Cruces, NM. Neighbors post monthly food distributions, care days, volunteer drives, community meals, and supply drives; anyone who opens the page can add one.

It's an independent, community-maintained board — **not** an official page of, or endorsed by, 21st Century Care or Roadrunner Food Bank. It exists to point neighbors toward the kind of work those organizations do and to give people an easy way to organize grassroots events alongside it. See the "Why this board exists" section on the page itself for the exact wording — don't strengthen the affiliation language without both organizations' sign-off.

The app is a single static page (`docs/index.html` + `docs/app.js`), hosted on GitHub Pages at https://sebastiansells13-bot.github.io/the-monthly-table/, backed by Firebase (Firestore + Storage), project `the-monthly-table`, via the modular JS SDK loaded from `gstatic.com`.

## `events` schema

Each document (auto-generated id), collection `events`:

| field | type | notes |
|---|---|---|
| `title` | string | required, ≤80 chars |
| `category` | string | one of: `Food Distribution`, `Volunteer Day`, `Community Meal`, `Wellness & Care`, `Supply Drive` |
| `date` | string | `YYYY-MM-DD` |
| `time` | string | free text, e.g. `9:00–11:00 AM` |
| `startTime` / `endTime` | string | optional, `HH:MM` 24-hour — only used to build the "Add to calendar" links |
| `location` | string | free text |
| `hostName` | string | required |
| `hostContact` | string | optional, free text |
| `description` | string | required, ≤400 chars |
| `volunteersNeeded` | number | optional, `0` = not shown on the card |
| `photoAssetId` / `photoUrl` | string | optional, set when a host attaches a photo |
| `createdAt` | number | `Date.now()` epoch ms |

Events are **read-only from the browser.** `createEvent`, `updateEvent`, `cancelEvent`, and `adminRemoveEvent` in `functions/index.js` are the only way to write one. They validate every field server-side. Events posted before this change may still carry an `editCodeHash` field; nothing reads it any more.

### `eventOwners` and `rateLimits` (server-only)

`eventOwners/{eventId}` holds `{ email, createdAt }`: the host's address, used to send and resend their edit link. `rateLimits/{sha256(key)}` holds `{ count, windowStart }` fixed-window counters (keys are hashed, so no raw IPs or emails are stored). `firestore.rules` has no rule for either collection, so no browser can read or write them. Only the Cloud Functions touch them.

Each event also has an `events/{id}/rsvps/{visitorId}` subcollection — one doc per "I'm in" click, keyed by a random id the page stores in the visitor's `localStorage` (`mt_visitor_id`), so a person's RSVP is idempotent per browser with no login. The count shown on a card is the subcollection size, never a counter field (counters aren't safe under Firestore's last-writer-wins writes).

The board only shows events with `date >= today`; sorting is ascending by `date`, then `startTime` (falling back to the free-text `time` when a host didn't set one). Category → accent color mapping lives in the `CATS` object near the top of `docs/app.js`.

### `subscribers` schema

Each document, collection `subscribers`, **document id is the subscriber's unsubscribe token** (a client-generated UUID — see the security note in `firestore.rules` and below for why the collection is designed this way):

| field | type | notes |
|---|---|---|
| `email` | string | required, ≤254 chars, must match a basic email pattern |
| `subscribedAt` | number | `Date.now()` epoch ms |

Signing up writes one of these via the "Get notified" form. Unsubscribing (a link in every email, `#unsubscribe=<token>`) deletes it by id. Nothing else reads or writes this collection from the client — the Cloud Functions in `functions/` read it with the Admin SDK, which bypasses `firestore.rules` entirely.

## Features beyond the basic board

- **Host self-service edit/cancel via emailed link.** Posting requires an email address. It's stored privately in `eventOwners`, never on the public event. `createEvent` emails the host a link like `…/the-monthly-table/#manage=<token>`. Opening it puts that event's card into edit mode, where the host can save changes or cancel the event. The token is HMAC-signed, the same pattern as the magic links in [aindaco1/pool](https://github.com/aindaco1/pool) (`worker/src/token.js`): it names one event, expires after 90 days, and is checked server-side on every save or cancel. Cancelling the event makes its links dead. The token lives in the URL fragment, so it never reaches GitHub Pages' servers or a `Referer` header. The page also strips it from the address bar once it's read. Hosts who lose the email can use **"Lost your edit link?"** on the host form, which re-sends links for that address's upcoming events. The response is the same whether or not the address has events, so the form can't be used to check who has posted.
- **RSVP.** "I'm in" writes a doc to that event's `rsvps` subcollection.
- **A link for each event.** The Share button on a card gives a link like `…/the-monthly-table/#event=<id>`. Phones open their own share menu; computers copy the link. Opening it scrolls to that event and outlines it, or says so if the event has passed or been removed. The preview shown in texts and on social media is still the board's own, because this page is one static file. The idea comes from the event pages in [aindaco1/dust-wave-microcinema](https://github.com/aindaco1/dust-wave-microcinema); no code was copied.
- **Add to calendar.** A Google Calendar link and an `.ics` download per event. If a host didn't set start/end time, the calendar entry is all-day.
- **Optional event photo.**
- **Spam deterrence.** A hidden honeypot field (`website`) silently no-ops submissions from simple bots, and a 45-second per-browser cooldown throttles repeat posting from the page. Server-side, `createEvent` allows 5 posts per IP per hour and 10 per email per day. "Lost your edit link?" allows 3 requests per email per hour and 10 per IP per hour. Admin removal allows 30 attempts per IP per 10 minutes.
- **Photos.** The form only accepts JPG, PNG, GIF, or WebP up to 8 MB (matching `storage.rules`) and says so before uploading. If an upload still fails, the event posts without the photo and the host is told.
- **Old-listing cleanup.** The `pruneOldEvents` scheduled function runs nightly at 3am Mountain Time. It deletes events more than 60 days past their date, along with their `rsvps`, owner record, and photo, plus expired rate-limit counters.
- **Email notifications.** A "Get notified" box signs a visitor up by email — no login, no confirmation click (no double opt-in yet; see Known limitations). Two Cloud Functions in `functions/` do the actual sending: `onNewEvent` emails everyone when a new event is posted, `dailyReminder` runs once a day and emails a digest of anything happening the next calendar day. Both use Resend. Unsubscribing is one click from a link in every email — no page visit or form required, though the link does land back on the site to confirm. See "Email notifications setup" below to actually turn this on.
- **Board admin panel.** No visible link anywhere on purpose — open it by adding `#admin` to the page's URL (e.g. `https://sebastiansells13-bot.github.io/the-monthly-table/#admin`) and reloading if it doesn't pop up immediately. That gets you a passphrase-gated panel (same hash-compare pattern as the edit code) listing every event, past included, with a one-click remove — no explanatory text in the popup itself; read this section instead. Closing the panel clears `#admin` from the URL so a plain reload afterward doesn't reopen it. **This is a UI convenience, not real access control** — see below; removing the visible link only cuts down on a casual visitor noticing the feature exists, it does nothing against anyone who reads the page source (the `#admin` trigger and the `admin-overlay` markup are both sitting right there) or opens dev tools. The current passphrase isn't written down here on purpose (this repo is public) — ask Sebastian, or change it yourself: compute a new SHA-256 hex digest (`printf '%s' 'your new phrase' | shasum -a 256`) and swap the `ADMIN_HASH` constant in **both** `docs/app.js` (unlocks the panel) and `functions/index.js` (checked again by `adminRemoveEvent` before anything is deleted), then redeploy functions.

## Security model, honestly

The app implements an "anyone can host, no login" design. Here's what does and doesn't hold up. Don't assume the protections below are stronger than described.

**Editing an event requires that event's emailed link, enforced server-side.** Event writes go only through Cloud Functions, and `firestore.rules` denies every browser write to `events`. Before `updateEvent` or `cancelEvent` touches anything, it verifies the link's HMAC signature and expiry against `MANAGE_LINK_SECRET`, which lives only in Firebase's secret storage. Nothing public can be used to forge a link: the old 4-digit edit code sat hashed in the public event document and could be brute-forced in under a second, but these tokens can't. The limits: **anyone holding a host's link can edit that listing** (don't forward the email), a link works for 90 days, and rotating `MANAGE_LINK_SECRET` is the only way to kill links for events that still exist. Rotating it kills every link at once; hosts can use "Lost your edit link?" to get new ones.

**Posting still needs no account, and the email isn't verified before the event goes live.** Anyone can post with any address, including someone else's. The only consequence is that the owner of that address receives the edit link. The server-side rate limits (see Spam deterrence above) cap how fast that can happen, but there's no CAPTCHA. Per-IP limits can be spread across many IPs by someone determined.

**The admin passphrase is still weaker than the edit links.** `ADMIN_HASH` is public in `docs/app.js`, so a weak passphrase can be guessed offline. `adminRemoveEvent` does re-check it server-side and rate-limits attempts, so dev tools alone no longer let someone delete events. The admin panel's passphrase check that unlocks the panel still happens in the browser. Keep the passphrase long and random, and rotate it if you suspect it's been guessed.

**Photos and RSVPs are still open.** `storage.rules` lets anyone upload a new file to `event-photos/` (never overwrite an existing one), capped at 8 MiB and limited to `image/jpeg|png|gif|webp`. SVG is deliberately excluded because it can carry an embedded `<script>`. `createEvent` only accepts a `photoUrl` from this project's own bucket, and refuses a photo another event already uses. `events/*/rsvps` is openly writable, since RSVP counts are low-stakes. A CSP is set via `<meta>` (`script-src 'self' https://www.gstatic.com`, no `unsafe-inline`), which is why the script lives in `docs/app.js` rather than inline. The public `firebaseConfig` is *meant* to be public: Firebase's security model is the rules and functions, not a hidden key.

**`subscribers` is the one collection that's deliberately *not* openly readable.** Unlike `events`, email addresses are real PII and were never meant to be public. `firestore.rules` allows `get` (fetch one document you already have the id for) but not `list` (enumerate/query the whole collection) — since the document id is an effectively-unguessable UUID chosen by the signing-up client, this is the same "secret link" pattern Firestore's own docs recommend, not security through obscurity on top of an otherwise-open collection. A subscriber's email is only ever readable by someone holding their own token (i.e. the subscriber themselves, via their unsubscribe link) or by the Cloud Functions' Admin SDK access, which bypasses rules entirely and runs only on Google's infrastructure under this project.

**Known, accepted, not fixed:** RSVP counts can be trivially inflated (no uniqueness or rate constraint beyond a client-generated visitor id) — low stakes, not worth the complexity of a real fix given everything above. Email signup has no confirmation step (no double opt-in) — anyone could sign a stranger's address up without their consent, since there's no login to verify against. Genuinely fixing that needs a confirm-your-email flow, which needs the Cloud Functions to be live first (send the confirmation email) — worth adding once the base notification system is working and this stops being a purely theoretical gap.

## Firebase project

- Project: `the-monthly-table` on the **Blaze** (pay-as-you-go) plan, console: https://console.firebase.google.com/project/the-monthly-table
- Firestore database created in Standard edition, `nam5` (US) location, rules in `firestore.rules` — paste that file's contents into the console's Firestore → Rules tab to update them (or use the Firebase CLI).
- Storage bucket `the-monthly-table.firebasestorage.app`, no-cost location (`US-EAST1`), rules in `storage.rules` (same paste-to-update workflow, under Storage → Rules).
- **Cost:** Blaze doesn't change the free quota — it only lets usage exceed it (and bills for the excess) instead of hard-capping at it. At this site's realistic scale (a small community calendar), expected spend is $0/month; the free tier alone comfortably covers normal traffic by a wide margin. A **budget alert** is configured on the linked billing account (Google Cloud Console → Billing → Budgets & alerts → "Firebase Project the-monthly-table"): emails at $1, $1.80, and $2 of actual spend, sent to both billing admins and project owners. Firebase auto-created this budget at the same default thresholds during the Blaze upgrade — nothing needed to be added.
- The `firebaseConfig` object in `docs/index.html` (apiKey, projectId, etc.) is not a secret — Firebase's access model relies on security rules, not on hiding that object. Don't add real secrets (service account keys, admin credentials) to this repo.

## Cloud Functions setup (posting, edit links, and notifications)

**Posting an event now depends on the Cloud Functions**, and so do edit links and admin removal. Until the steps below are done and the functions are deployed, the "Add to the board" form will fail with "Couldn't post that". Deploy the functions and the updated `firestore.rules` **together, before or at the same time as** the site change reaches `master`. Deploy order matters: the new rules block the old page's direct writes, and the new page needs the functions.

The notification signup form and `subscribers` collection work without the functions. One-time steps:

1. **Own a domain.** Unlike some providers, Resend requires verifying a domain you own before it'll send to real recipients at all — there's no "verify a single email address" shortcut. If you don't have one yet, buy it yourself from any registrar (that's a purchase only you can make); Cloudflare Registrar and Namecheap are both reasonable, no-nonsense options.
2. **Create a free Resend account** at [resend.com](https://resend.com) (or swap in another provider — the code isolates all of the sending logic in `sendToSubscribers()` in `functions/index.js`, so switching means rewriting that one function, not the two triggers that call it).
3. **Add and verify your domain**: Domains → Add Domain, then add the DNS records Resend shows you (SPF/DKIM, typically 2-3 TXT/MX records) at wherever you manage that domain's DNS. Verification is usually automatic within minutes once the records propagate.
4. **Create an API key**: API Keys → Create API Key, with "Sending access" permission. Copy it somewhere safe (a password manager) — Resend only shows it once.
5. **Set `FROM_EMAIL`** in `functions/index.js` to an address at your verified domain (e.g. `notifications@yourdomain.com`) — it's not a secret, it's just what recipients see as the sender, safe to commit.
6. **Install the Firebase CLI and log in** (this needs to happen in a real terminal you control, since it opens a Google OAuth consent screen for you to approve):
   ```bash
   npx firebase-tools login
   ```
7. **Store the API key as a secret** — never paste it into any file in this repo, this is the one step that has to go directly into Firebase's own secret storage:
   ```bash
   npx firebase-tools functions:secrets:set RESEND_API_KEY
   ```
   (it'll prompt you to paste the key; input is hidden)
8. **Create the edit-link signing key**, which is also a secret. Generate a random value and paste it when prompted:
   ```bash
   openssl rand -base64 32
   ```
   ```bash
   npx firebase-tools functions:secrets:set MANAGE_LINK_SECRET
   ```
   Changing this later invalidates every edit link already sent.
9. **Deploy the functions and the rules:**
   ```bash
   cd functions && npm install && cd ..
   npx firebase-tools deploy --only functions,firestore:rules
   ```

To try the functions locally first, put fake values for both secrets in `functions/.secret.local` (gitignored) and run the emulators. They need Java: `brew install openjdk`.

After that, posting works, hosts get their edit link by email, `onNewEvent` fires automatically the next time someone posts an event, and `dailyReminder` starts running once a day at 2pm Mountain Time. To confirm it's working without waiting for a real event, use the Firebase console's Cloud Functions logs (or `npx firebase-tools functions:log`), or manually add a test document to `events` via the Firestore console and watch for the email.

## Updating the live site

- **Site:** edit `docs/index.html` (and `docs/app.js`) and push to `master` — Pages rebuilds automatically from `/docs`. Firestore data changes go through the Firebase console, the Firebase CLI, or a script using the Firebase client SDK (`npm install firebase`) — never hand-edit `firestore.rules`/`storage.rules` deployment without also pasting the update into the console's Rules tab (this repo's copy isn't auto-deployed).
- **Cloud Functions:** edit `functions/index.js`, then `npx firebase-tools deploy --only functions` from the repo root. This repo's copy also isn't auto-deployed — same "paste it into the console, or run the deploy command" rule as the security rules files.
- **Rules:** `firebase.json` now points at `firestore.rules` and `storage.rules`, so `npx firebase-tools deploy --only firestore:rules,storage` deploys them from the CLI (pasting into the console still works too).

## Design notes

- Palette: dried-chile red, desert sage, and turquoise accents on warm adobe/sand neutrals — a Mesilla Valley/high-desert theme rather than a generic charity look.
- Type: Bricolage Grotesque (headlines) + Karla (body/UI), loaded from Google Fonts.
- Both light and dark themes are defined via CSS custom properties in `:root`.
- `docs/index.html` includes `[hidden]{display:none!important}` explicitly — without it, a class-based `display` rule at equal CSS specificity to `[hidden]` will beat the browser's native hidden-attribute handling and the element never actually hides.
