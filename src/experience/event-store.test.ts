import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventStore } from "./event-store.js";

// Mock resolveStateDir to use temp directory
let testStateDir: string;

vi.mock("../config/paths.js", () => ({
  resolveStateDir: () => testStateDir,
}));

describe("EventStore", () => {
  let store: EventStore;

  beforeEach(async () => {
    testStateDir = await fs.mkdtemp(path.join(os.tmpdir(), "evtstore-test-"));
    store = new EventStore("test-agent");
  });

  afterEach(async () => {
    await fs.rm(testStateDir, { recursive: true, force: true });
  });

  describe("recordEvent", () => {
    it("creates event with unique ID and timestamp", () => {
      const event = store.recordEvent("ep-1", {
        eventType: "observation",
        observation: {
          body: {
            observationType: "user_message",
            userMessage: {
              platform: "web",
              userId: "user-1",
              content: "Hello",
            },
          },
        },
      });

      expect(event.eventId).toBeDefined();
      expect(event.agentId).toBe("test-agent");
      expect(event.episodeId).toBe("ep-1");
      expect(event.createdAt).toBeDefined();
      expect(event.body.eventType).toBe("observation");
    });

    it("persists events to JSONL file", async () => {
      store.recordEvent("ep-1", {
        eventType: "observation",
        observation: {
          body: {
            observationType: "user_message",
            userMessage: { platform: "web", userId: "u1", content: "Hi" },
          },
        },
      });
      store.recordEvent("ep-1", {
        eventType: "action",
        action: {
          body: {
            actionType: "agent_message",
            agentMessage: { content: "Hello!" },
          },
        },
      });

      const events = await store.readEpisodeEvents("ep-1");
      expect(events).toHaveLength(2);
      expect(events[0].body.eventType).toBe("observation");
      expect(events[1].body.eventType).toBe("action");
    });
  });

  describe("convenience methods", () => {
    it("recordUserMessage creates observation event", () => {
      const event = store.recordUserMessage("ep-1", {
        platform: "slack",
        userId: "U123",
        userName: "Alice",
        content: "Test message",
      });
      expect(event.body.eventType).toBe("observation");
    });

    it("recordAgentMessage creates action event", () => {
      const event = store.recordAgentMessage("ep-1", "Response text");
      expect(event.body.eventType).toBe("action");
    });

    it("recordReasoning creates thinking event", () => {
      const event = store.recordReasoning("ep-1", "Thinking about...");
      expect(event.body.eventType).toBe("thinking");
    });
  });

  describe("episode management", () => {
    it("starts and ends episodes", async () => {
      const episodeId = await store.startEpisode("session-key-1");
      expect(episodeId).toBeDefined();

      store.recordEvent(episodeId, {
        eventType: "observation",
        observation: {
          body: {
            observationType: "user_message",
            userMessage: { platform: "web", userId: "u1", content: "Hi" },
          },
        },
      });

      await store.endEpisode(episodeId);

      const episodes = await store.listEpisodes();
      expect(episodes).toHaveLength(1);
      expect(episodes[0].episodeId).toBe(episodeId);
      expect(episodes[0].endedAt).toBeDefined();
      expect(episodes[0].eventCount).toBe(1);
    });
  });

  describe("readRecentEvents", () => {
    it("returns events from recent episodes sorted chronologically", async () => {
      const ep1 = await store.startEpisode();
      store.recordUserMessage(ep1, { platform: "web", userId: "u1", content: "msg 1" });
      store.recordAgentMessage(ep1, "reply 1");

      const ep2 = await store.startEpisode();
      store.recordUserMessage(ep2, { platform: "web", userId: "u1", content: "msg 2" });

      const events = await store.readRecentEvents(10);
      expect(events.length).toBeGreaterThanOrEqual(3);
    });

    it("respects maxEvents limit", async () => {
      const ep = await store.startEpisode();
      for (let i = 0; i < 10; i++) {
        store.recordUserMessage(ep, { platform: "web", userId: "u1", content: `msg ${i}` });
      }

      const events = await store.readRecentEvents(5);
      expect(events).toHaveLength(5);
    });
  });

  describe("getUnlearnedEpisodes", () => {
    it("returns all episodes when no lastLearningEpisodeId", async () => {
      await store.startEpisode();
      await store.startEpisode();

      const unlearned = await store.getUnlearnedEpisodes();
      expect(unlearned).toHaveLength(2);
    });

    it("returns only episodes after the last learned one", async () => {
      const ep1 = await store.startEpisode();
      const ep2 = await store.startEpisode();
      const ep3 = await store.startEpisode();

      const unlearned = await store.getUnlearnedEpisodes(ep1);
      expect(unlearned).toHaveLength(2);
      expect(unlearned[0].episodeId).toBe(ep2);
      expect(unlearned[1].episodeId).toBe(ep3);
    });
  });
});
