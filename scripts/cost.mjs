#!/usr/bin/env node
// What one video really cost, from every place money can leave. Guide: docs/costs.md
//
//   cost.mjs init     --project P                      the list of sources to fill in (telemetry/cost-sources.json)
//   cost.mjs add      --project P --provider X --what "..." (--usd N | --unknown | --plan "NAME")
//                       [--quantity N --unit credits] [--basis billed|computed|estimate] [--evidence "receipt 123"]
//                       [--request-id ID] [--waste] [--at ISO]
//   cost.mjs payment  --project P --provider X --usd N [--amount N --currency JPY] --evidence "receipt 123"
//   cost.mjs plan     --project P --name "Plan" --usd-per-month N [--share 0.25] --evidence URL
//   cost.mjs balance  --project P --provider X --value N --unit usd|credits|characters [--usd-per-unit N]
//   cost.mjs rental   --project P --id POD (--start --provider X --rate N | --stop (--usd N | --hours N)) [--evidence TEXT]
//   cost.mjs power    --project P --machine "PC" --watts N --hours N --usd-per-kwh N
//   cost.mjs settle   --project P --id ROW --usd N --basis billed|computed|estimate --evidence TEXT
//   cost.mjs report   --project P [--strict] [--json] [--token-prices FILE]
//
// Rows are only ever appended, to <project>/telemetry/costs.jsonl. `report` also reads ledger.jsonl (calls made by
// produce.mjs) and the take records (calls made by hand), and counts a call once when they share a request id.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listShots, listTakes } from "./take-record.mjs";

export const BASES = ["billed", "computed", "estimate"];
const EXIT_INCOMPLETE = 3;
const round = (n, d = 4) => Math.round((n + Number.EPSILON) * 10 ** d) / 10 ** d;
const file = (project, name) => join(resolve(project), "telemetry", name);
const jsonl = (p) =>
  existsSync(p)
    ? readFileSync(p, "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .map((l, i) => {
          try {
            return JSON.parse(l);
          } catch {
            throw new Error(`${p} line ${i + 1} is not JSON`);
          }
        })
    : [];

const num = (v, label, { min = 0 } = {}) => {
  const n = Number(v);
  if (v == null || v === "" || !Number.isFinite(n) || n < min) throw new Error(`--${label} must be a number, ${min} or more`);
  return n;
};
const text = (v, label) => {
  if (typeof v !== "string" || !v.trim()) throw new Error(`--${label} is required`);
  return v.trim();
};
const basisOf = (v) => {
  if (!BASES.includes(v)) throw new Error(`--basis must be one of ${BASES.join(", ")}`);
  return v;
};

// ── writing ─────────────────────────────────────────────────────────────────────────────
function append(project, row, { at, now = new Date() } = {}) {
  const when = at ? new Date(at) : now;
  if (Number.isNaN(when.getTime())) throw new Error(`--at is not an ISO time: ${at}`);
  const rec = { at: when.toISOString(), ...row };
  const p = file(project, "costs.jsonl");
  const n = jsonl(p).length;
  rec.id ??= createHash("sha256").update(`${n}${JSON.stringify(rec)}`).digest("hex").slice(0, 8);
  mkdirSync(join(resolve(project), "telemetry"), { recursive: true });
  appendFileSync(p, JSON.stringify(rec) + "\n");
  return rec;
}

const optional = (o) => ({
  ...(o.quantity != null ? { quantity: num(o.quantity, "quantity"), unit: text(o.unit, "unit") } : {}),
  ...(o.evidence ? { evidence: o.evidence } : {}),
  ...(o["request-id"] ? { request_id: o["request-id"] } : {}),
  ...(o.waste ? { waste: true } : {}),
});

