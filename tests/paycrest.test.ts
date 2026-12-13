import { describe, it, expect } from "vitest";
import { createHmac } from "crypto";
import { buildPaycrestKyc, mapPaycrestEvent, verifyPaycrestSignature } from "@/services/paycrest";

const sign = (body: string, secret: string) => createHmac("sha256", secret).update(body).digest("hex");

describe("verifyPaycrestSignature", () => {
  const body = Buffer.from('{"event":"payment_order.settled","data":{"id":"o1"}}');

  it("accepts the HMAC-SHA256 hex of the raw body", () => {
    expect(verifyPaycrestSignature(body, sign(body.toString(), "s3cret"), "s3cret")).toBe(true);
  });
  it("trims and lower-cases the header, and trims the secret", () => {
    expect(verifyPaycrestSignature(body, `  ${sign(body.toString(), "s3cret").toUpperCase()} `, "  s3cret\n")).toBe(true);
  });
  it("rejects a different secret, a changed body, a short or missing header, and an empty secret", () => {
    const good = sign(body.toString(), "s3cret");
    expect(verifyPaycrestSignature(body, sign(body.toString(), "other"), "s3cret")).toBe(false);
    expect(verifyPaycrestSignature(Buffer.from(body.toString() + " "), good, "s3cret")).toBe(false);
    expect(verifyPaycrestSignature(body, good.slice(0, 10), "s3cret")).toBe(false);
    expect(verifyPaycrestSignature(body, undefined, "s3cret")).toBe(false);
    expect(verifyPaycrestSignature(body, good, "")).toBe(false);
  });
  it("needs the raw bytes: a re-serialised body does not verify", () => {
    const pretty = Buffer.from(JSON.stringify(JSON.parse(body.toString()), null, 2));
    expect(verifyPaycrestSignature(pretty, sign(body.toString(), "s3cret"), "s3cret")).toBe(false);
  });
});

describe("mapPaycrestEvent", () => {
  it("maps the on-ramp lifecycle onto the shared states", () => {
    expect(mapPaycrestEvent("payment_order.pending")).toBe("awaiting_funds");
    expect(mapPaycrestEvent("payment_order.validated")).toBe("processing");
    expect(mapPaycrestEvent("payment_order.settling")).toBe("processing");
    expect(mapPaycrestEvent("payment_order.settled")).toBe("settled");
    expect(mapPaycrestEvent("payment_order.refunded")).toBe("refunded");
    expect(mapPaycrestEvent("payment_order.expired")).toBe("expired");
  });
  it("does not treat a compliance hold or an unknown event as a state change", () => {
    expect(mapPaycrestEvent("payment_order.compliance_hold")).toBeNull();
    expect(mapPaycrestEvent("something.else")).toBeNull();
  });
});

describe("buildPaycrestKyc", () => {
  const now = new Date("2026-11-29T00:00:00Z");
  const base = { firstName: "Ada", lastName: "Obi", birthDate: "1990-04-12", bvn: "22212345678" };

  it("builds a BVN person block", () => {
    const r = buildPaycrestKyc(base, now);
    expect(r).toEqual({
      ok: true,
      kyc: { entityType: "person", personDetails: { fullName: "Ada Obi", birthDate: "1990-04-12", idDocument: { type: "BVN", number: "22212345678", issuerCountry: "NG" } } },
    });
  });
  it("sends a NIN as nationalID, and prefers a BVN when both exist", () => {
    const nin = buildPaycrestKyc({ ...base, bvn: null, nin: "11122233344" }, now);
    expect(nin.ok && nin.kyc.personDetails.idDocument).toEqual({ type: "nationalID", number: "11122233344", issuerCountry: "NG" });
    const both = buildPaycrestKyc({ ...base, nin: "11122233344" }, now);
    expect(both.ok && both.kyc.personDetails.idDocument.type).toBe("BVN");
  });
  it("falls back to the user's display name", () => {
    const r = buildPaycrestKyc({ ...base, firstName: null, lastName: null, fallbackName: "Ada Obi" }, now);
    expect(r.ok && r.kyc.personDetails.fullName).toBe("Ada Obi");
  });
  it("names everything that is missing", () => {
    expect(buildPaycrestKyc({}, now)).toEqual({ ok: false, missing: ["fullName", "birthDate", "idNumber"] });
    expect(buildPaycrestKyc({ ...base, bvn: "123" }, now)).toEqual({ ok: false, missing: ["idNumber"] });
    expect(buildPaycrestKyc({ ...base, birthDate: "12/04/1990" }, now)).toEqual({ ok: false, missing: ["birthDate"] });
  });
  it("refuses someone under 18 (Paycrest would), and accepts someone turning 18 today", () => {
    expect(buildPaycrestKyc({ ...base, birthDate: "2010-01-01" }, now)).toEqual({ ok: false, missing: ["adult"] });
    expect(buildPaycrestKyc({ ...base, birthDate: "2008-11-29" }, now).ok).toBe(true);
    expect(buildPaycrestKyc({ ...base, birthDate: "2008-11-30" }, now)).toEqual({ ok: false, missing: ["adult"] });
  });
});

describe("buildPaycrestKyc for other corridors", () => {
  const now = new Date("2026-11-29T00:00:00Z");
  const person = { firstName: "Wanjiru", lastName: "Kamau", birthDate: "1992-02-02" };
  const doc = { type: "nationalID", number: "12345678", issuerCountry: "ke" };

  it("Kenya needs an ID document and a Kenyan mobile, and normalises the number", () => {
    const r = buildPaycrestKyc({ ...person, currency: "KES", idDocument: doc, phone: "254 712 345 678" }, now);
    expect(r.ok && r.kyc.personDetails).toMatchObject({ idDocument: { type: "nationalID", number: "12345678", issuerCountry: "KE" }, contact: { phoneE164: "+254712345678" } });
    expect(buildPaycrestKyc({ ...person, currency: "KES", idDocument: doc }, now)).toEqual({ ok: false, missing: ["phone"] });
    expect(buildPaycrestKyc({ ...person, currency: "KES", idDocument: doc, phone: "+254512345678" }, now)).toEqual({ ok: false, missing: ["phone"] });
    expect(buildPaycrestKyc({ ...person, currency: "KES", phone: "+254712345678" }, now)).toEqual({ ok: false, missing: ["idDocument"] });
  });
  it("any other corridor takes the client's document, and ignores a stored BVN", () => {
    const r = buildPaycrestKyc({ ...person, currency: "GHS", idDocument: { type: "passport", number: "G1234567", issuerCountry: "GH" }, bvn: "22212345678" }, now);
    expect(r.ok && r.kyc.personDetails.idDocument).toEqual({ type: "passport", number: "G1234567", issuerCountry: "GH" });
    expect(r.ok && r.kyc.personDetails.contact).toBeUndefined();
    expect(buildPaycrestKyc({ ...person, currency: "GHS", bvn: "22212345678" }, now)).toEqual({ ok: false, missing: ["idDocument"] });
  });
  it("refuses a document type Paycrest does not list, or a malformed country", () => {
    expect(buildPaycrestKyc({ ...person, currency: "UGX", idDocument: { type: "BVN", number: "12345678901", issuerCountry: "UG" } }, now)).toEqual({ ok: false, missing: ["idDocument"] });
    expect(buildPaycrestKyc({ ...person, currency: "UGX", idDocument: { type: "passport", number: "P1234567", issuerCountry: "UGA" } }, now)).toEqual({ ok: false, missing: ["idDocument"] });
  });
});
