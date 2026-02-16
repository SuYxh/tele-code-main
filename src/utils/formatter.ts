const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
const TRUNCATION_SUFFIX = '\n\n... (message truncated)';

export function escapeMarkdown(text: string): string {
  return text.replace(/([_*\[\]()~`>#+\-=|{}.!\\])/g, '\\$1');
}

export function formatCodeBlock(code: string, language?: string): string {
  const lang = language || '';
  return `\`\`\`${lang}\n${code}\n\`\`\``;
}

export function splitMessage(text: string, maxLength: number = TELEGRAM_MAX_MESSAGE_LENGTH): string[] {
  if (text.length <= maxLength) {
    return [text];
  }

  const messages: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= maxLength) {
      messages.push(remaining);
      break;
    }

    let splitIndex = maxLength - TRUNCATION_SUFFIX.length;

    const lastNewline = remaining.lastIndexOf('\n', splitIndex);
    if (lastNewline > splitIndex * 0.5) {
      splitIndex = lastNewline;
    }

    messages.push(remaining.slice(0, splitIndex) + TRUNCATION_SUFFIX);
    remaining = remaining.slice(splitIndex).trim();
  }

  return messages;
}

export function formatStreamingMessage(content: string, isComplete: boolean): string {
  const indicator = isComplete ? '✓' : '⏳';
  return `${indicator} ${content}`;
}

export function formatError(error: string): string {
  return `❌ Error: ${error}`;
}

export function formatSessionInfo(sessionId: string, isProcessing: boolean): string {
  const status = isProcessing ? '🔄 Processing' : '💤 Idle';
  return `Session: \`${sessionId}\`\nStatus: ${status}`;
}

export function formatWelcomeMessage(botUsername: string): string {
  return `👋 Welcome to Tele-Code Bridge!

I'm a bridge between Telegram and OpenCode. Send me messages and I'll forward them to your local OpenCode instance.

Commands:
• /new - Start a new session
• /status - Check current session status
• /abort - Abort the current task
• /sessions - List all sessions
• /clear - Clean up old sessions

Just send me a message to get started!`;
}

// Session title format: [tg:<chatId>] <description>
const SESSION_TITLE_PREFIX = '[tg:';
const SESSION_TITLE_REGEX = /^\[tg:(\d+)\]\s*(.*)/;

export function buildSessionTitle(chatId: number, description?: string): string {
  const desc = description || 'New session';
  return `${SESSION_TITLE_PREFIX}${chatId}] ${desc}`;
}

export function parseChatIdFromTitle(title: string): number | null {
  const match = title.match(SESSION_TITLE_REGEX);
  return match ? parseInt(match[1], 10) : null;
}

export function getDescriptionFromTitle(title: string): string {
  const match = title.match(SESSION_TITLE_REGEX);
  return match ? match[2] : title;
}

export function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diffMs = now - timestamp;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffSec < 60) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHour < 24) return `${diffHour}h ago`;
  if (diffDay < 30) return `${diffDay}d ago`;
  return `${Math.floor(diffDay / 30)}mo ago`;
}

export function truncateForPreview(text: string, maxLength: number = 100): string {
  if (text.length <= maxLength) {
    return text;
  }
  return text.slice(0, maxLength - 3) + '...';
}

export function extractTextContent(parts: Array<{ type: string; content?: string; text?: string }>): string {
  return parts
    .filter((part) => part.type === 'text')
    .map((part) => part.content || part.text || '')
    .join('');
}

export function formatToolCall(toolName: string, status: 'pending' | 'running' | 'done'): string {
  const icons: Record<string, string> = {
    pending: '⏳',
    running: '🔄',
    done: '✅',
  };
  return `${icons[status]} Tool: ${toolName}`;
}
