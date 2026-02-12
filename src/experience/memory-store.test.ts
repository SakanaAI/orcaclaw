import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "./memory-store.js";

describe("MemoryStore", () => {
  let tmpDir: string;
  let store: MemoryStore;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "memstore-test-"));
    store = new MemoryStore(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe("ensureStructure", () => {
    it("creates all required directories and index.json", async () => {
      await store.ensureStructure();

      const dirs = ["episodic", "semantic", "models", "snapshots", "_system"];
      for (const dir of dirs) {
        const stat = await fs.stat(path.join(store.root, dir));
        expect(stat.isDirectory()).toBe(true);
      }

      const indexContent = await fs.readFile(
        path.join(store.root, "index.json"),
        "utf-8",
      );
      expect(JSON.parse(indexContent)).toEqual({ nodes: [], relations: [] });
    });

    it("is idempotent", async () => {
      await store.ensureStructure();
      await store.ensureStructure();
      const indexContent = await fs.readFile(
        path.join(store.root, "index.json"),
        "utf-8",
      );
      expect(JSON.parse(indexContent)).toEqual({ nodes: [], relations: [] });
    });
  });

  describe("index", () => {
    it("reads empty index when no file exists", async () => {
      const index = await store.readIndex();
      expect(index).toEqual({ nodes: [], relations: [] });
    });

    it("writes and reads index", async () => {
      await store.ensureStructure();
      const index = {
        nodes: [{ id: "semantic/test", type: "semantic" as const, title: "Test" }],
        relations: [{ source: "semantic/test", target: "models/m1", type: "links_to" }],
      };
      await store.writeIndex(index);
      const read = await store.readIndex();
      expect(read).toEqual(index);
    });
  });

  describe("situation", () => {
    it("returns null when no situation.md", async () => {
      const result = await store.readSituation();
      expect(result).toBeNull();
    });

    it("writes and reads situation.md", async () => {
      await store.ensureStructure();
      await store.writeSituation("Current situation: all good");
      const result = await store.readSituation();
      expect(result).toBe("Current situation: all good");
    });
  });

  describe("tier files", () => {
    it("reads null for missing file", async () => {
      const result = await store.readFile("semantic", "nonexistent.md");
      expect(result).toBeNull();
    });

    it("writes and reads tier files", async () => {
      await store.writeFile("episodic", "2024-01-01_test.md", "# Test Episode");
      const result = await store.readFile("episodic", "2024-01-01_test.md");
      expect(result).toBe("# Test Episode");
    });

    it("lists files in a tier", async () => {
      await store.writeFile("semantic", "person-a.md", "# Person A");
      await store.writeFile("semantic", "person-b.md", "# Person B");
      const files = await store.listFiles("semantic");
      expect(files).toEqual(["person-a.md", "person-b.md"]);
    });

    it("excludes hidden files from list", async () => {
      await store.writeFile("semantic", ".hidden", "hidden");
      await store.writeFile("semantic", "visible.md", "visible");
      const files = await store.listFiles("semantic");
      expect(files).toEqual(["visible.md"]);
    });
  });

  describe("snapshots", () => {
    it("writes and clears snapshots", async () => {
      await store.ensureStructure();
      await store.writeSnapshot("chunk_01.md", "chunk 1");
      await store.writeSnapshot("chunk_02.md", "chunk 2");
      let files = await store.listSnapshots();
      expect(files).toHaveLength(2);

      await store.clearSnapshots();
      files = await store.listSnapshots();
      expect(files).toHaveLength(0);
    });
  });

  describe("learning state", () => {
    it("returns empty object when no state exists", async () => {
      const state = await store.readLearningState();
      expect(state).toEqual({});
    });

    it("writes and reads learning state", async () => {
      await store.ensureStructure();
      const state = {
        lastLearningAt: "2024-01-15T10:00:00.000Z",
        lastLearningEpisodeId: "ep-123",
      };
      await store.writeLearningState(state);
      const read = await store.readLearningState();
      expect(read).toEqual(state);
    });
  });

  describe("readAllForAnalysis", () => {
    it("returns empty string when no content", async () => {
      const result = await store.readAllForAnalysis(10000);
      expect(result).toBe("");
    });

    it("includes structured memory content", async () => {
      await store.ensureStructure();
      await store.writeSituation("Working on project X");
      await store.writeFile("semantic", "person-a.md", "# Person A\nEngineer");

      const index = {
        nodes: [{ id: "semantic/person-a", type: "semantic" as const, title: "Person A" }],
        relations: [],
      };
      await store.writeIndex(index);

      const result = await store.readAllForAnalysis(10000);
      expect(result).toContain("Working on project X");
      expect(result).toContain("Person A");
      expect(result).toContain("1 nodes");
    });

    it("respects character budget", async () => {
      await store.ensureStructure();
      await store.writeSituation("A".repeat(500));
      await store.writeFile("semantic", "big.md", "B".repeat(500));

      const result = await store.readAllForAnalysis(200);
      expect(result.length).toBeLessThanOrEqual(200);
    });
  });

  describe("hasContent", () => {
    it("returns false for empty store", async () => {
      await store.ensureStructure();
      expect(await store.hasContent()).toBe(false);
    });

    it("returns true when index has nodes", async () => {
      await store.ensureStructure();
      await store.writeIndex({
        nodes: [{ id: "test", type: "semantic", title: "Test" }],
        relations: [],
      });
      expect(await store.hasContent()).toBe(true);
    });

    it("returns true when tier has files", async () => {
      await store.writeFile("episodic", "test.md", "content");
      expect(await store.hasContent()).toBe(true);
    });
  });
});
