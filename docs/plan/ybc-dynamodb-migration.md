# Design: Move the ybc API onto the Lambda stack, backed by DynamoDB

| | |
|---|---|
| Status | Draft, for review |
| Scope | `ybc-socials` (Cloudflare Worker + D1) → this repo's AWS stack (Lambda + API Gateway HTTP API + DynamoDB) |
| Related | Upstream `docs/plan/multi-tenant-migration.md` (DynamoDB for the yoyo store), `docs/architecture/storage.md` |

---

## 1. Summary

`ybc-socials` is a Hono app on a Cloudflare Worker with a D1 (SQLite) database. It serves player sign-up pages, the booking host and drinks host pages, a Stripe webhook, a daily cron job, and the `/api` used by the yoyo dashboard client (on the `use-ybc-backend` branch).

This change runs that same app on AWS, in the same Terraform stack and deploy as the upstream yoyo API:

- **Compute:** the Hono app runs on Lambda through Hono's `hono/aws-lambda` adapter.
- **HTTP:** API Gateway HTTP API (v2) with a custom domain.
- **Data:** one DynamoDB table, replacing D1.
- **Cron:** EventBridge Scheduler, replacing the Worker cron trigger.
- **Secrets:** Secrets Manager, replacing `wrangler secret`.

The route handlers, views, Stripe client and cost logic stay almost unchanged. Most of the work is rewriting `src/db.ts`, plus the few routes in `src/index.tsx` and `src/api.ts` that call `env.DB` directly.

### Goals
- Same features, same URLs (paths), same behaviour for players and hosts.
- One AWS account, one Terraform stack, one deploy script for both apps.
- No lost data, and players who already joined stay signed in where possible (see §9.4).
- Writes are at least as safe as today: no duplicate players on double tap, no double charges.

### Non-goals
- Merging ybc data with the yoyo S3/JSON store, or adopting upstream's multi-tenant model (see §12, open question 3).
- Redesigning features (waitlists, soft delete and so on can come later).
- Re-enabling card payments (`CARD_PAYMENTS` stays as it is).

---

## 2. Current state

### 2.1 ybc-socials (source)

| Piece | Today |
|---|---|
| Runtime | Cloudflare Worker, `hono` only dependency, `src/index.tsx` exports `{ fetch, scheduled }` |
| Database | D1 binding `DB`, 7 migrations, 6 tables: `bookings`, `socials`, `players`, `signups`, `drinks`, `drink_orders` |
| Data access | `src/db.ts` (~550 lines) plus direct `env.DB` calls in `src/index.tsx` and `src/api.ts` |
| Cron | `0 20 * * *` UTC → `generateBookings` creates weekly socials `WEEKS_AHEAD = 4` weeks out |
| Secrets | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `HOST_TOKEN`, `DRINKS_TOKEN`, `HOST_USERNAME`, `HOST_PASSWORD` |
| Vars | `TIMEZONE`, `CLUB_NAME`, `API_ORIGINS` |
| Stripe | `fetch`-based client (`src/stripe.ts`), Web Crypto HMAC webhook verification |
| Identity | Player cookie `ybc_b<bookingId>` = `<playerId>.<editToken>`; host pages behind `/h/<HOST_TOKEN>`, drinks host behind `/d/<DRINKS_TOKEN>`; `/api` uses a signed, stateless bearer token |

Route groups:

| Prefix | Who | Examples |
|---|---|---|
| `/b/:token/*` | Players (magic link) | join, rename, signout, pay/card, pay/person, drop date, guests, cancel order |
| `/h/:token/*` | Booking host | bookings CRUD, socials edit/cancel/settle, add players |
| `/d/:token/*` | Drinks host | menu CRUD, copy previous menu, mark paid, refund |
| `/stripe/webhook` | Stripe | checkout completed/expired, payment intent results |
| `/api/*` | yoyo dashboard | `auth/login`, `socials`, `payments` (yoyo-shaped JSON) |

### 2.2 Upstream yoyo stack (target)

- Fastify app on Lambda (`nodejs24.x`, 512 MB, 60 s), handler `dist/lambda.default`, lazy-loaded AWS SDKs.
- API Gateway **HTTP API** with a `ANY /{proxy+}` route, custom domain `api.ariito.com`, mapping key `badminton`.
- S3 for the frontend (CloudFront) and the JSON data store; Secrets Manager for the admin login.
- Terraform in `infrastructure/terraform/`, deployed by `deploy.sh`.

