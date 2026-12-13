// ============================================
// Metrics: counts and timings, kept in memory and read by a scraper at GET /metrics (Prometheus text format).
//
// Rules that keep this safe and cheap:
//   - Labels are a SMALL fixed set of words (a state, a result, an intent name). Never an id, a phone number, an
//     amount or any text a person wrote: every distinct label value is a series that lives for the life of the process.
//   - Recording a metric never throws and never waits, so it can sit on any code path.
// ============================================

type Labels = Record<string, string>;

const labelKey = (labels: Labels = {}) =>
  Object.keys(labels).sort().map((k) => `${k}="${String(labels[k]).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ").slice(0, 60)}"`).join(",");

/** More than this many label sets on one metric means a label is being fed something unbounded: drop new ones. */
const MAX_SERIES = 200;

interface Counter {
  inc(labels?: Labels, by?: number): void;
}
interface Histogram {
  observe(labels: Labels | undefined, value: number): void;
  /** Time `fn` and record how long it took, whether it returns or throws. */
  time<T>(labels: Labels | undefined, fn: () => Promise<T>): Promise<T>;
}

const counters = new Map<string, { help: string; series: Map<string, number> }>();
const histograms = new Map<string, { help: string; buckets: number[]; series: Map<string, { counts: number[]; sum: number; count: number }> }>();

const prefixed = (name: string) => `threerike_${name}`;

export function counter(name: string, help: string): Counter {
  const n = prefixed(name);
  if (!counters.has(n)) counters.set(n, { help, series: new Map() });
  const m = counters.get(n)!;
  return {
    inc(labels, by = 1) {
      try {
        const k = labelKey(labels);
        if (!m.series.has(k) && m.series.size >= MAX_SERIES) return;
        m.series.set(k, (m.series.get(k) ?? 0) + by);
      } catch {
        /* a metric must never break the work it measures */
      }
    },
  };
}

export const SECONDS_BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

export function histogram(name: string, help: string, buckets: number[] = SECONDS_BUCKETS): Histogram {
  const n = prefixed(name);
  if (!histograms.has(n)) histograms.set(n, { help, buckets, series: new Map() });
  const m = histograms.get(n)!;
  const observe = (labels: Labels | undefined, value: number) => {
    try {
      const k = labelKey(labels);
      let s = m.series.get(k);
      if (!s) {
        if (m.series.size >= MAX_SERIES) return;
        s = { counts: new Array(m.buckets.length).fill(0), sum: 0, count: 0 };
        m.series.set(k, s);
      }
      m.buckets.forEach((b, i) => {
        if (value <= b) s!.counts[i]++;
      });
      s.sum += value;
      s.count++;
    } catch {
      /* see above */
    }
  };
  return {
    observe,
    async time(labels, fn) {
      const start = process.hrtime.bigint();
      try {
        return await fn();
      } finally {
        observe(labels, Number(process.hrtime.bigint() - start) / 1e9);
      }
    },
  };
}

const withLabels = (k: string, extra = "") => {
  const all = [k, extra].filter(Boolean).join(",");
  return all ? `{${all}}` : "";
};

/** Everything recorded so far, in the Prometheus text format, plus a few process gauges. */
export function renderMetrics(): string {
  const out: string[] = [];
  for (const [name, m] of counters) {
    out.push(`# HELP ${name} ${m.help}`, `# TYPE ${name} counter`);
    if (m.series.size === 0) out.push(`${name} 0`);
    for (const [k, v] of m.series) out.push(`${name}${withLabels(k)} ${v}`);
  }
  for (const [name, m] of histograms) {
    out.push(`# HELP ${name} ${m.help}`, `# TYPE ${name} histogram`);
    for (const [k, s] of m.series) {
      m.buckets.forEach((b, i) => out.push(`${name}_bucket${withLabels(k, `le="${b}"`)} ${s.counts[i]}`));
      out.push(`${name}_bucket${withLabels(k, 'le="+Inf"')} ${s.count}`, `${name}_sum${withLabels(k)} ${s.sum}`, `${name}_count${withLabels(k)} ${s.count}`);
    }
  }
  const mem = process.memoryUsage();
  out.push(
    "# TYPE threerike_process_uptime_seconds gauge", `threerike_process_uptime_seconds ${Math.round(process.uptime())}`,
    "# TYPE threerike_process_resident_memory_bytes gauge", `threerike_process_resident_memory_bytes ${mem.rss}`,
  );
  return out.join("\n") + "\n";
}

export interface MetricsSnapshot {
  uptimeSeconds: number;
  memoryBytes: number;
  counters: Array<{ name: string; help: string; series: Array<{ labels: Labels; value: number }> }>;
  histograms: Array<{ name: string; help: string; series: Array<{ labels: Labels; count: number; sum: number; average: number }> }>;
}

