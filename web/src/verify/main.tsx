import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ConcordiumVerificationWebUI, resetSDK } from "@concordium/verification-web-ui";
import "@concordium/verification-web-ui/styles";
import "@/styles/pay.css";

// Opened from the link the bot sends ("verify me"). The person scans a QR code with the
// Concordium ID app, which makes a zero-knowledge proof on their phone that they are an adult.
// Only the proof reaches us: no document and no date of birth.

type Session = { network: "testnet" | "mainnet"; walletConnectProjectId: string; requiredAge: number; verified: boolean };
// ready: not connected yet. connected: the app is paired, ready to send (or send again). waiting: the request is in the app.
// working: our server is checking the proof. recheck: the app answered but the check failed, so it can be run again.
type Step = "loading" | "ready" | "connected" | "waiting" | "working" | "recheck" | "done" | "failed" | "expired";

// How long to wait for the phone to answer before giving up (the person has to open the app and approve).
const APPROVAL_TIMEOUT_MS = 3 * 60 * 1000;
const log = (...a: unknown[]) => console.info("[verify]", ...a);

// The SDK opens its own "Verification in Progress" popup just AFTER it reports a connection, which would sit on top of our
// buttons. Close it now and again shortly after, once the SDK has opened it.
const closeSdkPopup = () => {
  const close = () => {
    try {
      ConcordiumVerificationWebUI.closeModal();
    } catch {
      /* nothing open */
    }
  };
  close();
  for (const ms of [150, 500, 1200]) setTimeout(close, ms);
};

const apiBase = (window as any).PAY_CONFIG?.apiBase || "";
const token = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "");
const url = (path: string) => `${apiBase}/api/concordium/session/${encodeURIComponent(token)}${path}`;

async function post(path: string, body: unknown) {
  const res = await fetch(url(path), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, status: res.status, json: await res.json().catch(() => ({})) };
}