---

## 3. Target architecture

```
                        ┌──────────────────────── AWS (ap-southeast-2) ───────────────────────┐
 players / hosts ──► ybc.<domain> ─► API GW HTTP API (ybc) ─► Lambda yoyo-ybc-<env> ─┐        │
 yoyo dashboard ───► ybc.<domain>/api/*  ───────────────────┘   (Hono, Node 24)      │        │
 Stripe ───────────► ybc.<domain>/stripe/webhook ───────────┘                        ├─► DynamoDB ybc-<env>
 EventBridge Scheduler (daily, Australia/Sydney) ──────────────► same Lambda ────────┘        │
                                                                   │                          │
                                                                   └─► Secrets Manager ybc/<env>
 yoyo (upstream) ──► api.ariito.com/badminton ─► API GW (yoyo) ─► Lambda yoyo-api-<env> ─► S3 │
                        └─────────────────────────────────────────────────────────────────────┘
```

### 3.1 Decision: a second Lambda function in the same stack (recommended)

| Option | Pros | Cons |
|---|---|---|
| **A. Separate function `yoyo-ybc-<env>`, own HTTP API + domain (recommended)** | Hono runs natively via `hono/aws-lambda`; separate IAM, logs, cold start; no path clashes with `/badminton`; player links get a clean domain | Two functions to deploy (same script, same Terraform) |
| B. Same function as yoyo: Fastify catch-all forwards to `honoApp.fetch()` | Literally one Lambda | Two frameworks in one bundle, body/header conversion glue, shared IAM, every yoyo deploy redeploys ybc |
| C. Same function, rewrite ybc routes in Fastify | One framework | Rewrites ~2,500 lines of working routes and JSX views for no user-visible gain |

The rest of this doc assumes **A**. Switching to B later only changes §7.1 and §8.

---

## 4. Runtime port (Worker → Lambda)

### 4.1 Entry point

New file `src/lambda.ts`:

```ts
import { handle } from 'hono/aws-lambda'
import { app } from './app'            // index.tsx minus the Worker export
import { loadEnv } from './env'
import { generateBookings } from './db'

const http = handle(app)

export const handler = async (event: any, context: any) => {
  if (event?.source === 'ybc.cron') return generateBookings(await loadEnv())  // EventBridge Scheduler
  return http(event, context)                         // c.env is filled in by middleware, see 4.2
}
```

`src/index.tsx` keeps exporting the Worker handler during the transition, so the Worker still builds (needed for the redirect/rollback in §9).

### 4.2 `c.env` on Lambda

Hono's Lambda adapter puts the Lambda event/context in `c.env`, not our bindings. Two options:

- **Recommended:** a tiny middleware `app.use('*', async (c, next) => { c.env = await loadEnv(); await next() })` registered first, so every existing `c.env.X` keeps working unchanged.
- Or change `Env` access to an imported singleton. More churn, no benefit.

`loadEnv()` builds the `Env` object once per cold start:

```ts
export type Env = {
  db: Db                      // DynamoDB data layer (replaces DB: D1Database)
  STRIPE_SECRET_KEY: string
  STRIPE_WEBHOOK_SECRET?: string
  HOST_TOKEN: string
  DRINKS_TOKEN: string
  HOST_USERNAME?: string
  HOST_PASSWORD?: string
  API_ORIGINS?: string
  TIMEZONE?: string
  CLUB_NAME?: string
}
```

- Non-secret vars come from Lambda environment variables (`TIMEZONE`, `CLUB_NAME`, `API_ORIGINS`, `TABLE_NAME`).
- Secrets come from one Secrets Manager secret `ybc/<env>` holding a JSON object with the six secret keys, fetched once and cached (same pattern upstream uses in `routes/auth.ts`).

### 4.3 What already works on Node 24 unchanged

