import { describe, expect, it } from "vitest";
import { CONFIG_PANELS, CONFIG_GROUPS } from "../../web/src/components/config/types";
import { PANEL_HELP, SETTING_LINKS, settingsSearch } from "../../web/src/components/config/settings-search";
import { parseStudioLocation, serializeStudioLocation } from "../../web/src/lib/url-route";

describe("settings discovery", () => {
  it("opens general settings by default and preserves individual links", () => {
    expect(parseStudioLocation({ pathname: "/settings" }).route.panel).toBe("general");
    expect(serializeStudioLocation({ view: "config" })).toBe("/settings/general");
    const ids = CONFIG_PANELS.map(p => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { id, group } of CONFIG_PANELS) {
      expect(CONFIG_GROUPS.some(g => g.id === group)).toBe(true);
      expect(PANEL_HELP[id]).toBeTruthy();
      expect(parseStudioLocation({ pathname: "/settings/" + id }).route.panel).toBe(id);
    }
    expect(new Set(SETTING_LINKS.map(l => l.panel + "/" + l.label)).size).toBe(SETTING_LINKS.length);
  });

  it("finds everyday tasks and technical keys regardless of case and separators", () => {
    expect(settingsSearch("字太小")[0]).toMatchObject({panel:"appearance", tab:"type", label:"内容字号"});
    expect(settingsSearch(" Font size ")[0]?.tab).toBe("type");
    expect(settingsSearch("RETRY.max_retries")[0]?.label).toBe("最大重试次数");
    expect(settingsSearch("api key")[0]?.panel).toBe("providers");
    expect(settingsSearch("http 代理")[0]?.label).toBe("HTTP 代理");
    for (const keyword of ["本地权限", "审批", "完全放行", "自动执行", "Turbo", "full access"]) {
      expect(settingsSearch(keyword)[0]).toMatchObject({panel:"general", label:"新会话默认权限"});
    }
    expect(settingsSearch("未知设置")).toEqual([]);
    expect(settingsSearch(" / ")).toEqual([]);
  });
});
