# Puller trigger (Cloudflare Worker)

Starts SBTime's data pullers on time. GitHub's own schedule for
[`.github/workflows/pullers.yml`](../../../.github/workflows/pullers.yml)
dropped most runs (1 of about 28 in its first evening), so this Worker's cron
triggers start the workflow through GitHub's "Run workflow" API instead.

Once a week it also keeps the UAT site's Upstash Redis database awake:
Upstash archives a free database after about 30 days with no requests.

| Cron (UTC)     | Pullers                                             |
| -------------- | --------------------------------------------------- |
| `*/15 * * * *` | `enrollment-active` (seat counts, seat alerts)      |
| `5 3,15 * * *` | `catalog-active`, then `terms-nearby`               |
| `20 10 * * *`  | `finals-active`, then `enrollment-current-ucsbplat` |
| `17 19 * * 2`  | UAT keep-alive (Tuesdays): one read of UAT's Redis  |

It runs on Cloudflare's free plan and has no web address.

## Set up

1. **GitHub token.** github.com → Settings → Developer settings → Personal
   access tokens → **Fine-grained tokens** → Generate new token:
   - Repository access: **Only select repositories** → `sbtime`
   - Permissions → Repository → **Actions: Read and write** (nothing else)
   - Expiration: the longest offered. Note the date: when it expires the
     pullers stop.
2. **Sign in to Cloudflare** (opens the browser):

   ```bash
   cd infra/cloudflare/puller-trigger && npm install && npx wrangler login
   ```

3. **Store the token** in the Worker (paste it when asked; it isn't saved in
   the repo):

   ```bash
   npx wrangler secret put GITHUB_TOKEN
   ```

   The first time, Wrangler may ask to create the Worker; say yes.

4. **UAT keep-alive secrets.** From the UAT database in Vercel (Storage →
   the database → .env.local tab), copy the REST address and the
   **read-only** token:

   ```bash
   npx wrangler secret put UAT_REDIS_REST_URL     # the KV_REST_API_URL value
   npx wrangler secret put UAT_REDIS_REST_TOKEN   # the KV_REST_API_READ_ONLY_TOKEN value
   ```

5. **Deploy:**

   ```bash
   npx wrangler deploy
   ```

## Check it

- Cloudflare dashboard → Workers & Pages → `sbtime-puller-trigger` →
  **Settings → Trigger events** lists the four crons, and **Logs** shows
  `Started enrollment-active` every 15 minutes and
  `UAT keep-alive: Upstash answered 200` on Tuesdays.
- GitHub → Actions → Data pullers shows a new run every 15 minutes.

A failed start (for example an expired token) shows in the Worker's logs as
`GitHub refused to start ...: 401`. If the UAT database's address or token
is wrong, or the database was archived, the keep-alive fails with
`UAT keep-alive: Upstash answered ...`.

## Change the schedule

Edit both `crons` in `wrangler.toml` and `PULLERS_BY_CRON` in `src/index.ts`,
then run `npx wrangler deploy` again.

## Try it locally

Put a token in `.dev.vars` (ignored by git) as `GITHUB_TOKEN=...`, then:

```bash
npx wrangler dev --test-scheduled
curl "http://localhost:8787/__scheduled?cron=*/15+*+*+*+*"
```

With a real token this starts a real puller run. With the two UAT secrets in
`.dev.vars` too, this runs the keep-alive:

```bash
curl "http://localhost:8787/__scheduled?cron=17+19+*+*+2"
```
