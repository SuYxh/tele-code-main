import { createOpencodeClient, createOpencode, type OpencodeClient, type Session, type SessionStatus } from '@opencode-ai/sdk';
import { config } from '../config.js';
import type { ModelConfig } from './session.js';

export type EventCallback = (event: OpenCodeEvent) => void | Promise<void>;

export interface OpenCodeEvent {
  type: string;
  sessionId?: string;
  messageId?: string;
  partId?: string;
  content?: string;
  delta?: string;
  part?: {
    id: string;
    sessionID: string;
    messageID: string;
    type: string;
    text?: string;
  };
  status?: {
    type: string;
    attempt?: number;
    message?: string;
  };
}

export class OpenCodeService {
  private client!: OpencodeClient;
  private serverClose?: () => void;
  private eventAbortController: AbortController | null = null;
  private eventListeners: Map<string, EventCallback[]> = new Map();
  private isListening = false;

  async initialize(): Promise<void> {
    if (config.opencode.port) {
      // Connect to specified port
      const baseUrl = `http://${config.opencode.host}:${config.opencode.port}`;
      console.log(`[OpenCode] Connecting to server at ${baseUrl}`);
      this.client = createOpencodeClient({
        baseUrl,
        directory: config.opencode.directory,
      });
    } else {
      // Try to discover running opencode servers
      const commonPorts = [4096, 60123, 57194, 8080, 3000];
      let connected = false;

      for (const port of commonPorts) {
        const baseUrl = `http://${config.opencode.host}:${port}`;
        console.log(`[OpenCode] Trying to connect to ${baseUrl}...`);

        const testClient = createOpencodeClient({
          baseUrl,
          directory: config.opencode.directory,
        });

        try {
          const response = await testClient.session.list();
          if (!response.error) {
            console.log(`[OpenCode] Connected to existing server at ${baseUrl}`);
            this.client = testClient;
            connected = true;
            break;
          }
        } catch {
          // Port not available, try next
        }
      }

      if (!connected) {
        // No running server found, start our own
        console.log(`[OpenCode] No running server found, starting new server...`);
        const result = await createOpencode({
          hostname: config.opencode.host,
        });
        this.client = result.client;
        this.serverClose = result.server.close;
        console.log(`[OpenCode] Server started at ${result.server.url}`);
      }
    }

    if (config.opencode.directory) {
      console.log(`[OpenCode] Using directory: ${config.opencode.directory}`);
    }
  }

  async checkConnection(): Promise<boolean> {
    try {
      const response = await this.client.session.list();
      if (response.error) {
        console.error('[OpenCode] Connection check failed:', JSON.stringify(response.error));
        return false;
      }
      return true;
    } catch (error) {
      console.error('[OpenCode] Connection check exception:', error);
      return false;
    }
  }

  async createSession(title?: string): Promise<Session> {
    const response = await this.client.session.create({
      ...(title && { body: { title } }),
    });
    if (response.error) {
      throw new Error(`Failed to create session: ${JSON.stringify(response.error)}`);
    }
    return response.data as Session;
  }