const parseLabels = (key: string): Labels => {
  const out: Labels = {};
  for (const m of key.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) out[m[1]] = m[2].replace(/\\(.)/g, "$1");
  return out;
};

/** Everything recorded so far, as plain data (for the admin dashboard). */
export function snapshotMetrics(): MetricsSnapshot {
  return {
    uptimeSeconds: Math.round(process.uptime()),
    memoryBytes: process.memoryUsage().rss,
    counters: [...counters].map(([name, m]) => ({ name, help: m.help, series: [...m.series].map(([k, value]) => ({ labels: parseLabels(k), value })) })),
    histograms: [...histograms].map(([name, m]) => ({
      name,
      help: m.help,
      series: [...m.series].map(([k, s]) => ({ labels: parseLabels(k), count: s.count, sum: s.sum, average: s.count ? s.sum / s.count : 0 })),
    })),
  };
}

/**
 * Read the text /metrics serves back into a snapshot. This is how the admin service, a separate process, gets the
 * numbers: it asks the API for the text and parses it here. Lines it does not understand are skipped.
 */
export function parseMetricsText(text: string): MetricsSnapshot {
  const types = new Map<string, string>();
  const counterSeries = new Map<string, Map<string, { labels: Labels; value: number }>>();
  const sums = new Map<string, Map<string, { labels: Labels; sum: number; count: number }>>();
  const helps = new Map<string, string>();
  let uptimeSeconds = 0;
  let memoryBytes = 0;

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const meta = /^# (HELP|TYPE) (\S+) (.*)$/.exec(line);
    if (meta) {
      (meta[1] === "TYPE" ? types : helps).set(meta[2], meta[3]);
      continue;
    }
    if (line.startsWith("#")) continue;
    const m = /^([a-zA-Z_:][\w:]*)(?:\{(.*)\})?\s+(-?[\d.eE+-]+|NaN|[+-]Inf)$/.exec(line);
    if (!m) continue;
    const [, name, labelText = "", rawValue] = m;
    const value = Number(rawValue);
    if (!Number.isFinite(value)) continue;
    if (name === "threerike_process_uptime_seconds") uptimeSeconds = value;
    else if (name === "threerike_process_resident_memory_bytes") memoryBytes = value;
    else if (types.get(name) === "counter") {
      const k = labelText;
      if (!counterSeries.has(name)) counterSeries.set(name, new Map());
      counterSeries.get(name)!.set(k, { labels: parseLabels(k), value });
    } else if (name.endsWith("_sum") || name.endsWith("_count")) {
      const base = name.replace(/_(sum|count)$/, "");
      if (types.get(base) !== "histogram") continue;
      if (!sums.has(base)) sums.set(base, new Map());
      const row = sums.get(base)!.get(labelText) ?? { labels: parseLabels(labelText), sum: 0, count: 0 };
      if (name.endsWith("_sum")) row.sum = value;
      else row.count = value;
      sums.get(base)!.set(labelText, row);
    }
  }

  return {
    uptimeSeconds,
    memoryBytes,
    counters: [...counterSeries].map(([name, rows]) => ({ name, help: helps.get(name) ?? "", series: [...rows.values()] })),
    histograms: [...sums].map(([name, rows]) => ({
      name,
      help: helps.get(name) ?? "",
      series: [...rows.values()].map((r) => ({ labels: r.labels, count: r.count, sum: r.sum, average: r.count ? r.sum / r.count : 0 })),
    })),
  };
}

/** Test hook: forget everything recorded. */
export function resetMetrics() {
  for (const m of counters.values()) m.series.clear();
  for (const m of histograms.values()) m.series.clear();
}

// ---- The metrics the app records. Defined once, here, so the names are in one place. ----
export const metrics = {
  messages: counter("messages_total", "WhatsApp messages handled, by outcome (ok or error)."),
  messageSeconds: histogram("message_seconds", "Time to handle one WhatsApp message."),
  intent: counter("intent_total", "How the intent engine read a stock message: understood, not_stocks, undecided (fell back to patterns), error."),
  intentSeconds: histogram("intent_seconds", "Time the intent model took to answer."),
  llm: counter("llm_requests_total", "Language-model requests, by result (ok or error)."),
  llmSeconds: histogram("llm_seconds", "Language-model request time."),
  stockOrders: counter("stock_orders_total", "Stock orders that reached a final state, by side and state."),
  stockRefusals: counter("stock_refusals_total", "Stock orders or wallet moves refused before any money moved, by reason."),
  walletFunds: counter("stock_wallet_funds_total", "Moves from a business wallet into the stocks wallet, by result."),
  walletFundedUsd: counter("stock_wallet_funded_usd_total", "Dollars moved into stock wallets."),
  webhooks: counter("webhooks_total", "Incoming webhooks, by provider."),
};
