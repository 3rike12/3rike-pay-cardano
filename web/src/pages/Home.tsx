import { useDocumentMeta } from "@/lib/useDocumentMeta";
import Landing from "@/signal/Landing";

export default function Home() {
  useDocumentMeta({
    title: "3rike Pay — send money and buy stocks the way you'd say it",
    description:
      "A wallet and a broker in one WhatsApp chat. Buy US stocks, send to any Nigerian bank, and top up by bank transfer, mobile money or crypto.",
  });

  return <Landing />;
}
