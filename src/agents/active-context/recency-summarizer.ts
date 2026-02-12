/**
 * Recency Summarizer sub-agent.
 *
 * Reads recent session transcripts + situation.md, then asks an LLM
 * to produce a short-term memory briefing for the Main Agent.
 *
 * Ported from pd-experiment/servers/orca/services/active_context/recency_summarizer.py.
 */

import { MemoryStore } from "../../experience/memory-store.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import type { ResolvedActiveContextConfig } from "./config.js";
import { callLLMSafe, type LLMCallResult } from "./llm-call.js";
import { getRecencySummarizerPrompt } from "./prompts.js";
import {
  getRecencyBuffer,
  formatRecencyBuffer,
} from "./transcript-reader.js";
import type { OpenClawConfig } from "../../config/config.js";

const log = createSubsystemLogger("active-context");

// ---------------------------------------------------------------------------
// Query builder
// ---------------------------------------------------------------------------

function buildRecencyQuery(params: {
  userMessage: string;
  senderName?: string;
  senderId?: string;
  channelId?: string;
  platform?: string;
  situationMd: string | null;
  recencyBufferText: string;
  language: "en" | "ja";
}): string {
  const { userMessage, senderName, senderId, channelId, platform, situationMd, recencyBufferText, language } = params;
  const parts: string[] = [];

  // Environmental context
  parts.push("## Environmental Context");
  parts.push(`- Channel: ${channelId ?? "Unknown"}`);
  parts.push(`- User ID: ${senderId ?? "Unknown"}`);
  parts.push(`- User Name: ${senderName ?? "Unknown"}`);
  parts.push(`- Platform: ${platform ?? "Unknown"}`);
  parts.push(`- Timestamp: ${new Date().toISOString()}`);
  parts.push("");

  // Current user message
  if (language === "ja") {
    parts.push("## 今回のユーザーメッセージ");
  } else {
    parts.push("## Current User Message");
  }
  parts.push(`From: ${senderName ?? senderId ?? "Unknown"}`);
  parts.push(`Content: ${userMessage}`);
  parts.push("");

  // situation.md
  if (situationMd) {
    if (language === "ja") {
      parts.push("## situation.md（短期ワーキングメモリ）");
    } else {
      parts.push("## situation.md (Short-term Working Memory)");
    }
    parts.push(situationMd);
    parts.push("");
  }

  // Recency buffer
  if (language === "ja") {
    parts.push("## Recency Buffer（直近のイベントログ）");
  } else {
    parts.push("## Recency Buffer (Recent Event Log)");
  }
  parts.push(recencyBufferText || (language === "ja" ? "（直近のイベントはありません）" : "(No recent events)"));
  parts.push("");

  parts.push("---");
  if (language === "ja") {
    parts.push("上記の情報を元に、直近の状況を要約してください。");
  } else {
    parts.push("Based on the information above, summarize the recent context.");
  }

  return parts.join("\n");
}

// ---------------------------------------------------------------------------
// Main function
// ---------------------------------------------------------------------------

export type RecencySummarizerParams = {
  agentId: string;
  workspaceDir: string;
  config: ResolvedActiveContextConfig;
  userMessage: string;
  senderName?: string;
  senderId?: string;
  channelId?: string;
  platform?: string;
  currentSessionFile?: string;
  signal?: AbortSignal;
  cfg?: OpenClawConfig;
  agentDir?: string;
};

export type RecencySummarizerResult = {
  summary: string;
  llmResult?: LLMCallResult;
};

/**
 * Summarize recent context for the Main Agent.
 *
 * Steps:
 * 1. Read situation.md from Orca memory
 * 2. Build recency buffer from session transcripts
 * 3. Call LLM with recency summarizer prompt
 */
export async function summarizeRecency(
  params: RecencySummarizerParams,
): Promise<RecencySummarizerResult> {
  const { agentId, workspaceDir, config, signal, cfg, agentDir } = params;

  log.debug("starting recency summarizer", { agentId });

  // 1. Read situation.md
  const memoryStore = new MemoryStore(workspaceDir);
  const situationMd = await memoryStore.readSituation();

  // 2. Build recency buffer from transcripts
  const recencyBuffer = await getRecencyBuffer({
    agentId,
    currentSessionFile: params.currentSessionFile,
    days: config.recencyDays,
    maxTokens: config.recencyMaxTokens,
  });

  // Check if there's anything to summarize
  if (recencyBuffer.length === 0 && !situationMd) {
    const fallback =
      config.language === "ja"
        ? "## 直近の状況\n\n直近のイベントはありません。新しい会話を開始します。"
        : "## Recent Context\n\nNo recent events found. Starting a new conversation.";
    return { summary: fallback };
  }

  const recencyBufferText = formatRecencyBuffer(recencyBuffer);

  // 3. Build query
  const query = buildRecencyQuery({
    userMessage: params.userMessage,
    senderName: params.senderName,
    senderId: params.senderId,
    channelId: params.channelId,
    platform: params.platform,
    situationMd,
    recencyBufferText,
    language: config.language,
  });

  // 4. Call LLM
  // Budget: 40% of total timeout for recency
  const timeoutMs = Math.floor(config.timeoutMs * 0.4);

  const llmResult = await callLLMSafe({
    systemPrompt: getRecencySummarizerPrompt(config.language),
    userMessage: query,
    modelRef: config.recencyModel,
    maxTokens: 2048,
    temperature: 0.3,
    timeoutMs,
    signal,
    cfg,
    agentDir,
  });

  if (!llmResult.text) {
    const fallback =
      config.language === "ja"
        ? "## 直近の状況\n\n要約を生成できませんでした。"
        : "## Recent Context\n\nUnable to generate summary.";
    return { summary: fallback, llmResult };
  }

  log.debug("recency summarizer completed", {
    summaryChars: llmResult.text.length,
    durationMs: llmResult.durationMs,
    inputTokens: llmResult.usage.input,
    outputTokens: llmResult.usage.output,
  });

  return { summary: llmResult.text, llmResult };
}
