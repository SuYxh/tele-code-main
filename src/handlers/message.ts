import type { Context } from 'telegraf';
import type { Update } from 'telegraf/types';
import { telegramService, type InlineButton } from '../services/telegram.js';
import { openCodeService, type OpenCodeEvent } from '../services/opencode.js';
import { sessionManager, type ModelConfig } from '../services/session.js';
import {
  formatWelcomeMessage,
  formatSessionInfo,
  formatError,
  splitMessage,
  truncateForPreview,
  buildSessionTitle,
  parseChatIdFromTitle,
  getDescriptionFromTitle,
  formatRelativeTime,
} from '../utils/formatter.js';

type MessageContext = Context<Update.MessageUpdate>;

// Throttle state for message editing
const lastEditTime: Map<number, number> = new Map();
const EDIT_THROTTLE_MS = 1000;

// Accumulated content per chat
const accumulatedContent: Map<number, string> = new Map();

// Processing timeout: auto-reset after 3 minutes of NO activity
const PROCESSING_TIMEOUT_MS = 3 * 60 * 1000;
const processingTimers: Map<number, ReturnType<typeof setTimeout>> = new Map();

function startProcessingTimeout(chatId: number): void {
  clearProcessingTimeout(chatId);
  const timer = setTimeout(async () => {
    processingTimers.delete(chatId);
    const state = sessionManager.getSession(chatId);
    if (state?.isProcessing) {
      console.warn(`[Timeout] Processing timeout for chatId ${chatId}, auto-resetting`);
      sessionManager.setProcessing(chatId, false);
      const finalContent = accumulatedContent.get(chatId) || '';
      accumulatedContent.delete(chatId);
      lastEditTime.delete(chatId);
      if (state.currentMessageId) {
        const text = finalContent
          ? finalContent + '\n\n⚠️ Processing timed out'
          : '⚠️ Processing timed out. Try sending your message again.';
        await telegramService.editMessage(chatId, state.currentMessageId, text);
      }
    }
  }, PROCESSING_TIMEOUT_MS);
  processingTimers.set(chatId, timer);
}

function clearProcessingTimeout(chatId: number): void {
  const timer = processingTimers.get(chatId);
  if (timer) {
    clearTimeout(timer);
    processingTimers.delete(chatId);
  }
}

function shouldThrottle(chatId: number): boolean {
  const now = Date.now();
  const lastTime = lastEditTime.get(chatId) || 0;
  if (now - lastTime < EDIT_THROTTLE_MS) {
    return true;
  }
  lastEditTime.set(chatId, now);
  return false;
}

// --- Shared helper: send a prompt to an existing session ---
async function sendPromptToSession(chatId: number, sessionId: string, text: string): Promise<void> {
  sessionManager.setProcessing(chatId, true);
  startProcessingTimeout(chatId);
  accumulatedContent.set(chatId, '');

  const sentMessage = await telegramService.sendMessage(chatId, '⏳ Processing...');
  sessionManager.setCurrentMessageId(chatId, sentMessage.message_id);

  await telegramService.sendTypingAction(chatId);

  const model = sessionManager.getModel(chatId);
  await openCodeService.sendPrompt(sessionId, text, model);
}

