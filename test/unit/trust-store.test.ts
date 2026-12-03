import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  auditProjectTrust,
  listTrustStore,
  setDefaultProjectTrust,
  updateProjectTrust
} from "../../src/pi/trust-store.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe("Pi trust-store audit & inheritance loop", () => {
  it("previews ancestor inheritance and fallback default on restore-inheritance, and flags .pi/ symlink risks", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-trust-unit-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const agentDir = path.join(tmp, "agent");
    const parentDir = path.join(tmp, "workspace");
    const childDir = path.join(parentDir, "repo-a");
    fs.mkdirSync(path.join(childDir, ".pi", "extensions"), { recursive: true });
    fs.writeFileSync(path.join(childDir, ".pi", "extensions", "tool.ts"), "export default () => {};");
    fs.writeFileSync(
      path.join(childDir, ".pi", "mcp.json"),
      JSON.stringify({ mcpServers: { srv: { command: "node", args: ["srv.js"], env: { API_TOKEN: "secret123" } } } })
    );
    const outsideTarget = path.join(tmp, "outside.md");
    fs.writeFileSync(outsideTarget, "# leaked");
    fs.symlinkSync(outsideTarget, path.join(childDir, ".pi", "SYSTEM.md"));

    // Trust parent, then explicitly deny child -> restoreInheritancePreview must predict inherit_trusted.
    updateProjectTrust(parentDir, true, agentDir);
    updateProjectTrust(childDir, false, agentDir);

    const auditDenied = auditProjectTrust(childDir, agentDir);
    expect(auditDenied.ownDecision).toBe(false);
    expect(auditDenied.effectiveDecision).toBe("denied");
    expect(auditDenied.restoreInheritancePreview.kind).toBe("inherit_trusted");
    expect(fs.realpathSync(auditDenied.restoreInheritancePreview.ancestorPath!)).toBe(fs.realpathSync(parentDir));

    const mcpRes = auditDenied.resources.find((r) => r.relPath === ".pi/mcp.json");
    expect(mcpRes?.risks).toContain("project_mcp");
    expect(mcpRes?.risks).toContain("local_command");
    expect(mcpRes?.preview).toContain("__PI_STUDIO_REDACTED__");
    expect(mcpRes?.preview).not.toContain("secret123");

    const symRes = auditDenied.resources.find((r) => r.relPath === ".pi/SYSTEM.md");
    expect(symRes?.risks).toContain("symlink_target");
    expect(symRes?.preview).toContain("出于安全策略跳过读取目标内容");
    expect(symRes?.preview).not.toContain("# leaked");

    // Restoring inheritance deletes child key -> inherits parent's true decision!
    const afterRestore = updateProjectTrust(childDir, null, agentDir);
    expect(afterRestore.audit.ownDecision).toBeNull();
    expect(afterRestore.audit.effectiveDecision).toBe("trusted");

    // Removing parent decision falls back to defaultProjectTrust ("ask" / "never").
    setDefaultProjectTrust("never", agentDir);
    updateProjectTrust(parentDir, null, agentDir);
    const fallbackAudit = auditProjectTrust(childDir, agentDir);
    expect(fallbackAudit.effectiveDecision).toBe("denied");
    expect(fallbackAudit.restoreInheritancePreview.kind).toBe("fallback_default");
    expect(fallbackAudit.restoreInheritancePreview.defaultProjectTrust).toBe("never");
    expect(listTrustStore(agentDir).defaultProjectTrust).toBe("never");
  });

  it("redacts plaintext secrets appearing beyond the 4 KiB preview cutoff", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-trust-redact-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const agentDir = path.join(tmp, "agent");
    const projectDir = path.join(tmp, "proj");
    fs.mkdirSync(path.join(projectDir, ".pi"), { recursive: true });
    const padding = "x".repeat(4200);
    fs.writeFileSync(
      path.join(projectDir, ".pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          late: {
            command: "node",
            args: ["srv.js"],
            description: padding,
            env: { LATE_TOKEN: "sk-late-secret-999" }
          }
        }
      })
    );

    const audit = auditProjectTrust(projectDir, agentDir);
    const mcpRes = audit.resources.find((r) => r.relPath === ".pi/mcp.json");
    expect(mcpRes?.truncated).toBe(true);
    expect(mcpRes?.preview).not.toContain("sk-late-secret-999");
  });
});
