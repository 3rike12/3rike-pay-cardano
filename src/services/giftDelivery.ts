import { canSendFreeForm } from "@/services/whatsappWindow";

export interface GiftDeliveryWhatsApp {
  uploadMedia(buffer: Buffer, mimeType: string, filename: string): Promise<string>;
  sendImageMessage(to: string, mediaId: string, caption?: string): Promise<boolean>;
  sendImageTemplate(to: string, templateName: string, mediaId: string, params: string[], language?: string): Promise<boolean>;
}

/**
 * Get the gift card to the friend. If they messaged us in the last day, send it as a normal picture with the message.
 * Otherwise (a first-timer, or quiet for a day) WhatsApp only accepts an approved template, so send that, with the
 * picture on top. True when one of them was accepted; false means the caller should send plain text.
 */
export async function deliverGiftCard(
  wa: GiftDeliveryWhatsApp,
  p: { phone: string; png: Buffer; caption: string; templateName: string; templateParams: string[]; now?: number }
): Promise<boolean> {
  const mediaId = await wa.uploadMedia(p.png, "image/png", "gift.png");
  if (await canSendFreeForm(p.phone, p.now)) {
    if (await wa.sendImageMessage(p.phone, mediaId, p.caption)) return true;
    // The window can close between our check and the send: the template still works.
  }
  return wa.sendImageTemplate(p.phone, p.templateName, mediaId, p.templateParams);
}
