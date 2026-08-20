import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, resetConfigCache } from "@/lib/config";
import { transcribePage } from "@/lib/ingest/vision-ocr";

/**
 * The vision cache is the only thing standing between a 349-page scan and the free-tier
 * daily limit, so a cache miss is not a performance detail — it is spent budget that
 * cannot be recovered until tomorrow. These tests pin that a repeat call never reaches
 * the network, and that the response cleanup does not mangle a good transcription.
 */

let dataDir: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "pytough-vision-"));
  process.env.DATA_DIR = dataDir;
  process.env.OPENROUTER_API_KEY = "test-key";
  resetConfigCache();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  delete process.env.DATA_DIR;
  delete process.env.OPENROUTER_API_KEY;
  resetConfigCache();
  await fs.rm(dataDir, { recursive: true, force: true });
});

function modelResponse(content: string): Response {
  return Response.json({ choices: [{ message: { content } }] });
}

/**
 * Stubs the network and reports how many times it was actually hit.
 * The parameters are declared so the recorded call tuple stays typed.
 */
function stubModel(content: string) {
  const spy = vi.fn(async (_url: string, _init: RequestInit) => modelResponse(content));
  vi.stubGlobal("fetch", spy);
  return spy;
}

const PNG = Buffer.from("fake-png-bytes-for-page-42");

describe("transcribePage", () => {
  it("calls the model on a cache miss and caches the result", async () => {
    const spy = stubModel("## 9.3 Problem No. 3\n\nHeat sweep in a vertical fracture.");

    const first = await transcribePage(PNG);
    expect(first.fromCache).toBe(false);
    expect(first.text).toContain("Heat sweep");
    expect(spy).toHaveBeenCalledTimes(1);

    const files = await fs.readdir(loadConfig().visionCacheDir);
    expect(files).toHaveLength(1);
  });

  it("never hits the network for a page it has already transcribed", async () => {
    const spy = stubModel("transcribed content for this page");
    await transcribePage(PNG);
    expect(spy).toHaveBeenCalledTimes(1);

    const second = await transcribePage(PNG);
    expect(second.fromCache).toBe(true);
    expect(second.text).toBe("transcribed content for this page");
    // The whole point: still one call, not two.
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("keys the cache on page content, so a different page is transcribed separately", async () => {
    const spy = stubModel("some page content here");
    await transcribePage(PNG);
    await transcribePage(Buffer.from("a completely different page"));
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("keys the cache on the model, so switching models does not reuse stale output", async () => {
    const spy = stubModel("some page content here");
    await transcribePage(PNG);

    process.env.OPENROUTER_VISION_MODEL = "google/gemma-4-31b-it:free";
    resetConfigCache();
    await transcribePage(PNG);
    delete process.env.OPENROUTER_VISION_MODEL;

    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("sends the page as an image part alongside the prompt", async () => {
    const spy = stubModel("ok");
    await transcribePage(PNG);

    const body = JSON.parse(String(spy.mock.calls[0]![1].body));
    const parts = body.messages[0].content;
    expect(parts.some((p: { type: string }) => p.type === "text")).toBe(true);
    const image = parts.find((p: { type: string }) => p.type === "image_url");
    expect(image.image_url.url).toBe(`data:image/png;base64,${PNG.toString("base64")}`);
  });

  it("strips a conversational preamble the model may prepend", async () => {
    stubModel("Here is the transcription:\n\n# ROCKS\n\nRock type definitions.");
    expect((await transcribePage(PNG)).text).toBe("# ROCKS\n\nRock type definitions.");
  });

  it("unwraps a whole-page markdown fence", async () => {
    stubModel("```markdown\n# PARAM\n\nComputation parameters.\n```");
    expect((await transcribePage(PNG)).text).toBe("# PARAM\n\nComputation parameters.");
  });

  it("leaves an inner code fence intact — TOUGH2 decks are column-sensitive", async () => {
    const transcription = "# Input file\n\n```\nROCKS    1     2650.      .10\n```";
    stubModel(transcription);
    expect((await transcribePage(PNG)).text).toBe(transcription);
  });

  it("returns empty text for a page the model reports as blank", async () => {
    stubModel("[BLANK PAGE]");
    expect((await transcribePage(PNG)).text).toBe("");
  });

  it("writes the cache file under a hash of the render, not the page number", async () => {
    stubModel("content");
    await transcribePage(PNG);
    const [file] = await fs.readdir(loadConfig().visionCacheDir);
    const expected = createHash("sha256")
      .update(loadConfig().OPENROUTER_VISION_MODEL)
      .update(PNG)
      .digest("hex");
    expect(file).toBe(`${expected}.md`);
  });
});
