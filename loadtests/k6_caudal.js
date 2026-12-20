import http from "k6/http";
import { check, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

const BASE_URL = (__ENV.BASE_URL || "http://127.0.0.1:18000").replace(/\/$/, "");
const PROFILE = (__ENV.PROFILE || "realistic").toLowerCase();
const ENABLE_WRITES = (__ENV.ENABLE_WRITES || "1") === "1";
const MAX_RPS = parseInt(__ENV.MAX_RPS || (PROFILE === "capacity" ? "600" : "50"), 10);
const GET_HEADERS = { "Accept-Encoding": "gzip" };

const latListRivers = new Trend("lat_list_rivers", true);
const latRiverDetail = new Trend("lat_river_detail", true);
const latReportCreate = new Trend("lat_report_create", true);
const latReportConfirm = new Trend("lat_report_confirm", true);
const unexpectedErrors = new Rate("unexpected_errors");
const serverOrTimeoutErrors = new Counter("server_or_timeout_errors");

const REPORT_TYPES = [
  "agua_turbia",
  "corriente_fuerte",
  "vado_cortado",
  "guardavidas",
  "tranquilo",
];

const SAFE_NOTES = [
  "Agua algo turbia en la orilla",
  "Se nota mas corriente en el vado",
  "Mucha gente en el balneario hoy",
  "Agua fresca y clara por ahora",
  "Guardavidas atento en el sector",
];

function buildScenarios() {
  if (PROFILE === "smoke") {
    return {
      smoke: {
        executor: "constant-vus",
        vus: 5,
        duration: "15s",
      },
    };
  }
  if (PROFILE === "stress") {
    const stages = [
      { target: 5, duration: "15s" },
      { target: 8, duration: "15s" },
      { target: 12, duration: "15s" },
      { target: 20, duration: "15s" },
      { target: 35, duration: "15s" },
      { target: MAX_RPS, duration: "15s" },
    ];
    return {
      stress: {
        executor: "ramping-arrival-rate",
        startRate: 2,
        timeUnit: "1s",
        preAllocatedVUs: 60,
        maxVUs: 200,
        stages,
      },
    };
  }
  if (PROFILE === "capacity") {
    // 8 escalones de 15s (120s) hasta MAX_RPS, sin pausas: busca el techo real.
    const stages = [];
    for (let i = 1; i <= 8; i += 1) {
      stages.push({ target: Math.max(1, Math.round((MAX_RPS * i) / 8)), duration: "15s" });
    }
    return {
      capacity: {
        executor: "ramping-arrival-rate",
        startRate: 5,
        timeUnit: "1s",
        preAllocatedVUs: 200,
        maxVUs: 1500,
        stages,
        gracefulStop: "15s",
      },
    };
  }
  return {
    realistic: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "15s", target: 10 },
        { duration: "15s", target: 25 },
        { duration: "20s", target: 50 },
        { duration: "15s", target: 80 },
        { duration: "5s", target: 0 },
      ],
      gracefulRampDown: "5s",
    },
  };
}

function buildThresholds() {
  if (PROFILE === "stress" || PROFILE === "capacity") {
    return {
      server_or_timeout_errors: [{ threshold: "count>=0", abortOnFail: false }],
    };
  }
  return {
    http_req_duration: [{ threshold: "p(95)<1000", abortOnFail: false }],
    unexpected_errors: [{ threshold: "rate<0.01", abortOnFail: false }],
  };
}

export const options = {
  scenarios: buildScenarios(),
  thresholds: buildThresholds(),
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

function recordStatus(res, allowedStatuses) {
  if (res.status === 0 || res.status >= 500) {
    serverOrTimeoutErrors.add(1);
  }
  const ok = allowedStatuses.includes(res.status);
  unexpectedErrors.add(!ok);
  return ok;
}

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function setup() {
  const listRes = http.get(`${BASE_URL}/api/v1/rivers`, {
    headers: GET_HEADERS,
    timeout: "30s",
  });
  if (listRes.status !== 200) {
    throw new Error(`setup failed: GET /api/v1/rivers returned ${listRes.status}`);
  }
  const listJson = listRes.json();
  const rivers = (listJson && listJson.rivers) || [];
  if (rivers.length === 0) {
    throw new Error("setup failed: no rivers returned by API");
  }

  const riverTargets = [];
  const seedReportIds = [];
  const seedTs = Date.now().toString(36);

  for (let i = 0; i < rivers.length; i += 1) {
    const slug = rivers[i].slug;
    const detailRes = http.get(`${BASE_URL}/api/v1/rivers/${encodeURIComponent(slug)}`, {
      headers: GET_HEADERS,
      timeout: "15s",
    });
    if (detailRes.status !== 200) {
      continue;
    }
    const detail = detailRes.json();
    const checkpoints = ((detail && detail.checkpoints) || []).map((cp) => cp.id).filter(Boolean);
    if (checkpoints.length > 0) {
      riverTargets.push({ slug, checkpoints });
    }

    if (ENABLE_WRITES && checkpoints.length > 0) {
      const payload = JSON.stringify({
        river_slug: slug,
        checkpoint_id: checkpoints[0],
        report_type: "tranquilo",
        note: "Agua clara en el balneario",
      });
      const createRes = http.post(`${BASE_URL}/api/v1/reports`, payload, {
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": `10.250.0.${(i % 250) + 1}`,
          "X-Client-Id": `k6-seed-${i}-${seedTs}`,
        },
        timeout: "10s",
      });
      if (createRes.status === 201) {
        const created = createRes.json();
        if (created && created.id) {
          seedReportIds.push(created.id);
        }
      }
    }
  }

  if (riverTargets.length === 0) {
    throw new Error("setup failed: no river targets with checkpoints");
  }

  return {
    riverTargets,
    seedReportIds,
    runTag: Date.now().toString(36),
  };
}