| Used today | On Lambda Node 24 |
|---|---|
| `fetch` (Stripe client) | Built in |
| `crypto.subtle` (webhook HMAC, `/api` token signing) | Built in (`globalThis.crypto`) |
| `hono`, `hono/cookie`, Hono JSX views | Runs on Node |
| `Intl.DateTimeFormat` with `Australia/Sydney` | Full ICU is included |
| `c.req.text()` for the raw webhook body | The adapter decodes base64 bodies, so the signature check still sees the exact bytes |

Things to check during the port:
- Anything typed with `@cloudflare/workers-types` (`D1Database`, `ScheduledController`, `ExportedHandler`) is removed or moved to the Worker-only file.
- `origin(c)` (used for links and the cookie `secure` flag) must read the public host. Behind a custom domain the `Host` header is the custom domain, which is what we want.

### 4.4 Build and package

- Bundle with **esbuild** into one ESM file: `esbuild src/lambda.ts --bundle --platform=node --target=node24 --format=esm --outfile=dist/lambda.mjs`, with `@aws-sdk/*` bundled too (don't rely on the runtime's copy, so versions are pinned).
- Zip only `dist/`. That avoids upstream's current approach of zipping the whole `server/` folder with `node_modules`.
- New dependencies: `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-sdk/client-secrets-manager`; dev: `esbuild`, `@types/aws-lambda`.

### 4.5 Limits to respect

- **API Gateway HTTP API integration timeout is 30 s** (hard limit), even though the Lambda timeout is 60 s. `/h/:token/s/:id/settle` charges every attendee one Stripe call at a time. At roughly 0.3–0.5 s per call that is fine for a club session (a 40-person session is ~20 s), but log the duration and, if it ever gets close, move charging to an async Lambda invocation and have the page poll.
- Lambda payload limit is 6 MB per response; pages are far below that.

---

## 5. Data model

### 5.1 Principles

1. **One table**, `ybc-<env>`, on-demand billing, point-in-time recovery on, deletion protection on.
2. **Everything that belongs to one social lives in that social's partition** (its signups, drinks, orders). The busiest pages (host page, drinks page, tab maths, charging) become a single `Query`.
3. **Keep the existing integer IDs.** URLs (`/h/:token/s/:id`, `/d/:token/orders/:id`), player cookies (`<playerId>.<editToken>`) and the yoyo client all use them. Migrated rows keep their id; new ids come from atomic counters (§5.5).
4. **Uniqueness and "look up by id" use small reference items** written in the same transaction as the real item. They are strongly consistent, unlike secondary indexes.
5. **Only use secondary indexes for list queries** where reading a second or so behind a write is acceptable.

### 5.2 Key schema

Table keys: `PK` (string), `SK` (string). Numeric ids in sort keys are zero-padded to 10 digits so they sort numerically (`SIGNUP#0000000042`).

| Item | PK | SK | GSI1PK / GSI1SK (by parent) | GSI2PK / GSI2SK (by date) | GSI3PK (checkout) |
|---|---|---|---|---|---|
| Booking | `BOOKING#<bid>` | `META` | – | `BOOKINGS` / `<start_date>#<start_time>#<bid>` | – |
| Social | `SOCIAL#<sid>` | `META` | `BOOKING#<bid>` / `SOCIAL#<date>` | `SOCIALS` / `<date>#<start_time>#<sid>` | – |
| Player | `PLAYER#<pid>` | `META` | `BOOKING#<bid>` / `PLAYER#<pid>` | – | – |
| Signup | `SOCIAL#<sid>` | `SIGNUP#<id>` | `PLAYER#<pid>` / `<date>#SIGNUP#<id>` (only if `player_id`) | – | – |
| Drink | `SOCIAL#<sid>` | `DRINK#<id>` | – | – | – |
| Order | `SOCIAL#<sid>` | `ORDER#<id>` | `PLAYER#<pid>` / `<date>#ORDER#<id>` (only if signup has a player) | – | `CS#<checkout_session_id>` (only while set) |
| Ref: booking token | `TOKEN#<token>` | `REF` | – | – | – |
| Ref: join key | `JOINKEY#<join_key>` | `REF` | – | – | – |
| Ref: social date | `SOCIALDATE#<bid>#<date>` | `REF` | – | – | – |
| Ref: child id | `SIGNUP#<id>` / `DRINK#<id>` / `ORDER#<id>` | `REF` | – | – | – |
| Counter | `COUNTER` | `booking` / `social` / `player` / `signup` / `drink` / `order` | – | – | – |

