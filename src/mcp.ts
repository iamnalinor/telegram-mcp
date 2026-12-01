/**
 * MCP tool surface.
 *
 * A fresh server is built per request, for that request's user, so nothing is
 * shared between users. Tools live in src/tools/: sending, changing what was
 * sent, and reading. OpenAI sessions also get task tools. Audio depends on the owner's settings.
 * The prompts tell the model when to reach for each.
 */

import { McpServer } from "@modelcontextprotocol/server";

import { instructions } from "./prompts";
import { registerAudioTools } from "./tools/audio";
import type { ToolContext } from "./tools/common";
import { registerEditTools } from "./tools/edit";
import { registerGuestTools } from "./tools/guest";
import { registerMemoryTools } from "./tools/memory";
import { registerPersonalTools } from "./tools/personal";
import { registerReadTools } from "./tools/read";
import { registerSceneTools } from "./tools/scenes";
import { registerSendTools } from "./tools/send";
import { registerSessionTools } from "./tools/sessions";
import { registerTaskTools } from "./tools/tasks";
import { registerScheduleTools } from "./tools/schedules";

export async function createServer(ctx: ToolContext): Promise<McpServer> {
  const server = new McpServer(
    { name: "telegram", title: "Telegram", version: "1.0.0" },
    {
      instructions: instructions({
        retentionDays: ctx.config.retentionDays,
        botUsername: ctx.bot.username,
        fileHost: new URL(ctx.origin).hostname,
        user: ctx.user,
      }),
    },
  );
  registerSendTools(server, ctx);
  registerEditTools(server, ctx);
  registerPersonalTools(server, ctx);
  registerReadTools(server, ctx);
  registerMemoryTools(server, ctx);
  registerSessionTools(server, ctx);
  registerTaskTools(server, ctx);
  registerScheduleTools(server, ctx);
  await registerAudioTools(server, ctx);
  registerGuestTools(server, ctx);
  registerSceneTools(server, ctx);
  return server;
}
