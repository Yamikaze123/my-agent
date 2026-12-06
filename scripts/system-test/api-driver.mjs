// System-level API test driver (see the Software Test Plan, TC-06 to TC-14).
// Usage: node scripts/system-test/api-driver.mjs <baseUrl> <repoRoot>
import { readFileSync } from "node:fs";
import { join } from "node:path";

const BASE = process.argv[2] ?? "http://localhost:3000";
const ROOT = process.argv[3];
const fx = (p) => readFileSync(join(ROOT, "evaluation/fixtures/finance", p));

class Client {
  constructor(ip) { this.ip = ip; this.jar = new Map(); }
  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "); }
  async req(method, path, { body, type, headers = {} } = {}) {
    const h = { "x-forwarded-for": this.ip, ...headers };
    if (type) h["content-type"] = type;
    if (this.jar.size) h.cookie = this.cookieHeader();
    const t0 = performance.now();
    const res = await fetch(BASE + path, { method, headers: h, body });
    const ms = Math.round(performance.now() - t0);
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(";"); const i = kv.indexOf("=");
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (v === "" || /max-age=0/i.test(c)) this.jar.delete(k); else this.jar.set(k, v);
    }
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, json, text, ms, headers: res.headers };
  }
}

const out = [];
function log(id, summary) { out.push(`${id}\t${summary}`); console.log(`${id}\t${summary}`); }
const short = (o) => String(JSON.stringify(o)).slice(0, 300);

const A = new Client("10.0.0.1");
const B = new Client("10.0.0.2");

// Session bootstrap
let r = await A.req("GET", "/api/datasets");
log("API-01", `GET datasets no cookie -> ${r.status} cookies=[${[...A.jar.keys()].join(",")}] body=${short(r.json)}`);

r = await A.req("POST", "/api/datasets", { type: "application/json", body: JSON.stringify({ source: "fixture" }) });
const fixtureId = r.json?.dataset?.dataset?.datasetId;
log("API-02", `POST fixture -> ${r.status} id=${fixtureId} rows=${r.json?.dataset?.rowCount} hash=${r.json?.dataset?.dataset?.contentHash}`);

r = await A.req("POST", "/api/datasets", { type: "application/json", body: JSON.stringify({ source: "other" }) });
log("API-03", `POST bad fixture body -> ${r.status} ${short(r.json)}`);
r = await A.req("POST", "/api/datasets", { type: "application/json", body: "{not json" });
log("API-04", `POST malformed JSON -> ${r.status} ${short(r.json)}`);
r = await A.req("POST", "/api/datasets", { type: "text/plain", body: "x" });
log("API-05", `POST text/plain -> ${r.status} ${short(r.json)}`);

r = await A.req("POST", "/api/datasets", { type: "text/csv", body: fx("happy/single-ticker-all-metrics.csv") });
const csvId = r.json?.dataset?.dataset?.datasetId;
log("API-06", `POST happy CSV -> ${r.status} id=${csvId} rows=${r.json?.dataset?.rowCount} fields=${(r.json?.dataset?.schema ?? []).map((f) => f.name).join(",")}`);

r = await A.req("GET", "/api/datasets");
log("API-07", `GET list -> ${r.status} count=${r.json?.datasets?.length} retentionHours=${r.json?.retentionHours}`);
r = await A.req("GET", `/api/datasets?datasetId=${fixtureId}`);
log("API-08", `GET own by id -> ${r.status} id=${r.json?.dataset?.dataset?.datasetId}`);
r = await A.req("GET", "/api/datasets?datasetId=not-a-uuid");
log("API-09", `GET invalid id -> ${r.status} ${short(r.json)}`);

