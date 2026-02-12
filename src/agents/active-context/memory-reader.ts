/**
 * Memory reader for the World Model Analyzer.
 *
 * Reads MEMORY.md + memory/*.md files (OpenClaw's existing memory)
 * plus the three-tier Orca memory structure, concatenating them
 * into a text block that the analyzer LLM can process.
 *
 * In orca (pd-experiment), the World Model Analyzer has Read/Glob/Grep
 * tool access and explores memory interactively. Here, we pre-read
 * all content and pass it inline since our sub-calls are tool-free.
 */

import { listMemoryFiles } from "../../memory/internal.js";
import { MemoryStore } from "../../experience/memory-store.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import fs from "node:fs/promises";

const log = createSubsystemLogger("active-context");

// ---------------------------------------------------------------------------
// Main function
// ---------------------------------------------------------------------------

/**
 * Read all memory content for world model analysis, up to a character budget.
 *
 * Reads from two sources:
 * 1. OpenClaw's existing flat memory (MEMORY.md + memory/*.md)
 * 2. Orca's three-tier structured memory (memory/episodic/, semantic/, models/)
 *
 * Returns a formatted text block ready for the analyzer prompt.
 *
 * @param workspaceDir - The agent's workspace directory
 * @param maxChars - Maximum characters to include (default: 30000)
 */
export async function readMemoryForAnalysis(params: {
  workspaceDir: string;
  maxChars?: number;
}): Promise<string> {
  const { workspaceDir, maxChars = 30_000 } = params;

  const parts: string[] = [];
  let chars = 0;

  const addSection = (label: string, content: string): boolean => {
    if (chars >= maxChars) return false;
    const section = `\n## ${label}\n\n${content}\n`;
    const remaining = maxChars - chars;
    if (section.length <= remaining) {
      parts.push(section);
      chars += section.length;
    } else {
      parts.push(section.slice(0, remaining));
      chars = maxChars;
    }
    return chars < maxChars;
  };

  // 1. Try Orca's structured memory first (has richer content)
  const memoryStore = new MemoryStore(workspaceDir);
  const hasStructuredMemory = await memoryStore.hasContent();

  if (hasStructuredMemory) {
    const structuredContent = await memoryStore.readAllForAnalysis(maxChars);
    if (structuredContent) {
      parts.push(structuredContent);
      chars += structuredContent.length;
    }
  }

  // 2. If we still have budget, add OpenClaw's flat memory files
  if (chars < maxChars) {
    const flatFiles = await listMemoryFiles(workspaceDir);
    for (const filePath of flatFiles) {
      if (chars >= maxChars) break;
      try {
        const content = await fs.readFile(filePath, "utf-8");
        if (content.trim()) {
          // Use relative path for labeling
          const label = filePath.includes("/memory/")
            ? filePath.slice(filePath.indexOf("/memory/") + 1)
            : filePath.split("/").pop() ?? filePath;
          addSection(label, content);
        }
      } catch {
        // skip unreadable files
      }
    }
  }

  const result = parts.join("");

  log.debug("memory read for analysis", {
    hasStructuredMemory,
    totalChars: chars,
    maxChars,
    sections: parts.length,
  });

  return result;
}
