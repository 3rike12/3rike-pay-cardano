import { config } from "@/config";
import { createLogger } from "@/utils/logger";

const logger = createLogger("transcribe");

// ============================================
// Voice notes to text
//
// A voice note is turned into text and then handled exactly like a typed message: same parsing, same confirm step, same
// limits. Two rules keep it safe:
//   - A voice note can never CONFIRM an order. "Yes" has to be typed (see `isConfirmation`), because a misheard word must
//     never move money.
//   - The audio is sent to the transcription service and not kept. Nothing is logged but its length and the outcome.
// ============================================

/** A hint that helps the model with the words people actually use here: Nigerian English, Pidgin, and stock names. */
const PROMPT =
  "A Nigerian customer talking to a money app, in English or Pidgin, Yoruba or Hausa. Words: naira, buy, sell, send, balance, price of, why is, watch, my stocks, Tesla, Nvidia, Apple, Microsoft, Amazon, Meta, TSLA, NVDA, AAPL.";

export interface TranscribeDeps {
  fetch?: typeof fetch;
  cfg?: { apiKey: string; baseUrl: string; model: string };
}

/** The text of a voice note, or null when it cannot be read (no key, too long, unclear, service down). */
export async function transcribe(audio: Buffer, mimeType: string, deps: TranscribeDeps = {}): Promise<string | null> {
  const cfg = deps.cfg ?? config.voice;
  if (!cfg.apiKey) return null;
  if (audio.length === 0 || audio.length > 4 * 1024 * 1024) return null; // about a few minutes of speech; anything longer is not a command
  const form = new FormData();
  const ext = /mp4|m4a/.test(mimeType) ? "m4a" : /mpeg|mp3/.test(mimeType) ? "mp3" : /wav/.test(mimeType) ? "wav" : "ogg";
  form.append("file", new Blob([audio], { type: mimeType || "audio/ogg" }), `voice.${ext}`);
  form.append("model", cfg.model);
  form.append("response_format", "json");
  form.append("temperature", "0");
  form.append("prompt", PROMPT);
  try {
    const res = await (deps.fetch ?? fetch)(`${cfg.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      logger.warn("Transcription failed", { status: res.status, bytes: audio.length });
      return null;
    }
    const body: any = await res.json();
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    return text.length > 0 && text.length <= 600 ? text : null;
  } catch (error: any) {
    logger.warn("Transcription could not be reached", { error: error?.message, bytes: audio.length });
    return null;
  }
}

const CONFIRM = /^(y|yes|yeah|yep|yup|ok|okay|sure|confirm|go ahead|do it|proceed|abeg do am|e dey okay|correct)[\s.!,]*$/i;
const CANCEL = /^(n|no|nope|cancel|stop|abort)[\s.!,]*$/i;

/** True when a transcript is only a yes. Such a message is not acted on: they are asked to type it. */
export const isConfirmation = (text: string): boolean => CONFIRM.test(text.trim());
export const isCancellation = (text: string): boolean => CANCEL.test(text.trim());
