// Offline provider checks: node --test apps/desktop/managed/web/exa.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import variant from "@jitl/quickjs-singlefile-mjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";

const engine = await newQuickJSWASMModuleFromVariant(variant);
const source = readFileSync(new URL("exa.js", import.meta.url), "utf8");
const rpc = text => ({
  jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] },
});

async function search(response) {
  const deadline = Date.now() + 1500;
  const vm = engine.newContext();
  vm.runtime.setMemoryLimit(32 * 1024 * 1024);
  vm.runtime.setInterruptHandler(() => Date.now() > deadline);
  const evaluate = code => vm.unwrapResult(vm.evalCode(code));
  try {
    const isolated = evaluate("[typeof process, typeof require, typeof fetch, typeof XMLHttpRequest].every(v => v === 'undefined')");
    assert.equal(isolated.consume(v => vm.eq(v,vm.true)), true);
    evaluate(source).dispose();
    const data = vm.newString(JSON.stringify({ query: "public test", response }));
    vm.setProp(vm.global, "inputJson", data);
    data.dispose();
    return JSON.parse(evaluate("JSON.stringify(run(JSON.parse(inputJson)))").consume(v => vm.getString(v)));
  } finally {
    vm.dispose();
  }
}

test("decodes Exa basic text and highlights from a JSON-RPC SSE answer", async () => {
  const answer = rpc([
    "Title: First", "URL: https://example.org/page", "Text: First\n  line", "---",
    "Title: Second", "URL: https://example.org/other", "Highlights:", "matched terms",
  ].join("\n"));
  const sse = ': keepalive\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n' +
    "event: message\r\ndata: " + JSON.stringify(answer) + "\r\n\r\n";
  const expected = { results: [
    { title: "First", url: "https://example.org/page", snippet: "First line" },
    { title: "Second", url: "https://example.org/other", snippet: "matched terms" },
  ] };
  assert.deepEqual(await search(sse), expected);
  assert.deepEqual(await search(JSON.stringify(answer)), expected);
});

test("accepts upstream result arrays, deduplicates and bounds display fields without executing any page text", async () => {
  const rows = [
    { url: "http://example.org" }, { url: "https://user:pw@example.org" },
    { url: "file:///private" }, { url: "javascript:alert(1)" },
    { url: "https://example.org/a", highlights: ["one", "two", 1, null] },
    { url: "https://example.org/a", title: "duplicate" },
    { url: "https://example.org/b", text: '"); throw new Error("injected"); //' },
    ...Array.from({ length: 8 }, (_, i) => ({
      title: "x".repeat(200), text: "y".repeat(800), url: "https://example.org/test/" + i,
    })),
  ];
  const { results } = await search(rpc(JSON.stringify({ results: rows })));
  assert.equal(results.length, 5);
  assert.deepEqual(results[0], { title: "example.org", url: "https://example.org/a", snippet: "one two" });
  assert.equal(results[1].snippet, rows[6].text);
  assert.equal(results[2].title.length, 180);
  assert.equal(results[2].snippet.length, 500);
});

test("rejects rate limits, ambiguous replies, mismatched IDs and malformed payloads without fallback", async () => {
  const valid = rpc("Title: First\nURL: https://example.org\nText: Data");
  for (const response of [
    null, "bad", "", rpc("invalid"), { ...valid, id: 2 },
    { ...valid, result: { ...valid.result, isError: true } },
    { ...valid, result: { ...valid.result, _meta: { "ai.exa/rateLimited": true } } },
    { ...valid, error: { code: -1, message: "private error" } },
    ("data: " + JSON.stringify(valid) + "\n\n").repeat(2),
  ]) {
    await assert.rejects(search(response), /Exa/);
  }
});