Ref items hold just the pointer they need, e.g. `{ PK: 'TOKEN#abc', SK: 'REF', booking_id: 7 }` or `{ PK: 'ORDER#91', SK: 'REF', social_id: 12 }`.

Indexes (all projection `ALL`, sparse: items without the attribute are not indexed):
- **GSI1** `GSI1PK`, `GSI1SK`: children of a booking, and a player's signups/orders.
- **GSI2** `GSI2PK`, `GSI2SK`: bookings and socials by date. These are single fixed partitions (`BOOKINGS`, `SOCIALS`), which DynamoDB handles easily at club scale (thousands of items, not millions).
- **GSI3** `GSI3PK` only: orders by Stripe checkout session.

Payment intents need no index: every charge's Stripe metadata already carries `social_id` and `signup_id` (`db.ts`, `chargeAttendees`), so the webhook can query the social's partition and filter by `payment_intent_id`.

### 5.3 Item attributes

Attributes keep their current column names (snake_case) so `Booking`, `Social`, `Player`, `Signup`, `Drink` and `DrinkOrder` types in `db.ts` stay the same. Additions:

| Item | Extra attributes | Why |
|---|---|---|
| all | `type` (`booking`, `social`, …) | Tell items apart in a partition query |
| Social | `rev` (number) | Optimistic lock for social-scoped writes (§6.2) |
| Signup | `date`, `pay_in_person`, `stripe_customer_id`, `payment_method_id` (copied from player) | `SIGNUP_SELECT` joins players today; copying avoids a second read on every page |
| Order | `drink_name`, `drink_kind`, `date`, `player_id`, `signup_name` (copied) | `ORDER_SELECT` joins drinks/signups today |
| Booking | – | `title`, `kind`, `token` are fetched with `BatchGetItem` for `/api` rows instead of copied (bookings are few and change rarely) |

Copied fields must be updated wherever the source changes: player rename (`/b/:token/rename`) updates that player's signups; `completeCheckout` (card saved) updates `payment_method_id` on their signups; drink rename (if ever added) updates orders. These are the only writers today.

Booleans stay as `0/1` numbers to match the existing types. `created_at` is stored as ISO 8601 (`2026-12-10T09:30:00Z`); `isoTime()` in `api.ts` already accepts that.

### 5.4 Access patterns

Every read in the current code and how it is served:

| Current function / query | DynamoDB |
|---|---|
| `getBooking(id)` | `GetItem BOOKING#id / META` |
| `getBookingByToken(token)` | `GetItem TOKEN#token / REF` (consistent) → `GetItem` booking |
| `currentBookings(since)` | `Query GSI2 BOOKINGS`, then filter in code: active weekly with `end_date ≥ since`, or has a social `≥ since` (one `Query GSI2 SOCIALS ≥ since`, collect booking ids) |
| weekly active bookings (cron) | `Query GSI2 BOOKINGS`, filter `kind = weekly AND active = 1` |
| `getSocial(id)` | `GetItem SOCIAL#id / META` |
| `socialsForBooking(bid, from)` | `Query GSI1 BOOKING#bid, GSI1SK BETWEEN SOCIAL#from AND SOCIAL#9999` |
| `socialsBetween(from, to)` / `/api` socials list | `Query GSI2 SOCIALS BETWEEN from AND to~` + `BatchGetItem` bookings |
| unique `(booking_id, date)` | `SOCIALDATE#bid#date` ref, `attribute_not_exists` |
| `getPlayer(id)` | `GetItem PLAYER#id / META` |
| player by `join_key` | `GetItem JOINKEY#key / REF` (consistent) |
| players of a booking | `Query GSI1 BOOKING#bid begins_with PLAYER#` |
| `getSignup(id)` | `GetItem SIGNUP#id / REF` → `GetItem SOCIAL#sid / SIGNUP#id` |
| `signupsFor(sid)`, `drinksFor(sid)`, `ordersForSocial(sid)`, `tabsFor(sid)`, guests of a signup | One `Query PK = SOCIAL#sid` (returns META + signups + drinks + orders), split by `type` and filtered in code |
| `signupsForMany(sids)`, `playerCounts(sids)` | One partition `Query` per social, in parallel (`Promise.all`); counts done in code |
| `ordersForSignup(id)` | Resolve signup → partition `Query` filtered by `signup_id` |
| `ordersForPlayer(pid)` | `Query GSI1 PLAYER#pid` (signups and orders come back together) |
| `completeCheckout(sessionId)` / `expireCheckout` | `Query GSI3 CS#sessionId` → conditional updates |
| `reopenTab(paymentIntentId)` | Webhook reads `social_id` from the intent's metadata → partition `Query`, filter `payment_intent_id` |
| `refundOrder(id)`, `markOrderPaid(id)` | `GetItem ORDER#id / REF` → conditional `UpdateItem` |
| `previousMenu(social)` | `Query GSI1 BOOKING#bid, GSI1SK < SOCIAL#date`, descending; for each earlier social `Query` its partition `begins_with DRINK#` until one has active drinks (usually the first) |
| drink stock "taken" | Computed in code from the social's orders (same rule as today: paid/unpaid/tab, or pending younger than 35 min) |

