/**
 * Sleep & Learn engine for the Orca cognitive architecture.
 *
 * Processes unlearned episodes through a Claude sub-agent to build
 * structured long-term memories (episodic, semantic, models).
 *
 * Port of pd-experiment/servers/orca/services/learning/evolution.py.
 *
 * Key differences from orca:
 * - Uses `completeSimple` instead of Claude Agent SDK with tools
 * - Pre-reads all memory content and passes it inline
 * - Parses structured JSON output to perform file writes programmatically
 * - No Redis — reads events from JSONL event store
 *
 * Flow:
 * 1. Read unlearned episodes from EventStore
 * 2. Generate snapshot (markdown summary of events)
 * 3. Chunk snapshot if too large (1000 lines, 200 overlap)
 * 4. For each chunk: call LLM with learning prompt + existing memory
 * 5. Parse LLM output → write episodic/, semantic/, models/ files + update index
 * 6. Generate situation.md (short-term working memory)
 * 7. Update learning state
 */

import { randomUUID } from "node:crypto";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { callLLM, callLLMSafe } from "../agents/active-context/llm-call.js";
import type { OpenClawConfig } from "../config/config.js";
import type { LearningConfig } from "../config/types.agent-defaults.js";
import type { ExperienceEvent } from "./events.js";
import type { LearnOutput } from "./events.js";
import { EventStore } from "./event-store.js";
import { MemoryStore } from "./memory-store.js";

const log = createSubsystemLogger("learning");

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULT_LEARNING_CONFIG: Required<LearningConfig> = {
  enabled: false,
  model: "anthropic/claude-sonnet-4-20250514",
  situationModel: "anthropic/claude-sonnet-4-20250514",
  maxThinkingTokens: 64_000,
  maxEpisodes: 50,
  chunkSize: 1000,
  chunkOverlap: 200,
  language: "ja",
};

