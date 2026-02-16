import { Telegraf, Context } from 'telegraf';
import type { Message, Update } from 'telegraf/types';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { config } from '../config.js';

export type MessageHandler = (ctx: Context<Update.MessageUpdate>) => Promise<void>;
export type CommandHandler = (ctx: Context<Update.MessageUpdate>) => Promise<void>;
export type CallbackQueryHandler = (ctx: Context<Update.CallbackQueryUpdate>) => Promise<void>;

export interface InlineButton {
  text: string;
  callbackData: string;
}

function getProxyAgent(): HttpsProxyAgent<string> | undefined {
  const proxyUrl = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY;
  if (proxyUrl) {
    console.log(`Using proxy: ${proxyUrl}`);
    return new HttpsProxyAgent(proxyUrl);
  }
  return undefined;
}

export class TelegramService {
  private bot: Telegraf;
  private messageHandlers: MessageHandler[] = [];
  private callbackQueryHandlers: CallbackQueryHandler[] = [];
  private isRunning = false;

  constructor() {
    const agent = getProxyAgent();
    const telegrafOptions = agent ? { telegram: { agent } } : undefined;
    this.bot = new Telegraf(config.telegram.botToken, telegrafOptions);
    this.setupMiddleware();
  }

  private setupMiddleware(): void {
    // Authorization middleware
    if (config.telegram.allowedUsers.length > 0) {
      this.bot.use(async (ctx, next) => {
        const userId = ctx.from?.id;
        if (userId && config.telegram.allowedUsers.includes(userId)) {
          return next();
        }
        console.log(`Unauthorized access attempt from user: ${userId}`);
        await ctx.reply('Sorry, you are not authorized to use this bot.');
      });
    }

    // Error handling
    this.bot.catch((err, ctx) => {
      console.error(`Error handling update ${ctx.update.update_id}:`, err);
    });
  }

  onCommand(command: string, handler: CommandHandler): void {
    this.bot.command(command, handler);
  }

  onMessage(handler: MessageHandler): void {
    this.messageHandlers.push(handler);
  }

  private setupMessageHandler(): void {
    this.bot.on('text', async (ctx) => {
      console.log(`[TelegramService] Received text from ${ctx.from?.id}: "${(ctx.message as { text?: string }).text?.substring(0, 50)}"`);
      for (const handler of this.messageHandlers) {
        try {
          await handler(ctx);
        } catch (error) {
          console.error('Message handler error:', error);
        }
      }
    });
  }

  async sendMessage(chatId: number, text: string, parseMode?: 'Markdown' | 'HTML'): Promise<Message.TextMessage> {
    const options: { parse_mode?: 'Markdown' | 'HTML' } = {};
    if (parseMode) {
      options.parse_mode = parseMode;
    }
    return this.bot.telegram.sendMessage(chatId, text, options);
  }

  async editMessage(chatId: number, messageId: number, text: string, parseMode?: 'Markdown' | 'HTML'): Promise<boolean> {
    try {
      const options: { parse_mode?: 'Markdown' | 'HTML' } = {};
      if (parseMode) {
        options.parse_mode = parseMode;
      }
      await this.bot.telegram.editMessageText(chatId, messageId, undefined, text, options);
      return true;
    } catch (error) {
      // Telegram throws if message content hasn't changed
      const errorMessage = (error as Error).message || '';
      if (errorMessage.includes('message is not modified')) {
        return true;
      }
      console.error('Edit message error:', error);
      return false;
    }
  }

  async deleteMessage(chatId: number, messageId: number): Promise<boolean> {
    try {
      await this.bot.telegram.deleteMessage(chatId, messageId);
      return true;
    } catch (error) {
      console.error('Delete message error:', error);
      return false;
    }
  }

  async sendTypingAction(chatId: number): Promise<void> {
    try {
      await this.bot.telegram.sendChatAction(chatId, 'typing');
    } catch (error) {
      console.error('Send typing action error:', error);
    }
  }

  async sendMessageWithKeyboard(
    chatId: number,
    text: string,
    buttons: InlineButton[][],
    parseMode?: 'Markdown' | 'HTML',
  ): Promise<Message.TextMessage> {
    const inlineKeyboard = buttons.map((row) =>
      row.map((btn) => ({
        text: btn.text,
        callback_data: btn.callbackData,
      })),
    );
    return this.bot.telegram.sendMessage(chatId, text, {
      ...(parseMode && { parse_mode: parseMode }),
      reply_markup: { inline_keyboard: inlineKeyboard },
    });
  }

  onCallbackQuery(handler: CallbackQueryHandler): void {
    this.callbackQueryHandlers.push(handler);
  }

  private setupCallbackQueryHandler(): void {
    this.bot.on('callback_query', async (ctx) => {
      for (const handler of this.callbackQueryHandlers) {
        try {
          await handler(ctx as Context<Update.CallbackQueryUpdate>);
        } catch (error) {
          console.error('Callback query handler error:', error);
        }
      }
    });
  }

  async start(): Promise<void> {
    if (this.isRunning) {
      return;
    }

    this.setupMessageHandler();
    this.setupCallbackQueryHandler();
    this.isRunning = true;

    console.log('Starting Telegram bot...');

    // Use long polling
    this.bot.launch({
      dropPendingUpdates: true,
    });

    // Graceful shutdown
    process.once('SIGINT', () => this.stop('SIGINT'));
    process.once('SIGTERM', () => this.stop('SIGTERM'));
  }

  stop(signal?: string): void {
    if (!this.isRunning) {
      return;
    }
    if (signal) {
      console.log(`Stopping Telegram bot (${signal})...`);
    }
    this.bot.stop(signal);
    this.isRunning = false;
  }

  getBotUsername(): string | undefined {
    return this.bot.botInfo?.username;
  }
}

export const telegramService = new TelegramService();
