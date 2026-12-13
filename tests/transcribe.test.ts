import { describe, it, expect, vi } from "vitest";

vi.mock("@/config", () => ({ config: { logLevel: "silent", voice: { enabled: true, apiKey: "k", baseUrl: "https://x/v1", model: "whisper" } } }));

import { transcribe, isConfirmation, isCancellation } from "@/services/transcribe";

const cfg = { apiKey: "k", baseUrl: "https://x/v1", model: "whisper" };
const audio = Buffer.from("fake audio");
const reply = (body: any, ok = true) => vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => body })) as any;

describe("transcribing a voice note", () => {
  it("returns the text and sends the audio to the transcription endpoint with the key", async () => {
    const f = reply({ text: " buy 5000 of tesla " });
    expect(await transcribe(audio, "audio/ogg; codecs=opus", { fetch: f, cfg })).toBe("buy 5000 of tesla");
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://x/v1/audio/transcriptions");
    expect(init.headers.Authorization).toBe("Bearer k");
    expect((init.body as FormData).get("model")).toBe("whisper");
  });

  it("is null with no key, no audio, or audio too long to be a command", async () => {
    const f = reply({ text: "hi" });
    expect(await transcribe(audio, "audio/ogg", { fetch: f, cfg: { ...cfg, apiKey: "" } })).toBeNull();
    expect(await transcribe(Buffer.alloc(0), "audio/ogg", { fetch: f, cfg })).toBeNull();
    expect(await transcribe(Buffer.alloc(5 * 1024 * 1024), "audio/ogg", { fetch: f, cfg })).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it("is null when the service fails, is unreachable, or hears nothing", async () => {
    expect(await transcribe(audio, "audio/ogg", { fetch: reply({}, false), cfg })).toBeNull();
    expect(await transcribe(audio, "audio/ogg", { fetch: (async () => { throw new Error("down"); }) as any, cfg })).toBeNull();
    expect(await transcribe(audio, "audio/ogg", { fetch: reply({ text: "  " }), cfg })).toBeNull();
  });
});

describe("a voice note can never confirm an order", () => {
  it.each(["yes", "Yes.", "ok", "okay!", "go ahead", "do it", "abeg do am", "confirm"])("%j is only a yes", (t) => expect(isConfirmation(t)).toBe(true));
  it.each(["no", "cancel", "stop."])("%j is only a no", (t) => expect(isCancellation(t)).toBe(true));
  it.each(["buy 5000 of tesla", "yes buy tesla", "price of nvidia", "why is apple up"])("%j is a real request, not a bare yes or no", (t) => {
    expect(isConfirmation(t)).toBe(false);
    expect(isCancellation(t)).toBe(false);
  });
});
