/**
 * Three-tier memory store for the Orca cognitive architecture.
 *
 * Manages the workspace memory structure:
 *   memory/
 *     index.json          - graph index (nodes + relations)
 *     situation.md        - short-term working memory (auto-generated)
 *     episodic/           - narrative arc records
 *     semantic/           - concept network
 *     models/             - causal mechanisms
 *     snapshots/          - temporary learning snapshots
 *     _system/            - internal state
 */

import fs from "node:fs/promises";
import path from "node:path";
import { existsSync, mkdirSync } from "node:fs";

// ---------------------------------------------------------------------------
// Index types
// ---------------------------------------------------------------------------

export type IndexNode = {
  id: string;
  type: "episodic" | "semantic" | "models";
  title: string;
  tags?: string[];
};

export type IndexRelation = {
  source: string;
  target: string;
  type: string;
};

export type MemoryIndex = {
  nodes: IndexNode[];
  relations: IndexRelation[];
};

// ---------------------------------------------------------------------------
// Memory store
// ---------------------------------------------------------------------------

const MEMORY_DIRS = ["episodic", "semantic", "models", "snapshots", "_system"] as const;

export class MemoryStore {
  constructor(private readonly workspaceDir: string) {}

  /** Root directory for the three-tier memory. */
  get root(): string {
    return path.join(this.workspaceDir, "memory");
  }

  /** Ensure all required directories exist. */
  async ensureStructure(): Promise<void> {
    for (const dir of MEMORY_DIRS) {
      const dirPath = path.join(this.root, dir);
      if (!existsSync(dirPath)) {
        mkdirSync(dirPath, { recursive: true });
      }
    }
    // Ensure index.json exists
    const indexPath = path.join(this.root, "index.json");
    if (!existsSync(indexPath)) {
      await fs.writeFile(indexPath, JSON.stringify({ nodes: [], relations: [] }, null, 2));
    }
  }

  // --- Index ---

  async readIndex(): Promise<MemoryIndex> {
    const indexPath = path.join(this.root, "index.json");
    try {
      const raw = await fs.readFile(indexPath, "utf-8");
      return JSON.parse(raw) as MemoryIndex;
    } catch {
      return { nodes: [], relations: [] };
    }
  }

  async writeIndex(index: MemoryIndex): Promise<void> {
    const indexPath = path.join(this.root, "index.json");
    await fs.writeFile(indexPath, JSON.stringify(index, null, 2));
  }

  // --- Situation (short-term working memory) ---

  async readSituation(): Promise<string | null> {
    const p = path.join(this.root, "situation.md");
    try {
      return await fs.readFile(p, "utf-8");
    } catch {
      return null;
    }
  }

  async writeSituation(content: string): Promise<void> {
    await fs.writeFile(path.join(this.root, "situation.md"), content);
  }

  // --- Tier files ---

  async readFile(tier: string, filename: string): Promise<string | null> {
    try {
      return await fs.readFile(path.join(this.root, tier, filename), "utf-8");
    } catch {
      return null;
    }
  }

  async writeFile(tier: string, filename: string, content: string): Promise<void> {
    const dirPath = path.join(this.root, tier);
    if (!existsSync(dirPath)) {
      mkdirSync(dirPath, { recursive: true });
    }
    await fs.writeFile(path.join(this.root, tier, filename), content);
  }

  async listFiles(tier: string): Promise<string[]> {
    const dirPath = path.join(this.root, tier);
    try {
      const entries = await fs.readdir(dirPath);
      return entries.filter((e) => !e.startsWith(".")).sort();
    } catch {
      return [];
    }
  }

  // --- Snapshots ---

  async clearSnapshots(): Promise<void> {
    const dir = path.join(this.root, "snapshots");
    try {
      const entries = await fs.readdir(dir);
      for (const entry of entries) {
        if (entry.endsWith(".md")) {
          await fs.unlink(path.join(dir, entry));
        }
      }
    } catch {
      // dir may not exist
    }
  }

  async writeSnapshot(filename: string, content: string): Promise<void> {
    await this.writeFile("snapshots", filename, content);
  }

  async listSnapshots(): Promise<string[]> {
    return this.listFiles("snapshots");
  }

  // --- Learning state ---

  async readLearningState(): Promise<{ lastLearningAt?: string; lastLearningEpisodeId?: string }> {
    try {
      const raw = await fs.readFile(
        path.join(this.root, "_system", "learning-state.json"),
        "utf-8",
      );
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }

  async writeLearningState(state: {
    lastLearningAt?: string;
    lastLearningEpisodeId?: string;
  }): Promise<void> {
    const dir = path.join(this.root, "_system");
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    await fs.writeFile(path.join(dir, "learning-state.json"), JSON.stringify(state, null, 2));
  }

  async saveLearningSession(
    sessionId: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const dir = path.join(this.root, "_system", "learning_history");
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    await fs.writeFile(
      path.join(dir, `${sessionId}.json`),
      JSON.stringify(data, null, 2),
    );
  }

  // --- Bulk read (for active context / world model analyzer) ---

  /**
   * Read all memory content up to a character budget.
   * Returns concatenated content of MEMORY.md (if it exists at workspace root),
   * situation.md, and all tier files.
   */
  async readAllForAnalysis(maxChars: number): Promise<string> {
    const parts: string[] = [];
    let chars = 0;

    const addContent = (label: string, content: string) => {
      if (chars >= maxChars) return;
      const section = `\n## ${label}\n\n${content}\n`;
      const remaining = maxChars - chars;
      if (section.length <= remaining) {
        parts.push(section);
        chars += section.length;
      } else {
        parts.push(section.slice(0, remaining));
        chars = maxChars;
      }
    };

    // 1. MEMORY.md from workspace root (OpenClaw's existing memory file)
    try {
      const memoryMd = await fs.readFile(
        path.join(this.workspaceDir, "MEMORY.md"),
        "utf-8",
      );
      addContent("MEMORY.md (Long-term notes)", memoryMd);
    } catch {
      // no MEMORY.md
    }

    // 2. situation.md
    const situation = await this.readSituation();
    if (situation) {
      addContent("situation.md (Working memory)", situation);
    }

    // 3. index.json summary
    const index = await this.readIndex();
    if (index.nodes.length > 0) {
      const summary = index.nodes
        .map((n) => `- ${n.type}/${n.title}${n.tags?.length ? ` [${n.tags.join(", ")}]` : ""}`)
        .join("\n");
      addContent(
        `Memory Index (${index.nodes.length} nodes, ${index.relations.length} relations)`,
        summary,
      );
    }

    // 4. Tier files (semantic first — people/concepts, then models, then episodic)
    for (const tier of ["semantic", "models", "episodic"] as const) {
      const files = await this.listFiles(tier);
      for (const file of files) {
        if (chars >= maxChars) break;
        const content = await this.readFile(tier, file);
        if (content) {
          addContent(`${tier}/${file}`, content);
        }
      }
    }

    return parts.join("");
  }

  /** Check if the memory store has any structured content (beyond empty index). */
  async hasContent(): Promise<boolean> {
    const index = await this.readIndex();
    if (index.nodes.length > 0) return true;
    for (const tier of ["episodic", "semantic", "models"] as const) {
      const files = await this.listFiles(tier);
      if (files.length > 0) return true;
    }
    return false;
  }
}