### 5.5 IDs

- `COUNTER` items hold the last id per entity. A new id is `UpdateItem COUNTER/<entity> ADD n :1 RETURN UPDATED_NEW`. Batches (e.g. several signups in one join) reserve `n` ids in one call.
- At migration, each counter is seeded with `MAX(id)` from D1, so new ids continue the existing sequence.
- A burned id (counter incremented but the transaction then failed) leaves a gap, which is harmless.

---

## 6. Writes and consistency

### 6.1 Rules

- Every multi-row change in `db.ts` that today uses `env.DB.batch([...])` or `UPDATE … WHERE` becomes **read the affected items, then one `TransactWriteItems`** with a `ConditionExpression` on each item that mirrors the old `WHERE` (e.g. `#status = :pending`).
- A transaction holds at most **100 items** and 4 MB. The largest realistic write is a join across a weekly booking's 4 upcoming dates with guests and drinks, well under 100. Code that could exceed it (cancel a social with many signups, charging) writes in chunks of 100 and is written so re-running it is safe.
- `TransactionCanceledException` with a `ConditionalCheckFailed` reason means "someone else changed it first". Handle it like today's "0 rows changed": re-read and either retry or show the current state.

### 6.2 Optimistic lock per social

D1 runs each `batch` as one transaction, but today's "check stock, then insert orders" and "count players, then add" steps are still separate reads and writes. The DynamoDB version closes that gap:

- Each social META item has `rev`. Any write that depends on the social's current contents (adding signups or guests, placing drink orders, settling, cancelling) includes `ConditionCheck SOCIAL#sid/META rev = :seen` and `Update … SET rev = rev + 1` in its transaction.
- On conflict: re-read the partition and retry, up to 3 times (same approach upstream uses with `Payment.version`).
- Contention is tiny (a handful of people per session), so retries will be rare.

### 6.3 Flow-by-flow

| Flow | Current code | DynamoDB transaction |
|---|---|---|
| **Join** (`POST /b/:token/join`) | Look up player by `join_key`; insert player, signups, guests, orders in batches | If `JOINKEY#key` exists, reuse that player (double tap). Otherwise one transaction: `Put` player, `Put JOINKEY#key` (`attribute_not_exists`), per social: `ConditionCheck rev`, `Update rev+1`, `Put` signup(s) + guests + orders, `Put` their id refs. If the join-key put fails, re-read and reuse, exactly as today |
| **Create booking** | Insert booking and its first social(s) | `Put` booking, `Put TOKEN#` ref, `Put` social(s) + `SOCIALDATE#` refs, all `attribute_not_exists` |
| **Generate weekly socials** (cron) | Insert missing dates, update `generated_until` | Per booking: for each new date one transaction `Put` social + `SOCIALDATE#` ref (`attribute_not_exists`, so a re-run is a no-op), then update `generated_until` |
| **Drink checkout started** | Insert pending orders with `checkout_session_id` | `Put` orders (+ `GSI3PK`) with the social `rev` check (stock) |
| **`completeCheckout`** (webhook) | Orders → `tab`; player → active; signups/guests → confirmed | `Query GSI3 CS#id` + player's signups via GSI1; one transaction with `status` conditions on each item; copy `payment_method_id` onto signups. Webhooks are retried by Stripe, and the conditions make a repeat a no-op |
| **`expireCheckout`** | Orders `pending → expired` | Same pattern, conditional on `pending` |
| **Settle / `chargeAttendees`** | Mark attended; charge each card payer; record result | Attendance in one transaction. Charging stays one Stripe call per signup with the existing idempotency key; each result is a separate conditional `UpdateItem` on that signup, so a timeout halfway leaves a correct partial state and a re-run skips settled signups (`isSettled`) |
| **Cancel social** | Social → cancelled; signups → cancelled; refund drinks | Chunked transactions with status conditions; refunds per order as today |
| **Mark paid / refund order** | Conditional `UPDATE` | Conditional `UpdateItem` (`#status IN (:unpaid, :tab)`) |
| **Player rename** | `UPDATE players`, `UPDATE signups` | Transaction: player + their signups (found via GSI1) |
| **Stop booking** | `active = 0`, delete empty future socials | Update booking; for each future social whose partition holds no signups, `Delete` META + `SOCIALDATE#` ref + its drinks |
| `/api` PATCH/DELETE payments | `UPDATE/DELETE signups` | Conditional update/delete of the signup + its `SIGNUP#` ref, with the social `rev` check |

