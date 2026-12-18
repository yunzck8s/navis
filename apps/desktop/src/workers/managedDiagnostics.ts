import es5 from "typescript/lib/lib.es5.d.ts?raw";
import core from "typescript/lib/lib.es2015.core.d.ts?raw";
import promise from "typescript/lib/lib.es2015.promise.d.ts?raw";
import dom from "typescript/lib/lib.dom.d.ts?raw";
import ts from "typescript";

// Return only trusted descriptions. Compiler messages may interpolate source
// identifiers, literal contents and paths, including sensitive values.
const descriptions: Record<number, string> = {
  1003: "缺少标识符",
  1005: "缺少语法元素",
  1109: "缺少表达式",
  1128: "需要声明或语句",
  2304: "找不到名称",
  2307: "无法解析导入的模块",
  2322: "赋值类型不兼容",
  2339: "该类型没有此属性",
  2345: "实参类型与参数不匹配",
  2353: "对象包含未声明的属性",
  2451: "块级变量重复声明",
  2554: "实参数量不匹配",
  2551: "属性不存在，请检查拼写",
  2580: "缺少环境类型声明",
  2722: "函数可能未定义",
  2741: "缺少必填属性",
  2769: "没有匹配的重载",
  7006: "参数隐式为 any",
  7026: "缺少 JSX 类型声明",
  18047: "值可能为 null",
  18048: "值可能为 undefined",
};

// Only bundled TypeScript declarations and the selected, renamed source
// snapshot exist for the language service. No tsconfig, plugins or real paths.
export function diagnoseTypes(name: string, text: string) {
  const ext = /\.(?:[mc]?[jt]s|[jt]sx)$/i.exec(name)?.[0].toLowerCase();
  if (!ext) return "";
  const file = "/input" + ext;
  const docs = new Map<string, string>([
    [file, text], ["/lib.es5.d.ts", es5], ["/lib.es2015.core.d.ts", core],
    ["/lib.es2015.promise.d.ts", promise], ["/lib.dom.d.ts", dom],
  ]);
  const options: ts.CompilerOptions = {
    noResolve: true,
    types: [],
    typeRoots: [],
    allowJs: true,
    checkJs: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.Preserve,
    noEmit: true,
    skipLibCheck: true,
    lib: [...docs.keys()].slice(1).map((s) => s.slice(1)),
  };
  const service = ts.createLanguageService({
    getCompilationSettings: () => options,
    getCurrentDirectory: () => "/",
    getScriptFileNames: () => [...docs.keys()],
    getScriptVersion: () => "1",
    getScriptSnapshot: (key) =>
      docs.has(key) ? ts.ScriptSnapshot.fromString(docs.get(key)!) : undefined,
    fileExists: (key) => docs.has(key),
    readFile: (key) => docs.get(key),
    getDefaultLibFileName: () => "/lib.es5.d.ts",
    readDirectory: () => [],
    directoryExists: (dir) => dir === "/",
    getDirectories: () => [],
  });
  try {
    const issues = [
      ...service.getSyntacticDiagnostics(file),
      ...service.getSemanticDiagnostics(file),
    ];
    const rows = issues.slice(0, 24).map((d) => {
      const pos = d.file?.getLineAndCharacterOfPosition(d.start ?? 0);
      const message =
        descriptions[d.code] ?? (d.code < 2000 ? "语法检查未通过" : "请核对该位置的类型或声明");
      return (
        "L" +
        ((pos?.line ?? 0) + 1) +
        ":" +
        ((pos?.character ?? 0) + 1) +
        " TS" +
        d.code +
        " " +
        message
      );
    });
    return [
      "TypeScript 单文件检查 · 未加载项目依赖和配置，缺失导入可能引起误报",
      ...(rows.length ? rows : ["未发现语法或类型问题"]),
      ...(issues.length > 24 ? ["仅显示前 24 项"] : []),
    ].join("\n");
  } finally {
    service.dispose();
  }
}
