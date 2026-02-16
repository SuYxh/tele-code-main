import { parseChatIdFromTitle } from '../utils/formatter.js';

export interface ModelConfig {
  providerID: string;
  modelID: string;
}

export interface SessionState {
  sessionId: string;
  currentMessageId?: number;
  isProcessing: boolean;
  lastActivity: Date;
  model?: ModelConfig;
  firstMessageText?: string;
  titled: boolean;
}

export class SessionManager {
  private sessions: Map<number, SessionState> = new Map();
  private pendingMessages: Map<number, string> = new Map();

  getSession(chatId: number): SessionState | undefined {
    return this.sessions.get(chatId);
  }

  createSession(chatId: number, sessionId: string): SessionState {
    const state: SessionState = {
      sessionId,
      isProcessing: false,
      lastActivity: new Date(),
      titled: false,
    };
    this.sessions.set(chatId, state);
    return state;
  }

  updateSession(chatId: number, updates: Partial<SessionState>): SessionState | undefined {
    const session = this.sessions.get(chatId);
    if (!session) {
      return undefined;
    }
    const updated = {
      ...session,
      ...updates,
      lastActivity: new Date(),
    };
    this.sessions.set(chatId, updated);
    return updated;
  }

  setPendingMessage(chatId: number, text: string): void {
    this.pendingMessages.set(chatId, text);
  }

  getPendingMessage(chatId: number): string | undefined {
    return this.pendingMessages.get(chatId);
  }

  clearPendingMessage(chatId: number): void {
    this.pendingMessages.delete(chatId);
  }

  recoverFromOpenCode(sessions: Array<{ id: string; title: string }>): number {
    let recovered = 0;
    for (const session of sessions) {
      const chatId = parseChatIdFromTitle(session.title);
      if (chatId !== null && !this.sessions.has(chatId)) {
        this.sessions.set(chatId, {
          sessionId: session.id,
          isProcessing: false,
          lastActivity: new Date(),
          titled: true,
        });
        recovered++;
      }
    }
    return recovered;
  }

  setCurrentMessageId(chatId: number, messageId: number): void {
    this.updateSession(chatId, { currentMessageId: messageId });
  }

  setProcessing(chatId: number, isProcessing: boolean): void {
    this.updateSession(chatId, { isProcessing });
  }

  setModel(chatId: number, model: ModelConfig): void {
    this.updateSession(chatId, { model });
  }

  getModel(chatId: number): ModelConfig | undefined {
    return this.sessions.get(chatId)?.model;
  }

  deleteSession(chatId: number): boolean {
    return this.sessions.delete(chatId);
  }

  hasSession(chatId: number): boolean {
    return this.sessions.has(chatId);
  }

  getAllSessions(): Array<{ chatId: number; state: SessionState }> {
    return Array.from(this.sessions.entries()).map(([chatId, state]) => ({
      chatId,
      state,
    }));
  }

  getSessionByOpenCodeId(sessionId: string): { chatId: number; state: SessionState } | undefined {
    for (const [chatId, state] of this.sessions) {
      if (state.sessionId === sessionId) {
        return { chatId, state };
      }
    }
    return undefined;
  }
}

export const sessionManager = new SessionManager();