function VerifyPage() {
  const [session, setSession] = useState<Session | null>(null);
  const [step, setStep] = useState<Step>("loading");
  const [message, setMessage] = useState("");
  const sdkRef = useRef<ConcordiumVerificationWebUI | null>(null);
  const topicRef = useRef<string | null>(null); // the paired app; the connection event can arrive twice, so it is stored once
  const requestRef = useRef<{ id: string; request: unknown } | null>(null);
  const presentationRef = useRef<unknown>(null); // the app's answer, kept so the check can be run again without the phone
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopTimer = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  };

  useEffect(() => {
    fetch(url(""))
      .then(async (res) => {
        if (res.status === 410) return setStep("expired");
        if (!res.ok) throw new Error();
        const s: Session = await res.json();
        setSession(s);
        setStep(s.verified ? "done" : "ready");
      })
      .catch(() => {
        setMessage("We couldn't load this page. Please try the link again.");
        setStep("failed");
      });
  }, []);

  // Our server checks the app's proof against the request it stored. Can be run again on the same proof.
  const check = useCallback(async () => {
    setMessage("");
    setStep("working");
    try {
      const out = await post("/verify", { id: requestRef.current?.id, presentation: presentationRef.current });
      log("check finished", out.status, out.json);
      if (out.ok && out.json.verified) {
        await sdkRef.current?.showSuccessState().catch(() => undefined);
        setStep("done");
      } else {
        await sdkRef.current?.showErrorState().catch(() => undefined);
        setMessage("The app approved, but we couldn't confirm it yet. Press Check again.");
        setStep("recheck");
      }
    } catch (err) {
      log("check failed", err);
      setMessage("The app approved, but we couldn't reach the checker. Press Check again.");
      setStep("recheck");
    }
  }, []);

  // The wallet connected (pairing), or the phone answered (proof).
  useEffect(() => {
    if (!session) return;
    const onEvent = (e: Event) => {
      const { type, data } = (e as CustomEvent).detail || {};
      if (type === "session_approved" || type === "active_session") {
        // session_approved: a new pairing. active_session: the person chose "Continue" on a pairing this browser remembered.
        if (topicRef.current === data?.topic) return log("ignoring a repeated connection event");
        topicRef.current = data?.topic ?? null;
        log(type, "wallet connected; methods the app approved:", JSON.stringify(data?.namespaces?.ccd?.methods ?? data?.namespaces), "chains:", JSON.stringify(data?.namespaces?.ccd?.chains));
        closeSdkPopup();
        setMessage("");
        setStep("connected");
      } else if (type === "presentation_received") {
        stopTimer();
        log("proof received from the app, checking it");
        presentationRef.current = data;
        void check();
      } else if (type === "error") {
        stopTimer();
        log("error from the wallet connection", data?.message, data?.error?.message ?? data?.error);
        setMessage("The request didn't go through. Press Send request to try again.");
        setStep(topicRef.current ? "connected" : "ready");
      }
    };
    window.addEventListener("verification-web-ui-event", onEvent);
    return () => window.removeEventListener("verification-web-ui-event", onEvent);
  }, [session, check]);

  // Button 1: pair with the Concordium ID app (QR code or the app link).
  const connect = useCallback(async () => {
    if (!session) return;
    setMessage("");
    setStep("ready");
    topicRef.current = null;
    requestRef.current = null;
    presentationRef.current = null;
    resetSDK();
    sdkRef.current = new ConcordiumVerificationWebUI({
      network: session.network,
      projectId: session.walletConnectProjectId,
      metadata: { name: "3rike Pay", description: "Confirm you're an adult", url: location.origin, icons: [`${location.origin}/mark.png`] },
    });
    await sdkRef.current.renderUIModals(() => undefined);
  }, [session]);

  // Button 2: ask our server for a fresh request (it decides what is asked) and send it to the paired app.
  // Can be pressed again as often as needed; the pairing stays.
  const sendRequest = useCallback(async () => {
    if (!topicRef.current) return;
    stopTimer();
    setMessage("");
    presentationRef.current = null;
    setStep("waiting");
    try {
      const out = await post("/request", { connectionId: topicRef.current });
      if (!out.ok) throw new Error(out.json?.error || "request");
      requestRef.current = out.json;
      log("request created, waiting for approval in the app");
      timerRef.current = setTimeout(() => {
        log("no answer from the app");
        setMessage("Nothing came back from the app. Open the Concordium ID app, then press Send request again.");
        setStep("connected");
      }, APPROVAL_TIMEOUT_MS);
      await sdkRef.current?.sendPresentationRequest(out.json.request, topicRef.current);
    } catch (err: any) {
      stopTimer();
      log("sending failed", err);
      // Say which part failed and why, so it can be reported: our server (request) or the connection to the app (send).
      const why = String(err?.message || err || "").slice(0, 160);
      const where = requestRef.current ? "sending it to the app" : "asking our server for it";
      setMessage(`We couldn't send the request (${where}: ${why}). Press Connect again, then Send request.`);
      setStep("connected");
    }
  }, []);

  // How these look lives in pay.css (the .verify block), shared with the pay page.
  const btn = "v-btn";
  const ghost = "v-btn v-ghost";

  return (
    <main className="verify">
      <div className="brand"><img src="/mark.png" alt="" /><span>3rike Pay</span></div>
      <h1>Confirm you're an adult</h1>
      {step === "loading" && <p>One moment…</p>}
      {step === "expired" && <p>This link has expired. Send <b>verify me</b> to the bot on WhatsApp for a new one.</p>}
      {step === "failed" && <p role="alert" className="v-alert">{message}</p>}
      {session && ["ready", "connected", "waiting", "working", "recheck"].includes(step) && (
        <>
          <p>
            Use the Concordium ID app to prove you're {session.requiredAge} or older. Your documents and birth date stay on your phone; we only learn that you passed.
          </p>
          {message && <p role="alert" className="v-alert">{message}</p>}
          <ol className="v-steps">
            <li>Connect your Concordium ID app{topicRef.current ? " ✅" : ""}</li>
            <li>Send the request, then approve it in the app</li>
          </ol>
          <button onClick={connect} className={topicRef.current ? ghost : btn}>
            {topicRef.current ? "Connect again" : "1. Connect the app"}
          </button>
          <button onClick={sendRequest} disabled={!topicRef.current || step === "working"} className={btn} style={{ opacity: topicRef.current ? 1 : 0.4 }}>
            {step === "waiting" ? "2. Send request again" : "2. Send request"}
          </button>
          {step === "recheck" && (
            <button onClick={check} className={btn}>
              Check again
            </button>
          )}
          {step === "waiting" && (
            <>
              <p>Open your Concordium ID app and approve the request. It can take a few seconds to show up.</p>
              <a href="concordiumid://" className={`${ghost} v-block`}>
                Open the Concordium ID app
              </a>
            </>
          )}
          {step === "working" && <p>Checking your proof…</p>}
        </>
      )}
      {step === "done" && <p className="v-done">✅ You're verified. You can go back to WhatsApp.</p>}
    </main>
  );
}

createRoot(document.getElementById("verify-root")!).render(
  <StrictMode>
    <VerifyPage />
  </StrictMode>,
);
