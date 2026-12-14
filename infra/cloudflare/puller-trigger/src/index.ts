// Starts SBTime's data pullers on time, and keeps the UAT site's Upstash
// database awake with a weekly request.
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
// Nobody uses UAT most weeks, so once a week this asks the UAT backend for a
// path that doesn't exist. Any /api path except /api/healthz waits for the
// backend to start, and starting connects to Redis, which counts as traffic.
// The path matches no route, so it reads and writes no data and answers 404.
// Tuesdays 19:17 UTC (11:17 AM in Santa Barbara in winter).
const UAT_KEEPALIVE_CRON = "17 19 * * 2";
const UAT_KEEPALIVE_URL = "https://uat.ucsbtime.com/api/keepalive";

async function keepUatAwake(): Promise<void> {
  const response = await fetch(UAT_KEEPALIVE_URL, {
    headers: { "User-Agent": "sbtime-uat-keepalive" },
    // A cold start can take a while: the backend gives Redis 15 seconds.
    signal: AbortSignal.timeout(30_000),
  });

  // 404 is the expected answer: the backend started (so Redis connected) and
  // then found no route. A 5xx means it couldn't start, for example 503 when
  // the Redis database is gone.
  if (response.status >= 500) {
    throw new Error(
      `UAT backend didn't start: ${response.status} from ${UAT_KEEPALIVE_URL}`
    );
  }

  console.log(`UAT keep-alive: ${response.status} from ${UAT_KEEPALIVE_URL}`);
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
      await keepUatAwake();
      return;
    }
    const pullers = PULLERS_BY_CRON[controller.cron];
    if (!pullers) {
      throw new Error(`No pullers set up for cron "${controller.cron}"`);
    }
    await startPullers(pullers, env);
  },
} satisfies ExportedHandler<Env>;
