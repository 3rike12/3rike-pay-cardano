import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const cfg: any = vi.hoisted(() => ({ logLevel: "debug", logFormat: "json" }));
vi.mock("@/config", () => ({ config: cfg }));

import { createLogger, withLogContext, sanitize, maskPhone, newTraceId, currentLogContext } from "@/utils/logger";
import { counter, histogram, renderMetrics, resetMetrics } from "@/utils/metrics";

let lines: string[];
beforeEach(() => {
  lines = [];
  cfg.logFormat = "json";
  vi.spyOn(console, "log").mockImplementation((l: string) => void lines.push(l));
  vi.spyOn(console, "warn").mockImplementation((l: string) => void lines.push(l));
  vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(l));
});
afterEach(() => vi.restoreAllMocks());

describe("structured logging", () => {
  it("writes one JSON object per line with the level, service, message and data", () => {
    createLogger("svc").info("hello", { a: 1 });
    const o = JSON.parse(lines[0]);
    expect(o).toMatchObject({ level: "info", service: "svc", msg: "hello", data: { a: 1 } });
    expect(typeof o.ts).toBe("string");
  });

  it("keeps the readable single line in pretty mode", () => {
    cfg.logFormat = "pretty";
    createLogger("svc").warn("careful", { a: 1 });
    expect(lines[0]).toMatch(/^\[.+\] WARN \[svc\] careful \{"a":1\}$/);
  });

  it("puts the trace id on every line written inside withLogContext, however deep", async () => {
    const log = createLogger("svc");
    await withLogContext({ traceId: "t1", user: "****2901" }, async () => {
      log.info("one");
      await new Promise((r) => setTimeout(r, 1));
      log.info("two");
    });
    log.info("outside");
    const [a, b, c] = lines.map((l) => JSON.parse(l));
    expect(a).toMatchObject({ traceId: "t1", user: "****2901" });
    expect(b.traceId).toBe("t1");
    expect(c.traceId).toBeUndefined();
  });

  it("nested contexts add to the outer one", () => {
    withLogContext({ traceId: "t" }, () => withLogContext({ order: "o1" }, () => expect(currentLogContext()).toEqual({ traceId: "t", order: "o1" })));
  });

  it("hides secrets and masks phone numbers, whatever the caller passes", () => {
    createLogger("svc").info("x", { apiKey: "sk-123", headers: { authorization: "Bearer abc" }, phone: "2349167582901", note: "ok", pin: "1234", nested: { privateKey: "0xabc" } });
    const out = lines[0];
    expect(out).not.toContain("sk-123");
    expect(out).not.toContain("Bearer abc");
    expect(out).not.toContain("2349167582901");
    expect(out).not.toContain("1234");
    expect(out).not.toContain("0xabc");
    expect(out).toContain("****2901");
    expect(out).toContain('"note":"ok"');
  });

  it("writes errors as message and stack, bigints as text, and survives deep data", () => {
    const deep: any = { l1: { l2: { l3: { l4: { l5: 1 } } } } };
    const s = sanitize({ err: new Error("boom"), n: 5n, deep }) as any;
    expect(s.err.message).toBe("boom");
    expect(s.n).toBe("5");
    expect(JSON.stringify(s.deep)).toContain("[…]");
  });

  it("does not hide ordinary words that merely contain a secret-looking word, and keeps booleans and numbers", () => {
    const s = sanitize({ pinned: true, tokenCount: 5, state: "ok", shipping: "DHL", footprint: "small", tokenAddress: "0xabc", userPin: "9", accessToken: "t", token: "t2" }) as any;
    expect(s.state).toBe("ok");
    expect(s.shipping).toBe("DHL");
    expect(s.footprint).toBe("small");
    expect(s.tokenAddress).toBe("0xabc");
    expect(s.userPin).toBe("[redacted]");
    expect(s.accessToken).toBe("[redacted]");
    expect(s.token).toBe("[redacted]");
    expect(s.pinned).toBe(true);
    expect(s.tokenCount).toBe(5);
  });

  it("mask and trace helpers", () => {
    expect(maskPhone("+234 916 758 2901")).toBe("****2901");
    expect(maskPhone("")).toBe("****");
    expect(newTraceId()).not.toBe(newTraceId());
  });

  it("stays silent below the configured level", () => {
    cfg.logLevel = "warn";
    createLogger("svc").info("nope");
    cfg.logLevel = "debug";
    expect(lines).toEqual([]);
  });
});

describe("metrics", () => {
  beforeEach(() => resetMetrics());

  it("counts by label and renders in the Prometheus text format", () => {
    const c = counter("test_events_total", "Events.");
    c.inc({ result: "ok" });
    c.inc({ result: "ok" });
    c.inc({ result: "error" }, 3);
    const out = renderMetrics();
    expect(out).toContain("# TYPE threerike_test_events_total counter");
    expect(out).toContain('threerike_test_events_total{result="ok"} 2');
    expect(out).toContain('threerike_test_events_total{result="error"} 3');
    expect(out).toContain("threerike_process_uptime_seconds");
  });

  it("times work, including work that throws, into cumulative buckets", async () => {
    const h = histogram("test_seconds", "Time.", [0.01, 1]);
    await h.time({ k: "a" }, async () => "fine");
    await expect(h.time({ k: "a" }, async () => { throw new Error("x"); })).rejects.toThrow("x");
    const out = renderMetrics();
    expect(out).toContain('threerike_test_seconds_bucket{k="a",le="1"} 2');
    expect(out).toContain('threerike_test_seconds_bucket{k="a",le="+Inf"} 2');
    expect(out).toContain('threerike_test_seconds_count{k="a"} 2');
  });

  it("stops adding series when a label is fed something unbounded, and never throws", () => {
    const c = counter("test_unbounded_total", "x");
    for (let i = 0; i < 500; i++) c.inc({ id: String(i) });
    const lines = renderMetrics().split("\n").filter((l) => l.startsWith("threerike_test_unbounded_total{"));
    expect(lines.length).toBe(200);
  });

  it("escapes label values", () => {
    counter("test_escape_total", "x").inc({ r: 'a"b\\c' });
    expect(renderMetrics()).toContain('r="a\\"b\\\\c"');
  });
});
