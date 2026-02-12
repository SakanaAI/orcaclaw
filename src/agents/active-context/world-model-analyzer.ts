/**
 * World Model Analyzer sub-agent.
 *
 * Reads the Memory Store (both OpenClaw flat and Orca structured)
 * and asks an LLM to produce a world model analysis: upstream issues,
 * person model, causal patterns, danger patterns, predictions with
 * uncertainty levels, and recommendations.
 *
 * Ported from pd-experiment/servers/orca/services/active_context/world_model_analyzer.py.
 *
 * Key difference from orca: The original gives the analyzer Read/Glob/Grep
 * tools to explore memory interactively. We pre-read all content and pass
 * it inline since our sub-calls are tool-free `completeSimple` calls.
 */

import { createSubsystemLogger } from "../../logging/subsystem.js";
import type { ResolvedActiveContextConfig } from "./config.js";
import { callLLMSafe, type LLMCallResult } from "./llm-call.js";
import { getWorldModelAnalyzerPrompt } from "./prompts.js";
import { readMemoryForAnalysis } from "./memory-reader.js";
import type { OpenClawConfig } from "../../config/config.js";

const log = createSubsystemLogger("active-context");

// ---------------------------------------------------------------------------
// Query builder
// ---------------------------------------------------------------------------

function buildAnalyzerQuery(params: {
  userMessage: string;
  senderName?: string;
  senderId?: string;
  channelId?: string;
  platform?: string;
  situationMd: string | null;
  recencySummary: string;
  memoryContent: string;
  language: "en" | "ja";
}): string {
  const {
    userMessage,
    senderName,
    senderId,
    channelId,
    platform,
    situationMd,
    recencySummary,
    memoryContent,
    language,
  } = params;

  const parts: string[] = [];

  // Memory Store content (pre-read)
  if (language === "ja") {
    parts.push("## Memory Store（世界モデル）の内容");
    parts.push("");
    parts.push("以下はMemory Storeの全内容です。この情報を元に分析を行ってください。");
  } else {
    parts.push("## Memory Store (World Model) Content");
    parts.push("");
    parts.push("Below is the full content of the Memory Store. Analyze based on this information.");
  }
  parts.push("");
  parts.push(memoryContent || (language === "ja" ? "（Memory Storeは空です）" : "(Memory Store is empty)"));
  parts.push("");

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

  // Recency Summary
  if (language === "ja") {
    parts.push("## 直近の状況（Recency Summarizerより）");
  } else {
    parts.push("## Recent Context (from Recency Summarizer)");
  }
  parts.push(recencySummary);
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

  parts.push("---");
  parts.push("");
  if (language === "ja") {
    parts.push("上記の情報を元に、世界モデル分析を出力してください。");
  } else {
    parts.push("Based on the information above, produce the world model analysis.");
  }

  return parts.join("\n");
}

// ---------------------------------------------------------------------------
// Main function
// ---------------------------------------------------------------------------

export type WorldModelAnalyzerParams = {
  agentId: string;
  workspaceDir: string;
  config: ResolvedActiveContextConfig;
  userMessage: string;
  senderName?: string;
  senderId?: string;
  channelId?: string;
  platform?: string;
  recencySummary: string;
  signal?: AbortSignal;
  cfg?: OpenClawConfig;
  agentDir?: string;
};

export type WorldModelAnalyzerResult = {
  analysis: string;
  llmResult?: LLMCallResult;
};

/**
 * Analyze the world model for the Main Agent.
 *
 * Steps:
 * 1. Read situation.md from Orca memory
 * 2. Read all memory content (flat + structured)
 * 3. Call LLM with world model analyzer prompt
 */
export async function analyzeWorldModel(
  params: WorldModelAnalyzerParams,
): Promise<WorldModelAnalyzerResult> {
  const { workspaceDir, config, signal, cfg, agentDir } = params;

  log.debug("starting world model analyzer", { agentId: params.agentId });

  // 1. Read memory content
  const memoryContent = await readMemoryForAnalysis({
    workspaceDir,
    maxChars: config.memoryMaxChars,
  });

  // Check if there's anything to analyze
  if (!memoryContent.trim()) {
    const fallback =
      config.language === "ja"
        ? "## 世界モデル分析\n\nMemory Storeが空のため、分析対象がありません。"
        : "## World Model Analysis\n\nMemory Store is empty — no content to analyze.";
    return { analysis: fallback };
  }

  // 2. Read situation.md (may already be included in memoryContent, but read separately for the query)
  const { MemoryStore } = await import("../../experience/memory-store.js");
  const memoryStore = new MemoryStore(workspaceDir);
  const situationMd = await memoryStore.readSituation();

  // 3. Build query
  const query = buildAnalyzerQuery({
    userMessage: params.userMessage,
    senderName: params.senderName,
    senderId: params.senderId,
    channelId: params.channelId,
    platform: params.platform,
    situationMd,
    recencySummary: params.recencySummary,
    memoryContent,
    language: config.language,
  });

  // 4. Call LLM
  // Budget: 60% of total timeout for analyzer (it does heavier analysis)
  const timeoutMs = Math.floor(config.timeoutMs * 0.6);

  const llmResult = await callLLMSafe({
    systemPrompt: getWorldModelAnalyzerPrompt(config.language),
    userMessage: query,
    modelRef: config.analyzerModel,
    maxTokens: 4096,
    temperature: 0.3,
    timeoutMs,
    signal,
    cfg,
    agentDir,
  });

  if (!llmResult.text) {
    const fallback =
      config.language === "ja"
        ? "## 世界モデル分析\n\n分析を生成できませんでした。"
        : "## World Model Analysis\n\nUnable to generate analysis.";
    return { analysis: fallback, llmResult };
  }

  log.debug("world model analyzer completed", {
    analysisChars: llmResult.text.length,
    durationMs: llmResult.durationMs,
    inputTokens: llmResult.usage.input,
    outputTokens: llmResult.usage.output,
  });

  return { analysis: llmResult.text, llmResult };
}
