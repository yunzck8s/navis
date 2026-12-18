import variant from "@jitl/quickjs-singlefile-mjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import { verifiedGuest, type GuestJob } from "../shared/managedGuests.js";

// No module loader, host functions, OS handles or promise pump. Host values
// enter via a QuickJS string handle and leave as bounded JSON, never as code.
export async function runGuest(job: GuestJob): Promise<unknown> {
  const { code } = verifiedGuest(job.action);
  const engine = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(32 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  const deadline = performance.now() + 1800;
  runtime.setInterruptHandler(() => performance.now() >= deadline);
  try {
    const ctx = runtime.newContext();
    try {
      const evaluate = (src: string) => {
        const result = ctx.evalCode(src, "managed.js", { type: "global" });
        if (result.error) {
          result.error.dispose();
          throw new Error("隔离模块运行超限或数据格式不受支持");
        }
        return result.value;
      };
      const isolated = evaluate(`[typeof process,typeof require,typeof fetch,typeof XMLHttpRequest,
         typeof WebSocket,typeof Worker,typeof Deno,typeof navigator,typeof WebAssembly,
         typeof std,typeof os].every(v=>v==="undefined")`);
      if (!isolated.consume((v) => ctx.eq(v, ctx.true))) throw new Error("隔离环境无效");
      evaluate(code).dispose();
      ctx.newString(JSON.stringify(job)).consume((v) => ctx.setProp(ctx.global, "inputJson", v));
      const output = evaluate("JSON.stringify(run(JSON.parse(inputJson)))").consume((v) =>
        ctx.getString(v),
      );
      if (Buffer.byteLength(output) > 65536) throw new Error("工具结果过长");
      return JSON.parse(output);
    } finally {
      ctx.dispose();
    }
  } finally {
    runtime.dispose();
  }
}
