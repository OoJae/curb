/**
 * The four Telegram Bot API calls this service makes. The bot's token is part of every request's URL, so no URL and
 * no raw network error ever leaves this file: callers see a TelegramError with a code and Telegram's own description.
 */
export class TelegramError extends Error {
  /** Telegram's error_code; 0 when there was no answer. */
  readonly code: number;
  readonly retryAfterS: number;
  constructor(method: string, code: number, description: string, retryAfterS = 0) {
    super(`${method}: ${code || "no answer"} ${description}`);
    this.name = "TelegramError";
    this.code = code;
    this.retryAfterS = retryAfterS;
  }
}

export interface Update {
  update_id: number;
  message?: { chat: { id: number; type: string }; text?: string };
  callback_query?: { id: string; data?: string; message?: { message_id: number; chat: { id: number; type: string } } };
}

export type Buttons = { text: string; callback_data: string }[][];

export class Telegram {
  private base: string;
  constructor(token: string, api = "https://api.telegram.org") {
    if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(token)) throw new Error("TELEGRAM_BOT_TOKEN is missing or is not a bot token");
    this.base = `${api}/bot${token}`;
  }

  private async call<T>(method: string, body: object, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    let j: { ok: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } };
    try {
      const t = AbortSignal.timeout(timeoutMs);
      const res = await fetch(`${this.base}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([t, signal]) : t,
      });
      j = (await res.json()) as typeof j;
    } catch (e) {
      // The name only (TimeoutError, TypeError…): a message or a cause could carry the URL, and with it the token.
      throw new TelegramError(method, 0, e instanceof Error ? e.name : "failed");
    }
    if (!j.ok) throw new TelegramError(method, j.error_code ?? 0, j.description ?? "", j.parameters?.retry_after ?? 0);
    return j.result as T;
  }

  me(): Promise<{ id: number; username: string }> {
    return this.call("getMe", {}, 10_000);
  }

  /** Long poll: answers as soon as something arrives, or after 25 seconds with nothing. */
  updates(offset: number, signal?: AbortSignal): Promise<Update[]> {
    return this.call("getUpdates", { offset, timeout: 25, allowed_updates: ["message", "callback_query"] }, 40_000, signal);
  }

  async send(chat: number, text: string, buttons?: Buttons): Promise<void> {
    await this.call("sendMessage", { chat_id: chat, text, link_preview_options: { is_disabled: true }, ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}) }, 10_000);
  }

  async edit(chat: number, message: number, text: string, buttons: Buttons): Promise<void> {
    await this.call("editMessageText", { chat_id: chat, message_id: message, text, link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: buttons } }, 10_000);
  }

  async answer(callbackId: string, text: string): Promise<void> {
    await this.call("answerCallbackQuery", { callback_query_id: callbackId, text }, 10_000);
  }
}
