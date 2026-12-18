import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import variant from "@jitl/quickjs-singlefile-mjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import { buildLens, packageRoot } from "./build.mjs";

const code = readFileSync(new URL("./lens.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const engine = await newQuickJSWASMModuleFromVariant(variant);

function diagnose(name, text) {
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(32 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  const deadline = performance.now() + 1800;
  runtime.setInterruptHandler(() => performance.now() >= deadline);
  const ctx = runtime.newContext();
  try {
    function evaluate(source) {
      return ctx.unwrapResult(ctx.evalCode(source, "managed.js", { type: "global" })).consume(v => ctx.dump(v));
    }
    evaluate(code);
    ctx.newString(JSON.stringify({ action: "diagnose", name, text }))
      .consume(v => ctx.setProp(ctx.global, "inputJson", v));
    const output = evaluate("run(JSON.parse(inputJson))");
    assert.equal(typeof output, "string");
    assert.ok(Buffer.byteLength(output) < 65536);
    assert.equal(evaluate(["process", "require", "fetch", "std", "os", "Worker", "WebAssembly", "executed"]
      .map(key => "typeof " + key + " === 'undefined'").join(" && ")), true);
    return output;
  } finally {
    ctx.dispose();
    runtime.dispose();
  }
}

test("the pinned npm package reproduces the checked-in guest", { skip: !existsSync(packageRoot) }, () => {
  assert.equal(buildLens(packageRoot), code);
});

test("source and TODO contents stay inside QuickJS and never run", () => {
  const output = diagnose("private-name.ts", [
    "globalThis.executed = true; throw new Error('private-source')",
    "// TODO: private-source",
    "// password = 'private-source'",
    "const opts = { origin: '*' }",
    "// add more validation",
    "const token = 'ghp_" + "x".repeat(25) + "'",
    "-----BEGIN PRIVATE KEY-----",
  ].join("\r\n"));
  assert.match(output, /L2:4 提示 \[TODO\]/);
  assert.match(output, /L3:1 错误 \[no-commented-credentials\]/);
  assert.match(output, /L4:1 错误 \[cors-wildcard\]/);
  assert.match(output, /L5:1 警告 \[placeholder-comments\]/);
  assert.match(output, /L6:1 错误 \[redact\/secrets\]/);
  assert.match(output, /L7:1 错误 \[redact\/secrets\]/);
  assert.doesNotMatch(output, /private-|ghp_|xxxxx|BEGIN|password|executed|TODO:/i);
});

test("file gating, test exemptions and language-specific patterns", () => {
  for (const ext of ["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx"]) {
    assert.match(diagnose("web." + ext, "cors({origin: '*'})"), /cors-wildcard/);
  }
  assert.match(diagnose("web.py", "allow_origins=[\"*\"]"), /cors-wildcard/);
  assert.match(diagnose("web.go", "AllowAllOrigins: true"), /cors-wildcard/);
  for (const name of ["server.rb", "config.yaml", "config.yml", "config.json", ".env"]) {
    assert.match(diagnose(name, "# apiKey: 'examplevalue'"), /no-commented-credentials/);
  }
  assert.doesNotMatch(diagnose("mock-server.ts", "// password='fake'"), /no-commented-credentials/);
  assert.doesNotMatch(diagnose("server.spec.ts", "// add more validation"), /placeholder-comments/);
  assert.doesNotMatch(diagnose("data.txt", "origin: '*'"), /cors-wildcard/);
  assert.match(diagnose("data.txt", "AKIA" + "X".repeat(16)), /redact\/secrets/);
});

test("import coupling uses distinct sources, static imports, and the upstream threshold", () => {
  const imports = Array.from({ length: 15 }, (_, i) => "import {x" + i + "} from 'dep" + i + "';").join("\n");
  const more = imports + "\nimport 'extra';";
  assert.doesNotMatch(diagnose("app.ts", imports + "\nimport 'dep1';\n/*\nimport 'other';\n*/"), /high-import-coupling/);
  assert.match(diagnose("app.ts", more), /high-import-coupling/);
  assert.doesNotMatch(diagnose("index.ts", more), /high-import-coupling/);
});

test("annotation scanning ignores string literals and plain Markdown prose", () => {
  assert.match(diagnose("demo.js", "const msg = 'TODO: fake';"), /未发现问题/);
  assert.match(diagnose("demo.md", "TODO: unmarked"), /未发现问题/);
  assert.match(diagnose("demo.md", "<!-- FIXME: broken -->"), /\[FIXME\]/);
  for (const type of ["HACK", "XXX", "BUG"]) {
    assert.ok(diagnose("code.py", "# " + type + ": item").includes("[" + type + "]"));
  }
});

test("invalid names, binary and oversized snapshots fail closed", () => {
  for (const name of ["", "   ", "..", "../a.ts", "x\\a.ts", "C:a.ts", "a\n.ts", "x".repeat(256), null]) {
    assert.throws(() => diagnose(name, ""), /Invalid snapshot/);
  }
  for (const text of [123, "x\0y", "x".repeat(262145), "\n".repeat(16384), "x".repeat(16385)]) {
    assert.throws(() => diagnose("a.ts", text), /Invalid snapshot|Snapshot too large/);
  }
  assert.match(diagnose("a.ts", ""), /未发现问题/);
});

test("results are bounded and put credentials ahead of annotations", () => {
  const output = diagnose("web.js", "// TODO: item\n".repeat(100) + "// password='example'");
  assert.match(output, /L101:1 错误 \[no-commented-credentials\]/);
  assert.match(output, /另有 61 条/);
  assert.equal(output.split("\n").length, 42);
});

test("long whitespace in comments and incomplete imports stays within the VM budget", () => {
  const spaces = " ".repeat(16300);
  const output = diagnose("test.js", ["// TODO: item" + spaces + "end", "// implement" + spaces, "import" + spaces].join("\n"));
  assert.match(output, /L1:4 提示 \[TODO\]/);
  assert.doesNotMatch(output, /placeholder-comments/);
});
