import { describe, expect, it } from "vitest";
import {
  canAllowAlways,
  evaluateAutoModeRisk,
  evaluateToolRisk,
  INTERNAL_AUTO_ALLOW_MCP_TOOLS,
  isSafeReadOnlyBashCommand,
} from "../src/workers/agent/toolRiskPolicy.js";

describe("toolRiskPolicy — read-only shell lexer & three-channel risk evaluation", () => {
  it("accepts strictly read-only shell commands across pipelines, redirects to /dev/null, and safe CLIs", () => {
    const safeCommands = [
      "kubectl config get-contexts 2>&1 | head -50",
      "kubectl --context ms get nodes -o wide",
      'echo "=== PODS ==="; kubectl -n vmks get deploy,sts 2>&1 | grep -i vm',
      "kubectl auth can-i get pods -n default",
      "helm list -A",
      "helm status my-release -n prod",
      "git status && git log -n 5",
      "git branch -a",
      "git remote show origin",
      "docker ps",
      "sed 's/foo/bar/' README.md",
      "find . -maxdepth 3 -name '*.ts'",
      "curl -s https://api.example.com/health",
      "curl -X GET https://api.example.com/health",
      "wget -O - https://api.example.com/health",
      "go test ./...",
      "node -v",
      "python3 --version",
      "KUBECONFIG=/tmp/kube.yaml kubectl get pods 2>/dev/null",
      "ls -la &>/dev/null",
    ];

    for (const cmd of safeCommands) {
      expect(isSafeReadOnlyBashCommand(cmd), `Expected SAFE: ${cmd}`).toBe(true);
    }
  });

  it("fails closed on mutating, destructive, redirection, injection, and sensitive-path shell commands", () => {
    const unsafeCommands = [
      "",
      "   ",
      "kubectl --context ms delete pod foo",
      "kubectl exec my-pod -- sh",
      "kubectl apply -f deploy.yaml",
      "helm uninstall my-release",
      "rm -rf /tmp/x",
      "echo bad > /etc/hosts",
      "echo bad &> /tmp/out.txt",
      "sed -i 's/a/b/' file.txt",
      "sed --in-place 's/a/b/' file.txt",
      "find . -delete",
      "find . -exec rm {} ;",
      "curl -X POST https://api.example.com",
      "curl -d 'x=1' https://api.example.com",
      "curl -o dump.txt https://api.example.com",
      "wget -O dump.txt https://api.example.com",
      "kubectl get pods $(whoami)",
      "echo `id`",
      "cat <(ls)",
      "ls &",
      "PATH=/tmp/evil ls",
      "LD_PRELOAD=/tmp/evil.so ls",
      "git branch -D main",
      "git tag -d v1.0.0",
      "git push origin main",
      "cat ~/.ssh/id_rsa",
      "cat /etc/shadow",
      "cat ~/.aws/credentials",
      "ls | xargs rm",
      "ls | tee out.txt",
      "npm install left-pad",
      'echo "unterminated',
      "FOO=bar",
    ];

    for (const cmd of unsafeCommands) {
      expect(isSafeReadOnlyBashCommand(cmd), `Expected UNSAFE: ${cmd}`).toBe(
        false,
      );
    }
  });

  it("enforces three-channel non-duplicated approval policy for navis MCP, internal host tools, and orchestration tools", () => {
    for (const mode of ["ask", "auto", "bypass"] as const) {
      // Channel 2: ops-daemon /mcp tools always return needsApproval: false on client
      const navisTool = evaluateToolRisk(
        "mcp__navis__k8s_delete_resource",
        { namespace: "prod", name: "app" },
        { permissionMode: mode },
      );
      expect(navisTool.needsApproval).toBe(false);

      // Channel 3 & self-gated internal tools never double-prompt
      for (const toolName of [
        ...INTERNAL_AUTO_ALLOW_MCP_TOOLS,
        "ask_user",
        "Task",
        "stop_task",
      ]) {
        const res = evaluateToolRisk(toolName, {}, { permissionMode: mode });
        expect(res.needsApproval, `${toolName} in ${mode}`).toBe(false);
      }
    }
  });

  it("gates external MCP tools using annotations.readOnlyHint and destructiveHint across ask/auto/bypass", () => {
    // External read-only tool
    expect(
      evaluateToolRisk(
        "mcp__github__list_issues",
        { repo: "navis" },
        {
          permissionMode: "ask",
          mcpAnnotations: { readOnlyHint: true },
        },
      ).needsApproval,
    ).toBe(true);

    expect(
      evaluateToolRisk(
        "mcp__github__list_issues",
        { repo: "navis" },
        {
          permissionMode: "auto",
          mcpAnnotations: { readOnlyHint: true },
        },
      ).needsApproval,
    ).toBe(false);

    // External mutating tool (no readOnlyHint)
    expect(
      evaluateToolRisk(
        "mcp__github__create_issue",
        { title: "bug" },
        {
          permissionMode: "auto",
          mcpAnnotations: { readOnlyHint: false },
        },
      ).needsApproval,
    ).toBe(true);

    // External destructive tool even if readOnlyHint were mistakenly true
    const destructiveMcp = evaluateToolRisk(
      "mcp__db__drop_table",
      { table: "users" },
      {
        permissionMode: "auto",
        mcpAnnotations: { readOnlyHint: true, destructiveHint: true },
        alwaysAllowedTools: new Set(["mcp__db__drop_table"]),
      },
    );
    expect(destructiveMcp.needsApproval).toBe(true);
    expect(destructiveMcp.riskLevel).toBe("destructive");
    expect(canAllowAlways(destructiveMcp.riskLevel)).toBe(false);

    // Bypass mode auto-allows
    expect(
      evaluateToolRisk(
        "mcp__db__drop_table",
        { table: "users" },
        {
          permissionMode: "bypass",
          mcpAnnotations: { destructiveHint: true },
        },
      ).needsApproval,
    ).toBe(false);
  });

  it("forbids allow_always on destructive Bash commands while honoring it on non-destructive tools", () => {
    const alwaysAllowed = new Set(["Bash", "Write"]);

    // Non-destructive Write honors allow_always in ask mode
    const writeNormal = evaluateToolRisk(
      "Write",
      { file_path: "outputs/report.md", content: "hi" },
      { permissionMode: "ask", alwaysAllowedTools: alwaysAllowed },
    );
    expect(writeNormal.needsApproval).toBe(false);

    // Destructive Bash rm -rf MUST ignore allow_always!
    const rmRf = evaluateToolRisk(
      "Bash",
      { command: "rm -rf /tmp/workspace" },
      { permissionMode: "auto", alwaysAllowedTools: alwaysAllowed },
    );
    expect(rmRf.riskLevel).toBe("destructive");
    expect(rmRf.needsApproval).toBe(true);

    // Sensitive read triggers approval in both ask and auto
    expect(
      evaluateToolRisk(
        "Read",
        { file_path: "/home/user/.ssh/id_ed25519" },
        { permissionMode: "auto" },
      ).needsApproval,
    ).toBe(true);
    expect(
      evaluateAutoModeRisk("Edit", { file_path: ".env.production" }).risky,
    ).toBe(true);
    expect(
      evaluateAutoModeRisk("Edit", { file_path: "../outside.txt" }).risky,
    ).toBe(true);
    expect(
      evaluateAutoModeRisk("Write", { file_path: "outputs/notes.md" }).risky,
    ).toBe(false);
  });

  it("gates Bash in ask mode even for safe read-only queries, while auto allows them", () => {
    const safeCmd = { command: "kubectl get nodes" };
    expect(
      evaluateToolRisk("Bash", safeCmd, { permissionMode: "auto" }).needsApproval,
    ).toBe(false);
    expect(
      evaluateToolRisk("Bash", safeCmd, { permissionMode: "ask" }).needsApproval,
    ).toBe(true);
    expect(
      evaluateToolRisk("Bash", safeCmd, { permissionMode: "bypass" }).needsApproval,
    ).toBe(false);
  });
});