export const commands = {
  init(o) {
    const p = file(o.project, "cost-sources.json");
    if (existsSync(p)) throw new Error(`${p} exists: edit it`);
    mkdirSync(join(resolve(o.project), "telemetry"), { recursive: true });
    const template = {
      "//": "Every service, plan and machine this video uses. Add a line the moment one is used. `report` names each source with no cost row.",
      sources: [
        { provider: "example-voice-service", paid_by: "prepaid", how: "top-up; read the balance before and after" },
        { provider: "example-video-plan", paid_by: "plan", how: "monthly plan; note the credits used" },
      ],
    };
    writeFileSync(p, JSON.stringify(template, null, 2) + "\n");
    return { file: p };
  },
  add(o) {
    const given = ["usd", "unknown", "plan"].filter((k) => o[k] != null);
    if (given.length !== 1) throw new Error("give exactly one of --usd, --unknown or --plan");
    const row = { kind: "use", provider: text(o.provider, "provider"), what: text(o.what, "what") };
    if (o.usd != null) Object.assign(row, { usd: num(o.usd, "usd"), basis: basisOf(o.basis) });
    else if (o.plan) Object.assign(row, { usd: 0, basis: "plan", plan: text(o.plan, "plan") });
    else Object.assign(row, { usd: null, basis: "unknown" });
    return append(o.project, { ...row, ...optional(o) }, o);
  },
  payment(o) {
    const row = { kind: "payment", provider: text(o.provider, "provider"), usd: num(o.usd, "usd"), evidence: text(o.evidence, "evidence") };
    if (o.amount != null) Object.assign(row, { amount: num(o.amount, "amount"), currency: text(o.currency, "currency") });
    return append(o.project, row, o);
  },
  plan(o) {
    const row = { kind: "plan", name: text(o.name, "name"), usd_per_month: num(o["usd-per-month"], "usd-per-month"), evidence: text(o.evidence, "evidence") };
    if (o.share != null) {
      row.share = num(o.share, "share");
      if (row.share > 1) throw new Error("--share is a fraction of one month, 0 to 1");
    }
    return append(o.project, row, o);
  },
  balance(o) {
    const row = { kind: "balance", provider: text(o.provider, "provider"), value: num(o.value, "value"), unit: text(o.unit, "unit") };
    if (o["usd-per-unit"] != null) row.usd_per_unit = num(o["usd-per-unit"], "usd-per-unit");
    else if (row.unit === "usd") row.usd_per_unit = 1;
    return append(o.project, { ...row, ...(o.evidence ? { evidence: o.evidence } : {}) }, o);
  },
  rental(o) {
    const pod = text(o.id, "id");
    if (Boolean(o.start) === Boolean(o.stop)) throw new Error("give --start or --stop");
    const mine = jsonl(file(o.project, "costs.jsonl")).filter((r) => r.rental === pod);
    const open = mine.length && mine[mine.length - 1].kind === "rental-start" ? mine[mine.length - 1] : null;
    if (o.start) {
      if (open) throw new Error(`rental ${pod} is already running`);
      return append(o.project, { kind: "rental-start", rental: pod, provider: text(o.provider, "provider"), rate: num(o.rate, "rate"), ...optional(o) }, o);
    }
    if (!open) throw new Error(`rental ${pod} was never started here`);
    if ((o.usd != null) === (o.hours != null)) throw new Error("give --usd (from the bill) or --hours");
    const usd = o.usd != null ? num(o.usd, "usd") : round(num(o.hours, "hours") * open.rate);
    const row = { kind: "use", rental: pod, provider: open.provider, what: `rented machine ${pod}`, usd, basis: o.usd != null ? "billed" : "computed" };
    return append(o.project, { ...row, ...optional(o) }, o);
  },
  power(o) {
    const watts = num(o.watts, "watts");
    const hours = num(o.hours, "hours");
    const row = { kind: "use", provider: "own-machine", what: `electricity, ${text(o.machine, "machine")}`, basis: "estimate" };
    return append(o.project, { ...row, usd: round((watts / 1000) * hours * num(o["usd-per-kwh"], "usd-per-kwh")), quantity: round((watts / 1000) * hours), unit: "kWh" }, o);
  },
  settle(o) {
    const { rows, failed } = useRows(o.project, takesOf(o));
    const target = [...rows, ...failed].find((r) => r.id === o.id);
    if (!target) throw new Error(`no cost row with id ${o.id}`);
    return append(o.project, { kind: "settle", settles: o.id, usd: num(o.usd, "usd"), basis: basisOf(o.basis), evidence: text(o.evidence, "evidence") }, o);
  },
};

// ── reading ─────────────────────────────────────────────────────────────────────────────
// The take folders: --takes, else `takes_dirs` in telemetry/rules.json, else <project>/takes.
function takesOf({ project, takes }) {
  if (takes) return [resolve(takes)];
  const rules = file(project, "rules.json");
  const dirs = existsSync(rules) ? JSON.parse(readFileSync(rules, "utf8")).takes_dirs : null;
  return (dirs?.length ? dirs : ["takes"]).map((d) => resolve(project, d));
}


