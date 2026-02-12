/**
 * Active Context system — main entry point.
 *
 * Builds Active Context by running two sequential LLM sub-calls:
 * 1. Recency Summarizer: "What's been happening recently?"
 * 2. World Model Analyzer: "What does memory say about this situation?"
 *
 * The combined output is injected into the Main Agent's system prompt,
 * giving it situational awareness and calibrated confidence for deciding
 * between exploration (asking questions) and exploitation (acting autonomously).
 *
 * Ported from pd-experiment/servers/orca/services/active_context/builder.py.
 */

import type { OpenClawConfig } from "../../config/config.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { resolveActiveContextConfig, type ResolvedActiveContextConfig } from "./config.js";
import { summarizeRecency } from "./recency-summarizer.js";
import { analyzeWorldModel } from "./world-model-analyzer.js";

export { resolveActiveContextConfig, type ResolvedActiveContextConfig } from "./config.js";

const log = createSubsystemLogger("active-context");

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type BuildActiveContextParams = {
  /** Agent ID for config resolution and transcript reading. */
  agentId: string;
  /** Agent workspace directory (where memory/ lives). */
  workspaceDir: string;
  /** Full OpenClaw config. */
  config: OpenClawConfig;
  /** Current user's message text. */
  prompt: string;
  /** Display name of the sender. */
  senderName?: string;
  /** User ID of the sender. */
  senderId?: string;
  /** Channel identifier. */
  channelId?: string;
  /** Platform (e.g. "discord", "telegram", "web"). */
  platform?: string;
  /** Path to the current session's JSONL file (prioritized in recency buffer). */
  currentSessionFile?: string;
  /** Abort signal for cancellation. */
  signal?: AbortSignal;
  /** Agent directory for model/auth resolution. */
  agentDir?: string;
};

export type BuildActiveContextResult = {
  /** The active context text to inject into the system prompt. */
  text: string;
  /** Whether active context was generated (false = fallback/empty). */
  generated: boolean;
  /** Duration of the entire active context build in milliseconds. */
  durationMs: number;
  /** Recency summarizer duration in ms. */
  recencyDurationMs?: number;
  /** World model analyzer duration in ms. */
  analyzerDurationMs?: number;
};

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Build Active Context for the current agent turn.
 *
 * This is the main entry point called from attempt.ts. It:
 * 1. Resolves config (global defaults + per-agent overrides)
 * 2. Runs the Recency Summarizer
 * 3. Runs the World Model Analyzer (receives recency summary as input)
 * 4. Merges results into a single Active Context text block
 *
 * On any error, returns an empty result — the agent runs normally without
 * active context, exactly as it does today.
 */
export async function buildActiveContext(
  params: BuildActiveContextParams,
): Promise<BuildActiveContextResult> {
  const startMs = Date.now();
  const acConfig = resolveActiveContextConfig(params.config, params.agentId);

  log.info("Building Active Context", {
    agentId: params.agentId,
    senderId: params.senderId,
    channelId: params.channelId,
    recencyModel: acConfig.recencyModel,
    analyzerModel: acConfig.analyzerModel,
    timeoutMs: acConfig.timeoutMs,
    language: acConfig.language,
  });

  // Step 1: Recency Summarizer
  const recencyStartMs = Date.now();
  const recencyResult = await summarizeRecency({
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    config: acConfig,
    userMessage: params.prompt,
    senderName: params.senderName,
    senderId: params.senderId,
    channelId: params.channelId,
    platform: params.platform,
    currentSessionFile: params.currentSessionFile,
    signal: params.signal,
    cfg: params.config,
    agentDir: params.agentDir,
  });
  const recencyDurationMs = Date.now() - recencyStartMs;

  // Step 2: World Model Analyzer (receives recency summary)
  const analyzerStartMs = Date.now();
  const analyzerResult = await analyzeWorldModel({
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    config: acConfig,
    userMessage: params.prompt,
    senderName: params.senderName,
    senderId: params.senderId,
    channelId: params.channelId,
    platform: params.platform,
    recencySummary: recencyResult.summary,
    signal: params.signal,
    cfg: params.config,
    agentDir: params.agentDir,
  });
  const analyzerDurationMs = Date.now() - analyzerStartMs;

  // Merge results (matching orca's merge_contexts)
  const text = `# Active Context

${recencyResult.summary}

${analyzerResult.analysis}
`;

  const durationMs = Date.now() - startMs;

  log.info("Active Context built", {
    agentId: params.agentId,
    recencySummaryChars: recencyResult.summary.length,
    analysisChars: analyzerResult.analysis.length,
    totalChars: text.length,
    durationMs,
    recencyDurationMs,
    analyzerDurationMs,
  });

  return {
    text,
    generated: true,
    durationMs,
    recencyDurationMs,
    analyzerDurationMs,
  };
}
