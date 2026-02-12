/**
 * Transcript reader for the Recency Summarizer.
 *
 * Reads OpenClaw session JSONL transcripts and converts them into a
 * formatted recency buffer that the summarizer LLM can process.
 *
 * In orca (pd-experiment), this data comes from Redis event streams.
 * Here, we read directly from the JSONL session files that OpenClaw
 * already writes for every conversation.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { listSessionFilesForAgent } from "../../memory/session-files.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";

const log = createSubsystemLogger("active-context");

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type TranscriptMessage = {
  role: "user" | "assistant" | "toolResult";
  content: string | Array<{ type: string; text?: string }>;
  timestamp?: number;
  model?: string;
  stopReason?: string;
};

type TranscriptEntry = {
  type: "message" | "session" | string;
  message?: TranscriptMessage;
};

export type RecencyBufferEntry = {
  timestamp: string; // ISO 8601
  role: "user" | "assistant";
  content: string;
  sessionFile: string;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function extractTextContent(content: string | Array<{ type: string; text?: string }>): string {
  if (typeof content === "string") return content;
  return content
    .filter((block) => block.type === "text" && block.text)
    .map((block) => block.text!)
    .join("\n")
    .trim();
}

async function parseTranscriptFile(filePath: string): Promise<RecencyBufferEntry[]> {
  const entries: RecencyBufferEntry[] = [];
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as TranscriptEntry;
        if (entry.type !== "message" || !entry.message) continue;
        const msg = entry.message;

        // Only include user and assistant messages (skip tool results)
        if (msg.role !== "user" && msg.role !== "assistant") continue;

        const text = extractTextContent(msg.content);
        if (!text) continue;

        entries.push({
          timestamp: msg.timestamp
            ? new Date(msg.timestamp).toISOString()
            : new Date().toISOString(),
          role: msg.role,
          content: text,
          sessionFile: path.basename(filePath),
        });
      } catch {
        // skip malformed lines
      }
    }
  } catch {
    // file may not exist or be unreadable
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Main function
// ---------------------------------------------------------------------------

/**
 * Read recent session transcripts and build a recency buffer.
 *
 * Strategy (matching orca's approach):
 * 1. List all session files for the agent
 * 2. Filter to files modified within the last N days
 * 3. Prioritize the current session's entries
 * 4. Fill remaining token budget with other sessions (newest first)
 * 5. Return entries sorted chronologically
 *
 * @param agentId - The agent whose transcripts to read
 * @param currentSessionFile - Path to the current session's JSONL (prioritized)
 * @param days - How many days of history to include (default: 3)
 * @param maxTokens - Token budget for the recency buffer (default: 50000)
 */
export async function getRecencyBuffer(params: {
  agentId: string;
  currentSessionFile?: string;
  days?: number;
  maxTokens?: number;
}): Promise<RecencyBufferEntry[]> {
  const { agentId, currentSessionFile, days = 3, maxTokens = 50_000 } = params;

  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;

  // 1. List all session files
  const allFiles = await listSessionFilesForAgent(agentId);

  // 2. Filter by modification time
  const recentFiles: Array<{ path: string; mtimeMs: number }> = [];
  for (const filePath of allFiles) {
    try {
      const stat = await fs.stat(filePath);
      if (stat.mtimeMs >= cutoffMs) {
        recentFiles.push({ path: filePath, mtimeMs: stat.mtimeMs });
      }
    } catch {
      // skip
    }
  }

  // Sort newest first
  recentFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

  log.debug("recency buffer: found recent session files", {
    totalFiles: allFiles.length,
    recentFiles: recentFiles.length,
    days,
  });

  // 3. Parse all files
  const currentSessionBase = currentSessionFile ? path.basename(currentSessionFile) : undefined;
  const currentEntries: RecencyBufferEntry[] = [];
  const otherEntries: RecencyBufferEntry[] = [];

  for (const file of recentFiles) {
    const entries = await parseTranscriptFile(file.path);
    const isCurrentSession =
      currentSessionBase && path.basename(file.path) === currentSessionBase;

    if (isCurrentSession) {
      currentEntries.push(...entries);
    } else {
      otherEntries.push(...entries);
    }
  }

  // Sort other entries newest first for priority filling
  otherEntries.sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
  );

  // 4. Build result with token budget
  const result: RecencyBufferEntry[] = [];
  let usedTokens = 0;

  // Current session first (all entries)
  for (const entry of currentEntries) {
    const tokens = estimateTokens(entry.content);
    if (usedTokens + tokens > maxTokens) break;
    result.push(entry);
    usedTokens += tokens;
  }

  // Then other sessions
  for (const entry of otherEntries) {
    const tokens = estimateTokens(entry.content);
    if (usedTokens + tokens > maxTokens) break;
    result.push(entry);
    usedTokens += tokens;
  }

  // 5. Sort chronologically
  result.sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
  );

  log.debug("recency buffer built", {
    currentEntries: currentEntries.length,
    otherEntries: otherEntries.length,
    resultEntries: result.length,
    usedTokens,
  });

  return result;
}

/**
 * Format a recency buffer into a text block for the summarizer prompt.
 */
export function formatRecencyBuffer(entries: RecencyBufferEntry[]): string {
  if (entries.length === 0) {
    return "(No recent events found)";
  }

  return entries
    .map((entry) => {
      const ts = entry.timestamp.replace("T", " ").slice(0, 16);
      const role = entry.role === "user" ? "User" : "Orca";
      // Truncate long entries
      const content =
        entry.content.length > 2000
          ? entry.content.slice(0, 2000) + "..."
          : entry.content;
      return `[${ts}] ${role}: ${content}`;
    })
    .join("\n");
}
