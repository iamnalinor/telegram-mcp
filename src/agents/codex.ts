/**
 * Codex: the Codex CLI on the user's own machine, run by their relay
 * (src/relay.ts) installed for Codex, signed in to ChatGPT there. The Worker
 * gives each session its id (`cx_…`) and queues its start; the relay tells
 * the thread's id once Codex has one (`agent_sessions` `external_id`), and
 * messages for the session wait for it, then go in one at a time. Each run
 * reaches the bot's tools with a token of its own, bound to its session and
 * handed out with its job (src/relay.ts): what it says it is counts only as
 * that session.
 *
 * Settings, kept encrypted like OpenAI's though none is secret: the model
 * (null: Codex's own default), the sandbox policy and the working directory.
 * A sandboxed run goes inside bubblewrap on the relay (src/relayScript.ts):
 * it sees its own directory, the system's programs and the Codex login, not
 * the user's files. Otherwise Codex has the machine, from the working
 * directory. Policy `others` (the default) sandboxes whatever a third party
 * stands behind — their message, their scene's wake, a session their words
 * went into — `all` everything, `none` nothing.
 *
 * A sandboxed thread lives in the sandbox, apart from the user's own: each
 * session is one or the other for good (`agent_sessions.sandboxed`). A message
 * that requires more isolation than its target starts a new session if
 * routing allows one. An explicit session message can reach an isolated
 * thread within its existing box. A relay that cannot sandbox is not given
 * sandboxed runs: they fail, and nothing runs unsandboxed in their place.
 *
 * A start that fails tells the user once, and the messages queued behind it
 * fail with it: nothing falls back to another provider.
 */

import { bytesToHex, decrypt, encrypt, randomId } from "../crypto";
import { codexRelayState, enqueue, relaySandboxes } from "../relay";
import type { RelayJob, Store } from "../store";
import { payloadOf } from "./claude";
import { modelFamily, resolveModel } from "./models";
import { assistantPrompt, CODEX_PREAMBLE } from "./prompt";
import {
  CALLED_OFF,
  calledOff,
  providerOf,
  type AgentContext,
  type Provider,
  type StartRequest,
} from "./types";

export const SANDBOX_POLICIES = ["all", "others", "none"] as const;
export type SandboxPolicy = (typeof SANDBOX_POLICIES)[number];

export interface CodexConfig {
  model: string | null;
  sandbox: SandboxPolicy;
  /** Where an unsandboxed run starts; null: the relay's home directory. */
  workdir: string | null;
}

export const CODEX_DEFAULTS: CodexConfig = { model: null, sandbox: "others", workdir: null };

const sealedFor = (userId: number) => `agent:codex:${userId}`;

/** The user's Codex settings, or why there are none to use. */
export async function loadCodex(
  store: Store,
  key: CryptoKey,
  userId: number,
): Promise<CodexConfig | "none" | "broken"> {
  const sealed = await store.getAgentConfig("codex");
  if (!sealed) return "none";
  const plain = await decrypt(key, sealed, sealedFor(userId));
  if (!plain) return "broken";
  try {
    const saved = { ...CODEX_DEFAULTS, ...(JSON.parse(plain) as Partial<CodexConfig>) };
    return { ...saved, model: saved.model ? (modelFamily(saved.model) ?? saved.model) : null };
  } catch {
    return "broken";
  }
}

export async function saveCodex(
  store: Store,
  key: CryptoKey,
  userId: number,
  config: CodexConfig,
): Promise<void> {
  await store.setAgentConfig(
    "codex",
    await encrypt(key, JSON.stringify(config), sealedFor(userId)),
  );
}

