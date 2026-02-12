/**
 * Event recording system for the Orca experience stream.
 *
 * Stores ExperienceEvents as JSONL files alongside OpenClaw's existing
 * session transcripts. Each episode (conversation turn or session) gets
 * its own events file.
 *
 * File layout:
 *   $STATE_DIR/agents/{agentId}/experience/
 *     events-{episodeId}.jsonl   — event stream for an episode
 *     episodes.json              — episode metadata index
 */

import fs from "node:fs/promises";
import path from "node:path";
import { existsSync, mkdirSync, appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolveStateDir } from "../config/paths.js";
import type { ExperienceEvent, EventBody, Episode } from "./events.js";

// ---------------------------------------------------------------------------
// Path resolution
// ---------------------------------------------------------------------------

function resolveExperienceDir(agentId: string): string {
  const stateDir = resolveStateDir();
  return path.join(stateDir, "agents", agentId, "experience");
}

function resolveEventsFilePath(agentId: string, episodeId: string): string {
  return path.join(resolveExperienceDir(agentId), `events-${episodeId}.jsonl`);
}

function resolveEpisodesIndexPath(agentId: string): string {
  return path.join(resolveExperienceDir(agentId), "episodes.json");
}

// ---------------------------------------------------------------------------
// Episode metadata
// ---------------------------------------------------------------------------

export type EpisodeMetadata = {
  episodeId: string;
  agentId: string;
  sessionKey?: string;
  startedAt: string; // ISO 8601
  endedAt?: string;
  eventCount: number;
};

type EpisodesIndex = {
  episodes: EpisodeMetadata[];
};

// ---------------------------------------------------------------------------
// EventStore
// ---------------------------------------------------------------------------

export class EventStore {
  private readonly agentId: string;

  constructor(agentId: string) {
    this.agentId = agentId;
  }

  /** Ensure experience directory exists. */
  private ensureDir(): void {
    const dir = resolveExperienceDir(this.agentId);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
  }

  // --- Event recording ---

  /**
   * Create a new event and append it to the episode's JSONL file.
   * Returns the created event.
   */
  recordEvent(episodeId: string, body: EventBody, metadata?: Record<string, unknown>): ExperienceEvent {
    this.ensureDir();

    const event: ExperienceEvent = {
      eventId: randomUUID(),
      agentId: this.agentId,
      episodeId,
      body,
      createdAt: new Date().toISOString(),
      metadata,
    };

    const filePath = resolveEventsFilePath(this.agentId, episodeId);
    appendFileSync(filePath, JSON.stringify(event) + "\n");
    return event;
  }

  // --- Convenience recording methods ---

  recordUserMessage(
    episodeId: string,
    params: { platform: string; userId: string; userName?: string; content: string; channelId?: string },
  ): ExperienceEvent {
    return this.recordEvent(episodeId, {
      eventType: "observation",
      observation: {
        body: {
          observationType: "user_message",
          userMessage: {
            platform: params.platform,
            userId: params.userId,
            userName: params.userName,
            content: params.content,
            channelId: params.channelId,
          },
        },
      },
    });
  }

  recordAgentMessage(episodeId: string, content: string, metadata?: Record<string, unknown>): ExperienceEvent {
    return this.recordEvent(episodeId, {
      eventType: "action",
      action: {
        body: {
          actionType: "agent_message",
          agentMessage: { content, metadata },
        },
      },
    });
  }

  recordToolUse(
    episodeId: string,
    params: { toolUseId: string; toolName: string; input: Record<string, unknown> },
  ): ExperienceEvent {
    return this.recordEvent(episodeId, {
      eventType: "action",
      action: {
        body: {
          actionType: "tool_use",
          toolUse: params,
        },
      },
    });
  }

  recordToolResult(
    episodeId: string,
    params: { toolUseId: string; status: "success" | "error"; content: string },
  ): ExperienceEvent {
    return this.recordEvent(episodeId, {
      eventType: "observation",
      observation: {
        body: {
          observationType: "tool_result",
          toolResult: params,
        },
      },
    });
  }

  recordReasoning(episodeId: string, text: string): ExperienceEvent {
    return this.recordEvent(episodeId, {
      eventType: "thinking",
      thinking: {
        body: {
          thinkingType: "reasoning",
          reasoning: { text },
        },
      },
    });
  }

