import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acpPermissionsPath,
  classifyAcpPermissionDialog,
  isAcpProviderId,
  normalizeAcpPermissionMode,
  readAcpPermissions,
  resolveAcpPermissionMode,
  toAntigravityMode,
  toQoderCliMode,
  writeAcpPermissions
} from "../../extensions/acp-permissions.mjs";
import {
  DEFAULT_QODER_PERMISSION_MODE,
  normalizeQoderPermissionMode,
  readQoderPermissionMode,
  writeQoderPermissionMode
} from "../../extensions/qoder/settings.mjs";
import { permissionChoice, qoderModels, resolveQoderThoughtLevel } from "../../extensions/qoder/acp.mjs";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-acp-permissions-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("universal ACP & Qoder permission settings", () => {
  it("normalizes canonical modes, aliases, and ACP provider identifiers", () => {
    expect(normalizeAcpPermissionMode("ask")).toBe("ask");
    expect(normalizeAcpPermissionMode("default")).toBe("ask");
    expect(normalizeAcpPermissionMode("auto_edit")).toBe("auto_edit");
    expect(normalizeAcpPermissionMode("accept_edits")).toBe("auto_edit");
    expect(normalizeAcpPermissionMode("auto")).toBe("auto");
    expect(normalizeAcpPermissionMode("allow_all")).toBe("allow_all");
    expect(normalizeAcpPermissionMode("bypass_permissions")).toBe("allow_all");
    expect(normalizeAcpPermissionMode("yolo")).toBe("allow_all");
    expect(normalizeAcpPermissionMode("dont_ask")).toBeUndefined();

    expect(isAcpProviderId("qoder-acp")).toBe(true);
    expect(isAcpProviderId("antigravity-acp")).toBe(true);
    expect(isAcpProviderId("claude-acp")).toBe(true);
    expect(isAcpProviderId("cursor-acp")).toBe(true);
    expect(isAcpProviderId("openai")).toBe(false);
    expect(isAcpProviderId("anthropic")).toBe(false);

    expect(toQoderCliMode("ask")).toBe("default");
    expect(toQoderCliMode("auto_edit")).toBe("accept_edits");
    expect(toQoderCliMode("auto")).toBe("auto");
    expect(toQoderCliMode("allow_all")).toBe("bypass_permissions");

    expect(toAntigravityMode("ask")).toBe("default");
    expect(toAntigravityMode("auto_edit")).toBe("auto_edit");
    expect(toAntigravityMode("auto")).toBe("auto_edit");
    expect(toAntigravityMode("allow_all")).toBe("yolo");
  });

  it("persists global default, per-provider overrides, inherit resets, and legacy qoder-settings fallback", () => {
    const dir = tempDir();
    expect(readAcpPermissions(dir)).toEqual({ defaultMode: "ask", providers: {} });
    expect(readQoderPermissionMode(dir)).toBe(DEFAULT_QODER_PERMISSION_MODE);

    // Legacy qoder-settings.json compatibility
    mkdirSync(join(dir, "pi-studio"), { recursive: true });
    writeFileSync(join(dir, "pi-studio", "qoder-settings.json"), JSON.stringify({ permissionMode: "auto" }), "utf8");
    expect(readAcpPermissions(dir)).toEqual({ defaultMode: "ask", providers: { "qoder-acp": "auto" } });
    expect(readQoderPermissionMode(dir)).toBe("auto");

    // Global default applies to any current or future ACP provider without override
    writeAcpPermissions(dir, { defaultMode: "allow_all" });
    expect(resolveAcpPermissionMode(dir, "antigravity-acp")).toBe("allow_all");
    expect(resolveAcpPermissionMode(dir, "future-custom-acp")).toBe("allow_all");
    expect(resolveAcpPermissionMode(dir, "qoder-acp")).toBe("auto");

    // Per-provider override + reset to inherit
    writeAcpPermissions(dir, { providerId: "future-custom-acp", mode: "auto_edit" });
    expect(resolveAcpPermissionMode(dir, "future-custom-acp")).toBe("auto_edit");
    writeAcpPermissions(dir, { providerId: "future-custom-acp", mode: "inherit" });
    expect(resolveAcpPermissionMode(dir, "future-custom-acp")).toBe("allow_all");

    // Direct Qoder helper writes into unified acp-permissions.json
    expect(normalizeQoderPermissionMode("bypass_permissions")).toBe("bypass_permissions");
    expect(writeQoderPermissionMode(dir, "bypass_permissions")).toBe("bypass_permissions");
    expect(readQoderPermissionMode(dir)).toBe("bypass_permissions");
    const saved = JSON.parse(readFileSync(acpPermissionsPath(dir), "utf8"));
    expect(saved.providers["qoder-acp"]).toBe("allow_all");
  });

  it("classifies ACP tool permission dialogs accurately without false positives", () => {
    // Qoder confirm dialog
    expect(
      classifyAcpPermissionDialog({
        method: "confirm",
        title: "Qoder · Tool permission",
        message: "Run bash: npm test"
      })
    ).toEqual({
      isPermission: true,
      approveResponse: { confirmed: true },
      denyResponse: { confirmed: false }
    });

    // Antigravity or future ACP select dialog
    expect(
      classifyAcpPermissionDialog({
        method: "select",
        title: "Allow ReadFile on package.json?",
        options: ["Allow once", "Allow always", "Reject"]
      })
    ).toEqual({
      isPermission: true,
      approveResponse: { value: "Allow once" },
      denyResponse: { value: "Reject" }
    });

    expect(classifyAcpPermissionDialog({ method: "select", title: "读取文件",
      options: ["1. 始终允许 [allow always]", "2. 本次允许 [allow once]", "3. 拒绝 [reject once]"]
    }, "antigravity-acp")).toMatchObject({
      approveResponse: { value: "2. 本次允许 [allow once]" }, denyResponse: { value: "3. 拒绝 [reject once]" }
    });
    expect(classifyAcpPermissionDialog({ method: "confirm", title: "Qoder · Tool permission" }, "antigravity-acp")).toBeNull();
    expect(classifyAcpPermissionDialog({ method: "confirm", title: "Computer Use", message: "Allow desktop permission?" }, "qoder-acp")).toBeNull();
    expect(classifyAcpPermissionDialog({ method: "select", title: "Authorize login",
      options: ["Allow once", "Allow always", "Reject"]
    }, "antigravity-acp")).toBeNull();

    // Never misclassifies model chooser, login selector, or Pi Studio's own permission-guard prompt
    expect(
      classifyAcpPermissionDialog({
        method: "select",
        title: "Choose a model",
        options: ["gemini-2.5-pro", "gemini-2.5-flash"]
      })
    ).toBeNull();
    expect(
      classifyAcpPermissionDialog({
        method: "select",
        title: "高危操作确认：包含强制或递归删除命令",
        options: ["仅本次允许", "本会话记住此类操作（精确范围）", "拒绝执行"]
      })
    ).toBeNull();
    expect(
      classifyAcpPermissionDialog({
        method: "confirm",
        title: "Delete workspace bookmark?",
        message: "Remove bookmark from list"
      })
    ).toBeNull();
  });

  it("extracts allow, allowAlways, and deny choices from ACP permission payloads", () => {
    const parsed = permissionChoice({
      toolCall: { title: "Run bash\nnpm test" },
      options: [
        { optionId: "once", kind: "allow_once" },
        { optionId: "always", kind: "allow_always" },
        { optionId: "reject", kind: "reject_once" }
      ]
    });
    expect(parsed).toEqual({
      title: "Run bash npm test",
      allow: "once",
      allowAlways: "always",
      deny: "reject"
    });
  });

  it("detects per-model Qoder reasoning support and maps Pi thinking levels to advertised thought_level options", () => {
    const models = qoderModels({
      configOptions: [
        {
          type: "select",
          id: "model",
          category: "model",
          options: [
            { value: "auto", name: "Auto (default)", description: "Vision · 0.30x Credit" },
            { value: "smodel", name: "Sonus", description: "Reasoning · Vision · New · 8.00x Credit" },
            { value: "fast", name: "Fast", description: "Vision · 0.60x Credit" },
            { value: "dmodel", name: "DeepSeek-V4-Pro", description: "Reasoning · Vision" }
          ]
        },
        {
          type: "select",
          id: "reasoning_effort",
          category: "thought_level",
          currentValue: "high",
          options: [{ value: "high", name: "High" }, { value: "max", name: "Max" }, { value: "none", name: "None" }]
        }
      ]
    });
    expect(models).toEqual([
      { id: "auto", name: "Auto (default)", reasoning: false },
      { id: "smodel", name: "Sonus", reasoning: true },
      { id: "fast", name: "Fast", reasoning: false },
      { id: "dmodel", name: "DeepSeek-V4-Pro", reasoning: true }
    ]);

    const sixLevels = [
      { value: "xhigh" }, { value: "high" }, { value: "low" }, { value: "max" }, { value: "medium" }, { value: "none" }
    ];
    expect(resolveQoderThoughtLevel(sixLevels, undefined)).toBe("none");
    expect(resolveQoderThoughtLevel(sixLevels, "off")).toBe("none");
    expect(resolveQoderThoughtLevel(sixLevels, "minimal")).toBe("low");
    expect(resolveQoderThoughtLevel(sixLevels, "low")).toBe("low");
    expect(resolveQoderThoughtLevel(sixLevels, "medium")).toBe("medium");
    expect(resolveQoderThoughtLevel(sixLevels, "high")).toBe("high");
    expect(resolveQoderThoughtLevel(sixLevels, "xhigh")).toBe("xhigh");

    const threeLevels = [{ value: "high" }, { value: "max" }, { value: "none" }];
    expect(resolveQoderThoughtLevel(threeLevels, undefined)).toBe("none");
    expect(resolveQoderThoughtLevel(threeLevels, "low")).toBe("high");
    expect(resolveQoderThoughtLevel(threeLevels, "high")).toBe("high");
    expect(resolveQoderThoughtLevel(threeLevels, "xhigh")).toBe("max");

    const qwenLevels = [{ value: "xhigh" }, { value: "high" }, { value: "low" }, { value: "none" }];
    expect(resolveQoderThoughtLevel(qwenLevels, "medium")).toBe("low");
    expect(resolveQoderThoughtLevel(qwenLevels, "high")).toBe("high");
    expect(resolveQoderThoughtLevel(qwenLevels, "xhigh")).toBe("xhigh");
  });
});
