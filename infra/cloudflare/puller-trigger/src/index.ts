// Starts SBTime's data pullers on time, and keeps the UAT site's Upstash
// database awake with a weekly read command.
//
// GitHub's own schedule for .github/workflows/pullers.yml is best-effort and
// dropped most runs, so this Worker's cron triggers start the workflow
// instead, through GitHub's "Run workflow" API (workflow_dispatch), which
// GitHub doesn't drop.
//
// Each cron below, and UAT_KEEPALIVE_CRON, must also be listed under
// [triggers] in wrangler.toml.

interface Env {
  /** Fine-grained GitHub token: this repository only, Actions read/write. */
  GITHUB_TOKEN: string;
  /** The UAT database's REST address (Vercel: UAT_REDIS_KV_REST_API_URL). */
  UAT_REDIS_REST_URL?: string;
  /** Its read-only token (Vercel: UAT_REDIS_KV_REST_API_READ_ONLY_TOKEN). */
  UAT_REDIS_REST_TOKEN?: string;
}

const REPOSITORY = "rudrachavda/sbtime";
const WORKFLOW_FILE = "pullers.yml";
const BRANCH = "main";

// The same jobs and timings as apps/datapuller/src/scheduler.ts (UTC).
const PULLERS_BY_CRON: Record<string, string[]> = {
  // Seat counts.
  "*/15 * * * *": ["enrollment-active"],
  // Catalog and quarter dates, twice a day.
  "5 3,15 * * *": ["catalog-active", "terms-nearby"],
  // Final exams and the UCSBPlat catch-up, daily.
  "20 10 * * *": ["finals-active", "enrollment-current-ucsbplat"],
};

// Upstash archives a free database that gets no requests for about 30 days.
// Nobody uses UAT most weeks, so once a week this sends the UAT database one
// read command over Upstash's REST API: a GET of a key that doesn't exist.
// It goes straight to the database, so it doesn't depend on the UAT site
// starting up, and it reads nothing and writes nothing.
// Tuesdays 19:17 UTC (11:17 AM in Santa Barbara in winter).
const UAT_KEEPALIVE_CRON = "17 19 * * 2";
const UAT_KEEPALIVE_KEY = "sbtime-keepalive";

async function keepUatRedisAwake(env: Env): Promise<void> {
  if (!env.UAT_REDIS_REST_URL || !env.UAT_REDIS_REST_TOKEN) {
    throw new Error(
      "UAT keep-alive: set the UAT_REDIS_REST_URL and UAT_REDIS_REST_TOKEN secrets"
    );
  }

  const url = `${env.UAT_REDIS_REST_URL.replace(/\/+$/, "")}/get/${UAT_KEEPALIVE_KEY}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${env.UAT_REDIS_REST_TOKEN}` },
    signal: AbortSignal.timeout(30_000),
  });

  // Upstash answers 200 with {"result":null} for a key that doesn't exist.
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(
      `UAT keep-alive: Upstash answered ${response.status} ${detail}`
    );
  }

  console.log(`UAT keep-alive: Upstash answered ${response.status}`);
}

async function startPullers(pullers: string[], env: Env): Promise<void> {
  const response = await fetch(
    `https://api.github.com/repos/${REPOSITORY}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        "Content-Type": "application/json",
        "User-Agent": "sbtime-puller-trigger",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      // One run per cron, so jobs that belong together (the catalog then the
      // quarter dates) run in order inside it. `puller` is the field the
      // "Run workflow" form uses; `pullers` carries the whole list.
      body: JSON.stringify({
        ref: BRANCH,
        inputs: { puller: pullers[0], pullers: pullers.join(" ") },
      }),
    }
  );

  // GitHub answers 204 No Content when the run is queued.
  if (response.status !== 204) {
    const detail = (await response.text()).slice(0, 500);
    // Thrown errors show as failed invocations in the Worker's logs.
    throw new Error(
      `GitHub refused to start ${pullers.join(", ")}: ${response.status} ${detail}`
    );
  }

  console.log(`Started ${pullers.join(", ")}`);
}

export default {
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    if (controller.cron === UAT_KEEPALIVE_CRON) {
      await keepUatRedisAwake(env);
      return;
    }
    const pullers = PULLERS_BY_CRON[controller.cron];
    if (!pullers) {
      throw new Error(`No pullers set up for cron "${controller.cron}"`);
    }
    await startPullers(pullers, env);
  },
} satisfies ExportedHandler<Env>;