  async updateSessionTitle(sessionId: string, title: string): Promise<void> {
    const response = await this.client.session.update({
      path: { id: sessionId },
      body: { title },
    });
    if (response.error) {
      throw new Error(`Failed to update session title: ${JSON.stringify(response.error)}`);
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    const response = await this.client.session.delete({
      path: { id: sessionId },
    });
    if (response.error) {
      throw new Error(`Failed to delete session: ${JSON.stringify(response.error)}`);
    }
  }

  async listSessions(): Promise<Session[]> {
    const response = await this.client.session.list();
    if (response.error) {
      throw new Error(`Failed to list sessions: ${JSON.stringify(response.error)}`);
    }
    return (response.data || []) as Session[];
  }

  async getSession(sessionId: string): Promise<Session> {
    const response = await this.client.session.get({
      path: { id: sessionId },
    });
    if (response.error) {
      throw new Error(`Failed to get session: ${JSON.stringify(response.error)}`);
    }
    return response.data as Session;
  }

  async sendPrompt(sessionId: string, text: string, model?: ModelConfig): Promise<void> {
    console.log(`[OpenCode] Sending prompt to session ${sessionId}: "${text.substring(0, 50)}..."`);
    if (model) {
      console.log(`[OpenCode] Using model: ${model.providerID}/${model.modelID}`);
    }
    const response = await this.client.session.promptAsync({
      path: { id: sessionId },
      body: {
        parts: [{ type: 'text', text }],
        ...(model && { model }),
      },
    });
    if (response.error) {
      throw new Error(`Failed to send prompt: ${JSON.stringify(response.error)}`);
    }
    console.log(`[OpenCode] Prompt sent successfully`);
  }

  async listProviders(): Promise<{
    all: Array<{
      id: string;
      name: string;
      models: Record<string, { id: string; name: string; cost?: { input: number; output: number } }>;
    }>;
    default: Record<string, string>;
    connected: string[];
  }> {
    const response = await this.client.provider.list();
    if (response.error) {
      throw new Error(`Failed to list providers: ${JSON.stringify(response.error)}`);
    }
    const data = response.data as {
      all: Array<{
        id: string;
        name: string;
        models: Record<string, { id: string; name: string; cost?: { input: number; output: number } }>;
      }>;
      default: Record<string, string>;
      connected: string[];
    };
    return data;
  }

  async abortSession(sessionId: string): Promise<void> {
    const response = await this.client.session.abort({
      path: { id: sessionId },
    });
    if (response.error) {
      throw new Error(`Failed to abort session: ${JSON.stringify(response.error)}`);
    }
  }

  async getSessionStatus(sessionId: string): Promise<SessionStatus | undefined> {
    const response = await this.client.session.status();
    if (response.error) {
      throw new Error(`Failed to get session status: ${JSON.stringify(response.error)}`);
    }
    const statuses = response.data as Record<string, SessionStatus>;
    return statuses[sessionId];
  }

  on(eventType: string, callback: EventCallback): void {
    const listeners = this.eventListeners.get(eventType) || [];
    listeners.push(callback);
    this.eventListeners.set(eventType, listeners);
  }

  off(eventType: string, callback: EventCallback): void {
    const listeners = this.eventListeners.get(eventType) || [];
    const index = listeners.indexOf(callback);
    if (index !== -1) {
      listeners.splice(index, 1);
      this.eventListeners.set(eventType, listeners);
    }
  }

  private emit(event: OpenCodeEvent): void {
    const listeners = this.eventListeners.get(event.type) || [];
    const allListeners = this.eventListeners.get('*') || [];

    for (const listener of [...listeners, ...allListeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error('Event listener error:', error);
      }
    }
  }

  async startEventStream(): Promise<void> {
    if (this.isListening) {
      return;
    }

    this.isListening = true;
    this.eventAbortController = new AbortController();

    try {
      const result = await this.client.event.subscribe();
      const stream = result.stream;

      if (!stream) {
        throw new Error('Failed to get event stream');
      }

      console.log('[OpenCode] Event stream connected');

      for await (const event of stream) {
        if (this.eventAbortController?.signal.aborted) {
          break;
        }

        // Debug: log raw event (truncated)
        console.log('[OpenCode] Raw event:', JSON.stringify(event).substring(0, 200));

        // Event structure: { type: string, properties: { ... } }
        const eventData = event as { type?: string; properties?: Record<string, unknown> };
        if (!eventData?.type) {
          continue;
        }

        console.log(`[OpenCode] Event type: ${eventData.type}`);

        const openCodeEvent: OpenCodeEvent = {
          type: eventData.type,
        };

        if (eventData.type === 'message.part.updated') {
          const props = eventData.properties as {
            part?: {
              id: string;
              sessionID: string;
              messageID: string;
              type: string;
              text?: string;
            };
            delta?: string;
          };
          if (props?.part) {
            openCodeEvent.part = props.part;
            openCodeEvent.sessionId = props.part.sessionID;
            openCodeEvent.messageId = props.part.messageID;
            openCodeEvent.partId = props.part.id;
            if (props.part.type === 'text') {
              openCodeEvent.content = props.part.text;
            }
            if (props.delta) {
              openCodeEvent.delta = props.delta;
            }
          }
        } else if (eventData.type === 'session.idle') {
          const props = eventData.properties as { sessionID?: string };
          openCodeEvent.sessionId = props?.sessionID;
        } else if (eventData.type === 'session.updated') {
          const props = eventData.properties as { info?: { id?: string } };
          openCodeEvent.sessionId = props?.info?.id;
        } else if (eventData.type === 'session.status') {
          const props = eventData.properties as {
            sessionID?: string;
            status?: { type: string; attempt?: number; message?: string };
          };
          openCodeEvent.sessionId = props?.sessionID;
          openCodeEvent.status = props?.status;
        }

        this.emit(openCodeEvent);
      }
    } catch (error) {
      if (!this.eventAbortController?.signal.aborted) {
        console.error('Event stream error:', error);
        this.isListening = false;
        // Auto-reconnect after delay
        setTimeout(() => this.startEventStream(), 5000);
      }
    }
  }

  stopEventStream(): void {
    this.isListening = false;
    if (this.eventAbortController) {
      this.eventAbortController.abort();
      this.eventAbortController = null;
    }
  }

  shutdown(): void {
    this.stopEventStream();
    if (this.serverClose) {
      console.log('[OpenCode] Shutting down server...');
      this.serverClose();
    }
  }
}

export const openCodeService = new OpenCodeService();