// Analysis
for (const metricId of ["total-return", "volatility", "maximum-drawdown"]) {
  r = await A.req("POST", "/api/analysis", { type: "application/json", body: JSON.stringify({ datasetId: csvId, metricId }) });
  const m = r.json?.metrics?.[0];
  if (metricId === "total-return") log("AN-shape", `keys=${Object.keys(r.json ?? {}).join(",")} runId=${r.json?.runId} prov=${short(r.json?.provenance).slice(0,200)}`);
  log(`AN-${metricId}`, `POST analysis csv ${metricId} -> ${r.status} status=${r.json?.status} value=${m?.value ?? short(r.json).slice(0, 200)} unit=${m?.unit ?? ""}`);
}
r = await A.req("POST", "/api/analysis", { type: "application/json", body: JSON.stringify({ datasetId: fixtureId, metricId: "total-return", ticker: "AAPL", startDate: "2025-01-31", endDate: "2025-06-30" }) });
log("AN-range", `POST analysis fixture AAPL Jan-Jun 2025 -> ${r.status} status=${r.json?.status} metrics=${short((r.json?.metrics ?? []).map((m) => [m.dimensions, m.value]))}`);
r = await A.req("POST", "/api/analysis", { type: "application/json", body: JSON.stringify({ datasetId: fixtureId, metricId: "sharpe-ratio" }) });
log("AN-unsupported", `POST unsupported metric -> ${r.status} ${short(r.json)}`);
r = await A.req("POST", "/api/analysis", { type: "application/json", body: JSON.stringify({ datasetId: fixtureId, metricId: "total-return", startDate: "2025-06-30", endDate: "2025-01-31" }) });
log("AN-badrange", `POST start>end -> ${r.status} ${short(r.json)}`);
r = await A.req("POST", "/api/analysis", { type: "application/json", body: JSON.stringify({ datasetId: fixtureId, metricId: "total-return", ticker: "NVDA" }) });
log("AN-noticker", `POST ticker not in data -> ${r.status} status=${r.json?.status} ${short(r.json?.error ?? r.json).slice(0, 250)}`);
r = await A.req("POST", "/api/analysis", { type: "text/plain", body: "{}" });
log("AN-415", `POST analysis text/plain -> ${r.status} ${short(r.json)}`);
r = await A.req("POST", "/api/analysis", { type: "application/json", body: JSON.stringify({ datasetId: fixtureId, pad: "x".repeat(5000) }) });
log("AN-413", `POST analysis oversized -> ${r.status} ${short(r.json)}`);

// Isolation
r = await B.req("GET", `/api/datasets?datasetId=${fixtureId}`);
log("SEC-01", `Session B GET A's dataset -> ${r.status} ${short(r.json)}`);
r = await B.req("GET", "/api/datasets");
log("SEC-02", `Session B list -> ${r.status} count=${r.json?.datasets?.length}`);
r = await B.req("POST", "/api/analysis", { type: "application/json", body: JSON.stringify({ datasetId: fixtureId, metricId: "total-return" }) });
log("SEC-03", `Session B analyse A's dataset -> ${r.status} status=${r.json?.status} ${short(r.json?.error ?? r.json).slice(0, 250)}`);
r = await B.req("DELETE", `/api/datasets?datasetId=${fixtureId}`);
log("SEC-04", `Session B DELETE A's dataset -> ${r.status} ${short(r.json)}`);
const T = new Client("10.0.0.3");
T.jar = new Map(A.jar);
const sk = [...T.jar.keys()].find((k) => /session/i.test(k));
T.jar.set(sk, T.jar.get(sk).slice(0, -4) + "AAAA");
r = await T.req("GET", "/api/datasets");
log("SEC-05", `Tampered session cookie (${sk}) -> ${r.status} ${short(r.json)} clearedCookies=${!T.jar.has(sk)}`);
r = await A.req("POST", "/api/datasets?resourceId=other", { type: "application/json", body: JSON.stringify({ source: "fixture", resourceId: "attacker" }) });
log("SEC-06", `Client-supplied resourceId in body -> ${r.status} ${short(r.json)}`);

// Defective fixtures through quality gate (fresh session to avoid quota)
const D = new Client("10.0.0.4");
for (const f of ["duplicate-row", "out-of-order", "missing-month", "non-positive-price", "mixed-currency", "prompt-injection"]) {
  const reg = await D.req("POST", "/api/datasets", { type: "text/csv", body: fx(`defective/${f}.csv`) });
  const id = reg.json?.dataset?.dataset?.datasetId;
  if (!id) { log(`QG-${f}`, `register -> ${reg.status} ${short(reg.json)}`); continue; }
  const an = await D.req("POST", "/api/analysis", { type: "application/json", body: JSON.stringify({ datasetId: id, metricId: "total-return" }) });
  const q = an.json?.qualityReport;
  log(`QG-${f}`, `register ${reg.status}; analysis ${an.status} status=${an.json?.status} gate=${q?.gateOutcome} err=${an.json?.error?.category ?? ''} findings=${(q?.findings ?? []).map((x) => `${x.ruleId}:${x.severity}`).join(",")} metrics=${(an.json?.metrics ?? []).length}`);
  await D.req("DELETE", `/api/datasets?datasetId=${id}`);
}