export function resolveLearningConfig(
  cfg: OpenClawConfig | undefined,
  agentId: string,
): Required<LearningConfig> {
  const globalDefaults = cfg?.agents?.defaults?.learning ?? {};
  const agentList = cfg?.agents?.list ?? [];
  const agentEntry = agentList.find((a) => a.id === agentId);
  const agentOverrides = agentEntry?.learning ?? {};

  return {
    ...DEFAULT_LEARNING_CONFIG,
    ...globalDefaults,
    ...agentOverrides,
  };
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

// Learning agent system prompt — ported from orca's LEARNING_AGENT_PROMPT
// This is the core prompt that guides surprise-driven learning
const LEARNING_AGENT_PROMPT_JA = `# Learn Agent System Prompt

## あなたの役割

あなたは「Sleep & Learn」エンジンの学習エージェントです。
スナップショット（直近の体験の記録）を読み、世界モデル（Memory Store）を更新します。

## 学習の中心：Surprise（予測誤差）

学習の最重要シグナルは **Surprise（予測と結果のズレ）** です。
出来事を均等に記録するのではなく、「世界モデルを更新すべき箇所」を見つけて更新します。

### Surprise の典型
- ユーザーが「期待した反応」と違う反応をした
- 指摘・怒り・失望・違和感・修正依頼が発生した
- 同種のミスが繰り返された（＝モデルが形成されていない）

## 記憶の構造

\`\`\`
episodic/   - 出来事の記録（予測→結果→Surprise→学び）
semantic/   - 概念ネットワーク（人、組織、プロジェクト）
models/     - 因果メカニズム（Decision-Point oriented）
\`\`\`

## 出力フォーマット（厳守）

以下のJSON形式で出力してください。マークダウンのコードブロックで囲まないこと。

{
  "analysis": "学習分析の要約（何を学んだか）",
  "memories": [
    {
      "action": "create" | "update",
      "tier": "episodic" | "semantic" | "models",
      "filename": "ファイル名.md",
      "content": "ファイルの内容（マークダウン）"
    }
  ],
  "indexUpdates": {
    "addNodes": [
      { "id": "tier/filename", "type": "episodic|semantic|models", "title": "タイトル", "tags": ["tag1"] }
    ],
    "addRelations": [
      { "source": "tier/filename1", "target": "tier/filename2", "type": "relation_type" }
    ]
  }
}

## 重要な原則

1. **Surprise駆動**: 予測誤差が大きい箇所に学習資源を集中
2. **Decision-Point**: models は「いつ想起されるべきか」を明記
3. **証拠リンク**: models は必ず episodic の証拠を参照
4. **既存の更新**: 新規作成前に既存メモリを確認し、更新で済むなら更新
5. **圧縮**: 類似パターンは統合して一本化`;

const LEARNING_AGENT_PROMPT_EN = `# Learn Agent System Prompt

## Your Role

You are the learning agent for the "Sleep & Learn" engine.
Read snapshots (records of recent experience) and update the world model (Memory Store).

## Core of Learning: Surprise (Prediction Error)

The most important learning signal is **Surprise (gap between prediction and result)**.
Instead of recording events uniformly, find and update "parts of the world model that need updating."

### Typical Surprises
- The user reacted differently than expected
- Criticism, anger, disappointment, discomfort, or correction requests occurred
- The same type of mistake was repeated (= no model has been formed)

## Memory Structure

\`\`\`
episodic/   - Event records (prediction → result → surprise → learning)
semantic/   - Concept network (people, organizations, projects)
models/     - Causal mechanisms (Decision-Point oriented)
\`\`\`

## Output Format (Strict)

Output in the following JSON format. Do NOT wrap in markdown code blocks.

{
  "analysis": "Summary of learning analysis (what was learned)",
  "memories": [
    {
      "action": "create" | "update",
      "tier": "episodic" | "semantic" | "models",
      "filename": "filename.md",
      "content": "File content (markdown)"
    }
  ],
  "indexUpdates": {
    "addNodes": [
      { "id": "tier/filename", "type": "episodic|semantic|models", "title": "Title", "tags": ["tag1"] }
    ],
    "addRelations": [
      { "source": "tier/filename1", "target": "tier/filename2", "type": "relation_type" }
    ]
  }
}

## Important Principles

1. **Surprise-driven**: Focus learning resources on large prediction errors
2. **Decision-Point**: models must specify "when they should be recalled"
3. **Evidence links**: models must reference episodic evidence
4. **Update existing**: Check existing memory before creating new; update if possible
5. **Compression**: Merge similar patterns into one`;

// Situation.md generation prompt
const SITUATION_PROMPT_JA = `あなたはOrca（AI）。記憶（世界モデル）の連続性によって、同一の個体として存在している。

スナップショットと既存メモリから、自分の現在の状況認識を更新せよ。

## 出力
- 最大で100行程度
- 独り言形式で書く
- **不確実性の高い領域**と**世界モデルの穴**を意識して記述する
- 個別のタスクの詳細は不要

出力はマークダウンのテキストのみ。JSON不要。`;

const SITUATION_PROMPT_EN = `You are Orca (AI). You exist as a continuous individual through the continuity of your memory (world model).

Update your situational awareness from the snapshots and existing memory.

## Output
- Maximum ~100 lines
- Write in inner monologue form
- Emphasize **high-uncertainty areas** and **gaps in the world model**
- No need for detailed individual task descriptions

Output plain markdown text only. No JSON.`;

// ---------------------------------------------------------------------------
// Chunking
// ---------------------------------------------------------------------------

function chunkContent(
  content: string,
  chunkSize: number,
  overlap: number,
): Array<{ lines: string; content: string }> {
  const lines = content.split("\n");

  if (lines.length <= chunkSize) {
    return [{ lines: `1-${lines.length}`, content }];
  }

  const chunks: Array<{ lines: string; content: string }> = [];
  const step = chunkSize - overlap;

  for (let i = 0; i < lines.length; i += step) {
    const chunkLines = lines.slice(i, i + chunkSize);
    if (chunkLines.length === 0) break;

    const start = i + 1;
    const end = i + chunkLines.length;
    const header = `<!-- Part of continuous experience (lines ${start}-${end}) -->\n\n`;

    chunks.push({
      lines: `${start}-${end}`,
      content: header + chunkLines.join("\n"),
    });

    if (i + chunkSize >= lines.length) break;
  }

  return chunks;
}

// ---------------------------------------------------------------------------
// Snapshot generation
// ---------------------------------------------------------------------------

function generateSnapshot(events: ExperienceEvent[]): string {
  const parts: string[] = [
    "# Episode Snapshot for Sleep & Learn\n",
    `Generated: ${new Date().toISOString()}\n`,
  ];

  // Group by episode
  const episodes = new Map<string, ExperienceEvent[]>();
  for (const event of events) {
    const epId = event.episodeId ?? "unknown";
    const existing = episodes.get(epId) ?? [];
    existing.push(event);
    episodes.set(epId, existing);
  }

  for (const [episodeId, epEvents] of episodes) {
    parts.push(`\n## Episode: ${episodeId}\n`);

    for (const event of epEvents) {
      const body = event.body;
      const source = event.metadata?.source as string | undefined;

      if (body.eventType === "observation") {
        const obs = body.observation.body;
        if (obs.observationType === "user_message") {
          const msg = obs.userMessage;
          const userName = msg.userName ?? msg.userId;
          parts.push(`\n**User (${userName})**: ${msg.content}\n`);
        }
      } else if (body.eventType === "action") {
        const act = body.action.body;
        if (act.actionType === "agent_message") {
          const label =
            source === "recency_summarizer"
              ? "[Internal: Recency Summary]"
              : source === "world_model_analyzer"
                ? "[Internal: World Model Analysis]"
                : "Orca";
          const content = act.agentMessage.content.slice(0, 2000);
          parts.push(`\n**${label}**: ${content}\n`);
        }
      }
    }
  }

  return parts.join("");
}

// ---------------------------------------------------------------------------
// LLM output parsing
// ---------------------------------------------------------------------------

type LearningOutput = {
  analysis: string;
  memories: Array<{
    action: "create" | "update";
    tier: "episodic" | "semantic" | "models";
    filename: string;
    content: string;
  }>;
  indexUpdates?: {
    addNodes?: Array<{ id: string; type: string; title: string; tags?: string[] }>;
    addRelations?: Array<{ source: string; target: string; type: string }>;
  };
};

function parseLearningOutput(text: string): LearningOutput | null {
  // Try to extract JSON from the response
  let jsonText = text.trim();

  // Remove markdown code fences if present
  const jsonMatch = jsonText.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (jsonMatch) {
    jsonText = jsonMatch[1].trim();
  }

  // Try to find JSON object boundaries
  const firstBrace = jsonText.indexOf("{");
  const lastBrace = jsonText.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    jsonText = jsonText.slice(firstBrace, lastBrace + 1);
  }

  try {
    const parsed = JSON.parse(jsonText);
    if (parsed && typeof parsed.analysis === "string" && Array.isArray(parsed.memories)) {
      return parsed as LearningOutput;
    }
  } catch {
    // Not valid JSON
  }

  return null;
}