function useRows(project, takesDirs) {
  const own = jsonl(file(project, "costs.jsonl"));
  const settled = new Map(own.filter((r) => r.kind === "settle").map((r) => [r.settles, r]));
  const settle = (r) => {
    const s = settled.get(r.id);
    return s ? { ...r, usd: s.usd, basis: s.basis, evidence: s.evidence } : r;
  };
  const rows = [];
  const failed = [];
  // One call written down in two places counts once, with the price that is known best.
  const sure = ["billed", "computed", "plan", "estimate", "unknown"];
  const seen = new Map();
  const once = (row) => {
    const r = settle(row);
    const twin = r.request_id && seen.get(r.request_id);
    if (twin) {
      if (sure.indexOf(r.basis) < sure.indexOf(twin.basis)) Object.assign(twin, { usd: r.usd, basis: r.basis });
      return;
    }
    if (r.request_id && !r.failed) seen.set(r.request_id, r);
    // A failed call may or may not have been billed: it is counted apart, never priced from an estimate.
    if (r.failed && !settled.has(r.id)) failed.push(r);
    else rows.push(r);
  };
  for (const r of own) if (r.kind === "use") once(r);
  for (const takesDir of takesDirs.filter(existsSync))
    for (const shot of listShots(takesDir))
      for (const t of listTakes(takesDir, shot)) {
        const billed = typeof t.billed_usd === "number";
        const guess = typeof t.cost_estimate_usd === "number";
        once({
          kind: "use", from: "take", at: t.created_utc, id: `take:${shot}:${t.take}`, provider: t.provider || t.model, what: `${shot} take ${t.take}`,
          usd: billed ? t.billed_usd : guess ? t.cost_estimate_usd : null,
          basis: billed ? "billed" : guess ? "estimate" : "unknown", request_id: t.request_id,
        });
      }
  for (const [i, l] of jsonl(join(resolve(project), "ledger.jsonl")).entries()) {
    const real = typeof l.real_usd === "number";
    const guess = typeof l.est_usd === "number";
    once({
      kind: "use", from: "ledger", at: l.ts, id: `ledger:${i + 1}`, failed: l.status === "failed", provider: l.provider, what: `${l.capability}${l.scene ? ` ${l.scene}` : ""}`,
      usd: real ? l.real_usd : guess ? l.est_usd : null,
      basis: real ? (l.cost_basis ?? "computed") : guess ? "estimate" : "unknown", request_id: l.request_id,
      ...(l.units ? { quantity: l.units.quantity, unit: l.units.unit } : {}),
    });
  }
  return { rows, own, failed };
}

