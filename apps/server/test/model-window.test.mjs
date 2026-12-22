import test from "node:test";
import assert from "node:assert/strict";
import { configuredWindow, contextCategories, modelContextWindow, parseContextWindows, rememberWindow, reportedWindow } from "../src/model-window.mjs";
import { codexBody, geminiRequest } from "../src/providers/plan-transports.mjs";

test("modelContextWindow returns real windows per model family instead of 200k everywhere", () => {
  assert.equal(modelContextWindow({ model: "gemini-4-hydrogen" }), 1_048_576);
  assert.equal(modelContextWindow({ model: "gemini-2.5-pro" }), 1_048_576);
  assert.equal(modelContextWindow({ model: "claude-sonnet-4-6" }), 1_000_000);
  assert.equal(modelContextWindow({ model: "gpt-5.4" }), 1_050_000);
  assert.equal(modelContextWindow({ model: "gpt-5-codex" }), 272_000);
  assert.equal(modelContextWindow({ model: "glm-5.3" }), 200_000);
  assert.equal(modelContextWindow({ model: "glm-5.3", configWindow: 128_000 }), 128_000);
  // Z.ai's [1m] suffix is the 1M window the Claude-endpoint preset pins; the bare id keeps 200k.
  assert.equal(modelContextWindow({ model: "glm-5.4[1m]" }), 1_000_000);
  assert.equal(modelContextWindow({ model: "GLM-5.3-Flash[1m]" }), 1_000_000);
  assert.equal(modelContextWindow({ model: "glm-5.4" }), 200_000);
  assert.equal(modelContextWindow({ model: "glm-5.4[1m]", configWindow: 400_000 }), 400_000);
});

// Fallback numbers checked against openrouter.ai/api/v1/models (2026-12-21).
test("the family table knows current models: DeepSeek V4 and Kimi K3 are 1M, Opus 4.5 and Haiku 4.5 200k", () => {
  assert.equal(modelContextWindow({ model: "deepseek/deepseek-v4.1-flash-1214" }), 1_048_576);
  assert.equal(modelContextWindow({ model: "deepseek-chat" }), 128_000);
  assert.equal(modelContextWindow({ model: "kimi-k3.1-pro" }), 1_048_576);
  assert.equal(modelContextWindow({ model: "kimi-k2.6" }), 262_144);
  assert.equal(modelContextWindow({ model: "claude-opus-4-5-20251101" }), 200_000);
  assert.equal(modelContextWindow({ model: "claude-haiku-4-5" }), 200_000);
  assert.equal(modelContextWindow({ model: "claude-opus-4-6" }), 1_000_000);
  assert.equal(modelContextWindow({ model: "anthropic/claude-opus-4.7" }), 1_000_000);
  assert.equal(modelContextWindow({ model: "gpt-5.4-mini" }), 400_000);
  assert.equal(modelContextWindow({ model: "qwen3.7-max" }), 1_000_000);
  assert.equal(modelContextWindow({ model: "qwen3-coder" }), 262_144);
});

test("a window an engine reported is remembered per account and model, account prefix and «auto» aside", () => {
  rememberWindow("openai-kimi", "openai-kimi:kimi-k3", 262_144);
  rememberWindow("openai-kimi", "auto", 5);
  rememberWindow("openai-kimi", "x", 0);
  assert.equal(reportedWindow("openai-kimi", "kimi-k3"), 262_144);
  assert.equal(reportedWindow("openai-kimi", "auto"), null);
  assert.equal(reportedWindow("openai-kimi", "x"), null);
  assert.equal(reportedWindow("other", "kimi-k3"), null);
});

test("contextCategories: Griffin's parts scaled down to an engine total smaller than their estimate", () => {
  const rows = Object.fromEntries(contextCategories({ window: 100_000, used: 10_000, parts: { system_prompt: 15_000, system_tools: 5_000 } }).map((c) => [c.key, c.tokens]));
  assert.deepEqual([rows.system_prompt, rows.system_tools, rows.messages, rows.autocompact_buffer, rows.free], [7_500, 2_500, 0, 0, 90_000]);
});