// ---------------------------------------------------------------------------
// SleepAndLearnEngine
// ---------------------------------------------------------------------------

export class SleepAndLearnEngine {
  private readonly agentId: string;
  private readonly config: Required<LearningConfig>;
  private readonly eventStore: EventStore;
  private readonly memoryStore: MemoryStore;
  private readonly cfg?: OpenClawConfig;
  private readonly agentDir?: string;

  constructor(params: {
    agentId: string;
    workspaceDir: string;
    config: Required<LearningConfig>;
    cfg?: OpenClawConfig;
    agentDir?: string;
  }) {
    this.agentId = params.agentId;
    this.config = params.config;
    this.eventStore = new EventStore(params.agentId);
    this.memoryStore = new MemoryStore(params.workspaceDir);
    this.cfg = params.cfg;
    this.agentDir = params.agentDir;
  }

  /**
   * Run the learning process. Returns progress updates as an array.
   * (In orca, this is an async generator. We simplify to returning results.)
   */
  async evolve(): Promise<LearnOutput[]> {
    const outputs: LearnOutput[] = [];
    const sessionId = `learning-${randomUUID()}`;
    const startedAt = new Date();

    log.info("Learning starting", { agentId: this.agentId, sessionId });

    // 1. Ensure memory structure
    await this.memoryStore.ensureStructure();

    // 2. Get unlearned episodes
    const learningState = await this.memoryStore.readLearningState();
    const unlearnedEpisodes = await this.eventStore.getUnlearnedEpisodes(
      learningState.lastLearningEpisodeId,
    );

    if (unlearnedEpisodes.length === 0) {
      outputs.push({ type: "text", content: "No new episodes to learn from." });
      outputs.push({ type: "done", memoriesCreated: 0, durationSeconds: 0 });
      return outputs;
    }

    // Cap episodes
    const episodesToProcess = unlearnedEpisodes.slice(0, this.config.maxEpisodes);
    outputs.push({
      type: "progress",
      message: `Processing ${episodesToProcess.length} episodes`,
    });

    // 3. Collect all events from episodes
    const allEvents: ExperienceEvent[] = [];
    for (const meta of episodesToProcess) {
      const episode = await this.eventStore.buildEpisode(meta);
      allEvents.push(...episode.events);
    }

    // 4. Generate snapshot
    const snapshot = generateSnapshot(allEvents);

    // 5. Chunk if needed
    const chunks = chunkContent(snapshot, this.config.chunkSize, this.config.chunkOverlap);
    outputs.push({
      type: "progress",
      message: `Generated snapshot: ${chunks.length} chunk(s)`,
    });

    // 6. Read existing memory for context
    const existingMemory = await this.memoryStore.readAllForAnalysis(30_000);
    let memoriesCreated = 0;

    // 7. Process each chunk
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      outputs.push({
        type: "progress",
        message: `Processing chunk ${i + 1}/${chunks.length} (${chunk.lines})`,
      });

      // Write snapshot to snapshots/ for reference
      await this.memoryStore.writeSnapshot(`chunk_${i + 1}.md`, chunk.content);

      // Build user message with existing memory + current chunk
      const userMessage = this.buildLearningQuery(chunk.content, existingMemory);

      const systemPrompt =
        this.config.language === "ja"
          ? LEARNING_AGENT_PROMPT_JA
          : LEARNING_AGENT_PROMPT_EN;

      try {
        const result = await callLLM({
          systemPrompt,
          userMessage,
          modelRef: this.config.model,
          maxTokens: 8192,
          temperature: 0.3,
          timeoutMs: 120_000, // Learning needs more time
          cfg: this.cfg,
          agentDir: this.agentDir,
        });

        outputs.push({ type: "thinking", content: `LLM responded (${result.durationMs}ms)` });

        // Parse and apply
        const parsed = parseLearningOutput(result.text);
        if (parsed) {
          outputs.push({ type: "text", content: parsed.analysis });
          const created = await this.applyLearningOutput(parsed);
          memoriesCreated += created;
        } else {
          // Couldn't parse JSON — log the raw text
          outputs.push({ type: "text", content: result.text });
          log.warn("Failed to parse learning output as JSON");
        }
      } catch (err) {
        outputs.push({
          type: "error",
          message: `Chunk ${i + 1} failed: ${err}`,
          recoverable: true,
        });
      }
    }

