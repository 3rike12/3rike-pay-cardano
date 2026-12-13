import { useDocumentMeta } from "@/lib/useDocumentMeta";
import BusinessPage from "@/signal/BusinessPage";

export default function Business() {
  useDocumentMeta({
    title: "3rike Pay for business — bill a customer in one message",
    description:
      "For Rwandan businesses. Raise an itemised invoice from the chat you already use. The payment prompt opens on your customer's mobile money and the money lands in your wallet in RWF, with every fee shown.",
  });

  return <BusinessPage />;
}