test("parseContextWindows reads a map, a JSON string or «model=size» lines and drops junk", () => {
  assert.deepEqual(parseContextWindows({ "subq-savant-1.4": 4_000_000 }), { "subq-savant-1.4": 4_000_000 });
  assert.deepEqual(parseContextWindows('{"subq-savant-1.4": 4000000}'), { "subq-savant-1.4": 4_000_000 });
  assert.deepEqual(parseContextWindows("subq-savant-1.4=4000000\nglm-5.3: 200k"), { "subq-savant-1.4": 4_000_000, "glm-5.3": 200_000 });
  assert.deepEqual(parseContextWindows({ "a-1": "1_000_000", "b-1": 0, "c-1": "x", auto: 500_000, "": 9 }), { "a-1": 1_000_000 });
  assert.deepEqual(parseContextWindows(null), {});
  assert.deepEqual(parseContextWindows(""), {});
});

test("configuredWindow matches a model exactly, then case-insensitively, then by its bare name", () => {
  const windows = { "subq-savant-1.4": 4_000_000, "GLM-5.3": 200_000 };
  assert.equal(configuredWindow(windows, "subq-savant-1.4"), 4_000_000);
  assert.equal(configuredWindow(windows, "SubQ-Savant-1.4"), 4_000_000);
  assert.equal(configuredWindow(windows, "glm-5.3"), 200_000);
  // A vendor prefix or an effort suffix is not part of the model a person means.
  assert.equal(configuredWindow(windows, "subquadratic/subq-savant-1.4"), 4_000_000);
  assert.equal(configuredWindow(windows, "subq-savant-1.4[1m]"), 4_000_000);
  assert.equal(configuredWindow(windows, "something-else"), null);
  assert.equal(configuredWindow(windows, ""), null);
  assert.equal(configuredWindow(null, "subq-savant-1.4"), null);
});

test("the owner's own window wins over the model family's default", () => {
  // SubQ Savant is not in the family table: 200k before, the owner's 4M after.
  assert.equal(modelContextWindow({ model: "subq-savant-1.4" }), 200_000);
  assert.equal(modelContextWindow({ model: "subq-savant-1.4", configWindow: configuredWindow({ "subq-savant-1.4": 4_000_000 }, "subq-savant-1.4") }), 4_000_000);
  // It also wins over a family entry, and loses to nothing but an unset setting.
  assert.equal(modelContextWindow({ model: "glm-5.3", configWindow: 400_000 }), 400_000);
  // GRIFFIN_CONTEXT_WINDOW still caps nothing: the model's own number is the answer.
  assert.equal(modelContextWindow({ model: "glm-5.3", configWindow: 400_000, envWindow: 128_000 }), 400_000);
});

test("geminiRequest and codexBody translate multimodal image_url and file parts cleanly", () => {
  const payload = {
    model: "gemini-4-hydrogen",
    reasoning_effort: "medium",
    messages: [
      { role: "system", content: "sys" },
      {
        role: "user",
        content: [
          { type: "text", text: "بررسی کن" },
          { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
          { type: "file", file: { filename: "spec.pdf", file_data: "data:application/pdf;base64,JVBERi0=" } },
        ],
      },
    ],
  };

  const gem = geminiRequest(payload);
  assert.equal(gem.contents.length, 1);
  assert.deepEqual(gem.contents[0].parts, [
    { text: "بررسی کن" },
    { inlineData: { mimeType: "image/png", data: "QUJD" } },
    { inlineData: { mimeType: "application/pdf", data: "JVBERi0=" } },
  ]);
  assert.equal(gem.generationConfig.thinkingConfig.thinkingLevel, "medium");

  const codex = codexBody(payload);
  assert.deepEqual(codex.input[0].content, [
    { type: "input_text", text: "بررسی کن" },
    { type: "input_image", image_url: "data:image/png;base64,QUJD" },
    { type: "input_file", filename: "spec.pdf", file_data: "data:application/pdf;base64,JVBERi0=" },
  ]);
});