export function analyse(project, { takesDirs = takesOf({ project }), tokenPrices = null } = {}) {
  const { rows, own, failed } = useRows(project, takesDirs);
  const problems = [];
  const by = new Map();
  const total = { usd: 0, billed: 0, computed: 0, estimate: 0, unknown: 0, waste: 0 };
  const plans = new Map();
  for (const r of rows) {
    if (r.basis === "plan") {
      const k = `${r.plan}\u0000${r.unit ?? ""}`;
      const p = plans.get(k) ?? { plan: r.plan, unit: r.unit ?? null, quantity: 0, rows: 0 };
      p.quantity = round(p.quantity + (r.quantity ?? 0));
      p.rows += 1;
      plans.set(k, p);
      continue;
    }
    const b = by.get(r.provider) ?? { provider: r.provider, rows: 0, usd: 0, unknown: 0 };
    b.rows += 1;
    if (r.usd == null) {
      b.unknown += 1;
      total.unknown += 1;
      problems.push(`unknown price: ${r.provider}, ${r.what}${r.id ? ` (row ${r.id}: cost.mjs settle)` : ""}`);
    } else {
      b.usd += r.usd;
      total.usd += r.usd;
      total[r.basis] += r.usd;
      if (r.waste) total.waste += r.usd;
    }
    by.set(r.provider, b);
  }

  const last = new Map();
  for (const r of own) if (r.rental) last.set(r.rental, r);
  for (const r of last.values())
    if (r.kind === "rental-start") problems.push(`rental ${r.rental} (${r.provider}, ${r.rate} USD/h) was started at ${r.at} and never stopped: check it is deleted`);

  // Balance before and after against the rows in between: finds what nobody wrote down.
  const payments = own.filter((r) => r.kind === "payment");
  const balances = [];
  for (const provider of new Set(own.filter((r) => r.kind === "balance").map((r) => r.provider))) {
    const b = own.filter((r) => r.kind === "balance" && r.provider === provider).sort((x, y) => (x.at < y.at ? -1 : 1));
    if (b.length < 2) {
      problems.push(`${provider}: only one balance reading, take another at the end`);
      continue;
    }
    const [first, end] = [b[0], b[b.length - 1]];
    if (first.unit !== end.unit) throw new Error(`${provider}: balances use different units (${first.unit}, ${end.unit})`);
    const rate = end.usd_per_unit ?? first.usd_per_unit ?? null;
    const paid = payments.filter((p) => p.provider === provider && p.at > first.at && p.at <= end.at).reduce((n, p) => n + p.usd, 0);
    if (paid && !rate) problems.push(`${provider}: a payment falls between two balances, so add --usd-per-unit to compare them`);
    const used = first.value - end.value + (rate ? paid / rate : 0);
    const between = rows.filter((r) => r.provider === provider && (!r.at || (Date.parse(r.at) > Date.parse(first.at) && Date.parse(r.at) <= Date.parse(end.at))));
    const logged = between.reduce((n, r) => n + (r.usd ?? 0), 0);
    const row = { provider, unit: first.unit, from: first.value, to: end.value, used: paid && !rate ? null : round(used), used_usd: rate ? round(used * rate) : null, logged_usd: round(logged) };
    if (rate) {
      row.gap_usd = round(row.used_usd - logged);
      if (Math.abs(row.gap_usd) > Math.max(0.1, 0.05 * Math.abs(row.used_usd)))
        problems.push(`${provider}: the balance fell by ${row.used_usd.toFixed(2)} USD but the rows add up to ${logged.toFixed(2)} USD`);
    }
    if (!rate && row.used != null) {
      const counted = between.filter((r) => r.unit === first.unit).reduce((n, r) => n + (r.quantity ?? 0), 0);
      if (Math.abs(row.used - counted) > 0.05 * Math.abs(row.used))
        problems.push(`${provider}: the balance fell by ${row.used} ${first.unit} but the rows add up to ${round(counted)} ${first.unit}`);
    }
    balances.push(row);
  }

  const srcFile = file(project, "cost-sources.json");
  const sources = existsSync(srcFile) ? (JSON.parse(readFileSync(srcFile, "utf8")).sources ?? []) : [];
  if (!existsSync(srcFile)) problems.push("no telemetry/cost-sources.json: run cost.mjs init and list every service used");
  for (const s of sources) if (!rows.some((r) => r.provider === s.provider)) problems.push(`${s.provider}: listed as used, but it has no cost row`);
  for (const s of sources)
    if (s.paid_by === "prepaid" && !own.some((r) => r.kind === "balance" && r.provider === s.provider)) problems.push(`${s.provider}: prepaid, but its balance was never read`);
  for (const p of new Set(payments.map((x) => x.provider)))
    if (!by.has(p)) problems.push(`${p}: money was paid in, but no row says how much this video used`);

  const planPrices = own.filter((r) => r.kind === "plan").map(({ name, usd_per_month, share }) => ({ name, usd_per_month, share: share ?? null, share_usd: share == null ? null : round(usd_per_month * share, 2) }));
  const sumFile = file(project, "summary.json");
  let tokens = null;
  if (existsSync(sumFile)) {
    const t = JSON.parse(readFileSync(sumFile, "utf8")).tokens;
    tokens = { total: t?.total ?? null, api_price_usd: null, unpriced_models: [] };
    if (tokenPrices) {
      let usd = 0;
      for (const m of t?.by_model_harness ?? []) {
        const p = tokenPrices[m.model];
        const parts = [["input_tokens", "input"], ["output_tokens", "output"], ["cache_read_input_tokens", "cache_read"], ["cache_creation_input_tokens", "cache_write"]]
          .filter(([count]) => m[count]);
        if (!p || parts.some(([, price]) => typeof p[price] !== "number")) tokens.unpriced_models.push(m.model);
        else usd += parts.reduce((n, [count, price]) => n + m[count] * p[price], 0) / 1e6;
      }
      tokens.api_price_usd = round(usd, 2);
    }
    if (!t?.total || Object.values(t.total).every((v) => !v)) problems.push("telemetry/summary.json counts no tokens: check the paths in telemetry/rules.json");
  } else problems.push("no telemetry/summary.json: run telemetry.mjs run to count the agent's tokens");

  const paid = payments.reduce((n, p) => n + p.usd, 0);
  return {
    status: problems.length ? "INCOMPLETE" : "COMPLETE",
    used_by_this_video: Object.fromEntries(Object.entries(total).map(([k, v]) => [k, k === "unknown" ? v : round(v)])),
    failed_calls_not_counted: failed.length,
    by_provider: [...by.values()].map((b) => ({ ...b, usd: round(b.usd) })).sort((a, b) => b.usd - a.usd || (a.provider < b.provider ? -1 : 1)),
    covered_by_plans: [...plans.values()],
    plan_prices: planPrices,
    paid_in: { usd: round(paid), payments: payments.map(({ at, provider, usd, amount, currency, evidence }) => ({ at, provider, usd, ...(amount != null ? { amount, currency } : {}), evidence })) },
    balances, tokens, problems,
  };
}

