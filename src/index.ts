import { telegramService } from './services/telegram.js';
import { openCodeService } from './services/opencode.js';
import { sessionManager } from './services/session.js';
import { registerCommands, setupEventHandlers } from './handlers/message.js';
import { config } from './config.js';

async function main(): Promise<void> {
  console.log('🚀 Starting Tele-Code Bridge...');
  console.log(`Log level: ${config.logLevel}`);

  // Initialize OpenCode (connect to existing or start own server)
  await openCodeService.initialize();

  // Check OpenCode connection
  console.log('Checking OpenCode connection...');
  const connected = await openCodeService.checkConnection();

  if (!connected) {
    console.warn('⚠️  Warning: Cannot connect to OpenCode.');
    console.warn('   The bot will start, but you need OpenCode running to process messages.');
  } else {
    console.log('✅ OpenCode connection verified');

    // Recover session mappings from OpenCode session titles
    try {
      const sessions = await openCodeService.listSessions();
      const recovered = sessionManager.recoverFromOpenCode(sessions);
      if (recovered > 0) {
        console.log(`✅ Recovered ${recovered} session mapping(s) from OpenCode`);
      }
    } catch (error) {
      console.warn('⚠️  Failed to recover sessions:', error);
    }
  }

  // Setup event handlers
  setupEventHandlers();

  // Register bot commands
  registerCommands();

  // Start the event stream
  console.log('Starting OpenCode event stream...');
  openCodeService.startEventStream();

  // Start Telegram bot
  await telegramService.start();
  console.log('✅ Telegram bot started successfully');
  console.log('Press Ctrl+C to stop');

  // Graceful shutdown for OpenCode server
  const shutdown = () => openCodeService.shutdown();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
