import { describe, expect, it } from "vitest";
import {
  parseStudioLocation,
  parseStudioRoute,
  serializeStudioLocation,
  serializeStudioRoute
} from "../../web/src/lib/url-route";

describe("url-route hash state parsing and serialization", () => {
  it("keeps the scheduled tasks page and selected run in a standalone route", () => {
    const loc = { pathname: "/automations/", search: "?tab=runs&run=run-abc", hash: "#code=pairing" };
    const { route, authCode } = parseStudioLocation(loc);
    expect(authCode).toBe("pairing");
    expect(route).toEqual({ view: "automations", automationTab: "runs", automationRunId: "run-abc" });
    expect(serializeStudioLocation(route)).toBe("/automations?tab=runs&run=run-abc");
    expect(serializeStudioLocation(parseStudioLocation({ pathname: "/automations", search: "?run=ignored" }).route)).toBe("/automations");
  });

  it("parses and serializes config view with panel, scope, editor mode, and tui tab", () => {
    const { route, authCode } = parseStudioRoute(
      "#project=proj1&session=sess1&view=config&panel=tui&scope=project&mode=json&tab=keybindings"
    );
    expect(authCode).toBeUndefined();
    expect(route).toEqual({
      projectId: "proj1",
      session: "sess1",
      view: "config",
      panel: "tui",
      scope: "project",
      editorMode: "json",
      tuiTab: "keybindings"
    });
    expect(serializeStudioRoute(route)).toBe(
      "#project=proj1&session=sess1&view=config&panel=tui&scope=project&mode=json&tab=keybindings"
    );
  });

  it("extracts one-time auth code without losing the destination config route", () => {
    const { route, authCode } = parseStudioRoute("#code=abc123&project=proj1&view=config&panel=skills&scope=project");
    expect(authCode).toBe("abc123");
    expect(route.view).toBe("config");
    expect(route.panel).toBe("skills");
    expect(route.scope).toBe("project");
    expect(serializeStudioRoute(route)).toBe("#project=proj1&view=config&panel=skills&scope=project");
  });

  it("omits defaults and preserves workbench file preview target in chat view", () => {
    const hash = serializeStudioRoute({
      projectId: "proj1",
      session: "sess1",
      view: "chat",
      wb: "file",
      wbFolder: "f1",
      wbFile: "docs/README.md"
    });
    expect(hash).toBe("#project=proj1&session=sess1&wb=file&wbFolder=f1&wbFile=docs%2FREADME.md");

    const { route } = parseStudioRoute(hash);
    expect(route).toEqual({
      projectId: "proj1",
      session: "sess1",
      view: "chat",
      wb: "file",
      wbFolder: "f1",
      wbFile: "docs/README.md"
    });
  });

  it("sanitizes invalid panel, view, and incomplete workbench file params", () => {
    const { route } = parseStudioRoute("#view=config&panel=unknown&wb=file&wbFolder=onlyfolder");
    expect(route.view).toBe("config");
    expect(route.panel).toBe("appearance");
    expect(route.wb).toBeUndefined();
    expect(route.wbFolder).toBeUndefined();
  });

  it("supports standalone /settings/<panel> History routes, semantic aliases, and wbExternal", () => {
    const parsedSettings = parseStudioLocation({
      pathname: "/settings/custom-endpoints",
      search: "?project=p1&scope=project&mode=json",
      hash: "#code=abc123"
    });
    expect(parsedSettings.authCode).toBe("abc123");
    expect(parsedSettings.route).toEqual({
      projectId: "p1",
      view: "config",
      panel: "custom",
      scope: "project",
      editorMode: "json"
    });

    const url = serializeStudioLocation(parsedSettings.route);
    expect(url).toBe("/settings/custom?project=p1&scope=project&mode=json");

    const parsedAgents = parseStudioLocation({ pathname: "/settings/agents/", search: "" });
    expect(parsedAgents.route).toEqual({ view: "config", panel: "agents" });

    const extChat = parseStudioLocation({
      pathname: "/",
      search: "",
      hash: "#project=p1&wb=file&wbExternal=%2Ftmp%2Fnotes.md"
    });
    expect(extChat.route).toEqual({
      projectId: "p1",
      view: "chat",
      wb: "file",
      wbExternal: "/tmp/notes.md"
    });
    expect(serializeStudioLocation(extChat.route)).toContain("wbExternal=");
  });
});
