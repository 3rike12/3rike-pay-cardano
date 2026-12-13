import { describe, it, expect, vi, beforeEach } from "vitest";

const rows = new Map<string, { phone: string; lastInboundAt: Date }>();
vi.mock("@/db/prisma", () => ({
  prisma: {
    whatsAppContact: {
      findUnique: async ({ where }: any) => rows.get(where.phone) ?? null,
      upsert: async ({ where, create, update }: any) => {
        const prev = rows.get(where.phone);
        rows.set(where.phone, prev ? { ...prev, ...update } : create);
      },
    },
  },
}));

import { canSendFreeForm, markInbound, WINDOW_MS } from "@/services/whatsappWindow";
import { deliverGiftCard } from "@/services/giftDelivery";

const NOW = 1_800_000_000_000;
const png = Buffer.from("png");
const args = (phone = "08099990000") => ({ phone, png, caption: "hi", templateName: "stock_gift", templateParams: ["Ada", "2", "Tesla"], now: NOW });

function fakeWa(over: Partial<Record<string, any>> = {}) {
  const calls: string[] = [];
  return {
    calls,
    uploadMedia: async () => (calls.push("upload"), "media1"),
    sendImageMessage: vi.fn(async () => (calls.push("image"), true)),
    sendImageTemplate: vi.fn(async () => (calls.push("template"), true)),
    ...over,
  } as any;
}

beforeEach(() => rows.clear());

describe("the 24-hour window", () => {
  it("is closed for someone who never messaged us", async () => {
    expect(await canSendFreeForm("08099990000", NOW)).toBe(false);
  });
  it("is open right after they message, and closes after a day", async () => {
    await markInbound("+2348099990000", new Date(NOW - 60_000));
    expect(await canSendFreeForm("08099990000", NOW)).toBe(true);
    expect(await canSendFreeForm("08099990000", NOW - 60_000 + WINDOW_MS + 1)).toBe(false);
  });
});

describe("delivering the gift card", () => {
  it("a first-time person gets the template, with the picture on top", async () => {
    const wa = fakeWa();
    expect(await deliverGiftCard(wa, args())).toBe(true);
    expect(wa.calls).toEqual(["upload", "template"]);
    expect(wa.sendImageTemplate).toHaveBeenCalledWith("08099990000", "stock_gift", "media1", ["Ada", "2", "Tesla"]);
  });
  it("someone who messaged us in the last day gets the normal picture", async () => {
    await markInbound("08099990000", new Date(NOW - 3_600_000));
    const wa = fakeWa();
    expect(await deliverGiftCard(wa, args())).toBe(true);
    expect(wa.calls).toEqual(["upload", "image"]);
  });
  it("falls back to the template when the window closed after our check", async () => {
    await markInbound("08099990000", new Date(NOW - 3_600_000));
    const wa = fakeWa({ sendImageMessage: vi.fn(async () => false) });
    expect(await deliverGiftCard(wa, args())).toBe(true);
    expect(wa.sendImageTemplate).toHaveBeenCalled();
  });
  it("says false when neither is accepted, so the caller sends text", async () => {
    const wa = fakeWa({ sendImageTemplate: vi.fn(async () => false) });
    expect(await deliverGiftCard(wa, args())).toBe(false);
  });
});