// --- Helpers for session selection ---
async function getHistorySessionsForChat(chatId: number): Promise<Array<{ id: string; title: string; updatedAt: number }>> {
  const allSessions = await openCodeService.listSessions();
  return allSessions
    .filter((s) => parseChatIdFromTitle(s.title) === chatId)
    .map((s) => ({
      id: s.id,
      title: s.title,
      updatedAt: (s as { time?: { updated?: number } }).time?.updated
        ? (s as { time: { updated: number } }).time.updated * 1000
        : Date.now(),
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function buildSessionPickerKeyboard(
  sessions: Array<{ id: string; title: string; updatedAt: number }>,
): InlineButton[][] {
  const buttons: InlineButton[][] = [];
  // Show up to 5 most recent sessions
  for (const s of sessions.slice(0, 5)) {
    const desc = getDescriptionFromTitle(s.title);
    const time = formatRelativeTime(s.updatedAt);
    buttons.push([
      {
        text: `${desc} - ${time}`,
        callbackData: `session:${s.id}`,
      },
    ]);
  }
  buttons.push([{ text: '+ New session', callbackData: 'session:new' }]);
  return buttons;
}

// --- Command handlers ---

export async function handleStartCommand(ctx: MessageContext): Promise<void> {
  const botUsername = telegramService.getBotUsername() || 'TeleCode';
  await ctx.reply(formatWelcomeMessage(botUsername));
}

export async function handleNewCommand(ctx: MessageContext): Promise<void> {
  const chatId = ctx.chat.id;

  try {
    const connected = await openCodeService.checkConnection();
    if (!connected) {
      await ctx.reply(formatError('Cannot connect to OpenCode. Make sure it is running locally.'));
      return;
    }

    const title = buildSessionTitle(chatId);
    const session = await openCodeService.createSession(title);
    sessionManager.createSession(chatId, session.id);

    await ctx.reply(`✅ New session created!\nSession ID: \`${session.id}\``, {
      parse_mode: 'Markdown',
    });
  } catch (error) {
    console.error('Error creating session:', error);
    await ctx.reply(formatError('Failed to create new session. Please try again.'));
  }
}

export async function handleStatusCommand(ctx: MessageContext): Promise<void> {
  const chatId = ctx.chat.id;
  const sessionState = sessionManager.getSession(chatId);

  if (!sessionState) {
    await ctx.reply('No active session. Use /new to create one.');
    return;
  }

  try {
    const status = await openCodeService.getSessionStatus(sessionState.sessionId);
    const statusText = status?.type || 'unknown';
    await ctx.reply(formatSessionInfo(sessionState.sessionId, sessionState.isProcessing) + `\nOpenCode Status: ${statusText}`);
  } catch {
    await ctx.reply(formatSessionInfo(sessionState.sessionId, sessionState.isProcessing));
  }
}

export async function handleAbortCommand(ctx: MessageContext): Promise<void> {
  const chatId = ctx.chat.id;
  const sessionState = sessionManager.getSession(chatId);

  if (!sessionState) {
    await ctx.reply('No active session to abort.');
    return;
  }

  if (!sessionState.isProcessing) {
    await ctx.reply('No task is currently running.');
    return;
  }

  try {
    await openCodeService.abortSession(sessionState.sessionId);
    await ctx.reply('✅ Task aborted.');
  } catch (error) {
    console.error('Error aborting session:', error);
    await ctx.reply('⚠️ Abort call failed, but processing state has been reset.');
  } finally {
    sessionManager.setProcessing(chatId, false);
    clearProcessingTimeout(chatId);
    accumulatedContent.delete(chatId);
    lastEditTime.delete(chatId);
  }
}

export async function handleSessionsCommand(ctx: MessageContext): Promise<void> {
  const chatId = ctx.chat.id;

  try {
    const historySessions = await getHistorySessionsForChat(chatId);

    if (historySessions.length === 0) {
      await ctx.reply('No sessions found. Send a message to create one.');
      return;
    }

    const currentSessionId = sessionManager.getSession(chatId)?.sessionId;

    const buttons: InlineButton[][] = [];
    for (const s of historySessions.slice(0, 8)) {
      const desc = getDescriptionFromTitle(s.title);
      const time = formatRelativeTime(s.updatedAt);
      const isCurrent = s.id === currentSessionId;
      const prefix = isCurrent ? '>> ' : '';
      buttons.push([
        {
          text: `${prefix}${desc} - ${time}`,
          callbackData: `switch:${s.id}`,
        },
      ]);
    }

    await telegramService.sendMessageWithKeyboard(
      chatId,
      '📋 Your sessions (tap to switch):',
      buttons,
    );
  } catch (error) {
    console.error('Error listing sessions:', error);
    await ctx.reply(formatError('Failed to list sessions.'));
  }
}

export async function handleClearCommand(ctx: MessageContext): Promise<void> {
  const chatId = ctx.chat.id;

  try {
    const historySessions = await getHistorySessionsForChat(chatId);
    const currentSessionId = sessionManager.getSession(chatId)?.sessionId;
    const toDelete = historySessions.filter((s) => s.id !== currentSessionId);

    if (toDelete.length === 0) {
      await ctx.reply('No old sessions to clean up.');
      return;
    }

    await telegramService.sendMessageWithKeyboard(
      chatId,
      `🗑 Delete ${toDelete.length} old session(s)? (current session will be kept)`,
      [
        [
          { text: '✅ Confirm', callbackData: 'cleanup:confirm' },
          { text: '❌ Cancel', callbackData: 'cleanup:cancel' },
        ],
      ],
    );
  } catch (error) {
    console.error('Error in clear command:', error);
    await ctx.reply(formatError('Failed to check sessions.'));
  }
}

// Temporary model index for callback resolution (per chat)
const modelPickerCache: Map<number, Array<{ providerID: string; modelID: string; label: string }>> = new Map();

export async function handleModelsCommand(ctx: MessageContext): Promise<void> {
  const chatId = ctx.chat.id;

  try {
    const { all, connected } = await openCodeService.listProviders();
    const connectedSet = new Set(connected);
    const currentModel = sessionManager.getModel(chatId);

    // Collect models from connected providers
    const models: Array<{ providerID: string; modelID: string; label: string; isFree: boolean }> = [];

    for (const provider of all) {
      if (!connectedSet.has(provider.id)) continue;
      for (const [modelKey, modelInfo] of Object.entries(provider.models)) {
        const isFree = !modelInfo.cost || (modelInfo.cost.input === 0 && modelInfo.cost.output === 0);
        models.push({
          providerID: provider.id,
          modelID: modelInfo.id || modelKey,
          label: `${modelInfo.name} ${provider.name}`,
          isFree,
        });
      }
    }

    if (models.length === 0) {
      await ctx.reply('No models available. Make sure providers are connected in OpenCode.');
      return;
    }

    // Sort: free first, then by name
    models.sort((a, b) => {
      if (a.isFree !== b.isFree) return a.isFree ? -1 : 1;
      return a.label.localeCompare(b.label);
    });

    // Cache for callback resolution
    modelPickerCache.set(chatId, models.map((m) => ({
      providerID: m.providerID,
      modelID: m.modelID,
      label: m.label,
    })));

    // Build inline buttons (max 10 models)
    const buttons: InlineButton[][] = [];
    for (let i = 0; i < Math.min(models.length, 10); i++) {
      const m = models[i];
      const isCurrent = currentModel?.providerID === m.providerID && currentModel?.modelID === m.modelID;
      const prefix = isCurrent ? '>> ' : '';
      const freeTag = m.isFree ? ' [Free]' : '';
      buttons.push([{
        text: `${prefix}${m.label}${freeTag}`,
        callbackData: `model:${i}`,
      }]);
    }

    const currentText = currentModel
      ? `Current: \`${currentModel.providerID}/${currentModel.modelID}\``
      : 'No model set (using default)';

    await telegramService.sendMessageWithKeyboard(
      chatId,
      `🤖 Available models (tap to switch):\n${currentText}`,
      buttons,
      'Markdown',
    );
  } catch (error) {
    console.error('Error listing models:', error);
    await ctx.reply(formatError('Failed to list models. Make sure OpenCode is running.'));
  }
}

export async function handleModelCommand(ctx: MessageContext): Promise<void> {
  const chatId = ctx.chat.id;
  const message = ctx.message as { text?: string };
  const args = message.text?.split(' ').slice(1) || [];

  if (args.length === 0) {
    const currentModel = sessionManager.getModel(chatId);
    if (currentModel) {
      await ctx.reply(`Current model: \`${currentModel.providerID}/${currentModel.modelID}\`\n\nUse /models to see available options.`, {
        parse_mode: 'Markdown',
      });
    } else {
      await ctx.reply('No model set (using default). Use /models to see available options.');
    }
    return;
  }

  if (args.length < 2) {
    await ctx.reply('Usage: `/model <provider> <modelId>`\n\nOr use /models to pick from a list.', {
      parse_mode: 'Markdown',
    });
    return;
  }

  const model: ModelConfig = { providerID: args[0], modelID: args.slice(1).join(' ') };
  sessionManager.setModel(chatId, model);
  await ctx.reply(`✅ Model set to: \`${model.providerID}/${model.modelID}\``, {
    parse_mode: 'Markdown',
  });
}

// --- Main text message handler with session selection ---
export async function handleTextMessage(ctx: MessageContext): Promise<void> {
  const chatId = ctx.chat.id;
  const message = ctx.message;

  console.log(`[Telegram] Received message from chat ${chatId}`);

  if (!('text' in message)) {
    console.log(`[Telegram] Not a text message, ignoring`);
    return;
  }

  const text = message.text;
  console.log(`[Telegram] Text: "${text.substring(0, 50)}..."`);

  if (text.startsWith('/')) {
    return;
  }

  let sessionState = sessionManager.getSession(chatId);
  console.log(`[Telegram] Session state:`, sessionState ? `sessionId=${sessionState.sessionId}` : 'none');

  // If we already have an active session, send directly
  if (sessionState) {
    if (sessionState.isProcessing) {
      await ctx.reply('⏳ A task is already in progress. Please wait or use /abort to cancel.');
      return;
    }

    try {
      // Track first message for auto-naming
      if (!sessionState.firstMessageText) {
        sessionManager.updateSession(chatId, { firstMessageText: text });
      }
      await sendPromptToSession(chatId, sessionState.sessionId, text);
    } catch (error) {
      console.error('Error sending prompt:', error);
      sessionManager.setProcessing(chatId, false);
      await ctx.reply(formatError('Failed to send message to OpenCode.'));
    }
    return;
  }

  // No active session — check for history sessions in OpenCode
  try {
    const connected = await openCodeService.checkConnection();
    if (!connected) {
      await ctx.reply(formatError('Cannot connect to OpenCode. Make sure it is running locally.'));
      return;
    }

    const historySessions = await getHistorySessionsForChat(chatId);

    if (historySessions.length > 0) {
      // Store pending message, show picker
      sessionManager.setPendingMessage(chatId, text);
      const keyboard = buildSessionPickerKeyboard(historySessions);
      await telegramService.sendMessageWithKeyboard(
        chatId,
        '📋 You have existing sessions. Continue one or start new?',
        keyboard,
      );
    } else {
      // No history — create new session directly
      const title = buildSessionTitle(chatId);
      const session = await openCodeService.createSession(title);
      sessionState = sessionManager.createSession(chatId, session.id);
      sessionManager.updateSession(chatId, { firstMessageText: text });
      await sendPromptToSession(chatId, session.id, text);
    }
  } catch (error) {
    console.error('Error in session selection flow:', error);
    sessionManager.setProcessing(chatId, false);
    clearProcessingTimeout(chatId);
    await ctx.reply(formatError('Failed to create session. Use /new to try again.'));
  }
}

// --- Callback query handler for inline buttons ---
export async function handleCallbackQuery(ctx: Context<Update.CallbackQueryUpdate>): Promise<void> {
  const callbackQuery = ctx.callbackQuery;
  if (!('data' in callbackQuery)) return;

  const data = callbackQuery.data;
  const chatId = callbackQuery.message?.chat.id;
  if (!chatId) return;

  console.log(`[Callback] data="${data}" chatId=${chatId}`);

  try {
    if (data.startsWith('session:')) {
      await handleSessionPickCallback(ctx, chatId, data);
    } else if (data.startsWith('switch:')) {
      await handleSwitchCallback(ctx, chatId, data);
    } else if (data.startsWith('cleanup:')) {
      await handleCleanupCallback(ctx, chatId, data);
    } else if (data.startsWith('model:')) {
      await handleModelPickCallback(ctx, chatId, data);
    }
  } catch (error) {
    console.error('Error handling callback query:', error);
    await ctx.answerCbQuery('An error occurred.');
  }
}

async function handleSessionPickCallback(
  ctx: Context<Update.CallbackQueryUpdate>,
  chatId: number,
  data: string,
): Promise<void> {
  const pendingText = sessionManager.getPendingMessage(chatId);
  sessionManager.clearPendingMessage(chatId);

  // Remove inline keyboard
  await ctx.editMessageReplyMarkup(undefined);

  if (data === 'session:new') {
    // Create new session
    const title = buildSessionTitle(chatId);
    const session = await openCodeService.createSession(title);
    const state = sessionManager.createSession(chatId, session.id);
    if (pendingText) {
      sessionManager.updateSession(chatId, { firstMessageText: pendingText });
    }
    await ctx.answerCbQuery('New session created');

    if (pendingText) {
      try {
        await sendPromptToSession(chatId, session.id, pendingText);
      } catch (error) {
        console.error('Error sending prompt after session pick:', error);
        sessionManager.setProcessing(chatId, false);
        clearProcessingTimeout(chatId);
        await telegramService.sendMessage(chatId, formatError('Failed to send message.'));
      }
    } else {
      await telegramService.sendMessage(chatId, `✅ New session created: \`${session.id}\``, 'Markdown');
    }
  } else {
    // Resume existing session
    const sessionId = data.replace('session:', '');
    sessionManager.createSession(chatId, sessionId);
    sessionManager.updateSession(chatId, { titled: true });

    const desc = await getSessionDescription(sessionId);
    await ctx.answerCbQuery(`Resumed: ${desc}`);

    if (pendingText) {
      sessionManager.updateSession(chatId, { firstMessageText: pendingText });
      try {
        await sendPromptToSession(chatId, sessionId, pendingText);
      } catch (error) {
        console.error('Error sending prompt after session resume:', error);
        sessionManager.setProcessing(chatId, false);
        clearProcessingTimeout(chatId);
        await telegramService.sendMessage(chatId, formatError('Failed to send message.'));
      }
    } else {
      await telegramService.sendMessage(chatId, `✅ Resumed session: ${desc}`);
    }
  }
}

async function handleSwitchCallback(
  ctx: Context<Update.CallbackQueryUpdate>,
  chatId: number,
  data: string,
): Promise<void> {
  const sessionId = data.replace('switch:', '');

  // Switch to the selected session
  sessionManager.createSession(chatId, sessionId);
  sessionManager.updateSession(chatId, { titled: true });

  const desc = await getSessionDescription(sessionId);
  await ctx.answerCbQuery(`Switched to: ${desc}`);
  await ctx.editMessageReplyMarkup(undefined);
  await telegramService.sendMessage(chatId, `✅ Switched to session: ${desc}`);
}

async function handleCleanupCallback(
  ctx: Context<Update.CallbackQueryUpdate>,
  chatId: number,
  data: string,
): Promise<void> {
  await ctx.editMessageReplyMarkup(undefined);

  if (data === 'cleanup:cancel') {
    await ctx.answerCbQuery('Cancelled');
    await telegramService.sendMessage(chatId, 'Cleanup cancelled.');
    return;
  }

  // cleanup:confirm
  const historySessions = await getHistorySessionsForChat(chatId);
  const currentSessionId = sessionManager.getSession(chatId)?.sessionId;
  const toDelete = historySessions.filter((s) => s.id !== currentSessionId);

  let deleted = 0;
  for (const s of toDelete) {
    try {
      await openCodeService.deleteSession(s.id);
      deleted++;
    } catch (error) {
      console.error(`Failed to delete session ${s.id}:`, error);
    }
  }

  await ctx.answerCbQuery(`Deleted ${deleted} sessions`);
  await telegramService.sendMessage(chatId, `🗑 Deleted ${deleted} old session(s).`);
}

async function handleModelPickCallback(
  ctx: Context<Update.CallbackQueryUpdate>,
  chatId: number,
  data: string,
): Promise<void> {
  const index = parseInt(data.replace('model:', ''), 10);
  const cached = modelPickerCache.get(chatId);

  if (!cached || isNaN(index) || index < 0 || index >= cached.length) {
    await ctx.answerCbQuery('Model list expired. Use /models again.');
    return;
  }

  const selected = cached[index];
  sessionManager.setModel(chatId, { providerID: selected.providerID, modelID: selected.modelID });
  modelPickerCache.delete(chatId);

  await ctx.answerCbQuery(`Switched to ${selected.label}`);
  await ctx.editMessageReplyMarkup(undefined);
  await telegramService.sendMessage(
    chatId,
    `✅ Model set to: ${selected.label}\n\`${selected.providerID}/${selected.modelID}\``,
    'Markdown',
  );
}

async function getSessionDescription(sessionId: string): Promise<string> {
  try {
    const session = await openCodeService.getSession(sessionId);
    return getDescriptionFromTitle(session.title);
  } catch {
    return sessionId.substring(0, 8);
  }
}

// --- Event handlers ---
export function setupEventHandlers(): void {
  // Handle text part updates (streaming)
  openCodeService.on('message.part.updated', async (event: OpenCodeEvent) => {
    console.log(`[Event] message.part.updated - sessionId=${event.sessionId}, partType=${event.part?.type}`);

    if (!event.sessionId || !event.part) {
      return;
    }

    if (event.part.type !== 'text') {
      return;
    }

    const sessionInfo = sessionManager.getSessionByOpenCodeId(event.sessionId);
    if (!sessionInfo) {
      console.log(`[Event] No session found for OpenCode sessionId: ${event.sessionId}`);
      return;
    }

    console.log(`[Event] Found session for chatId: ${sessionInfo.chatId}`);
    const { chatId, state } = sessionInfo;

    const currentContent = accumulatedContent.get(chatId) || '';
    let newContent: string;

    if (event.delta) {
      newContent = currentContent + event.delta;
    } else if (event.content) {
      newContent = event.content;
    } else {
      return;
    }

    accumulatedContent.set(chatId, newContent);

    // Reset inactivity timeout — session is still producing output
    startProcessingTimeout(chatId);

    if (shouldThrottle(chatId)) {
      return;
    }

    if (state.currentMessageId) {
      const displayText = truncateForPreview(newContent, 4000) || '⏳ Processing...';
      await telegramService.editMessage(chatId, state.currentMessageId, displayText);
    }
  });

  // Handle session idle (task completed)
  openCodeService.on('session.idle', async (event: OpenCodeEvent) => {
    console.log(`[Event] session.idle - sessionId=${event.sessionId}`);

    if (!event.sessionId) {
      return;
    }

    const sessionInfo = sessionManager.getSessionByOpenCodeId(event.sessionId);
    if (!sessionInfo) {
      console.log(`[Event] session.idle - No session found for: ${event.sessionId}`);
      return;
    }

    console.log(`[Event] session.idle - Found chatId: ${sessionInfo.chatId}`);
    const { chatId, state } = sessionInfo;

    // Get final content
    const finalContent = accumulatedContent.get(chatId) || '';
    accumulatedContent.delete(chatId);
    lastEditTime.delete(chatId);

    sessionManager.setProcessing(chatId, false);
    clearProcessingTimeout(chatId);

    // Auto-naming: if session not yet titled, update title with first message summary
    if (!state.titled && state.firstMessageText) {
      const description = state.firstMessageText.substring(0, 60).replace(/\n/g, ' ');
      const newTitle = buildSessionTitle(chatId, description);
      try {
        await openCodeService.updateSessionTitle(event.sessionId, newTitle);
        sessionManager.updateSession(chatId, { titled: true });
        console.log(`[Event] Auto-named session ${event.sessionId}: "${newTitle}"`);
      } catch (error) {
        console.error(`[Event] Failed to auto-name session:`, error);
      }
    }

    if (!finalContent) {
      if (state.currentMessageId) {
        await telegramService.editMessage(chatId, state.currentMessageId, '✅ Task completed (no output)');
      }
      return;
    }

    const messages = splitMessage(finalContent);

    if (state.currentMessageId && messages.length > 0) {
      await telegramService.editMessage(chatId, state.currentMessageId, messages[0]);

      for (let i = 1; i < messages.length; i++) {
        await telegramService.sendMessage(chatId, messages[i]);
      }
    }
  });

  // Handle session status (retry/error detection)
  // Track notified retries to avoid spamming the user
  const notifiedRetries: Map<string, number> = new Map();
  const MAX_RETRY_BEFORE_ABORT = 3;

  openCodeService.on('session.status', async (event: OpenCodeEvent) => {
    if (!event.sessionId || !event.status) {
      return;
    }

    if (event.status.type !== 'retry') {
      // Reset retry tracking when status changes to non-retry (e.g. busy)
      notifiedRetries.delete(event.sessionId);
      return;
    }

    const sessionInfo = sessionManager.getSessionByOpenCodeId(event.sessionId);
    if (!sessionInfo) {
      return;
    }

    const { chatId, state } = sessionInfo;
    const attempt = event.status.attempt || 0;
    const lastNotified = notifiedRetries.get(event.sessionId) || 0;

    // Notify user on first retry
    if (lastNotified === 0) {
      const errorMsg = event.status.message || 'Unknown error';
      if (state.currentMessageId) {
        await telegramService.editMessage(
          chatId,
          state.currentMessageId,
          `⚠️ Model error: ${errorMsg}\nRetrying... (use /abort to cancel, /model to switch)`,
        );
      }
      notifiedRetries.set(event.sessionId, attempt);
    }

    // Auto-abort after too many retries
    if (attempt >= MAX_RETRY_BEFORE_ABORT) {
      console.warn(`[Event] Session ${event.sessionId} hit ${attempt} retries, auto-aborting`);
      notifiedRetries.delete(event.sessionId);

      try {
        await openCodeService.abortSession(event.sessionId);
      } catch (err) {
        console.error('[Event] Auto-abort failed:', err);
      }

      sessionManager.setProcessing(chatId, false);
      clearProcessingTimeout(chatId);
      accumulatedContent.delete(chatId);
      lastEditTime.delete(chatId);

      const errorMsg = event.status.message || 'Unknown error';
      if (state.currentMessageId) {
        await telegramService.editMessage(
          chatId,
          state.currentMessageId,
          `❌ Aborted after ${attempt} retries: ${errorMsg}\n\nUse /model to switch to a different model, then resend your message.`,
        );
      }
    }
  });
}

export function registerCommands(): void {
  telegramService.onCommand('start', handleStartCommand);
  telegramService.onCommand('new', handleNewCommand);
  telegramService.onCommand('status', handleStatusCommand);
  telegramService.onCommand('abort', handleAbortCommand);
  telegramService.onCommand('sessions', handleSessionsCommand);
  telegramService.onCommand('clear', handleClearCommand);
  telegramService.onCommand('models', handleModelsCommand);
  telegramService.onCommand('model', handleModelCommand);
  telegramService.onMessage(handleTextMessage);
  telegramService.onCallbackQuery(handleCallbackQuery);
}