### 6.4 Data layer shape

Keep `src/db.ts`'s exported function names and signatures, so routes barely change. Internally:

```
src/db/
  client.ts       # DynamoDBDocumentClient, table name, retry/transaction helpers
  keys.ts         # PK/SK/GSI builders, id padding, ref keys
  ids.ts          # counter allocation
  bookings.ts  socials.ts  players.ts  signups.ts  drinks.ts  orders.ts
  index.ts        # re-exports the same API db.ts has today
```

Routes in `index.tsx` and `api.ts` that call `c.env.DB.prepare(...)` directly (join, rename, edit booking/social, settle, drinks CRUD; about 15 call sites) move into named functions in this layer first, while still on D1. That refactor can ship on its own and makes the storage swap a pure `db/` change.

---

## 7. Infrastructure (Terraform, `infrastructure/terraform/`)

New file `ybc.tf` (names follow upstream's `yoyo-*-${var.environment}` pattern, tags use `local.common_tags`):

| Resource | Settings |
|---|---|
| `aws_dynamodb_table.ybc` | `ybc-${env}`, `PAY_PER_REQUEST`, `PK`/`SK` strings, GSI1–GSI3 as §5.2, `point_in_time_recovery { enabled = true }`, `deletion_protection_enabled = true`, server-side encryption on |
| `aws_lambda_function.ybc` | `yoyo-ybc-${env}`, `nodejs24.x`, `arm64`, 512 MB, timeout 60 s, handler `lambda.handler`, env `TABLE_NAME`, `SECRET_NAME`, `TIMEZONE=Australia/Sydney`, `CLUB_NAME`, `API_ORIGINS` |
| `aws_cloudwatch_log_group` | `/aws/lambda/yoyo-ybc-${env}`, 30-day retention |
| `aws_iam_role` + policy | Only `dynamodb:GetItem, PutItem, UpdateItem, DeleteItem, Query, BatchGetItem, BatchWriteItem, TransactWriteItems, ConditionCheckItem` on the table and `table/index/*`; `secretsmanager:GetSecretValue` on `ybc/${env}`; basic logging |
| `aws_secretsmanager_secret` `ybc/${env}` | Value set by hand (or `deploy.sh` prompt), never in Terraform state |
| `aws_apigatewayv2_api.ybc` + `$default` stage + `ANY /{proxy+}` and `ANY /` routes | **No** API Gateway CORS config: Hono's CORS middleware already handles `/api` using `API_ORIGINS`, and API Gateway CORS would answer preflights itself and bypass it |
| Custom domain `ybc.<domain>` | ACM cert + Route 53 validation + `aws_apigatewayv2_domain_name` + mapping with **no** mapping key, so paths reach Hono unchanged |
| `aws_scheduler_schedule.ybc_daily` | `cron(0 7 * * ? *)` with `schedule_expression_timezone = "Australia/Sydney"` (today's `0 20 * * *` UTC is 07:00 AEDT / 06:00 AEST; Scheduler's timezone support keeps it at 07:00 all year), target the Lambda with input `{"source":"ybc.cron"}`, plus its own IAM role |
| Alarms (optional) | Lambda errors > 0 over 5 min, throttles, 5xx on the API |

`deploy.sh` gains a `ybc` step: `npm ci && npm run build:lambda` in the ybc package, then `terraform apply`, which picks up the new zip hash.

Where the ybc code lives (open question 1): either the ybc repo is added to this repo as `ybc/`, or it stays in `ybc-socials` and this stack builds it from a path or a release artifact. The design works either way.

---

## 8. Configuration and secrets mapping

| Worker (today) | Lambda |
|---|---|
| `[[d1_databases]] DB` | `TABLE_NAME` env var → `env.db` |
| `wrangler secret` ×6 | JSON secret `ybc/<env>` in Secrets Manager |
| `[vars] TIMEZONE, CLUB_NAME, API_ORIGINS` | Lambda environment variables |
| `[triggers] crons` | EventBridge Scheduler |
| `.dev.vars` | `.env.local` for `npm run dev` (Node server via `@hono/node-server` + DynamoDB Local) |
| Stripe webhook endpoint URL + signing secret | New endpoint `https://ybc.<domain>/stripe/webhook` in the Stripe Dashboard; its new signing secret goes in `ybc/<env>` |

`API_ORIGINS` must include the yoyo dashboard's production origin; the `use-ybc-backend` client needs its API base URL changed to `https://ybc.<domain>/api`.

---

## 9. Data migration and cutover

### 9.1 Migration script

`scripts/migrate-d1-to-dynamo.ts`, run from a laptop with AWS credentials:

1. `wrangler d1 export ybc-socials --remote --output=ybc.sql`, or `SELECT *` per table through `wrangler d1 execute --json`, saved as JSON.
2. Transform each row into its items (§5.2), including copied fields (§5.3), ref items, GSI attributes, `rev = 0`, ISO timestamps.
3. Write with `BatchWriteItem` (25 per call, retry unprocessed items).
4. Seed `COUNTER` items with each table's `MAX(id)`.
5. Verify (§9.3) and print a report.

The script is safe to re-run against an empty table, and has a `--dry-run` that only transforms and checks.

### 9.2 Cutover steps

Low-traffic window (e.g. a weekday morning with no session that day). Expected downtime: about 10–15 minutes.

1. **Before the day:** stack deployed to a `staging` environment, migration rehearsed against a copy of production data, Stripe test mode exercised end to end (§10).
2. Deploy the production stack with an empty table. Add the new Stripe webhook endpoint, but keep it **disabled**.
3. Put the Worker in **maintenance mode**: a `MAINTENANCE=1` var that makes every non-GET route return a "back in a few minutes" page and makes the webhook return `503` (Stripe retries for up to 3 days, so no event is lost).
4. Export D1, run the migration, run the checks.
5. Point traffic at the new stack (§9.4).
6. Enable the new Stripe webhook endpoint, disable the old one. Stripe then delivers the queued events to the new endpoint.
7. Smoke test: open a booking link, join a test date, host page, drinks page, dashboard login and list.
8. Turn maintenance mode off on the Worker, which is now only a redirector.

### 9.3 Verification

- Row counts per table equal item counts per `type`.
- For every social: same number of confirmed signups, same drink stock "taken", same tab totals (`tabsFor`) and same `/api` JSON as the Worker returned just before the freeze (snapshot `/api/socials` and each `/api/socials/:id` before step 3 and diff after).
- Every booking token, join key and `(booking, date)` pair has its ref item.

### 9.4 Links and cookies

Players hold magic links (`/b/<token>`) on the Worker's current domain, and a per-booking cookie that signs them back in.

- **If the Worker is on a custom domain you control:** move that DNS name to API Gateway (custom domain + cert) and nothing changes for players; cookies keep working because the domain is the same. This is the smoothest option.
- **If it's on `*.workers.dev`:** keep the Worker as a redirector. `GET /b/<token>` returns a 302 to the new domain, and if the request has a `ybc_b<id>` cookie, passes it once as `?claim=<playerId>.<editToken>`. The new app checks it like the cookie, sets its own cookie, and redirects to the clean URL. Other routes get a `308` (keeps POST forms working). Keep the redirector for at least as long as the longest-running weekly booking. Without the claim step, returning players would look signed out and could re-join as a duplicate.

### 9.5 Rollback

Until the old Stripe endpoint is deleted and D1 is dropped, rollback is: re-enable the old webhook endpoint, point DNS/redirect back, turn maintenance off. Writes made on the new stack after cutover would be lost on rollback, so decide go/no-go within the first hour. Keep D1 read-only for 30 days, then delete it.

---

## 10. Testing

- **Local:** DynamoDB Local in Docker (`amazon/dynamodb-local`), a script that creates the table and GSIs, and the app run through `@hono/node-server`.
- **Data layer tests:** for each exported `db` function, the same scenario runs against D1 (via Miniflare/`wrangler`'s local D1) and DynamoDB Local and must return the same result. This is the main safety net and is written before the swap.
- **Concurrency tests:** two joins with the same `join_key` at once create one player; two orders for the last drink in stock let only one through; a webhook delivered twice changes nothing the second time.
- **Stripe:** test mode, `stripe listen --forward-to` for the webhook, cards `4242…` and a decline card for the failed-charge path.
- **Staging:** full stack in a `staging` Terraform workspace with a migrated copy of production data.

---

## 11. Cost (rough)

At club scale (a few hundred requests a day, a few thousand items):
- DynamoDB on demand: well under US$1/month. Point-in-time recovery adds about 20% of storage cost (cents).
- Lambda and API Gateway HTTP API: within or near the free tier.
- Secrets Manager: US$0.40/month per secret.
- Route 53 / ACM: existing hosted zone; public certs are free.

---

## 12. Risks and open questions

### Risks
| Risk | Mitigation |
|---|---|
| Copied (denormalised) fields drift from their source | Only 3 writers (§5.3), each updates copies in the same transaction; a nightly check in the cron compares and logs mismatches |
| Hidden SQL behaviour missed in the port (ordering, `NULL` handling, `IN` filters) | Parity tests against D1 (§10); snapshot diff at cutover (§9.3) |
| Settle exceeds the 30 s API Gateway limit | Logged durations; move to async invocation if needed (§4.5) |
| Players signed out by the domain change | Same-domain move, or the claim redirect (§9.4) |
| Eventual consistency on GSIs shows stale lists right after a write | Uniqueness and id lookups never use GSIs; pages reached right after a write read by primary key |

### Open questions
1. **Code location:** fold `ybc-socials` into this repo as `ybc/`, or keep separate repos and build from there?
2. **Domain:** which hostname will players use (`ybc.<domain>`)? Is the current Worker on a custom domain or `workers.dev`? (Decides §9.4.)
3. **Relationship with upstream's multi-tenant DynamoDB plan:** keep `ybc-<env>` as its own table (recommended for now), or prefix keys with `ORG#ybc#` so it can later share a table with yoyo tenants?
4. **Who owns the AWS account and production Stripe account** for ybc, and who has access to the new secret?
5. **Keep the Worker build working** after cutover (for rollback and local dev), or remove it once stable?

---

## 13. Work breakdown

| # | Task | Depends on |
|---|---|---|
| 1 | Move all direct `env.DB` calls from routes into `db.ts` functions (still D1) | – |
| 2 | Parity test harness against local D1 | 1 |
| 3 | `db/` DynamoDB implementation + DynamoDB Local setup; parity tests pass | 2 |
| 4 | Lambda entry, `loadEnv`, env middleware, esbuild bundle; Worker entry kept | 1 |
| 5 | Terraform `ybc.tf` (table, Lambda, IAM, API, domain, scheduler, secret); staging apply | 4 |
| 6 | Migration script + dry run on a production export | 3 |
| 7 | Maintenance mode + redirector/claim flow in the Worker | – |
| 8 | Staging rehearsal: migrate, Stripe test mode, smoke tests | 3, 5, 6 |
| 9 | Point the yoyo client (`use-ybc-backend`) at the new `/api` base URL | 5 |
| 10 | Production cutover (§9.2) | 7, 8, 9 |
| 11 | After 30 days: delete D1, retire the old Stripe endpoint, decide on the redirector | 10 |