// CSV limits
const E = new Client("10.0.0.5");
r = await E.req("POST", "/api/datasets", { type: "text/csv", body: "ticker,date,close\n" + "AAPL,2025-01-31,100\n".repeat(60000) });
log("LIM-01", `CSV > 1 MiB -> ${r.status} ${short(r.json)}`);
r = await E.req("POST", "/api/datasets", { type: "text/csv", body: Array.from({ length: 40 }, (_, i) => `c${i}`).join(",") + "\n" + Array(40).fill("1").join(",") });
log("LIM-02", `CSV 40 columns -> ${r.status} ${short(r.json)}`);
r = await E.req("POST", "/api/datasets", { type: "text/csv", body: "" });
log("LIM-03", `Empty CSV -> ${r.status} ${short(r.json)}`);
r = await E.req("POST", "/api/datasets", { type: "text/csv", body: "name,amount\nfoo,bar\n" });
{ const id4 = r.json?.dataset?.dataset?.datasetId; const a4 = await E.req("POST", "/api/analysis", { type: "application/json", body: JSON.stringify({ datasetId: id4, metricId: "total-return" }) }); log("LIM-04b", `analysis of no-finance-field CSV -> ${a4.status} status=${a4.json?.status} gate=${a4.json?.qualityReport?.gateOutcome} findings=${(a4.json?.qualityReport?.findings ?? []).map((x) => x.ruleId).join(",")} err=${short(a4.json?.error).slice(0,200)}`); }
log("LIM-04", `CSV missing finance fields -> ${r.status} ${short(r.json)}`);
r = await E.req("POST", "/api/datasets", { type: "text/csv", body: "ticker,date,close\nAAPL,2025-13-45,abc\n" });
{ const id5 = r.json?.dataset?.dataset?.datasetId; const a5 = await E.req("POST", "/api/analysis", { type: "application/json", body: JSON.stringify({ datasetId: id5, metricId: "total-return" }) }); log("LIM-05b", `analysis of invalid-value CSV -> ${a5.status} status=${a5.json?.status} gate=${a5.json?.qualityReport?.gateOutcome} findings=${(a5.json?.qualityReport?.findings ?? []).map((x) => x.ruleId).join(",")} err=${short(a5.json?.error).slice(0,200)}`); }
log("LIM-05", `CSV invalid date/number -> ${r.status} ${short(r.json)}`);
const Q = new Client("10.0.0.6");
const codes = [];
for (let i = 0; i < 6; i++) { r = await Q.req("POST", "/api/datasets", { type: "text/csv", body: `ticker,date,close\nAAPL,2025-01-31,${100 + i}\nAAPL,2025-02-28,101\n` }); codes.push(r.status); }
log("LIM-06", `6 CSV uploads in one session -> [${codes.join(",")}] last=${short(r.json)}`);

// Delete lifecycle
r = await A.req("DELETE", `/api/datasets?datasetId=${csvId}`);
log("API-10", `DELETE own -> ${r.status} ${short(r.json)}`);
r = await A.req("GET", `/api/datasets?datasetId=${csvId}`);
log("API-11", `GET after delete -> ${r.status} ${short(r.json)}`);
r = await A.req("DELETE", "/api/datasets");
log("API-12", `DELETE without id -> ${r.status} ${short(r.json)}`);

// Rate limit: dataset:write perResource 12/min
const R = new Client("10.0.0.7");
await R.req("GET", "/api/datasets");
const rl = [];
for (let i = 0; i < 14; i++) { r = await R.req("POST", "/api/datasets", { type: "text/plain", body: "x" }); rl.push(r.status); }
log("RL-01", `14 dataset writes in <1 min -> [${rl.join(",")}] retry-after=${r.headers.get("retry-after")} body=${short(r.json)}`);

// Chat request validation (no model call)
r = await A.req("POST", "/api/chat", { type: "application/json", body: "{bad" });
log("CH-01", `POST chat malformed -> ${r.status} ${short(r.json)}`);
r = await A.req("POST", "/api/chat", { type: "application/json", body: JSON.stringify({ messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "x".repeat(13000) }] }] }) });
log("CH-02", `POST chat 13,000-char message -> ${r.status} ${short(r.json)}`);
r = await A.req("POST", "/api/chat", { type: "application/json", body: JSON.stringify({ messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "x".repeat(270000) }] }] }) });
log("CH-03", `POST chat >256 KiB body -> ${r.status} ${short(r.json)}`);
r = await A.req("GET", "/api/chat");
log("CH-04", `GET chat history -> ${r.status} messages=${Array.isArray(r.json) ? r.json.length : short(r.json)}`);
const before = A.jar.get([...A.jar.keys()].find((k) => /thread/i.test(k)));
r = await A.req("DELETE", "/api/chat");
const after = A.jar.get([...A.jar.keys()].find((k) => /thread/i.test(k)));
log("CH-05", `DELETE chat (new analysis) -> ${r.status} ${short(r.json)} threadRotated=${before !== after}`);

// Headers
r = await A.req("GET", "/");
log("HDR-01", `GET / -> ${r.status} x-frame-options=${r.headers.get("x-frame-options")} x-content-type-options=${r.headers.get("x-content-type-options")} referrer-policy=${r.headers.get("referrer-policy")}`);