  recordSystemEvent(
    episodeId: string,
    params: { eventType: string; content: string; metadata?: Record<string, unknown> },
  ): ExperienceEvent {
    return this.recordEvent(episodeId, {
      eventType: "observation",
      observation: {
        body: {
          observationType: "system_event",
          systemEvent: params,
        },
      },
    });
  }

  // --- Episode management ---

  /**
   * Start a new episode. Records it in the episodes index.
   */
  async startEpisode(sessionKey?: string): Promise<string> {
    this.ensureDir();
    const episodeId = randomUUID();

    const meta: EpisodeMetadata = {
      episodeId,
      agentId: this.agentId,
      sessionKey,
      startedAt: new Date().toISOString(),
      eventCount: 0,
    };

    const index = await this.readEpisodesIndex();
    index.episodes.push(meta);
    await this.writeEpisodesIndex(index);

    return episodeId;
  }

  /**
   * End an episode. Updates the index with endedAt and event count.
   */
  async endEpisode(episodeId: string): Promise<void> {
    const index = await this.readEpisodesIndex();
    const meta = index.episodes.find((e) => e.episodeId === episodeId);
    if (meta) {
      meta.endedAt = new Date().toISOString();
      const events = await this.readEpisodeEvents(episodeId);
      meta.eventCount = events.length;
      await this.writeEpisodesIndex(index);
    }
  }

  // --- Reading ---

  /**
   * Read all events for an episode from its JSONL file.
   */
  async readEpisodeEvents(episodeId: string): Promise<ExperienceEvent[]> {
    const filePath = resolveEventsFilePath(this.agentId, episodeId);
    try {
      const raw = await fs.readFile(filePath, "utf-8");
      const events: ExperienceEvent[] = [];
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          events.push(JSON.parse(line) as ExperienceEvent);
        } catch {
          // skip malformed lines
        }
      }
      return events;
    } catch {
      return [];
    }
  }

  /**
   * Read events from multiple episodes, ordered by creation time.
   * Returns up to `maxEvents` total events, from the most recent episodes first.
   */
  async readRecentEvents(maxEvents: number): Promise<ExperienceEvent[]> {
    const index = await this.readEpisodesIndex();
    // Sort episodes newest first
    const sorted = [...index.episodes].sort(
      (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
    );

    const allEvents: ExperienceEvent[] = [];
    for (const meta of sorted) {
      if (allEvents.length >= maxEvents) break;
      const events = await this.readEpisodeEvents(meta.episodeId);
      allEvents.push(...events);
    }

    // Sort chronologically and truncate
    return allEvents
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .slice(-maxEvents);
  }

  /**
   * Get episodes that haven't been processed by the learning engine yet.
   * Uses the learning state's lastLearningEpisodeId as a cursor.
   */
  async getUnlearnedEpisodes(lastLearningEpisodeId?: string): Promise<EpisodeMetadata[]> {
    const index = await this.readEpisodesIndex();
    const sorted = [...index.episodes].sort(
      (a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime(),
    );

    if (!lastLearningEpisodeId) {
      return sorted;
    }

    const lastIndex = sorted.findIndex((e) => e.episodeId === lastLearningEpisodeId);
    if (lastIndex === -1) {
      return sorted;
    }
    return sorted.slice(lastIndex + 1);
  }

  /**
   * Build an Episode object from metadata + events.
   */
  async buildEpisode(meta: EpisodeMetadata): Promise<Episode> {
    return {
      episodeId: meta.episodeId,
      events: await this.readEpisodeEvents(meta.episodeId),
    };
  }

  /**
   * List all episode metadata, sorted chronologically.
   */
  async listEpisodes(): Promise<EpisodeMetadata[]> {
    const index = await this.readEpisodesIndex();
    return [...index.episodes].sort(
      (a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime(),
    );
  }

  // --- Index persistence ---

  private async readEpisodesIndex(): Promise<EpisodesIndex> {
    const indexPath = resolveEpisodesIndexPath(this.agentId);
    try {
      const raw = await fs.readFile(indexPath, "utf-8");
      return JSON.parse(raw) as EpisodesIndex;
    } catch {
      return { episodes: [] };
    }
  }

  private async writeEpisodesIndex(index: EpisodesIndex): Promise<void> {
    const indexPath = resolveEpisodesIndexPath(this.agentId);
    await fs.writeFile(indexPath, JSON.stringify(index, null, 2));
  }
}