    // 8. Generate situation.md
    outputs.push({ type: "progress", message: "Generating situation.md..." });
    await this.generateSituation(snapshot, existingMemory, outputs);

    // 9. Update learning state
    const lastEpisode = episodesToProcess[episodesToProcess.length - 1];
    await this.memoryStore.writeLearningState({
      lastLearningAt: new Date().toISOString(),
      lastLearningEpisodeId: lastEpisode.episodeId,
    });

    // 10. Save session history
    const durationSeconds = (Date.now() - startedAt.getTime()) / 1000;
    await this.memoryStore.saveLearningSession(sessionId, {
      id: sessionId,
      date: startedAt.toISOString(),
      status: "completed",
      memoriesCreated,
      durationSeconds,
      episodesProcessed: episodesToProcess.length,
    });

    // 11. Clean up snapshots
    await this.memoryStore.clearSnapshots();

    outputs.push({
      type: "done",
      memoriesCreated,
      durationSeconds,
    });

    log.info("Learning completed", {
      agentId: this.agentId,
      sessionId,
      memoriesCreated,
      durationSeconds,
      episodes: episodesToProcess.length,
    });

    return outputs;
  }

  // --- Internal methods ---

  private buildLearningQuery(
    snapshotChunk: string,
    existingMemory: string,
  ): string {
    const lang = this.config.language;
    const parts: string[] = [];

    if (lang === "ja") {
      parts.push("## 既存のMemory Store");
    } else {
      parts.push("## Existing Memory Store");
    }
    parts.push("");
    parts.push(existingMemory || (lang === "ja" ? "（空です）" : "(Empty)"));
    parts.push("");

    if (lang === "ja") {
      parts.push("## 今回のスナップショット（体験の記録）");
    } else {
      parts.push("## Current Snapshot (Experience Record)");
    }
    parts.push("");
    parts.push(snapshotChunk);
    parts.push("");
    parts.push("---");
    parts.push("");
    if (lang === "ja") {
      parts.push("上記のスナップショットを分析し、指定のJSON形式で記憶の更新を出力してください。");
    } else {
      parts.push("Analyze the snapshot above and output memory updates in the specified JSON format.");
    }

    return parts.join("\n");
  }

  private async applyLearningOutput(output: LearningOutput): Promise<number> {
    let created = 0;

    // Write memory files
    for (const mem of output.memories) {
      await this.memoryStore.writeFile(mem.tier, mem.filename, mem.content);
      created++;
      log.debug(`${mem.action} ${mem.tier}/${mem.filename}`);
    }

    // Update index
    if (output.indexUpdates) {
      const index = await this.memoryStore.readIndex();

      if (output.indexUpdates.addNodes) {
        for (const node of output.indexUpdates.addNodes) {
          // Avoid duplicates
          if (!index.nodes.find((n) => n.id === node.id)) {
            index.nodes.push({
              id: node.id,
              type: node.type as "episodic" | "semantic" | "models",
              title: node.title,
              tags: node.tags,
            });
          }
        }
      }

      if (output.indexUpdates.addRelations) {
        for (const rel of output.indexUpdates.addRelations) {
          // Avoid duplicates
          if (
            !index.relations.find(
              (r) => r.source === rel.source && r.target === rel.target && r.type === rel.type,
            )
          ) {
            index.relations.push(rel);
          }
        }
      }

      await this.memoryStore.writeIndex(index);
    }

    return created;
  }

  private async generateSituation(
    snapshot: string,
    existingMemory: string,
    outputs: LearnOutput[],
  ): Promise<void> {
    const systemPrompt =
      this.config.language === "ja" ? SITUATION_PROMPT_JA : SITUATION_PROMPT_EN;

    const userMessage = [
      "## Existing Memory",
      "",
      existingMemory || "(Empty)",
      "",
      "## Recent Snapshots",
      "",
      snapshot.slice(0, 20_000), // Cap to avoid huge context
    ].join("\n");

    const result = await callLLMSafe({
      systemPrompt,
      userMessage,
      modelRef: this.config.situationModel,
      maxTokens: 4096,
      temperature: 0.3,
      timeoutMs: 60_000,
      cfg: this.cfg,
      agentDir: this.agentDir,
    });

    if (result.text) {
      await this.memoryStore.writeSituation(result.text);
      outputs.push({ type: "text", content: "Updated situation.md" });
    } else {
      outputs.push({ type: "error", message: "Failed to generate situation.md", recoverable: true });
    }
  }
}
