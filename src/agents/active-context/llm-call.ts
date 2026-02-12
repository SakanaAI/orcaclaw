/**
 * Lightweight LLM call wrapper for Active Context sub-agents.
 *
 * Uses `completeSimple` from `@mariozechner/pi-ai` for simple text-in,
 * text-out inference. No tool support, no sessions, no compaction —
 * just a single request/response round-trip.
 */

import type { AssistantMessage, TextContent, Usage } from "@mariozechner/pi-ai";
import { completeSimple } from "@mariozechner/pi-ai";
import type { OpenClawConfig } from "../../config/config.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { getApiKeyForModel, requireApiKey } from "../model-auth.js";
import { resolveModel } from "../pi-embedded-runner/model.js";

const log = createSubsystemLogger("active-context");

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LLMCallResult = {
  text: string;
  usage: Usage;
  model: string;
  durationMs: number;
};

export type LLMCallParams = {
  /** System prompt for the sub-agent. */
  systemPrompt: string;
  /** User message content. */
  userMessage: string;
  /** Model identifier as "provider/modelId" (e.g. "anthropic/claude-sonnet-4-20250514"). */
  modelRef: string;
  /** Max generation tokens (default: 4096). */
  maxTokens?: number;
  /** Temperature (default: 0.3). */
  temperature?: number;
  /** Timeout in milliseconds (default: 30000). */
  timeoutMs?: number;
  /** Abort signal for cancellation. */
  signal?: AbortSignal;
  /** Config for auth resolution. */
  cfg?: OpenClawConfig;
  /** Agent dir for model/auth resolution. */
  agentDir?: string;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseModelRef(ref: string): { provider: string; modelId: string } {
  const slashIndex = ref.indexOf("/");
  if (slashIndex === -1) {
    return { provider: "anthropic", modelId: ref };
  }
  return {
    provider: ref.slice(0, slashIndex),
    modelId: ref.slice(slashIndex + 1),
  };
}

function extractText(message: AssistantMessage): string {
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}

// ---------------------------------------------------------------------------
// Main call
// ---------------------------------------------------------------------------

/**
 * Make a single LLM inference call. Returns the text response plus usage stats.
 *
 * Resolves model and API key using the existing OpenClaw infrastructure,
 * then calls `completeSimple` — a non-streaming, non-tool completion.
 *
 * On error (timeout, abort, API failure), throws with a descriptive message.
 */
export async function callLLM(params: LLMCallParams): Promise<LLMCallResult> {
  const {
    systemPrompt,
    userMessage,
    modelRef,
    maxTokens = 4096,
    temperature = 0.3,
    timeoutMs = 30_000,
    signal,
    cfg,
    agentDir,
  } = params;

  const startMs = Date.now();

  // 1. Resolve model
  const { provider, modelId } = parseModelRef(modelRef);
  const { model, error } = resolveModel(provider, modelId, agentDir, cfg);
  if (!model) {
    throw new Error(`Failed to resolve model ${modelRef}: ${error}`);
  }

  // 2. Resolve API key
  const auth = await getApiKeyForModel({ model, cfg, agentDir });
  const apiKey = requireApiKey(auth, provider);

  // 3. Build timeout controller
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  // Chain external signal
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      throw new Error("LLM call aborted before start");
    }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }

  log.debug(`calling ${modelRef}`, {
    systemPromptChars: systemPrompt.length,
    userMessageChars: userMessage.length,
    maxTokens,
    temperature,
    timeoutMs,
  });

  try {
    const response = await completeSimple(
      model,
      {
        systemPrompt,
        messages: [
          {
            role: "user" as const,
            content: userMessage,
            timestamp: Date.now(),
          },
        ],
      },
      {
        apiKey,
        maxTokens,
        temperature,
        signal: controller.signal,
      },
    );

    const text = extractText(response);
    const durationMs = Date.now() - startMs;

    log.debug(`${modelRef} responded`, {
      durationMs,
      inputTokens: response.usage.input,
      outputTokens: response.usage.output,
      textChars: text.length,
    });

    return {
      text,
      usage: response.usage,
      model: response.model,
      durationMs,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Make an LLM call, returning empty string on failure instead of throwing.
 * Logs the error as a warning.
 */
export async function callLLMSafe(params: LLMCallParams): Promise<LLMCallResult> {
  try {
    return await callLLM(params);
  } catch (err) {
    const durationMs = Date.now() - Date.now();
    log.warn(`LLM call failed (${params.modelRef}): ${err}`);
    return {
      text: "",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      model: params.modelRef,
      durationMs,
    };
  }
}