function uniqueClientHeaders(data) {
  const vuPart = __VU || 1;
  const iterPart = __ITER || 0;
  const ipOctet2 = ((vuPart + Math.floor(iterPart / 250)) % 250) + 1;
  const ipOctet3 = (iterPart % 250) + 1;
  const ipOctet4 = (vuPart % 250) + 1;
  return {
    "Content-Type": "application/json",
    "X-Forwarded-For": `10.${ipOctet2}.${ipOctet3}.${ipOctet4}`,
    "X-Client-Id": `k6-${data.runTag}-${vuPart}-${iterPart}`,
  };
}

export default function (data) {
  const r = Math.random();
  const listCutoff = ENABLE_WRITES ? 0.55 : 0.58;
  const detailCutoff = ENABLE_WRITES ? 0.93 : 1.0;
  const createCutoff = 0.97;

  if (r < listCutoff) {
    const res = http.get(`${BASE_URL}/api/v1/rivers`, {
      headers: GET_HEADERS,
      tags: { endpoint: "list_rivers" },
      timeout: "10s",
    });
    latListRivers.add(res.timings.duration);
    const ok = recordStatus(res, [200]);
    check(res, { "GET /rivers 200": () => ok });
  } else if (r < detailCutoff) {
    const target = pickRandom(data.riverTargets);
    const res = http.get(`${BASE_URL}/api/v1/rivers/${encodeURIComponent(target.slug)}`, {
      headers: GET_HEADERS,
      tags: { endpoint: "river_detail" },
      timeout: "10s",
    });
    latRiverDetail.add(res.timings.duration);
    const ok = recordStatus(res, [200]);
    check(res, { "GET /rivers/{slug} 200": () => ok });
  } else if (r < createCutoff && ENABLE_WRITES) {
    const target = pickRandom(data.riverTargets);
    const cpId = pickRandom(target.checkpoints);
    const withNote = Math.random() < 0.75;
    const body = {
      river_slug: target.slug,
      checkpoint_id: cpId,
      report_type: pickRandom(REPORT_TYPES),
      note: withNote ? pickRandom(SAFE_NOTES) : null,
    };
    const res = http.post(`${BASE_URL}/api/v1/reports`, JSON.stringify(body), {
      headers: uniqueClientHeaders(data),
      tags: { endpoint: "create_report" },
      timeout: "10s",
    });
    latReportCreate.add(res.timings.duration);
    const ok = recordStatus(res, [201]);
    check(res, { "POST /reports 201": () => ok });
  } else if (ENABLE_WRITES && data.seedReportIds.length > 0) {
    const reportId = pickRandom(data.seedReportIds);
    const res = http.post(`${BASE_URL}/api/v1/reports/${reportId}/confirm`, null, {
      headers: uniqueClientHeaders(data),
      tags: { endpoint: "confirm_report" },
      timeout: "10s",
    });
    latReportConfirm.add(res.timings.duration);
    const ok = recordStatus(res, [200, 409]);
    check(res, { "POST /reports/{id}/confirm 200|409": () => ok });
  } else {
    const res = http.get(`${BASE_URL}/api/v1/rivers`, {
      headers: GET_HEADERS,
      tags: { endpoint: "list_rivers" },
      timeout: "10s",
    });
    latListRivers.add(res.timings.duration);
    recordStatus(res, [200]);
  }

  if (PROFILE === "smoke") {
    sleep(0.5);
  } else if (PROFILE === "realistic") {
    sleep(1.5 + Math.random() * 2.0);
  }
}