const usd = (n) => `$${n.toFixed(2)}`;
export function render(a) {
  const t = a.used_by_this_video;
  const out = [
    `THIS VIDEO USED ${t.unknown ? "at least " : ""}${usd(t.usd)}${t.unknown ? `, plus ${t.unknown} item(s) of unknown price` : ""}   [${a.status}]`,
    `  billed ${usd(t.billed)}, computed from a price list ${usd(t.computed)}, estimated ${usd(t.estimate)}${t.waste ? `, of which wasted ${usd(t.waste)}` : ""}`,
    ...a.by_provider.map((b) => `  ${b.provider.padEnd(24)} ${usd(b.usd).padStart(9)}  ${b.rows} row(s)${b.unknown ? `, ${b.unknown} unknown` : ""}`),
    ...(a.failed_calls_not_counted ? [`  not counted: ${a.failed_calls_not_counted} failed call(s). Check the provider's bill, then: cost.mjs settle --id ledger:LINE`] : []),
    "", "COVERED BY PLANS (no extra cash)",
    ...(a.covered_by_plans.length ? a.covered_by_plans.map((p) => `  ${p.plan}: ${p.unit ? `${p.quantity} ${p.unit}` : `${p.rows} use(s), amount not measured`}`) : ["  none"]),
    ...a.plan_prices.map((p) => `  ${p.name}: ${usd(p.usd_per_month)} a month${p.share_usd == null ? "" : `, declared share ${usd(p.share_usd)}`}`),
    "", `PAID IN WHILE MAKING IT ${usd(a.paid_in.usd)} (cash flow; includes credit this video did not use)`,
    ...a.paid_in.payments.map((p) => `  ${p.at.slice(0, 10)} ${p.provider} ${usd(p.usd)}${p.currency ? ` (${p.amount} ${p.currency})` : ""}  ${p.evidence}`),
  ];
  if (a.balances.length) out.push("", "BALANCE CHECK", ...a.balances.map((b) => `  ${b.provider}: ${b.used ?? "unknown"} ${b.unit} used${b.used_usd == null ? "" : ` = ${usd(b.used_usd)}, rows say ${usd(b.logged_usd)}`}`));
  if (a.tokens?.total) {
    const x = a.tokens.total;
    out.push("", `AGENT TOKENS  written ${x.output_tokens}, read ${x.input_tokens + x.cache_read_input_tokens + x.cache_creation_input_tokens}` +
      (a.tokens.api_price_usd == null ? "" : `, ${usd(a.tokens.api_price_usd)} at API prices (not paid if a plan covers it)${a.tokens.unpriced_models.length ? `, without ${a.tokens.unpriced_models.join(", ")}` : ""}`));
  }
  if (a.problems.length) out.push("", "STILL MISSING", ...a.problems.map((p) => `  - ${p}`));
  return out.join("\n") + "\n";
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────
const SWITCHES = new Set(["unknown", "waste", "start", "stop", "strict", "json"]);
export function main(argv) {
  const [cmd, ...rest] = argv;
  const o = {};
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i].replace(/^--/, "");
    if (!rest[i].startsWith("--")) throw new Error(`unexpected argument: ${rest[i]}`);
    if (SWITCHES.has(k)) o[k] = true;
    else if (rest[i + 1] == null || rest[i + 1].startsWith("--")) throw new Error(`--${k} needs a value`);
    else o[k] = rest[++i];
  }
  if (cmd !== "report" && !commands[cmd]) throw new Error(`unknown command: ${cmd ?? "(none)"}. Known: ${[...Object.keys(commands), "report"].join(", ")}`);
  if (!o.project) throw new Error("--project is required");
  if (cmd !== "report") {
    process.stdout.write(JSON.stringify(commands[cmd](o)) + "\n");
    return 0;
  }
  const a = analyse(o.project, { takesDirs: takesOf(o), tokenPrices: o["token-prices"] ? JSON.parse(readFileSync(o["token-prices"], "utf8")) : null });
  process.stdout.write(o.json ? JSON.stringify(a, null, 2) + "\n" : render(a));
  return o.strict && a.status !== "COMPLETE" ? EXIT_INCOMPLETE : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`cost: ${e.message}\n`);
    process.exitCode = 1;
  }
}
