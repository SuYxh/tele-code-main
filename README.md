# Tele-Code

一个将 Telegram Bot 与本地 OpenCode 实例桥接的中间件，让你可以通过手机远程操控 AI 编程助手。

## 功能特性

- **实时流式输出** — AI 的回复会实时更新到 Telegram 消息中
- **自动发现 OpenCode** — 自动探测本地运行的 OpenCode 服务器
- **模型切换** — 支持在 Telegram 中切换不同的 AI 模型
- **代理支持** — 内置 HTTP/HTTPS 代理支持，适合国内网络环境
- **用户白名单** — 可选的用户授权控制

## 快速开始

### 前置条件

- Node.js >= 18.0.0
- 本地运行的 [OpenCode](https://github.com/opencode-ai/opencode) 实例
- Telegram Bot Token（通过 [@BotFather](https://t.me/BotFather) 创建）

### 安装

```bash
git clone https://github.com/coder-brzhang/tele-code.git
cd tele-code
npm install
```

### 配置

复制 `.env.example` 为 `.env` 并填写配置：

```bash
cp .env.example .env
```

必填配置：

```env
TELEGRAM_BOT_TOKEN=your_bot_token_here
```

可选配置：

```env
# 限制使用者（逗号分隔的 Telegram User ID）
TELEGRAM_ALLOWED_USERS=123456,789012

# OpenCode 服务器地址（默认 127.0.0.1）
OPENCODE_HOST=127.0.0.1

# OpenCode 端口（不填则自动探测）
OPENCODE_PORT=4096

# 项目目录（OpenCode 的工作目录）
OPENCODE_DIRECTORY=/path/to/your/project

# 代理配置（国内用户需要）
HTTP_PROXY=http://127.0.0.1:7890
HTTPS_PROXY=http://127.0.0.1:7890
```

### 运行

```bash
# 编译并运行
npm run build && npm start

# 或者开发模式（热重载）
npm run dev
```

## 使用方法

### Bot 命令

| 命令 | 说明 |
| --- | --- |
| `/start` | 显示欢迎信息 |
| `/new` | 创建新会话 |
| `/status` | 查看当前会话状态 |
| `/abort` | 中止当前任务 |
| `/sessions` | 列出所有会话 |
| `/models` | 查看可用模型 |
| `/model` | 查看/切换当前模型 |

### 切换模型

```
/models              # 查看可用模型列表
/model               # 查看当前使用的模型
/model 1             # 切换到快捷模型 1
/model deepseek deepseek-chat   # 指定 provider 和 model
```

### 普通消息

直接发送文本消息，Bot 会自动创建会话（如果没有）并转发给 OpenCode 处理。

## 架构

```
┌─────────────────┐     ┌──────────────────────┐     ┌─────────────────┐
│  Telegram User  │────▶│   Tele-Code Bridge   │────▶│   OpenCode      │
│                 │◀────│   (本地运行)          │◀────│   (本地运行)     │
└─────────────────┘     └──────────────────────┘     └─────────────────┘
     Polling                    │                        SSE Events
                                ▼
                       ┌──────────────────┐
                       │  Session Manager │
                       │  chatId ↔ sessionId │
                       └──────────────────┘
```

## 项目结构

```
tele-code/
├── src/
│   ├── index.ts              # 入口文件
│   ├── config.ts             # 配置管理
│   ├── services/
│   │   ├── telegram.ts       # Telegram Bot 服务
│   │   ├── opencode.ts       # OpenCode SDK 封装
│   │   └── session.ts        # 会话状态管理
│   ├── handlers/
│   │   └── message.ts        # 消息处理器
│   └── utils/
│       └── formatter.ts      # 消息格式化工具
├── .env.example
├── package.json
└── tsconfig.json
```

## 开发

```bash
# 类型检查
npm run typecheck

# 开发模式
npm run dev

# 构建
npm run build
```

## 相关项目

- [OpenCode](https://github.com/opencode-ai/opencode) — 本地 AI 编程终端
- [opencode-sdk-js](https://github.com/anomalyco/opencode-sdk-js) — OpenCode JavaScript SDK
- [openClaw](https://github.com/AnomalyCo/openClaw) — 完整版的聊天平台 AI 编程集成方案

## License

MIT
