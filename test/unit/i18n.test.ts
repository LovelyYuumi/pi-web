import { expect, it } from "vitest";
import { selectLanguage, serverText, uiText } from "../../web/src/lib/i18n.js";

it("switches interface copy while preserving names, file paths, and unknown server output", async () => {
  const filename = "工作区差异{0}.md";
  await selectLanguage("en");
  try {
    expect(uiText("本轮编辑差异")).toBe("Recorded edits");
    expect(uiText("查看当前工作区差异：{0}", filename)).toBe("View current workspace diff: " + filename);
    expect(serverText("正在写入 " + filename)).toBe("Writing " + filename);
    expect(serverText("剩余 $25.40")).toBe("$25.40 remaining");
    expect(serverText("已通过 Pi auth 保存 Test 凭据")).toBe("Credentials saved for Test using Pi auth");
    expect(serverText("raw provider output 原文")).toBe("raw provider output 原文");
  } finally {
    await selectLanguage("zh-CN");
  }
  expect(uiText("查看当前工作区差异：{0}", filename)).toBe("查看当前工作区差异：" + filename);
});