/** A directory for unsandboxed runs: absolute or under ~, one line, nothing a shell would expand. */
export function workdirOf(text: string): string | null {
  const dir = text.trim();
  return dir.length <= 200 && /^(?:~|(?:~\/|\/)[^\p{Cc}$`"'\\]*)$/u.test(dir) ? dir : null;
}

/**
 * What the relay runs a job with. A sandboxed run gets its session's box on
 * the relay. Fixed when the job is queued: a job waiting in the queue keeps the
 * sandbox and directory it was enqueued with, whatever the settings say later.
 */
function paramsOf(config: CodexConfig, sandboxed: boolean): string {
  return JSON.stringify({
    model: config.model ? resolveModel(config.model) : null,
    modelFamily: config.model && modelFamily(config.model),
    sandbox: sandboxed ? "read-only" : "danger-full-access",
    cwd: sandboxed ? null : config.workdir,
  });
}

/** Whether a run is sandboxed: by the policy, and whether a third party stands behind it. */
function sandboxed(config: CodexConfig, byOther: boolean): boolean {
  return config.sandbox === "all" || (config.sandbox === "others" && byOther);
}

function byOf(request: StartRequest): "user" | "other" {
  return request.kind === "test" || request.by === "user" ? "user" : "other";
}

async function username(ctx: AgentContext): Promise<string | null> {
  return (await ctx.store.getOwner())?.username ?? null;
}

export const codex: Provider = {
  kind: "codex",

  async status(ctx, holder) {
    const config = await loadCodex(ctx.store, ctx.config.secretKey, holder);
    const relay = codexRelayState(await ctx.store.getRelay());
    return {
      start: typeof config === "string" ? config : "set",
      reach: relay === "online" ? "online" : relay === "none" ? "none" : "offline",
    };
  },

  async start(ctx, holder, request) {
    const config = await loadCodex(ctx.store, ctx.config.secretKey, holder);
    if (typeof config === "string") return { ok: false, reason: config, detail: config };
    const row = await ctx.store.getRelay();
    const relay = codexRelayState(row);
    if (relay !== "online") return { ok: false, reason: "relay", detail: `relay ${relay}` };
    const by = byOf(request);
    const boxed = sandboxed(config, by === "other");
    if (boxed && !relaySandboxes(row)) {
      return { ok: false, reason: "sandbox", detail: "the relay cannot sandbox" };
    }
    const id = `cx_${bytesToHex(crypto.getRandomValues(new Uint8Array(12)))}`;
    const reserved = await ctx.store.reserveAgentSession({
      id,
      provider: "codex",
      kind: request.kind === "scheduled" ? "scheduled" : "chat",
      token_exp: null,
      signin: null,
      token_version: null,
      origin: by,
      sandboxed: boxed,
    });
    if (!reserved) return { ok: false, reason: "other", detail: "session already exists" };
    const prompt = assistantPrompt(await username(ctx), CODEX_PREAMBLE);
    if (await calledOff(request)) {
      await ctx.store.dropReservedAgentSession(id);
      return CALLED_OFF;
    }
    await ctx.store.enqueueJob({
      id: `ask_${randomId(9)}`,
      target_session: id,
      body: `${prompt}\n\n---\n\n${payloadOf(request, holder)}\nsession: ${id}`,
      origin: by,
      from_session: null,
      chat_id: null,
      message_id: null,
      thread_id: null,
      wants_answer: 0,
      kind: request.kind === "guest" || request.kind === "scene" ? request.kind : "reply",
      runner: "codex-start",
      params: paramsOf(config, boxed),
    });
    return { ok: true, sessionId: id, sessionUrl: null };
  },

  async deliver(ctx, holder, delivery) {
    const row = await ctx.store.getAgentSession(delivery.session);
    const config = await loadCodex(ctx.store, ctx.config.secretKey, holder);
    // Its start failed: there is no thread to carry on, so a new session takes it.
    if (!row || (row.told === "failed" && !row.external_id) || typeof config === "string") {
      return { ok: false, reach: "none" };
    }
    const relay = codexRelayState(await ctx.store.getRelay());
    if (relay !== "online") return { ok: false, reach: relay === "none" ? "none" : "offline" };
    const from = delivery.job.from_session;
    if (
      delivery.job.kind === "ask" &&
      row.sandboxed !== 1 &&
      from &&
      providerOf(from) === "codex" &&
      (await ctx.store.getAgentSession(from))?.sandboxed === 1
    ) {
      return { ok: false, reach: "sandbox" };
    }
    // A thread a third party ever spoke into stays sandboxed: their words are in it.
    const byOther =
      delivery.job.origin !== "user" ||
      row.origin !== "user" ||
      (await ctx.store.sessionHeardOthers(row.id));
    // The thread is where it started: one that needs the other side takes a new session.
    // Explicit messages can reach an existing box without moving its thread or granting it more access.
    // To an unboxed thread, the sender still has to meet the current policy.
    const boxed =
      (row.sandboxed === 1 && delivery.job.kind === "ask") || sandboxed(config, byOther);
    if (boxed !== (row.sandboxed === 1)) return { ok: false, reach: "sandbox" };
    if (!(await ctx.store.touchAgentSession(row.id))) return { ok: false, reach: "none" };
    const ask = await enqueue(
      ctx.store,
      {
        ...delivery.job,
        target_session: row.id,
        runner: "codex-resume",
        params: paramsOf(config, boxed),
      },
      // The id is said again: a long thread may have lost its first message to compaction.
      async (id) => `Your session id: ${row.id}\n${await delivery.envelope(id)}`,
    );
    return { ok: true, ask };
  },

  link: () => null,
};

/**
 * A Codex start that did not go through, or a message for a session whose
 * start did not: the messages queued behind it fail, the starts in the log
 * that led to it fail, and the user hears once.
 */
export async function codexStartFailed(
  store: Store,
  job: Pick<RelayJob, "target_session" | "error">,
): Promise<{ tell: boolean; error: string }> {
  await store.failAgentSession(job.target_session, "its Codex start failed");
  return {
    tell: await store.tellOnce(job.target_session, "failed"),
    error: job.error ?? "unknown error",
  };
}
