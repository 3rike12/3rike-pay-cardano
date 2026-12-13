import axios, { AxiosInstance } from "axios";
import { config } from "@/config";
import { createLogger } from "@/utils/logger";
import { redactPhone, toWhatsAppPhone } from "@/utils/helpers";

const logger = createLogger("whatsapp");

class WhatsAppService {
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: config.whatsapp.apiBase,
      headers: {
        Authorization: `Bearer ${config.whatsapp.accessToken}`,
        "Content-Type": "application/json",
      },
      timeout: 15000,
    });

    // Everything stored internally uses the local Nigerian format (0803...),
    // but the Cloud API needs the international one. Normalising here covers
    // every send in one place - a local-format recipient still returns 200
    // with a message id, so this failure is invisible without it.
    this.client.interceptors.request.use((req) => {
      if (req.data && typeof req.data === "object" && "to" in req.data) {
        req.data.to = toWhatsAppPhone(String(req.data.to));
      }
      return req;
    });

    // A real send always echoes back a message id. Anything else (e.g. the
    // bare {"success":true} returned when posting to the wrong node) means
    // nothing was delivered, so surface it as an error instead of "sent".
    // Exception: typing_indicator acks with {"success":true} and no message
    // id - that IS success.
    this.client.interceptors.response.use((res) => {
      const sentMessage = res.config.data && String(res.config.data).includes('"type"');
      if (sentMessage && !res.data?.messages?.[0]?.id && res.data?.success !== true) {
        throw new Error(
          `WhatsApp accepted the request but returned no message id: ${JSON.stringify(res.data)}`
        );
      }
      return res;
    });
  }

  async sendTextMessage(to: string, text: string): Promise<boolean> {
    try {
      const payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { preview_url: false, body: text },
      };
      const { data } = await this.client.post("/messages", payload);
      logger.info(`Message sent to ${redactPhone(to)}`, { messageId: data.messages?.[0]?.id });
      return true;
    } catch (error: any) {
      logger.error("Failed to send WhatsApp message", {
        to: redactPhone(to),
        error: error.response?.data || error.message,
      });
      return false;
    }
  }

  async sendButtonsMessage(
    to: string,
    bodyText: string,
    buttons: Array<{ id: string; title: string }>
  ): Promise<boolean> {
    try {
      const payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: bodyText },
          action: {
            buttons: buttons.map((btn) => ({
              type: "reply",
              reply: { id: btn.id, title: btn.title },
            })),
          },
        },
      };
      const { data } = await this.client.post("/messages", payload);
      logger.info(`Buttons sent to ${redactPhone(to)}`, { messageId: data.messages?.[0]?.id });
      return true;
    } catch (error: any) {
      logger.error("Failed to send buttons", {
        to: redactPhone(to),
        error: error.response?.data || error.message,
      });
      return false;
    }
  }

  /**
   * Uploads a buffer to WhatsApp and returns its media id. The Cloud API only
   * accepts media by id or by a public URL, so generated images (the payment
   * QR) go through here rather than being linked from somewhere else.
   */
  async uploadMedia(buffer: Buffer, mimeType: string, filename: string): Promise<string> {
    // The client posts JSON by default, which would serialise FormData into a
    // JSON object - the content type has to be overridden per request.
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", mimeType);
    form.append("file", new Blob([buffer], { type: mimeType }), filename);

    const { data } = await this.client.post("/media", form, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 30000,
    });

    if (!data?.id) {
      throw new Error(`Media upload returned no id: ${JSON.stringify(data)}`);
    }
    return String(data.id);
  }

  /** Download a media file (a voice note, say) that someone sent, by the id in the webhook. */
  async downloadMedia(mediaId: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const { data: meta } = await axios.get(`https://graph.facebook.com/${config.whatsapp.apiVersion}/${encodeURIComponent(mediaId)}`, {
      headers: { Authorization: `Bearer ${config.whatsapp.accessToken}` },
      timeout: 15000,
    });
    if (!meta?.url) throw new Error("WhatsApp returned no download link for that media");
    const res = await axios.get(String(meta.url), {
      responseType: "arraybuffer",
      headers: { Authorization: `Bearer ${config.whatsapp.accessToken}` },
      timeout: 30000,
      maxContentLength: 16 * 1024 * 1024,
    });
    return { buffer: Buffer.from(res.data), mimeType: String(meta.mime_type || res.headers["content-type"] || "audio/ogg") };
  }

  async sendImageMessage(to: string, mediaId: string, caption?: string): Promise<boolean> {
    try {
      const payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "image",
        image: caption ? { id: mediaId, caption } : { id: mediaId },
      };
      const { data } = await this.client.post("/messages", payload);
      logger.info(`Image sent to ${redactPhone(to)}`, { messageId: data.messages?.[0]?.id });
      return true;
    } catch (error: any) {
      logger.error("Failed to send image", {
        to: redactPhone(to),
        error: error.response?.data || error.message,
      });
      return false;
    }
  }

  async sendListMessage(
    to: string,
    bodyText: string,
    buttonText: string,
    sections: Array<{
      title: string;
      rows: Array<{ id: string; title: string; description?: string }>;
    }>
  ): Promise<boolean> {
    try {
      const payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "interactive",
        interactive: {
          type: "list",
          body: { text: bodyText },
          action: { button: buttonText, sections },
        },
      };
      const { data } = await this.client.post("/messages", payload);
      logger.info(`List sent to ${redactPhone(to)}`, { messageId: data.messages?.[0]?.id });
      return true;
    } catch (error: any) {
      logger.error("Failed to send list", {
        to: redactPhone(to),
        error: error.response?.data || error.message,
      });
      return false;
    }
  }

  /**
   * @param flowToken Echoed back on every endpoint request for this session -
   *   it's how the endpoint knows which user it is talking to. Without it the
   *   endpoint has no way to correlate a submitted form to an account.
   * @param firstScreen Opening straight on a known screen skips the INIT
   *   round-trip, so the form renders immediately instead of after a request.
   */
  async sendFlowMessage(
    to: string,
    bodyText: string,
    flowId: string,
    buttonText: string,
    flowToken?: string,
    firstScreen?: string
  ): Promise<boolean> {
    try {
      const payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "interactive",
        interactive: {
          type: "flow",
          body: { text: bodyText },
          action: {
            name: "flow",
            parameters: {
              flow_id: flowId,
              flow_cta: buttonText,
              flow_message_version: "3",
              flow_action: "navigate",
              ...(process.env.WHATSAPP_FLOW_DRAFT_MODE === "true" ? { mode: "draft" } : {}),
              ...(flowToken ? { flow_token: flowToken } : {}),
              ...(firstScreen ? { flow_action_payload: { screen: firstScreen } } : {}),
            },
          },
        },
      };
      const { data } = await this.client.post("/messages", payload);
      logger.info(`Flow message sent to ${redactPhone(to)}`, { messageId: data.messages?.[0]?.id });
      return true;
    } catch (error: any) {
      logger.error("Failed to send flow message", {
        to: redactPhone(to),
        error: error.response?.data || error.message,
      });
      return false;
    }
  }

  /**
   * @param buttonUrlParam Value for a dynamic URL button, if the template has
   *   one. WhatsApp treats this as the *suffix* appended to the base URL
   *   configured on the template, not a full URL. Templates with a dynamic URL
   *   button are rejected (error 131008) unless this component is supplied.
   * @param flowId If the template has a Flow button, pass the Flow ID to
   *   include the button component. Without this, templates with Flow buttons
   *   fail with error 131009 (Components sub_type invalid).
   */
  async sendTemplate(
    to: string,
    templateName: string,
    params: string[],
    language: string = "en",
    buttonUrlParam?: string,
    flowToken?: string
  ): Promise<boolean> {
    try {
      const components: any[] = [
        {
          type: "body",
          parameters: params.map((p) => ({ type: "text", text: p })),
        },
      ];

      if (buttonUrlParam !== undefined) {
        components.push({
          type: "button",
          sub_type: "url",
          index: "0",
          parameters: [{ type: "text", text: buttonUrlParam }],
        });
      } else if (flowToken) {
        components.push({
          type: "button",
          sub_type: "flow",
          index: "0",
          parameters: [
            {
              type: "action",
              action: {
                flow_token: flowToken,
              },
            },
          ],
        });
      }

      const payload = {
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: {
          name: templateName,
          language: { code: language },
          components,
        },
      };
      const { data } = await this.client.post("/messages", payload);
      logger.info(`Template sent to ${redactPhone(to)}`, {
        template: templateName,
        messageId: data.messages?.[0]?.id,
      });
      return true;
    } catch (error: any) {
      logger.error("Failed to send template", {
        to: redactPhone(to),
        template: templateName,
        error: error.response?.data || error.message,
      });
      return false;
    }
  }

  /**
   * A template whose header is a picture (already uploaded: its media id), with text parameters in the body.
   * Used to reach someone outside the 24-hour window, e.g. a gift for a first-time user.
   */
  async sendImageTemplate(to: string, templateName: string, mediaId: string, params: string[], language: string = "en"): Promise<boolean> {
    try {
      const payload = {
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: {
          name: templateName,
          language: { code: language },
          components: [
            { type: "header", parameters: [{ type: "image", image: { id: mediaId } }] },
            { type: "body", parameters: params.map((p) => ({ type: "text", text: p })) },
          ],
        },
      };
      const { data } = await this.client.post("/messages", payload);
      logger.info(`Image template sent to ${redactPhone(to)}`, { template: templateName, messageId: data.messages?.[0]?.id });
      return true;
    } catch (error: any) {
      logger.error("Failed to send image template", { to: redactPhone(to), template: templateName, error: error.response?.data || error.message });
      return false;
    }
  }

  /**
   * Send a template, falling back to plain text if it fails.
   *
   * A template send fails whenever the template is unapproved, paused, or the
   * parameter count doesn't match its definition. Without a fallback the user
   * gets nothing at all, so the flow dead-ends silently.
   */
  async sendTemplateOrText(
    to: string,
    templateName: string,
    params: string[],
    language: string,
    fallbackText: string,
    buttonUrlParam?: string
  ): Promise<boolean> {
    const sent = await this.sendTemplate(to, templateName, params, language, buttonUrlParam);
    if (sent) return true;

    logger.warn("Template failed, falling back to text message", {
      to: redactPhone(to),
      template: templateName,
    });
    return this.sendTextMessage(to, fallbackText);
  }

  /**
   * Blue ticks + "typing..." in one request (official Meta format).
   *
   * There is no standalone typing message type - a `type: "typing_indicator"`
   * payload is rejected (error 100). The indicator rides on the read receipt
   * instead: `status: "read"` + `typing_indicator: { type: "text" }`.
   * Dismissed automatically once you send a message, or after 25s, whichever
   * comes first. Only call it when you ARE going to reply.
   * Fire-and-forget: never let this block or fail the actual reply.
   */
  async markAsRead(messageId: string): Promise<void> {
    try {
      await this.client.post("/messages", {
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
        typing_indicator: { type: "text" },
      });
    } catch (error: any) {
      logger.warn("Failed to mark as read / show typing", {
        messageId,
        error: error.response?.data || error.message,
      });
    }
  }
}

export const whatsapp = new WhatsAppService();
