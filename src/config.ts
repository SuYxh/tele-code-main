import 'dotenv/config';

export interface Config {
  telegram: {
    botToken: string;
    allowedUsers: number[];
  };
  opencode: {
    host: string;
    port?: number;
    directory?: string;
  };
  logLevel: string;
}

function getEnvOrThrow(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function getEnvOrDefault(key: string, defaultValue: string): string {
  return process.env[key] || defaultValue;
}

function parseAllowedUsers(value: string | undefined): number[] {
  if (!value || value.trim() === '') {
    return [];
  }
  return value
    .split(',')
    .map((id) => parseInt(id.trim(), 10))
    .filter((id) => !isNaN(id));
}

export const config: Config = {
  telegram: {
    botToken: getEnvOrThrow('TELEGRAM_BOT_TOKEN'),
    allowedUsers: parseAllowedUsers(process.env.TELEGRAM_ALLOWED_USERS),
  },
  opencode: {
    host: getEnvOrDefault('OPENCODE_HOST', '127.0.0.1'),
    port: process.env.OPENCODE_PORT ? parseInt(process.env.OPENCODE_PORT, 10) : undefined,
    directory: process.env.OPENCODE_DIRECTORY || undefined,
  },
  logLevel: getEnvOrDefault('LOG_LEVEL', 'info'),
};
