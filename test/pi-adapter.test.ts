import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AssistantMessageComponent,
  CustomMessageComponent,
  initTheme,
  SkillInvocationMessageComponent,
  ToolExecutionComponent,
} from "@earendil-works/pi-coding-agent";
import { Container, Text, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import {
  classifyToolRowForTesting,
  installToolGroupingPatch,
  PATCH_MARKER,
} from "../src/pi-adapter.ts";
import { renderToolGroup, type ThemeLike, type ToolRowSnapshot } from "../src/renderer.ts";
import { buildSessionProjection, type SessionProjection } from "../src/session-projection.ts";
import { normalizePresentationSettings } from "../src/presentation-settings.ts";

const theme: ThemeLike = {
  fg: (_color, text) => text,
  bold: (text) => text,
};

function compaction(tokensBefore = 263325, expanded = false): Record<string, unknown> {
  return {
    message: {
      role: "compactionSummary",
      summary: "A compacted transcript summary.",
      tokensBefore,
    },
    expanded,
    children: [],
    render: vi.fn(() => ["native compaction preview"]),
  };
}

function webSearchStatus(
  content = "Content fetched for 6/11 URLs [status-id]. Partial page content now available.",
): CustomMessageComponent & Record<string, unknown> {
  const component = Object.create(CustomMessageComponent.prototype) as CustomMessageComponent & Record<string, unknown>;
  (component as unknown as Record<string, unknown>).message = {
    role: "custom",
    customType: "web-search-content-ready",
    content,
    display: true,
    timestamp: 0,
  };
  component.render = vi.fn(() => ["native web-search preview"]);
  return component;
}

function tool(
  name: string,
  args: unknown = { path: `${name}.ts` },
  result: unknown = undefined,
  expanded = false,
): ToolExecutionComponent & Record<string, unknown> {
  const row = Object.create(ToolExecutionComponent.prototype) as ToolExecutionComponent & Record<string, unknown>;
  const fields = row as unknown as Record<string, unknown>;
  fields.toolName = name;
  fields.args = args;
  fields.result = result;
  fields.isPartial = result === undefined;
  fields.expanded = expanded;
  fields.render = vi.fn(() => [`native ${name}`]);
  return row;
}

function assistant(lines: string[]): AssistantMessageComponent & Record<string, unknown> {
  const component = Object.create(AssistantMessageComponent.prototype) as AssistantMessageComponent & Record<string, unknown>;
  component.render = vi.fn(() => lines);
  return component;
}

function storyboardAssistant(
  lines: string[],
  toolCallIds: readonly string[],
  options: {
    thinking?: boolean;
    text?: boolean;
    textPhase?: "commentary" | "final_answer";
    streaming?: boolean;
    stopReason?: string;
    toolName?: string;
  } = {},
): AssistantMessageComponent & Record<string, unknown> {
  const component = assistant(lines);
  const fields = component as unknown as Record<string, unknown>;
  fields.lastMessage = {
    role: "assistant",
    content: [
      ...(options.thinking === false ? [] : [{ type: "thinking", thinking: "work" }]),
      ...(options.text ? [{
        type: "text",
        text: "answer",
        ...(options.textPhase === undefined
          ? {}
          : { textSignature: JSON.stringify({ v: 1, id: "msg-test", phase: options.textPhase }) }),
      }] : []),
      ...toolCallIds.map((id) => ({ type: "toolCall", id, name: options.toolName ?? "read", arguments: {} })),
    ],
    stopReason: options.stopReason ?? "stop",
  };
  fields.isStreaming = options.streaming ?? false;
  return component;
}

function interleavedAssistant(): {
  owner: AssistantMessageComponent & Record<string, unknown>;
  firstThinking: Record<string, unknown>;
  secondThinking: Record<string, unknown>;
} {
  const owner = assistant(["", " first thinking", "", " second thinking"]);
  const firstThinking: Record<string, unknown> = {
    render: vi.fn(() => [" first thinking"]),
    handleMouse: vi.fn(() => ({ handled: true })),
  };
  const nativeSpacer: Record<string, unknown> = { render: vi.fn(() => [""]) };
  const secondThinking: Record<string, unknown> = {
    render: vi.fn(() => [" second thinking"]),
    handleMouse: vi.fn(() => ({ handled: true })),
  };
  const fields = owner as unknown as Record<string, unknown>;
  fields.lastMessage = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "first thinking" },
      { type: "toolCall", id: "read-1", name: "read", arguments: {} },
      { type: "thinking", thinking: "second thinking" },
      { type: "toolCall", id: "edit-1", name: "edit", arguments: {} },
    ],
    stopReason: "toolUse",
  };
  fields.isStreaming = false;
  const contentChildren = [nativeSpacer, firstThinking, nativeSpacer, secondThinking];
  fields.contentContainer = {
    children: contentChildren,
    mouseLayout: {
      width: 78,
      children: contentChildren.map((component) => ({ component, height: 1 })),
    },
  };
  return { owner, firstThinking, secondThinking };
}

function assignToolCallId(row: ToolExecutionComponent, toolCallId: string): void {
  (row as unknown as Record<string, unknown>).toolCallId = toolCallId;
}

function result(isError = false, content: unknown[] = [{ type: "text", text: "output" }]): unknown {
  return { content, details: { source: "test" }, isError };
}

function sessionMessage(id: string, message: Record<string, unknown>, parentId: string | null = null): never {
  return { type: "message", id, parentId, timestamp: "now", message } as never;
}

function sessionResult(id: string, callId: string, parentId: string, toolName = "read", isError = false): never {
  return sessionMessage(id, {
    role: "toolResult",
    toolCallId: callId,
    toolName,
    content: [],
    isError,
  }, parentId);
}

function sessionCustomWebSearchStatus(id: string, content: string, parentId: string): never {
  return {
    type: "custom_message",
    id,
    parentId,
    timestamp: "2026-01-01T00:00:00.000Z",
    customType: "web-search-content-ready",
    content,
    display: true,
  } as never;
}

function expansionStatusRows(status = "collapsed"): [Record<string, unknown>, Record<string, unknown>] {
  return [
    { lines: 1, render: vi.fn(() => [""]) },
    {
      text: `Tool output: ${status}`,
      paddingX: 1,
      paddingY: 0,
      render: vi.fn(() => [` status ${status}`]),
    },
  ];
}

function sessionInfoStatusRows(): [Record<string, unknown>, Record<string, unknown>] {
  return [
    { lines: 1, render: vi.fn(() => [""]) },
    {
      text: "Session Info\n\nFile: /tmp/session.jsonl\nID: test\n\nMessages\nTools: 1 calls, 1 results\n\nTokens",
      paddingX: 1,
      paddingY: 0,
      render: vi.fn(() => [" session info"]),
    },
  ];
}

function container(...children: unknown[]): Container {
  const value = new Container();
  value.children = children as never[];
  return value;
}

describe("Container adapter", () => {
  let original: Container["render"];

  beforeEach(() => {
    // Each test owns its handle, but this also makes a failed test unable to
    // poison the prototype for the following case.
    const prototype = Container.prototype as unknown as Record<PropertyKey, unknown>;
    const marker = prototype[PATCH_MARKER];
    if (marker && typeof marker === "object") {
      const savedOriginal = (marker as Record<string, unknown>).original;
      if (typeof savedOriginal === "function") {
        Container.prototype.render = savedOriginal as Container["render"];
      }
      try {
        delete prototype[PATCH_MARKER];
      } catch {
        // The normal adapter marker is configurable.
      }
    }
    original = Container.prototype.render;
  });

  it.each([false, true])("renders skill invocations with a dedicated marker and preserves expansion (session-aware=%s)", (sessionAware) => {
    initTheme("dark", false);
    const skill = new SkillInvocationMessageComponent({
      name: "as-spring-sync", location: "/skills/as-spring-sync/SKILL.md",
      content: "Full skill instructions stay available through expansion.", userMessage: undefined,
    });
    skill.setExpanded(true);
    const expandedNative = container(skill).render(80);
    skill.setExpanded(false);
    const nativeRender = vi.spyOn(skill, "render");
    const toggle = vi.spyOn(skill, "setExpanded");
    const renderGroup = vi.fn(renderToolGroup);
    const following = { render: () => ["following"], handleMouse: vi.fn(() => ({ handled: true })) };
    const value = container({ render: () => ["before"] }, skill, following);
    const handle = installToolGroupingPatch({
      getTheme: () => theme, renderGroup,
      ...(sessionAware ? { getSessionProjection: () => ({ leafId: null, turns: [] }) } : {}),
    });
    try {
      const lines = value.render(80);
      const skillLine = lines.findIndex((line) => line.includes("as-spring-sync"));
      expect(lines[skillLine]).toBe(" ◉ Skill loaded: as-spring-sync");
      expect(lines.filter((line) => line.includes("as-spring-sync"))).toHaveLength(1);
      expect(lines.join("\n")).not.toMatch(/\[skill\]|Full skill instructions|\/skills\//u);
      expect(nativeRender).not.toHaveBeenCalled();
      expect(renderGroup).not.toHaveBeenCalled();
      const click = (y: number): void => {
        value.handleMouse?.({
          type: "click", button: "left", x: 2, y, screenX: 2, screenY: y,
          width: 80, height: lines.length, shift: false, alt: false, ctrl: false,
        });
      };
      click(lines.indexOf("following"));
      expect(following.handleMouse).toHaveBeenCalledOnce();
      click(skillLine - 1);
      expect(toggle).not.toHaveBeenCalled();
      click(skillLine);
      expect(toggle).toHaveBeenCalledWith(true);
      expect(container(skill).render(80)).toEqual(expandedNative);
      skill.setExpanded(false);
      expect(value.render(80)).toContain(" ◉ Skill loaded: as-spring-sync");
      for (const width of [1, 2, 8, 20, 80, 200]) {
        expect(container(skill).render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
      }
    } finally {
      handle?.uninstall();
    }
  });

  it("keeps malformed and expanded skill components native", () => {
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: renderToolGroup });
    try {
      for (const overrides of [
        { expanded: true },
        { expanded: undefined },
        { skillBlock: undefined },
        { skillBlock: { name: "\u001b[31m", location: "/skill", content: "text" } },
        { skillBlock: { name: "skill", location: "/skill", content: 42 } },
        { setExpanded: undefined },
      ]) {
        const skill = Object.create(SkillInvocationMessageComponent.prototype) as SkillInvocationMessageComponent;
        Object.assign(skill, {
          expanded: false, skillBlock: { name: "skill", location: "/skill", content: "instructions" },
          render: vi.fn(() => ["native skill"]),
        }, overrides);
        expect(container(skill).render(80)).toEqual(["native skill"]);
      }
    } finally {
      handle?.uninstall();
    }
  });

  it("renders a real default custom message as complete general content without its native box", () => {
    initTheme("dark", false);
    const message = Object.freeze({
      role: "custom" as const, customType: "deployment-notice", display: true, timestamp: 0,
      content: Object.freeze([
        Object.freeze({ type: "text" as const, text: "First paragraph.\n\n    indented" }),
        Object.freeze({ type: "text" as const, text: `${"complete ".repeat(100)}FINAL TAIL` }),
      ]),
      details: Object.freeze({ providerPayload: "DO NOT DISPLAY" }),
    });
    const notice = new CustomMessageComponent(message as never);
    const nativeRender = vi.spyOn(notice, "render");
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: renderToolGroup });
    try {
      const lines = container(notice).render(60);
      const output = lines.join("\n");
      expect(output).toContain("◉ deployment-notice");
      expect(output).toContain("First paragraph.");
      expect(output).toContain("    indented");
      expect(output).toContain("FINAL TAIL");
      expect(output.match(/complete/gu)).toHaveLength(100);
      expect(output).not.toContain("[deployment-notice]");
      expect(output).not.toContain("DO NOT DISPLAY");
      expect(lines.every((line) => visibleWidth(line) <= 60)).toBe(true);
      expect(nativeRender).not.toHaveBeenCalled();
      expect(message.content[0]?.text).toBe("First paragraph.\n\n    indented");
    } finally {
      handle?.uninstall();
    }
  });

  it("reframes plain transcript Text but leaves unrelated containers and following mouse targets alone", () => {
    const owner = storyboardAssistant(["thinking"], []);
    const notice = new Text("First status\n\nLast status", 1, 0);
    const nativeRender = vi.spyOn(notice, "render");
    const following = { render: () => ["following"], handleMouse: vi.fn(() => ({ handled: true })) };
    const value = container(owner, notice, following);
    const unrelated = new Text("Editor or menu label", 1, 0);
    const expectedUnrelated = container(unrelated).render(80);
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: renderToolGroup });
    try {
      const lines = value.render(80);
      expect(lines.join("\n")).toContain("◉ Status");
      expect(lines.join("\n")).toContain("╰─ Last status");
      expect(nativeRender).not.toHaveBeenCalled();
      expect(container(unrelated).render(80)).toEqual(expectedUnrelated);
      const y = lines.indexOf("following");
      value.handleMouse?.({
        type: "click", button: "left", x: 0, y, screenX: 0, screenY: y,
        width: 80, height: lines.length, shift: false, alt: false, ctrl: false,
      });
      expect(following.handleMouse).toHaveBeenCalledOnce();
    } finally {
      handle?.uninstall();
    }
  });

  it("keeps opaque, expanded, multimedia, and malformed custom messages native", () => {
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: renderToolGroup });
    try {
      for (const overrides of [
        { _expanded: true },
        { customRenderer: () => undefined },
        { markdownTransformers: [() => "redacted"] },
        { customComponent: new Text("interactive detail", 0, 0) },
        { message: { role: "custom", customType: "image", display: true, content: [{ type: "image", data: "SECRET" }] } },
        { message: { role: "custom", customType: "bad", display: true, content: [{ type: "text", text: 42 }] } },
      ]) {
        const notice = Object.create(CustomMessageComponent.prototype) as CustomMessageComponent;
        Object.assign(notice, {
          _expanded: false, customRenderer: undefined, customComponent: undefined, markdownTransformers: [],
          message: { role: "custom", customType: "notice", display: true, content: "content" },
          render: vi.fn(() => ["native preserved"]),
        }, overrides);
        expect(container(notice).render(80)).toEqual(["native preserved"]);
      }
    } finally {
      handle?.uninstall();
    }
  });

  it("fails open for general-view renderer errors, missing projections, and global expansion", () => {
    for (const mode of ["theme-error", "missing-projection", "expanded"] as const) {
      const notice = Object.create(CustomMessageComponent.prototype) as CustomMessageComponent;
      Object.assign(notice, {
        _expanded: false, customRenderer: undefined, customComponent: undefined, markdownTransformers: [],
        message: { role: "custom", customType: "notice", display: true, content: "Readable text" },
        render: vi.fn(() => ["native notice"]),
      });
      const handle = installToolGroupingPatch({
        getTheme: () => { if (mode === "theme-error") throw new Error("theme unavailable"); return theme; },
        renderGroup: renderToolGroup,
        ...(mode === "missing-projection" ? { getSessionProjection: () => undefined } : {}),
      });
      try {
        const value = mode === "expanded" ? container(notice, tool("read", {}, result(), true)) : container(notice);
        expect(value.render(80)).toEqual(mode === "expanded" ? ["native notice", "native read"] : ["native notice"]);
        expect(notice.render).toHaveBeenCalledOnce();
      } finally {
        handle?.uninstall();
      }
    }
  });

  it("keeps general content independent between session-proven scenes", () => {
    initTheme("dark", false);
    const first = storyboardAssistant(["first thinking"], ["first"]);
    const second = storyboardAssistant(["second thinking"], ["second"]);
    const firstTool = tool("read", { path: "first.ts" }, result());
    const secondTool = tool("read", { path: "second.ts" }, result());
    assignToolCallId(firstTool, "first");
    assignToolCallId(secondTool, "second");
    const notice = new CustomMessageComponent({
      role: "custom", customType: "independent-notice", content: "Boundary content", display: true, timestamp: 0,
    });
    const session = buildSessionProjection({ leafId: "br", entries: [
      sessionMessage("a", (first as unknown as Record<string, unknown>).lastMessage as Record<string, unknown>),
      sessionResult("ar", "first", "a"),
      { type: "custom_message", id: "notice", parentId: "ar", timestamp: "now",
        customType: "independent-notice", content: "Boundary content", display: true } as never,
      sessionMessage("b", (second as unknown as Record<string, unknown>).lastMessage as Record<string, unknown>, "notice"),
      sessionResult("br", "second", "b"),
    ] });
    const handle = installToolGroupingPatch({
      getTheme: () => theme, renderGroup: renderToolGroup, getSessionProjection: () => session,
    });
    try {
      const value = container(first, firstTool, notice, second, secondTool);
      const output = value.render(80).join("\n");
      expect(output).toContain("◉ independent-notice");
      expect(output.indexOf("first.ts")).toBeLessThan(output.indexOf("Boundary content"));
      expect(output.indexOf("Boundary content")).toBeLessThan(output.indexOf("second thinking"));
      expect(output.match(/Read 1 file/gu)).toHaveLength(2);
      expect(firstTool.render).not.toHaveBeenCalled();
      expect(secondTool.render).not.toHaveBeenCalled();
    } finally {
      handle?.uninstall();
    }
  });

  it("renders one assistant response and its tools as a closed story block", () => {
    const owner = storyboardAssistant([`assistant work${" ".repeat(60)}`], ["read-1", "bash-1"]);
    const read = tool("read", { path: "a.ts" }, result());
    const bash = tool("bash", { command: "npm test" }, result());
    assignToolCallId(read, "read-1");
    assignToolCallId(bash, "bash-1");
    const following = { render: vi.fn(() => ["following"]) };
    const renderGroup = vi.fn((group: { kind: string }) => [
      "",
      ` ${group.kind} heading`,
      "  ● row",
    ]);
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup });

    const lines = container(owner, read, bash, following).render(80);
    expect(lines.join("\\n")).toContain("◉assistant work");
    expect(lines.join("\\n")).toContain("├─ read heading");
    expect(lines.join("\\n")).toContain("╰─ command heading");
    expect(lines.join("\\n")).not.toMatch(/\b\d+ actions?\b/u);
    expect(renderGroup.mock.calls.map(([group]) => group.kind)).toEqual(["read", "command"]);
    expect(owner.render).toHaveBeenCalledOnce();
    expect(read.render).not.toHaveBeenCalled();
    expect(bash.render).not.toHaveBeenCalled();
    expect(following.render).toHaveBeenCalledOnce();
    handle?.uninstall();
  });

  it("threads presentation settings through the guarded render path", () => {
    const owner = storyboardAssistant(["assistant"], ["read-1"]);
    const read = tool("read", { path: "a.ts" }, result());
    assignToolCallId(read, "read-1");
    const settings = normalizePresentationSettings({
      symbols: {
        thinkingRoot: "R",
        rail: "!",
        lastBranch: "E",
        toolDots: { read: "r" },
      },
    });
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSettings: () => settings,
      renderGroup: (group, width, groupTheme, passedSettings) =>
        renderToolGroup(group, width, groupTheme, passedSettings),
    });

    const output = container(owner, read).render(80).join("\\n");
    expect(output).toContain("Rassistant");
    expect(output).toContain("E  Read 1 file");
    expect(output).toContain("r a.ts");
    handle?.uninstall();
  });

  it("keeps settled web tools in a validated storyboard", () => {
    const owner = storyboardAssistant(["researching"], ["web-1"]);
    const ownerFields = owner as unknown as Record<string, unknown>;
    const message = ownerFields.lastMessage as Record<string, unknown>;
    const content = message.content as Array<Record<string, unknown>>;
    content[1]!.name = "web_search";
    const webSearch = tool("web_search", { queries: ["Pi"] }, result());
    assignToolCallId(webSearch, "web-1");
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => ({
        leafId: "result",
        turns: [{
          entryId: "assistant",
          toolCallIds: ["web-1"],
          resultEntryIds: ["result"],
          hasVisibleThinking: true,
          hasCommentary: false,
          hasFinalAnswer: false,
          hasUnknownText: false,
          valid: true,
          boundaryBefore: false,
          boundaryAfter: false,
        }],
      }),
      renderGroup: (group: { kind: string; rows: readonly ToolRowSnapshot[] }) => [
        "",
        ` ${group.kind} ${group.rows[0]?.toolName}`,
      ],
    });

    const output = container(owner, webSearch).render(80).join("\\n");
    expect(output).toContain("╰─ tool web_search");
    expect(webSearch.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("keeps skill reads storyboarded after an invisible context edit", () => {
    const owner = storyboardAssistant(["planning the migration"], ["skill-entity", "skill-dto"]);
    const firstSkill = tool("read", { path: "/project/.agents/skills/as-spring/create-entity/SKILL.md", offset: 1, limit: 500 }, result());
    const secondSkill = tool("read", { path: "/project/.agents/skills/as-spring/create-dto/SKILL.md", offset: 1, limit: 500 }, result());
    assignToolCallId(firstSkill, "skill-entity");
    assignToolCallId(secondSkill, "skill-dto");

    const session = buildSessionProjection({
      leafId: "skill-result-2",
      entries: [
        sessionMessage("root", { role: "user", content: "start" }),
        sessionMessage("prior-assistant", {
          role: "assistant",
          content: [{ type: "toolCall", id: "prior-call", name: "read", arguments: {} }],
        }, "root"),
        sessionResult("prior-result", "prior-call", "prior-assistant"),
        {
          type: "context_edit",
          id: "context-edit",
          parentId: "prior-result",
          timestamp: "now",
          targetId: "prior-assistant",
          replacement: null,
        } as never,
        sessionMessage("skill-assistant", {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "planning the migration" },
            { type: "toolCall", id: "skill-entity", name: "read", arguments: {} },
            { type: "toolCall", id: "skill-dto", name: "read", arguments: {} },
          ],
        }, "context-edit"),
        sessionResult("skill-result-1", "skill-entity", "skill-assistant"),
        sessionResult("skill-result-2", "skill-dto", "skill-result-1"),
      ],
    });
    expect(session).toBeDefined();

    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => session,
      renderGroup: (group: { kind: string; rows: readonly ToolRowSnapshot[] }) => [
        "",
        ` ${group.kind} ${group.rows.length}`,
      ],
    });

    const output = container(owner, firstSkill, secondSkill).render(80).join("\\n");
    expect(output).toContain("◉planning the migration");
    expect(output).toContain("╰─ read 2");
    expect(firstSkill.render).not.toHaveBeenCalled();
    expect(secondSkill.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("keeps pre-compaction transcript native while storyboarding projected scenes", () => {
    const oldOwner = storyboardAssistant(["old native thinking"], ["old-read"]);
    const oldTool = tool("read", { path: "before-compaction.ts" }, result());
    assignToolCallId(oldTool, "old-read");
    const compactionBoundary = compaction();
    const newOwner = storyboardAssistant(["new thinking"], ["new-read"]);
    const newTool = tool("read", { path: "after-compaction.ts" }, result());
    assignToolCallId(newTool, "new-read");
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => ({
        leafId: "new-result",
        turns: [{
          entryId: "new-assistant",
          toolCallIds: ["new-read"],
          resultEntryIds: ["new-result"],
          hasVisibleThinking: true,
          hasCommentary: false,
          hasFinalAnswer: false,
          hasUnknownText: false,
          valid: true,
          boundaryBefore: true,
          boundaryAfter: false,
        }],
      }),
      renderGroup: () => ["", " storyboarded new scene"],
    });

    const output = container(
      oldOwner,
      oldTool,
      compactionBoundary,
      newOwner,
      newTool,
    ).render(80).join("\\n");
    expect(output).toContain("old native thinking");
    expect(output).toContain("native read");
    expect(output).toContain("◉ Compacted from 263,325 tokens");
    expect(output).not.toContain("├─ Compacted from");
    expect(output).not.toContain("ctrl+o to expand");
    expect(output).not.toContain("native compaction preview");
    expect(output).toContain("storyboarded new scene");
    expect(compactionBoundary.render).not.toHaveBeenCalled();
    expect(oldTool.render).toHaveBeenCalledOnce();
    expect(newTool.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("restores the native compaction preview only when expanded", () => {
    const expanded = compaction(263325, true);
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["", "unused"] });

    const output = container(expanded).render(80).join("\\n");
    expect(output).toContain("native compaction preview");
    expect(expanded.render).toHaveBeenCalledOnce();
    handle?.uninstall();
  });

  it("renders a validated web-search status as wrapped plain-text detail under its exact tool row", () => {
    const statusText = "Content fetched for 6/11 URLs [status-id]. Partial page content is ready for the next assistant turn. EXTRA_STATUS_END";
    const owner = storyboardAssistant(["thinking"], ["search-1"], { toolName: "web_search" });
    const search = tool("web_search", { queries: ["mail delivery"], numResults: 6 }, result());
    assignToolCallId(search, "search-1");
    const status = webSearchStatus(statusText);
    const newer = storyboardAssistant(["newer thinking"], ["read-after-status"]);
    const read = tool("read", { path: "newer.ts" }, result());
    assignToolCallId(read, "read-after-status");
    const session = buildSessionProjection({
      leafId: "read-result",
      entries: [
        sessionMessage("root", { role: "user", content: "search the web" }),
        sessionMessage("search-assistant", {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "work" },
            { type: "toolCall", id: "search-1", name: "web_search", arguments: {} },
          ],
        }, "root"),
        sessionResult("search-result", "search-1", "search-assistant", "web_search"),
        sessionCustomWebSearchStatus("search-status", statusText, "search-result"),
        sessionMessage("read-assistant", {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "work" },
            { type: "toolCall", id: "read-after-status", name: "read", arguments: {} },
          ],
        }, "search-status"),
        sessionResult("read-result", "read-after-status", "read-assistant"),
      ],
    });
    let maxThinkingRoots: number | null = null;
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => session,
      getSettings: () => normalizePresentationSettings({ maxThinkingRoots }),
      renderGroup: renderToolGroup,
    });

    const transcript = container(owner, search, status, newer, read);
    const output = transcript.render(80).join("\n");
    expect(output).toContain("╰─ Run 1 tool");
    expect(output).toContain("web_search");
    expect(output.replace(/\s+/gu, " ")).toContain(statusText);
    expect(output).not.toContain("[web-search-content-ready]");
    expect(output).not.toContain("native web-search preview");
    expect(output).not.toContain("...");
    maxThinkingRoots = 1;
    const capped = transcript.render(80).join("\n");
    expect(capped).not.toContain("│ web_search");
    expect(capped).toContain("◉ Content fetched");
    expect(capped).toContain("1 earlier step hidden");
    expect(capped).toContain("newer thinking");
    expect(status.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("keeps a web-search status standalone when its active-path association is ambiguous", () => {
    const statusText = "Content fetched for 6/11 URLs [status-id].";
    const owner = storyboardAssistant(["thinking"], ["search-1", "search-2"], { toolName: "web_search" });
    const firstSearch = tool("web_search", { query: "first" }, result());
    const secondSearch = tool("web_search", { query: "second" }, result());
    assignToolCallId(firstSearch, "search-1");
    assignToolCallId(secondSearch, "search-2");
    const firstStatus = webSearchStatus(statusText);
    const secondStatus = webSearchStatus(statusText);
    const session: SessionProjection = {
      leafId: "status-2",
      turns: [{
        entryId: "search-assistant",
        toolCallIds: ["search-1", "search-2"],
        resultEntryIds: ["result-1", "result-2"],
        hasVisibleThinking: true,
        hasCommentary: false,
        hasFinalAnswer: false,
        hasUnknownText: false,
        valid: true,
        boundaryBefore: false,
        boundaryAfter: true,
      }],
      webSearchStatuses: [
        { entryId: "status-1", assistantEntryId: "search-assistant", resultEntryId: "result-1", toolCallId: "search-1", content: statusText },
        { entryId: "status-2", assistantEntryId: "search-assistant", resultEntryId: "result-2", toolCallId: "search-2", content: statusText },
      ],
    };
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => session,
      renderGroup: (group, width, groupTheme, settings) => renderToolGroup(group, width, groupTheme, settings),
    });

    const output = container(owner, firstSearch, secondSearch, firstStatus, secondStatus).render(80).join("\n");
    expect(output.match(/◉ Content fetched for 6\/11 URLs/gu)).toHaveLength(2);
    expect(output).not.toContain("├─ Content fetched for 6/11 URLs");
    expect(output).not.toContain("web-search-content-ready");
    expect(output).not.toContain("native web-search preview");
    expect(firstStatus.render).not.toHaveBeenCalled();
    expect(secondStatus.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it.each([
    { label: "expanded", expanded: true, isError: false },
    { label: "failed", expanded: false, isError: true },
  ])("renders a standalone web-search status with a root marker for an $label row", ({ expanded, isError }) => {
    const statusText = "Content fetched for 6/11 URLs [status-id].";
    const owner = storyboardAssistant(["thinking"], ["search-1"], { toolName: "web_search" });
    const search = tool("web_search", { query: "delivery" }, result(isError), expanded);
    assignToolCallId(search, "search-1");
    const status = webSearchStatus(statusText);
    const session = buildSessionProjection({
      leafId: "status",
      entries: [
        sessionMessage("root", { role: "user", content: "search the web" }),
        sessionMessage("assistant", {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "work" },
            { type: "toolCall", id: "search-1", name: "web_search", arguments: {} },
          ],
        }, "root"),
        sessionResult("result", "search-1", "assistant", "web_search", isError),
        sessionCustomWebSearchStatus("status", statusText, "result"),
      ],
    });
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => session,
      renderGroup: (group, width, groupTheme, settings) => renderToolGroup(group, width, groupTheme, settings),
    });

    const output = container(owner, search, status).render(80).join("\n");
    expect(output).toContain("◉ Content fetched for 6/11 URLs");
    expect(output).not.toContain("├─ Content fetched for 6/11 URLs");
    expect(output).not.toContain("web-search-content-ready");
    expect(status.render).not.toHaveBeenCalled();
    if (expanded) expect(search.render).toHaveBeenCalledOnce();
    else expect(search.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("keeps a web-search status standalone when its exact tool result is not web_search", () => {
    const statusText = "Content fetched for 6/11 URLs [status-id].";
    const owner = storyboardAssistant(["thinking"], ["read-1"]);
    const read = tool("read", { path: "result.ts" }, result());
    assignToolCallId(read, "read-1");
    const status = webSearchStatus(statusText);
    const session = buildSessionProjection({
      leafId: "status",
      entries: [
        sessionMessage("root", { role: "user", content: "read a file" }),
        sessionMessage("assistant", {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "work" },
            { type: "toolCall", id: "read-1", name: "read", arguments: {} },
          ],
        }, "root"),
        sessionResult("result", "read-1", "assistant"),
        sessionCustomWebSearchStatus("status", statusText, "result"),
      ],
    });
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => session,
      renderGroup: (group, width, groupTheme, settings) => renderToolGroup(group, width, groupTheme, settings),
    });

    const output = container(owner, read, status).render(80).join("\\n");
    expect(session?.webSearchStatuses).toEqual([]);
    expect(output).toContain("◉ Content fetched for 6/11 URLs");
    expect(output).not.toContain("web-search-content-ready");
    expect(status.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("starts a standalone web-search status with the thinking-root marker", () => {
    const status = webSearchStatus();
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => ({ leafId: null, turns: [] }),
      renderGroup: () => ["", "unused"],
    });

    const output = container(status).render(80).join("\\n");
    expect(output).toContain("◉ Content fetched for 6/11 URLs");
    expect(output).not.toContain("├─ Content fetched");
    expect(output).not.toContain("web-search-content-ready");
    expect(status.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("keeps an incompatible assistant scene native without disabling later scenes", () => {
    const incompatible = storyboardAssistant(["", " invalid thinking", " invalid diagnostic"], ["invalid-read"], {
      stopReason: "length",
    });
    const incompatibleFields = incompatible as unknown as Record<string, unknown>;
    const leading = { render: vi.fn(() => [""]) };
    const thinking = { render: vi.fn(() => [" invalid thinking"]) };
    const diagnostic = { render: vi.fn(() => [" invalid diagnostic"]) };
    const contentContainer = {
      children: [leading, thinking, diagnostic],
      mouseLayout: {
        width: 78,
        children: [
          { component: leading, height: 1 },
          { component: thinking, height: 1 },
          { component: diagnostic, height: 1 },
        ],
      },
    };
    incompatibleFields.contentContainer = contentContainer;
    incompatible.render = vi.fn((width: number) => {
      contentContainer.mouseLayout.width = width;
      return ["", " invalid thinking", " invalid diagnostic"];
    });
    const incompatibleTool = tool("read", { path: "invalid.ts" }, result());
    assignToolCallId(incompatibleTool, "invalid-read");

    const valid = storyboardAssistant(["valid thinking"], ["valid-read"]);
    const validTool = tool("read", { path: "valid.ts" }, result());
    assignToolCallId(validTool, "valid-read");
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => ({
        leafId: "valid-result",
        turns: [
          {
            entryId: "invalid-assistant",
            toolCallIds: ["invalid-read"],
            resultEntryIds: ["invalid-result"],
            hasVisibleThinking: true,
            hasCommentary: false,
            hasFinalAnswer: false,
            hasUnknownText: false,
            valid: true,
            boundaryBefore: false,
            boundaryAfter: false,
          },
          {
            entryId: "valid-assistant",
            toolCallIds: ["valid-read"],
            resultEntryIds: ["valid-result"],
            hasVisibleThinking: true,
            hasCommentary: false,
            hasFinalAnswer: false,
            hasUnknownText: false,
            valid: true,
            boundaryBefore: false,
            boundaryAfter: false,
          },
        ],
      }),
      renderGroup: () => ["", " storyboarded valid scene"],
    });

    const output = container(incompatible, incompatibleTool, valid, validTool).render(80).join("\\n");
    expect(output).toContain("invalid diagnostic");
    expect(output).toContain("native read");
    expect(output).toContain("storyboarded valid scene");
    expect(incompatibleTool.render).toHaveBeenCalledOnce();
    expect(validTool.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("storyboards a validated Pi terminal diagnostic without a native preview", () => {
    const owner = storyboardAssistant(["", " thinking", "", " Response was truncated before completion."], ["length-read"], {
      stopReason: "length",
    });
    const ownerFields = owner as unknown as Record<string, unknown>;
    const leading = { render: vi.fn(() => [""]) };
    const thinking = {
      render: vi.fn(() => [" thinking"]),
      handleMouse: vi.fn(() => ({ handled: true })),
    };
    const spacer = { lines: 1, render: vi.fn(() => [""]) };
    const diagnostic = {
      text: "Response was truncated before completion.",
      paddingX: 1,
      paddingY: 0,
      render: vi.fn(() => [" Response was truncated before completion."]),
    };
    const contentChildren = [leading, thinking, spacer, diagnostic];
    const contentContainer = {
      children: contentChildren,
      mouseLayout: {
        width: 0,
        children: contentChildren.map((component) => ({ component, height: 1 })),
      },
    };
    ownerFields.contentContainer = contentContainer;
    owner.render = vi.fn((width: number) => {
      contentContainer.mouseLayout.width = width;
      return ["", " thinking", "", " Response was truncated before completion."];
    });

    const read = tool("read", { path: "length.ts" }, result(true));
    assignToolCallId(read, "length-read");
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => ({
        leafId: "length-result",
        turns: [{
          entryId: "length-assistant",
          toolCallIds: ["length-read"],
          resultEntryIds: ["length-result"],
          hasVisibleThinking: true,
          hasCommentary: false,
          hasFinalAnswer: false,
          hasUnknownText: false,
          valid: true,
          boundaryBefore: false,
          boundaryAfter: false,
        }],
      }),
      renderGroup: () => ["", " storyboarded length read"],
    });

    const output = container(owner, read).render(80).join("\\n");
    expect(output).toContain("◉ thinking");
    expect(output).toContain("storyboarded length read");
    expect(output).toContain("Response was truncated before completion.");
    expect(output).not.toContain("native read");
    expect(owner.render).toHaveBeenCalledOnce();
    expect(read.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("keeps a live blocking tool in the storyboard before its session result exists", () => {
    const owner = storyboardAssistant(["waiting for an answer"], ["ask-1"]);
    const pendingQuestion = tool("ask_user_question", { questions: [] });
    assignToolCallId(pendingQuestion, "ask-1");
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => ({ leafId: null, turns: [] }),
      renderGroup: (group: { kind: string }) => ["", ` ${group.kind} question`],
    });

    const value = container(owner, pendingQuestion);
    const output = value.render(80).join("\\n");
    expect(output).toContain("◉waiting for an answer");
    expect(output).toContain("╰─ tool question");
    expect(pendingQuestion.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("continues a validated empty-thinking turn under the previous thinking root", () => {
    const firstOwner = storyboardAssistant(["first thinking"], ["read-1"]);
    const firstTool = tool("read", { path: "first.ts" }, result());
    assignToolCallId(firstTool, "read-1");
    const secondOwner = storyboardAssistant([""], ["read-2"], { thinking: false });
    const secondTool = tool("read", { path: "second.ts" }, result());
    assignToolCallId(secondTool, "read-2");
    const session: SessionProjection = {
      leafId: "a2",
      turns: [
        {
          entryId: "a1",
          toolCallIds: ["read-1"],
          resultEntryIds: ["r1"],
          hasVisibleThinking: true,
          hasCommentary: false,
          hasFinalAnswer: false,
          hasUnknownText: false,
          valid: true,
          boundaryBefore: false,
          boundaryAfter: false,
        },
        {
          entryId: "a2",
          toolCallIds: ["read-2"],
          resultEntryIds: ["r2"],
          hasVisibleThinking: false,
          hasCommentary: false,
          hasFinalAnswer: false,
          hasUnknownText: false,
          valid: true,
          boundaryBefore: false,
          boundaryAfter: false,
        },
      ],
    };
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => session,
      renderGroup: (group: { kind: string; rows: readonly ToolRowSnapshot[] }) => [
        "",
        ` ${group.kind} ${group.rows.length}`,
      ],
    });
    const output = container(firstOwner, firstTool, secondOwner, secondTool).render(80).join("\\n");
    expect(output.match(/◉/gu)).toHaveLength(1);
    expect(output).toContain("╰─ read 2");
    expect(output).not.toContain("read 1");
    expect(output).not.toContain("Thinking...");
    handle?.uninstall();
  });

  it("coalesces consecutive settled tool-only turns under one inert root", () => {
    const firstOwner = storyboardAssistant([], ["read-1"], { thinking: false });
    const firstTool = tool("read", { path: "first.ts" }, result());
    assignToolCallId(firstTool, "read-1");
    const secondOwner = storyboardAssistant([], ["read-2"], { thinking: false });
    const secondTool = tool("read", { path: "second.ts" }, result());
    assignToolCallId(secondTool, "read-2");
    const thirdOwner = storyboardAssistant([], ["bash-1"], { thinking: false });
    const thirdTool = tool("bash", { command: "npm test" }, result());
    assignToolCallId(thirdTool, "bash-1");
    const turns = ["read-1", "read-2", "bash-1"].map((callId, index) => ({
      entryId: `assistant-${index}`,
      toolCallIds: [callId],
      resultEntryIds: [`result-${index}`],
      hasVisibleThinking: false,
      hasCommentary: false,
      hasFinalAnswer: false,
      hasUnknownText: false,
      valid: true,
      boundaryBefore: false,
      boundaryAfter: false,
    }));
    const renderGroup = vi.fn((group: { kind: string; rows: readonly ToolRowSnapshot[] }) => [
      "",
      ` ${group.kind} ${group.rows.length}`,
    ]);
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => ({ leafId: "result-2", turns }),
      getSettings: () => normalizePresentationSettings({ maxThinkingRoots: 1 }),
      renderGroup,
    });

    const output = container(
      firstOwner, firstTool,
      secondOwner, secondTool,
      thirdOwner, thirdTool,
    ).render(80).join("\n");
    expect(output.match(/◉ Thinking\.\.\./gu)).toHaveLength(1);
    expect(output).not.toContain("hidden");
    expect(output).toContain("├─ read 2");
    expect(output).toContain("╰─ command 1");
    expect(renderGroup.mock.calls.map(([group]) => group.rows.map((row) => row.toolName))).toEqual([
      ["read", "read"], ["bash"],
    ]);
    handle?.uninstall();
  });

  it("does not coalesce tool-only turns across an active-path boundary", () => {
    const firstOwner = storyboardAssistant([], ["read-1"], { thinking: false });
    const firstTool = tool("read", { path: "first.ts" }, result());
    assignToolCallId(firstTool, "read-1");
    const secondOwner = storyboardAssistant([], ["read-2"], { thinking: false });
    const secondTool = tool("read", { path: "second.ts" }, result());
    assignToolCallId(secondTool, "read-2");
    const turns: SessionProjection["turns"] = [
      {
        entryId: "assistant-1",
        toolCallIds: ["read-1"],
        resultEntryIds: ["result-1"],
        hasVisibleThinking: false,
        hasCommentary: false,
        hasFinalAnswer: false,
        hasUnknownText: false,
        valid: true,
        boundaryBefore: false,
        boundaryAfter: true,
      },
      {
        entryId: "assistant-2",
        toolCallIds: ["read-2"],
        resultEntryIds: ["result-2"],
        hasVisibleThinking: false,
        hasCommentary: false,
        hasFinalAnswer: false,
        hasUnknownText: false,
        valid: true,
        boundaryBefore: true,
        boundaryAfter: false,
      },
    ];
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => ({ leafId: "result-2", turns }),
      renderGroup: (group: { rows: readonly ToolRowSnapshot[] }) => ["", ` Read ${group.rows.length} file`],
    });

    const output = container(firstOwner, firstTool, secondOwner, secondTool).render(80).join("\n");
    expect(output.match(/◉ Thinking\.\.\./gu)).toHaveLength(2);
    expect(output.match(/Read 1 file/gu)).toHaveLength(2);
    handle?.uninstall();
  });

  it("keeps same-kind actions separate across visible-thinking turns", () => {
    const firstOwner = storyboardAssistant(["first thinking"], ["read-1"]);
    const firstTool = tool("read", { path: "first.ts" }, result());
    assignToolCallId(firstTool, "read-1");
    const secondOwner = storyboardAssistant(["second thinking"], ["read-2"]);
    const secondTool = tool("read", { path: "second.ts" }, result());
    assignToolCallId(secondTool, "read-2");
    const session: SessionProjection = {
      leafId: "a2",
      turns: [
        {
          entryId: "a1",
          toolCallIds: ["read-1"],
          resultEntryIds: ["r1"],
          hasVisibleThinking: true,
          hasCommentary: false,
          hasFinalAnswer: false,
          hasUnknownText: false,
          valid: true,
          boundaryBefore: false,
          boundaryAfter: false,
        },
        {
          entryId: "a2",
          toolCallIds: ["read-2"],
          resultEntryIds: ["r2"],
          hasVisibleThinking: true,
          hasCommentary: false,
          hasFinalAnswer: false,
          hasUnknownText: false,
          valid: true,
          boundaryBefore: false,
          boundaryAfter: false,
        },
      ],
    };
    const renderGroup = vi.fn((group: { kind: string; rows: readonly ToolRowSnapshot[] }) => [
      "",
      ` ${group.kind} ${group.rows.length}`,
    ]);
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => session,
      renderGroup,
    });

    const output = container(firstOwner, firstTool, secondOwner, secondTool).render(80).join("\\n");
    expect(output.match(/◉/gu)).toHaveLength(2);
    expect(renderGroup.mock.calls.map(([group]) => group.rows.length)).toEqual([1, 1]);
    handle?.uninstall();
  });

  it("does not continue across a projected hard boundary", () => {
    const firstOwner = storyboardAssistant(["first thinking"], ["read-1"]);
    const firstTool = tool("read", { path: "first.ts" }, result());
    assignToolCallId(firstTool, "read-1");
    const secondOwner = storyboardAssistant([""], ["read-2"], { thinking: false });
    const secondTool = tool("read", { path: "second.ts" }, result());
    assignToolCallId(secondTool, "read-2");
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => ({
        leafId: "a2",
        turns: [
          {
            entryId: "a1",
            toolCallIds: ["read-1"],
            resultEntryIds: ["r1"],
            hasVisibleThinking: true,
            hasCommentary: false,
            hasFinalAnswer: false,
            hasUnknownText: false,
            valid: true,
            boundaryBefore: false,
            boundaryAfter: true,
          },
          {
            entryId: "a2",
            toolCallIds: ["read-2"],
            resultEntryIds: ["r2"],
            hasVisibleThinking: false,
            hasCommentary: false,
            hasFinalAnswer: false,
            hasUnknownText: false,
            valid: true,
            boundaryBefore: false,
            boundaryAfter: false,
          },
        ],
      }),
      renderGroup: (group: { kind: string; rows: readonly ToolRowSnapshot[] }) => [
        "",
        ` ${group.kind} ${group.rows.length}`,
      ],
    });

    const output = container(firstOwner, firstTool, secondOwner, secondTool).render(80).join("\\n");
    expect(output.match(/◉/gu)).toHaveLength(2);
    handle?.uninstall();
  });

  it("renders validated commentary at full native width before resuming work", () => {
    const owner = assistant(["", "commentary 78"]);
    const fields = owner as unknown as Record<string, unknown>;
    const commentary = {
      render: vi.fn((width: number) => [`commentary ${width}`]),
      handleMouse: vi.fn(() => ({ handled: true })),
    };
    const spacer = { render: vi.fn(() => [""]) };
    fields.lastMessage = {
      role: "assistant",
      content: [
        { type: "text", text: "commentary", textSignature: JSON.stringify({ v: 1, id: "commentary", phase: "commentary" }) },
        { type: "toolCall", id: "read-commentary", name: "read", arguments: {} },
      ],
      stopReason: "toolUse",
    };
    fields.isStreaming = false;
    fields.contentContainer = {
      children: [spacer, commentary],
      mouseLayout: {
        width: 78,
        children: [{ component: spacer, height: 1 }, { component: commentary, height: 1 }],
      },
    };
    const read = tool("read", { path: "commentary.ts" }, result());
    assignToolCallId(read, "read-commentary");
    const session: SessionProjection = {
      leafId: "result",
      turns: [{
        entryId: "assistant",
        toolCallIds: ["read-commentary"],
        resultEntryIds: ["result"],
        hasVisibleThinking: false,
        hasCommentary: true,
        hasFinalAnswer: false,
        hasUnknownText: false,
        valid: true,
        boundaryBefore: false,
        boundaryAfter: false,
      }],
    };
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => session,
      renderGroup: () => ["", " Read 1 file"],
    });
    const output = container(owner, read).render(80).join("\\n");
    expect(output).toContain("commentary 80");
    expect(output).not.toContain("│commentary 80");
    expect(commentary.render).toHaveBeenCalledWith(80);
    expect(output).toContain("◉");
    handle?.uninstall();
  });

  it("keeps one separator after commentary when its thinking placeholder is hidden", () => {
    const owner = storyboardAssistant(["", " planning", "", "commentary 78"], ["read-commentary-suffix"], {
      text: true,
      textPhase: "commentary",
    });
    const ownerFields = owner as unknown as Record<string, unknown>;
    const leadingSpacer = { render: vi.fn(() => [""]) };
    const betweenSpacer = { render: vi.fn(() => [""]) };
    const thinking = {
      render: vi.fn(() => [" planning"]),
      handleMouse: vi.fn(() => ({ handled: true })),
    };
    const commentary = {
      render: vi.fn((width: number) => [`commentary ${width}`]),
      handleMouse: vi.fn(() => ({ handled: true })),
    };
    ownerFields.contentContainer = {
      children: [leadingSpacer, thinking, betweenSpacer, commentary],
      mouseLayout: {
        width: 78,
        children: [
          { component: leadingSpacer, height: 1 },
          { component: thinking, height: 1 },
          { component: betweenSpacer, height: 1 },
          { component: commentary, height: 1 },
        ],
      },
    };
    const read = tool("read", { path: "commentary-suffix.ts" }, result());
    assignToolCallId(read, "read-commentary-suffix");
    let session: SessionProjection = {
      leafId: "result",
      turns: [{
        entryId: "assistant",
        toolCallIds: ["read-commentary-suffix"],
        resultEntryIds: ["result"],
        hasVisibleThinking: true,
        hasCommentary: true,
        hasFinalAnswer: false,
        hasUnknownText: false,
        valid: true,
        boundaryBefore: false,
        boundaryAfter: false,
      }],
    };
    let maxThinkingRoots: number | null = null;
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => session,
      getSettings: () => normalizePresentationSettings({ maxThinkingRoots }),
      renderGroup: () => ["", " Read 1 file"],
    });

    const transcript = container(owner, read);
    const output = transcript.render(80).join("\\n");
    expect(output).toContain("commentary 80");
    expect(output).not.toContain("│commentary 80");
    expect(output).toContain("◉ Thinking...");
    expect(output).toContain("╰─ Read 1 file");
    expect(output).not.toContain("◉ Read 1 file");
    expect(commentary.render).toHaveBeenCalledWith(80);
    expect(read.render).not.toHaveBeenCalled();

    maxThinkingRoots = 1;
    const capped = transcript.render(80);
    expect(capped.join("\n")).toMatch(/commentary 80\s+◉ Thinking\.\.\.\s+│ 1 earlier step hidden[\s\S]*╰─ Read 1 file/u);
    expect(capped.join("\n")).not.toContain("planning");
    const y = capped.indexOf("commentary 80");
    transcript.handleMouse?.({
      type: "click", button: "left", x: 0, y, screenX: 0, screenY: y,
      width: 80, height: capped.length, shift: false, alt: false, ctrl: false,
    });
    expect(commentary.handleMouse).toHaveBeenCalledWith(expect.objectContaining({ x: 0, y: 0 }));
    expect(thinking.handleMouse).not.toHaveBeenCalled();

    const newestOwner = storyboardAssistant(["", " newest thinking"], ["newest-read"]);
    const newestRead = tool("read", { path: "newest.ts" }, result());
    assignToolCallId(newestRead, "newest-read");
    session = {
      leafId: "newest-result",
      turns: [...session.turns, {
        ...session.turns[0]!,
        entryId: "newest-assistant",
        toolCallIds: ["newest-read"],
        resultEntryIds: ["newest-result"],
        hasCommentary: false,
      }],
    };
    const withNewest = container(owner, read, newestOwner, newestRead).render(80);
    expect(withNewest).toContain(" │ 2 earlier steps hidden");
    const rootRow = withNewest.findIndex((line) => line.includes("newest thinking"));
    expect(withNewest.slice(withNewest.indexOf("commentary 80") + 1, rootRow)).toEqual([""]);
    handle?.uninstall();
  });

  it.each([false, true])("limits only the oldest master roots (session-aware: %s)", (sessionAware) => {
    const calls = [["old-a"], ["old-b"], ["new-a", "new-b"]];
    const rows = calls.map((ids) => ids.map((id) => {
      const row = tool("read", { path: `${id}.ts` }, result());
      assignToolCallId(row, id);
      return row;
    }));
    const turns = calls.map((ids, index) => ({
      entryId: `assistant-${index}`,
      toolCallIds: ids,
      resultEntryIds: ids.map((id) => `result-${id}`),
      hasVisibleThinking: true,
      hasCommentary: false,
      hasFinalAnswer: false,
      hasUnknownText: false,
      valid: true,
      boundaryBefore: true,
      boundaryAfter: true,
    }));
    const transcript = container(
      storyboardAssistant(["older first"], calls[0]!), ...rows[0]!,
      new Text("Transcript notice"),
      storyboardAssistant(["older second"], calls[1]!), ...rows[1]!,
      storyboardAssistant(["newest thinking"], calls[2]!), ...rows[2]!,
    );
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSettings: () => normalizePresentationSettings({ maxThinkingRoots: 1 }),
      getSessionProjection: sessionAware ? () => ({ leafId: "result-new-b", turns }) : undefined,
      renderGroup: renderToolGroup,
    });
    const output = transcript.render(80).join("\n");
    expect(output.match(/2 earlier steps hidden/gu)).toHaveLength(1);
    expect(output).toMatch(/Transcript notice\s+◉\s*newest thinking\s+│ 2 earlier steps hidden/u);
    expect(output).toContain("Read 2 files");
    expect(output).toContain("new-a.ts");
    expect(output).toContain("new-b.ts");
    expect(output).not.toMatch(/older first|older second|old-[ab]\.ts/u);
    expect(transcript.render(10).every((line) => visibleWidth(line) <= 10)).toBe(true);

    for (const row of rows.flat()) Object.assign(row, { expanded: true });
    const expanded = transcript.render(80).join("\n");
    expect(expanded).toContain("older first");
    expect(expanded).toContain("older second");
    expect(expanded).not.toContain("steps hidden");
    handle?.uninstall();
  });

  it("closes each assistant/tool batch before the next thinking block", () => {
    const firstOwner = storyboardAssistant(["first thinking"], ["read-1"]);
    const firstTool = tool("read", { path: "first.ts" }, result());
    assignToolCallId(firstTool, "read-1");
    const secondOwner = storyboardAssistant(["next thinking"], ["bash-1"]);
    const secondTool = tool("bash", { command: "npm test" }, result());
    assignToolCallId(secondTool, "bash-1");
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      renderGroup: (group: { kind: string }) => ["", ` ${group.kind} heading`],
    });

    const output = container(firstOwner, firstTool, secondOwner, secondTool).render(80).join("\n");
    expect(output.match(/◉/gu)).toHaveLength(2);
    expect(output.match(/╰─/gu)).toHaveLength(2);
    expect(output.indexOf("first thinking")).toBeLessThan(output.indexOf("╰─ read heading"));
    expect(output.indexOf("╰─ read heading")).toBeLessThan(output.indexOf("next thinking"));
    expect(output.indexOf("next thinking")).toBeLessThan(output.indexOf("╰─ command heading"));
    handle?.uninstall();
  });

  it("uses the same placeholder for an explicit empty thinking block", () => {
    const owner = assistant([]);
    const fields = owner as unknown as Record<string, unknown>;
    fields.lastMessage = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "" },
        { type: "toolCall", id: "read-empty-thinking", name: "read", arguments: {} },
      ],
      stopReason: "toolUse",
    };
    fields.isStreaming = false;
    const read = tool("read", { path: "empty-thinking.ts" }, result());
    assignToolCallId(read, "read-empty-thinking");
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      renderGroup: () => ["", " Read 1 file"],
    });

    const output = container(owner, read).render(80).join("\\n");
    expect(output).toContain("◉ Thinking...");
    expect(output).toContain("╰─ Read 1 file");
    handle?.uninstall();
  });

  it("keeps an edit compact through partial args, render updates, and settlement", () => {
    const owner = storyboardAssistant(["", " thinking while editing"], ["edit-running"]);
    const thinking = {
      render: vi.fn(() => [" thinking while editing"]),
      handleMouse: vi.fn(() => ({ handled: true })),
    };
    const spacer = { render: vi.fn(() => [""]) };
    const ownerFields = owner as unknown as Record<string, unknown>;
    ownerFields.contentContainer = {
      children: [spacer, thinking],
      mouseLayout: {
        width: 78,
        children: [
          { component: spacer, height: 1 },
          { component: thinking, height: 1 },
        ],
      },
    };
    const runningEdit = tool("edit", {});
    assignToolCallId(runningEdit, "edit-running");
    const editFields = runningEdit as unknown as Record<string, unknown>;
    const editMouse = vi.fn(() => ({ handled: true }));
    editFields.handleMouse = editMouse;
    runningEdit.render = vi.fn(() => ["FULL-WIDTH GREEN NATIVE EDIT PREVIEW"]);
    const snapshots: ToolRowSnapshot[] = [];
    const renderGroup = vi.fn((group: { rows: readonly ToolRowSnapshot[] }) => {
      const row = group.rows[0]!;
      snapshots.push(row);
      const args = row.args as { path?: string; replacementCount?: number } | undefined;
      const label = args?.path ?? "edit";
      const count = args?.replacementCount;
      const detail = count === undefined ? "" : ` (${count} replacement)`;
      return ["", " Edit 1 time", `  ● ${label}${detail}`];
    });
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup });
    const value = container(owner, runningEdit);

    const partialOutput = value.render(80).join("\\n");
    expect(partialOutput).toContain("◉ thinking while editing");
    expect(partialOutput).toContain("╰─ Edit 1 time");
    expect(partialOutput).toContain("● edit");

    editFields.args = {
      path: "src/storyboard-renderer.ts",
      edits: [{ oldText: "old", newText: "new" }],
    };
    const updatedOutput = value.render(80).join("\\n");
    expect(updatedOutput).toContain("● src/storyboard-renderer.ts");
    expect(updatedOutput).not.toContain("FULL-WIDTH GREEN");

    editFields.result = result();
    editFields.isPartial = false;
    const settledLines = value.render(80);
    const settledOutput = settledLines.join("\\n");
    expect(settledOutput).toContain("● src/storyboard-renderer.ts (1 replacement)");
    expect(settledOutput).not.toContain("FULL-WIDTH GREEN");
    expect(snapshots.map((snapshot) => snapshot.args)).toEqual([
      undefined,
      { path: "src/storyboard-renderer.ts" },
      { path: "src/storyboard-renderer.ts", replacementCount: 1 },
    ]);
    expect(runningEdit.render).not.toHaveBeenCalled();

    const editLine = settledLines.findIndex((line) => line.includes("src/storyboard-renderer.ts"));
    value.handleMouse?.({
      type: "click",
      button: "left",
      x: 8,
      y: editLine,
      screenX: 8,
      screenY: editLine,
      width: 80,
      height: settledLines.length,
      shift: false,
      alt: false,
      ctrl: false,
    });
    expect(editMouse).not.toHaveBeenCalled();

    editFields.expanded = true;
    expect(value.render(80).join("\\n")).toContain("FULL-WIDTH GREEN NATIVE EDIT PREVIEW");
    expect(runningEdit.render).toHaveBeenCalledOnce();
    handle?.uninstall();
  });

  it("renders interleaved native thinking runs in source order", () => {
    const { owner, secondThinking } = interleavedAssistant();
    const read = tool("read", { path: "a.ts" }, result());
    const edit = tool("edit", { path: "a.ts", edits: [{ oldText: "old", newText: "new" }] }, result());
    assignToolCallId(read, "read-1");
    assignToolCallId(edit, "edit-1");
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      renderGroup: (group: { kind: string }) => ["", ` ${group.kind} heading`],
    });

    const value = container(owner, edit, read);
    const lines = value.render(80);
    const rendered = lines.join("\n");
    const firstIndex = rendered.indexOf("first thinking");
    const readIndex = rendered.indexOf("read heading");
    const secondIndex = rendered.indexOf("second thinking");
    const editIndex = rendered.indexOf("edit heading");
    expect(firstIndex).toBeGreaterThanOrEqual(0);
    expect(firstIndex).toBeLessThan(readIndex);
    expect(readIndex).toBeLessThan(secondIndex);
    expect(secondIndex).toBeLessThan(editIndex);

    const secondLine = lines.findIndex((line) => line.includes("second thinking"));
    value.handleMouse?.({
      type: "click",
      button: "left",
      x: 10,
      y: secondLine,
      screenX: 10,
      screenY: secondLine,
      width: 80,
      height: lines.length,
      shift: false,
      alt: false,
      ctrl: false,
    });
    expect(secondThinking.handleMouse).toHaveBeenCalledOnce();
    handle?.uninstall();
  });

  it("keeps the same transcript native while Storyboard is off, regardless of native expansion", () => {
    const note = storyboardAssistant(["reviewing logic"], ["read-1"]);
    const read = tool("read", { path: "a.ts" }, result());
    assignToolCallId(read, "read-1");
    const value = container(note, read);
    const native = value.render(80);
    const renderGroup = vi.fn(() => ["", " Read 1 file"]);
    let enabled = true;
    const handle = installToolGroupingPatch({ isEnabled: () => enabled, getTheme: () => theme, renderGroup });
    try {
      expect(value.render(80)).not.toEqual(native);
      enabled = false;
      renderGroup.mockClear();
      expect(value.render(80)).toEqual(native);
      Object.assign(read, { expanded: true, render: () => ["native read detail"] });
      expect(value.render(80)).toContain("native read detail");
      Object.assign(read, { expanded: false, render: () => ["native read"] });
      expect(value.render(80)).toEqual(native);
      expect(renderGroup).not.toHaveBeenCalled();
      enabled = true;
      expect(value.render(80)).not.toEqual(native);
    } finally {
      handle?.uninstall();
    }
  });

  it("renders a thinking-only assistant as a quiet content node", () => {
    const note = storyboardAssistant(["reviewing logic"], []);
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["bad"] });

    expect(container(note).render(80).join("\\n")).toContain("○reviewing logic");
    handle?.uninstall();
  });

  it("renders tool-only responses under a thinking placeholder", () => {
    const owner = storyboardAssistant([], ["write-1"], { thinking: false });
    const write = tool("write", { path: "a.txt", content: "hidden" }, result());
    assignToolCallId(write, "write-1");
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      renderGroup: () => ["", " Write 1 file", "  ● a.txt"],
    });

    const lines = container(owner, write).render(80).join("\\n");
    expect(lines).toContain("◉ Thinking...");
    expect(lines).toContain("╰─ Write 1 file");
    expect(lines).not.toContain("Tool step");
    expect(owner.render).toHaveBeenCalledOnce();
    expect(write.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("translates storyboard-gutter mouse coordinates back to native assistant content", () => {
    const owner = storyboardAssistant(["assistant work"], ["read-1"]);
    const read = tool("read", { path: "a.ts" }, result());
    assignToolCallId(read, "read-1");
    const handleMouse = vi.fn(() => ({ handled: true }));
    (owner as unknown as Record<string, unknown>).handleMouse = handleMouse;
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["", " Read 1 file"] });
    const value = container(owner, read);
    const lines = value.render(80);

    value.handleMouse?.({
      type: "click",
      button: "left",
      x: 6,
      y: 1,
      screenX: 6,
      screenY: 1,
      width: 80,
      height: lines.length,
      shift: false,
      alt: false,
      ctrl: false,
    });
    expect(handleMouse).toHaveBeenCalledOnce();
    const mappedEvent = handleMouse.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(mappedEvent[0]).toMatchObject({ x: 4, width: 78, height: 1 });
    handle?.uninstall();
  });

  it("maps direct tool rows back to assistant source order", () => {
    const owner = storyboardAssistant(["assistant work"], ["read-1", "bash-1"]);
    const read = tool("read", { path: "a.ts" }, result());
    const bash = tool("bash", { command: "npm test" }, result());
    assignToolCallId(read, "read-1");
    assignToolCallId(bash, "bash-1");
    const renderGroup = vi.fn((group: { kind: string }) => ["", ` ${group.kind} heading`]);
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup });

    const lines = container(owner, bash, read).render(80);
    expect(lines[0]).toBe("");
    expect(lines.join("\n")).toContain("◉assistant work");
    expect(lines.join("\n")).toContain("├─ read heading");
    expect(lines.join("\n")).toContain("╰─ command heading");
    expect(renderGroup.mock.calls.map(([group]) => group.kind)).toEqual(["read", "command"]);
    expect(owner.render).toHaveBeenCalledOnce();
    expect(bash.render).not.toHaveBeenCalled();
    expect(read.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("marks separated thinking paragraphs before a native final answer", () => {
    const owner = assistant([
      "",
      " first final-turn thought",
      "",
      " second final-turn thought",
      "",
      " native final answer",
    ]);
    const fields = owner as unknown as Record<string, unknown>;
    fields.lastMessage = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "first final-turn thought" },
        { type: "thinking", thinking: "second final-turn thought" },
        {
          type: "text",
          text: "native final answer",
          textSignature: JSON.stringify({ v: 1, id: "final-test", phase: "final_answer" }),
        },
      ],
      stopReason: "stop",
    };
    fields.isStreaming = false;
    const spacer = { render: vi.fn(() => [""]) };
    const thinking = {
      render: vi.fn(() => [" first final-turn thought", "", " second final-turn thought"]),
      handleMouse: vi.fn(() => ({ handled: true })),
    };
    const finalText = { render: vi.fn(() => [" native final answer"]) };
    fields.contentContainer = {
      children: [spacer, thinking, spacer, finalText],
      mouseLayout: {
        width: 80,
        children: [
          { component: spacer, height: 1 },
          { component: thinking, height: 3 },
          { component: spacer, height: 1 },
          { component: finalText, height: 1 },
        ],
      },
    };

    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["bad"] });
    const lines = container(owner).render(80);
    const output = lines.join("\\n");
    expect(output).toContain("○ first final-turn thought");
    expect(output).toContain("○ second final-turn thought");
    expect(output).toContain(" native final answer");
    expect(output).not.toContain("○ native final answer");
    expect(owner.render).toHaveBeenCalledOnce();
    handle?.uninstall();
  });

  it("requires source-order composition for leading commentary and fails open for final or unknown text", () => {
    const commentaryOwner = storyboardAssistant(["commentary update"], ["read-commentary"], {
      thinking: false,
      text: true,
      textPhase: "commentary",
      stopReason: "toolUse",
    });
    const commentaryTool = tool("read", { path: "commentary.ts" }, result());
    assignToolCallId(commentaryTool, "read-commentary");
    const commentaryRender = vi.fn(() => ["", " Read 1 file"]);
    const commentaryHandle = installToolGroupingPatch({
      getTheme: () => theme,
      renderGroup: commentaryRender,
    });
    const commentaryLines = container(commentaryOwner, commentaryTool).render(80).join("\n");
    // This older/test-double shape has no native contentContainer. A valid
    // phase alone cannot prove commentary placement or justify a fake thought.
    expect(commentaryLines).toBe("commentary update\nnative read");
    expect(commentaryLines).not.toContain("Thinking...");
    expect(commentaryRender).not.toHaveBeenCalled();
    expect(commentaryTool.render).toHaveBeenCalledOnce();
    commentaryHandle?.uninstall();

    for (const textPhase of ["final_answer", undefined] as const) {
      const owner = storyboardAssistant(["native assistant text"], ["read-native"], {
        thinking: false,
        text: true,
        ...(textPhase === undefined ? {} : { textPhase }),
      });
      const nativeTool = tool("read", { path: "native.ts" }, result());
      assignToolCallId(nativeTool, "read-native");
      const renderGroup = vi.fn(() => ["bad"]);
      const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup });

      expect(container(owner, nativeTool).render(80)).toEqual([
        "native assistant text",
        "native read",
      ]);
      expect(renderGroup).not.toHaveBeenCalled();
      handle?.uninstall();
    }
  });

  it("groups eligible rows without rendering grouped native rows", () => {
    const first = tool("read", { path: "a.ts" }, result());
    const second = tool("read", { path: "b.ts" }, undefined);
    const value = container(first, second);
    const renderGroup = vi.fn((group: { rows: readonly ToolRowSnapshot[] }) => [`group ${group.rows.length}`]);
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup });

    expect(handle).toBeDefined();
    expect(value.render(80)).toEqual(["group 2"]);
    expect(first.render).not.toHaveBeenCalled();
    expect(second.render).not.toHaveBeenCalled();
    expect(renderGroup).toHaveBeenCalledOnce();
    handle?.uninstall();
  });

  it("passes through Pi-provided command timing and omits absent timing", () => {
    const timed = tool("bash", { command: "npm test" }, result());
    (timed as unknown as Record<string, unknown>).rendererState = {
      startedAt: 1000,
      endedAt: 2488,
    };
    const untimed = tool("bash", { command: "git status" }, result());
    const snapshots: ToolRowSnapshot[] = [];
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      renderGroup: (group) => {
        snapshots.push(...group.rows);
        return ["group"];
      },
    });

    expect(container(timed, untimed).render(80)).toEqual(["group"]);
    expect(snapshots[0]?.elapsedMs).toBe(1488);
    expect(snapshots[1]?.elapsedMs).toBeUndefined();
    handle?.uninstall();
  });

  it("groups every tool kind while keeping an incompatible settled edit native", () => {
    const write = tool("write", { path: "a.txt", content: "hidden" }, result());
    const bash = tool("bash", { command: "npm test" }, result());
    const powershell = tool("powershell", { command: "Get-ChildItem" }, result());
    const custom = tool("custom-tool", { target: "src" }, result());
    const edit = tool("edit", { path: "a.txt" }, result());
    const failedCustom = tool("mcp.lookup", { id: 42 }, result(true));
    const renderGroup = vi.fn((group: { kind: string; rows: readonly ToolRowSnapshot[] }) => [
      `${group.kind} ${group.rows.length}`,
    ]);
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup });

    expect(container(write, bash, powershell, custom, edit, failedCustom).render(80)).toEqual([
      "write 1",
      "command 2",
      "tool 1",
      "native edit",
      "tool 1",
    ]);
    expect(renderGroup.mock.calls.map(([group]) => [group.kind, group.rows.length])).toEqual([
      ["write", 1],
      ["command", 2],
      ["tool", 1],
      ["tool", 1],
    ]);
    expect(renderGroup.mock.calls[3]?.[0].rows[0]?.errorSummary).toBe("output");
    expect(edit.render).toHaveBeenCalledOnce();
    expect(failedCustom.render).not.toHaveBeenCalled();
    expect(write.render).not.toHaveBeenCalled();
    expect(bash.render).not.toHaveBeenCalled();
    expect(powershell.render).not.toHaveBeenCalled();
    expect(custom.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("groups failures with only a useful bounded error summary", () => {
    const failed = tool(
      "bash",
      { command: "npm run check" },
      {
        content: [
          { type: "text", text: "many earlier output\n\nDuration 488ms\n\nCommand exited with code 1" },
          { type: "image", data: "must not be copied", mimeType: "image/png" },
        ],
        details: { fullOutput: "must not be copied" },
        isError: true,
      },
    );
    const noText = tool(
      "custom-tool",
      { target: "src" },
      { content: [{ type: "image", data: "x", mimeType: "image/png" }], details: { secret: true }, isError: true },
    );
    const long = tool("bash", { command: "long" }, {
      content: [{ type: "text", text: "x".repeat(600) }],
      details: { secret: true },
      isError: true,
    });
    const snapshots: Array<{ kind: string; rows: readonly ToolRowSnapshot[] }> = [];
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      renderGroup: (group) => {
        snapshots.push(group);
        return ["group"];
      },
    });

    expect(container(failed, noText, long).render(80)).toEqual(["group", "group", "group"]);
    expect(snapshots[0]?.rows[0]?.errorSummary).toBe("Command exited with code 1");
    expect(snapshots[0]?.rows[0]?.result).toEqual({ content: [], isError: true });
    expect(snapshots[1]?.rows[0]?.errorSummary).toBeUndefined();
    expect(snapshots[1]?.rows[0]?.result).toEqual({ content: [], isError: true });
    expect(snapshots[2]?.rows[0]?.errorSummary).toHaveLength(512);
    for (const row of [failed, noText, long]) expect(row.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("captures only one bounded sanitized success summary for every collapsed tool kind", () => {
    const cases = [
      ["read", { path: "file.ts" }],
      ["grep", { pattern: "needle" }],
      ["find", { pattern: "*.ts" }],
      ["ls", { path: "src/" }],
      ["write", { path: "file.ts", content: "private file contents" }],
      ["edit", { path: "file.ts", edits: [{ oldText: "private old", newText: "private new" }] }],
      ["bash", { command: "run check" }],
      ["powershell", { command: "Get-ChildItem" }],
      ["custom-tool", { target: "src" }],
      ["mcp.lookup", { id: 42 }],
    ] as const;

    for (const [name, args] of cases) {
      const row = tool(name, args, {
        content: [
          { type: "text", text: `Earlier ${name} output\n\nSTATUS_${name}=ready\nTook 15.0s` },
          { type: "image", data: "private image data", mimeType: "image/png" },
        ],
        details: { fullOutput: "private structured details" },
        isError: false,
      });
      const snapshot = classifyToolRowForTesting(row);
      expect(snapshot?.resultSummary).toBe(`STATUS_${name}=ready`);
      expect(snapshot?.result).toEqual({ content: [], isError: false });
      const serialized = JSON.stringify(snapshot);
      expect(serialized).not.toContain(`Earlier ${name} output`);
      expect(serialized).not.toContain("private image data");
      expect(serialized).not.toContain("private structured details");
      if (name === "write") expect(serialized).not.toContain("private file contents");
      if (name === "edit") {
        expect(serialized).not.toContain("private old");
        expect(serialized).not.toContain("private new");
      }
    }

    const unsafe = tool("read", { path: "file.ts" }, {
      content: [{ type: "text", text: `${String.fromCharCode(27)}[31m${"x".repeat(600)}${String.fromCharCode(27)}[0m` }],
      details: {},
      isError: false,
    });
    const bounded = classifyToolRowForTesting(unsafe)?.resultSummary;
    expect(bounded).toBe("x".repeat(512));
    expect(bounded).not.toContain(String.fromCharCode(27));

    const running = tool("bash", { command: "still running" });
    expect(classifyToolRowForTesting(running)?.resultSummary).toBeUndefined();
    const partial = tool("bash", { command: "partial result" }, result(false, [
      { type: "text", text: "in-progress output" },
    ]));
    (partial as unknown as Record<string, unknown>).isPartial = true;
    expect(classifyToolRowForTesting(partial)?.resultSummary).toBeUndefined();
    const failed = tool("bash", { command: "failed" }, result(true));
    expect(classifyToolRowForTesting(failed)?.resultSummary).toBeUndefined();
  });

  it("does not extract successful result text when result summaries are disabled", () => {
    const completed = tool("bash", { command: "npm test" }, result(false, [
      { type: "text", text: "sensitive result content" },
    ]));
    const snapshots: Array<{ rows: readonly ToolRowSnapshot[] }> = [];
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSettings: () => normalizePresentationSettings({
        "pi-storyboard": { showToolResultSummary: false },
      }),
      renderGroup: (group) => {
        snapshots.push(group);
        return ["group"];
      },
    });

    expect(container(completed).render(80)).toEqual(["group"]);
    expect(snapshots[0]?.rows[0]?.resultSummary).toBeUndefined();
    expect(completed.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("chooses a useful diagnostic instead of a trailing structural line", () => {
    const validationFailure = tool("edit", { path: "test/pi-adapter.test.ts" }, {
      content: [{
        type: "text",
        text: [
          'Validation failed for tool "edit":',
          "  - edits: must have required properties edits",
          "",
          "Received arguments:",
          "{",
          '  "path": "test/pi-adapter.test.ts",',
          '  "offset": 60,',
          '  "limit": 16',
          "}",
        ].join("\n"),
      }],
      details: {},
      isError: true,
    });
    const structuralOnly = tool("bash", { command: "invalid" }, {
      content: [{ type: "text", text: "{\n}" }],
      details: {},
      isError: true,
    });
    const snapshots: Array<{ rows: readonly ToolRowSnapshot[] }> = [];
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      renderGroup: (group) => {
        snapshots.push(group);
        return ["group"];
      },
    });

    expect(container(validationFailure, structuralOnly).render(80)).toEqual(["group", "group"]);
    expect(snapshots[0]?.rows[0]?.errorSummary).toBe("edits: must have required properties edits");
    expect(snapshots[1]?.rows[0]?.errorSummary).toBeUndefined();
    handle?.uninstall();
  });

  it("groups running and settled edits with minimal snapshots", () => {
    const first = tool(
      "edit",
      { path: "a.ts", edits: [{ oldText: "old", newText: "new" }, { oldText: "x", newText: "y" }] },
      result(),
    );
    const second = tool(
      "edit",
      { path: "b.ts", edits: [{ oldText: "before", newText: "after" }] },
      result(),
    );
    const running = tool("edit", { path: "running.ts", edits: [{ oldText: "a", newText: "b" }] });
    const failed = tool(
      "edit",
      { path: "failed.ts", edits: [{ oldText: "a", newText: "b" }] },
      result(true),
    );
    const malformed = tool("edit", { path: "malformed.ts", edits: [{ oldText: "a" }] }, result());
    const snapshots: Array<{ kind: string; rows: readonly ToolRowSnapshot[] }> = [];
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      renderGroup: (group) => {
        snapshots.push(group);
        return [`${group.kind} ${group.rows.length}`];
      },
    });

    expect(container(first, second, running, failed, malformed).render(80)).toEqual([
      "edit 4",
      "native edit",
    ]);
    expect(snapshots[0]?.kind).toBe("edit");
    expect(snapshots[0]?.rows[0]?.args).toEqual({ path: "a.ts", replacementCount: 2 });
    expect(snapshots[0]?.rows[0]?.result).toEqual({ content: [], isError: false });
    expect(snapshots[0]?.rows[2]?.args).toEqual({ path: "running.ts" });
    expect(snapshots[0]?.rows[2]?.result).toBeUndefined();
    expect(snapshots[0]?.rows[2]?.isPartial).toBe(true);
    expect(snapshots[0]?.rows[3]?.args).toEqual({ path: "failed.ts", replacementCount: 1 });
    expect(snapshots[0]?.rows[3]?.errorSummary).toBe("output");
    expect(first.render).not.toHaveBeenCalled();
    expect(second.render).not.toHaveBeenCalled();
    expect(running.render).not.toHaveBeenCalled();
    expect(failed.render).not.toHaveBeenCalled();
    expect(malformed.render).toHaveBeenCalledOnce();
    handle?.uninstall();
  });

  it("groups singleton, image, and failed rows while preserving expanded rows natively", () => {
    const single = tool("read");
    const expandedA = tool("read", { path: "a" }, result(), true);
    const expandedB = tool("read", { path: "b" }, result(), true);
    const failedA = tool("read", { path: "a" }, result(true));
    const failedB = tool("read", { path: "b" }, result(true));
    const imageA = tool("read", { path: "a" }, result(false, [{ type: "image", data: "x", mimeType: "image/png" }]));
    const imageB = tool("read", { path: "b" }, result(false, [{ type: "image", data: "y", mimeType: "image/png" }]));

    const singletonHandle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["group"] });
    expect(container(single).render(80)).toEqual(["group"]);
    expect(single.render).not.toHaveBeenCalled();
    singletonHandle?.uninstall();

    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["group"] });
    expect(container(expandedA, expandedB).render(80)).toEqual(["native read", "native read"]);
    expect(container(failedA, failedB).render(80)).toEqual(["group"]);
    expect(container(imageA, imageB).render(80)).toEqual(["group"]);
    for (const row of [expandedA, expandedB]) {
      expect(row.render).toHaveBeenCalledOnce();
    }
    for (const row of [failedA, failedB, imageA, imageB]) {
      expect(row.render).not.toHaveBeenCalled();
    }
    expect(imageA.render).not.toHaveBeenCalled();
    expect(imageB.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("restores a scene after Pi's expansion status split its direct children", () => {
    const owner = storyboardAssistant(["thinking"], ["restore-read"]);
    const row = tool("read", { path: "restore.ts" }, result(), true);
    assignToolCallId(row, "restore-read");
    const [statusSpacer, statusText] = expansionStatusRows("expanded");
    const session: SessionProjection = {
      leafId: "result",
      turns: [{
        entryId: "assistant",
        toolCallIds: ["restore-read"],
        resultEntryIds: ["result"],
        hasVisibleThinking: true,
        hasCommentary: false,
        hasFinalAnswer: false,
        hasUnknownText: false,
        valid: true,
        boundaryBefore: false,
        boundaryAfter: false,
      }],
    };
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => session,
      renderGroup: () => ["", " restored group"],
    });
    const value = container(owner, statusSpacer, statusText, row);

    expect(value.render(80)).toContain("native read");
    (row as unknown as Record<string, unknown>).expanded = false;
    statusText.text = "Tool output: collapsed";
    statusText.render = vi.fn(() => [" status collapsed"]);

    const restored = value.render(80).join("\\n");
    expect(restored).toContain("restored group");
    expect(restored).not.toContain("native read");
    expect(restored).toContain("status collapsed");
    expect(statusText.render).toHaveBeenCalled();
    handle?.uninstall();
  });

  it("bridges Pi's session-info status pair without losing storyboard ownership", () => {
    const owner = storyboardAssistant(["thinking"], ["session-info-read"]);
    const row = tool("read", { path: "session-info.ts" }, result());
    assignToolCallId(row, "session-info-read");
    const [statusSpacer, statusText] = sessionInfoStatusRows();
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      getSessionProjection: () => ({
        leafId: "result",
        turns: [{
          entryId: "assistant",
          toolCallIds: ["session-info-read"],
          resultEntryIds: ["result"],
          hasVisibleThinking: true,
          hasCommentary: false,
          hasFinalAnswer: false,
          hasUnknownText: false,
          valid: true,
          boundaryBefore: false,
          boundaryAfter: false,
        }],
      }),
      renderGroup: () => ["", " Read 1 file"],
    });

    const output = container(owner, statusSpacer, statusText, row).render(80).join("\\n");
    expect(output).toContain("◉");
    expect(output).toContain("Read 1 file");
    expect(output).toContain("session info");
    expect(row.render).not.toHaveBeenCalled();
    handle?.uninstall();
  });

  it("does not leave storyboard thinking markers during native expansion", () => {
    const owner = assistant(["", " thinking", "", " answer"]);
    const ownerFields = owner as unknown as Record<string, unknown>;
    ownerFields.lastMessage = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "work" },
        {
          type: "text",
          text: "answer",
          textSignature: JSON.stringify({ v: 1, id: "native-expansion", phase: "final_answer" }),
        },
      ],
      stopReason: "stop",
    };
    ownerFields.isStreaming = false;
    const leadingSpacer = { render: vi.fn(() => [""]) };
    const thinking = { render: vi.fn(() => [" thinking"]) };
    const betweenSpacer = { render: vi.fn(() => [""]) };
    const answer = { render: vi.fn(() => [" answer"]) };
    ownerFields.contentContainer = {
      children: [leadingSpacer, thinking, betweenSpacer, answer],
      mouseLayout: {
        width: 80,
        children: [
          { component: leadingSpacer, height: 1 },
          { component: thinking, height: 1 },
          { component: betweenSpacer, height: 1 },
          { component: answer, height: 1 },
        ],
      },
    };
    const expandedTool = tool("read", { path: "expanded.ts" }, result(), true);
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["bad"] });
    const value = container(owner, expandedTool);

    const native = value.render(80).join("\\n");
    expect(native).toContain(" thinking");
    expect(native).not.toContain("○");

    (expandedTool as unknown as Record<string, unknown>).expanded = false;
    const collapsed = value.render(80).join("\\n");
    expect(collapsed).toContain("○");
    handle?.uninstall();
  });

  it("treats an invisible assistant as skippable but a visible one as a boundary", () => {
    const hidden = assistant([]);
    const first = tool("read");
    const second = tool("read");
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["group"] });

    expect(container(first, hidden, second).render(80)).toEqual(["group"]);
    expect(hidden.render).toHaveBeenCalledOnce();
    expect(first.render).not.toHaveBeenCalled();
    expect(second.render).not.toHaveBeenCalled();
    handle?.uninstall();

    const visible = assistant(["assistant text"]);
    const third = tool("read");
    const fourth = tool("read");
    const secondHandle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["bad"] });
    expect(container(third, visible, fourth).render(80)).toEqual([
      "bad",
      "assistant text",
      "bad",
    ]);
    expect(visible.render).toHaveBeenCalledOnce();
    expect(third.render).not.toHaveBeenCalled();
    expect(fourth.render).not.toHaveBeenCalled();
    secondHandle?.uninstall();
  });

  it("keeps mouse coordinates aligned with grouped output", () => {
    const first = tool("read", { path: "a.ts" }, result());
    const second = tool("read", { path: "b.ts" }, result());
    const following = {
      render: vi.fn(() => ["following"]),
      handleMouse: vi.fn(() => ({ handled: true })),
    };
    const value = container(first, second, following);
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["group"] });

    expect(value.render(80)).toEqual(["group", "following"]);
    value.handleMouse?.({
      type: "click",
      button: "left",
      x: 0,
      y: 1,
      screenX: 0,
      screenY: 1,
      width: 80,
      height: 2,
      shift: false,
      alt: false,
      ctrl: false,
    } satisfies TuiMouseEvent);
    expect(following.handleMouse).toHaveBeenCalledOnce();
    handle?.uninstall();
  });

  it("falls back to the original container on renderer failure", () => {
    const first = tool("read");
    const second = tool("read");
    const renderGroup = vi.fn(() => {
      throw new Error("incompatible renderer");
    });
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup });

    expect(container(first, second).render(80)).toEqual(["native read", "native read"]);
    expect(first.render).toHaveBeenCalledOnce();
    expect(second.render).toHaveBeenCalledOnce();
    handle?.uninstall();
  });

  it("does not use the patch for containers without tool rows", () => {
    const child = { render: vi.fn(() => ["ordinary"]) };
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["bad"] });
    expect(container(child).render(80)).toEqual(["ordinary"]);
    expect(child.render).toHaveBeenCalledOnce();
    handle?.uninstall();
  });

  it("counts owners and restores the exact original method", () => {
    const originalMethod = Container.prototype.render;
    const first = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["group"] });
    const second = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["group"] });
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(Container.prototype.render).not.toBe(originalMethod);

    first?.uninstall();
    expect(Container.prototype.render).not.toBe(originalMethod);
    second?.uninstall();
    expect(Container.prototype.render).toBe(originalMethod);
    second?.uninstall();
  });

  it("does not overwrite a wrapper installed after this adapter", () => {
    const originalMethod = Container.prototype.render;
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["bad"] });
    const later = vi.fn(function (this: Container, width: number) {
      return originalMethod.call(this, width);
    });
    Container.prototype.render = later;
    handle?.uninstall();
    expect(Container.prototype.render).toBe(later);
    Container.prototype.render = originalMethod;
  });

  it("rejects malformed private row state", () => {
    const malformed = tool("read");
    delete (malformed as unknown as Record<string, unknown>).expanded;
    expect(classifyToolRowForTesting(malformed)).toBeUndefined();
    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: () => ["bad"] });
    expect(container(malformed, tool("read")).render(80)).toEqual(["native read", "bad"]);
    handle?.uninstall();
  });

  it("passes an immutable copy of row data to the group renderer", () => {
    const args = { path: "original.ts", nested: { value: 1 } };
    const first = tool("read", args);
    const second = tool("read", { path: "second.ts" });
    let snapshot: ToolRowSnapshot | undefined;
    const handle = installToolGroupingPatch({
      getTheme: () => theme,
      renderGroup: (group) => {
        snapshot = group.rows[0];
        return ["group"];
      },
    });
    expect(container(first, second).render(80)).toEqual(["group"]);
    expect(snapshot && Object.isFrozen(snapshot)).toBe(true);
    expect(snapshot && Object.isFrozen(snapshot.args)).toBe(true);
    expect(args).toEqual({ path: "original.ts", nested: { value: 1 } });
    handle?.uninstall();
  });

  it("supports Pi 1.6 plain childLines layouts and fails open on malformed childLines", () => {
    const spacer = { render: vi.fn(() => [""]) };
    const thinking = { render: vi.fn(() => [" Checking layout"]) };
    const pi16Assistant = Object.create(AssistantMessageComponent.prototype) as AssistantMessageComponent;
    const pi16Fields = pi16Assistant as unknown as Record<string, unknown>;
    pi16Fields.lastMessage = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Checking layout" },
        { type: "toolCall", id: "pi16-call", name: "read", arguments: { path: "pi16.ts" } },
      ],
      stopReason: "toolUse",
    };
    pi16Fields.isStreaming = false;
    const pi16Content = {
      children: [spacer, thinking],
      childLines: {
        width: 0,
        children: [spacer, thinking],
        parts: [[""], [" Checking layout"]],
        lines: ["", " Checking layout"],
      },
    };
    pi16Fields.contentContainer = pi16Content;
    pi16Assistant.render = vi.fn((width: number) => {
      pi16Content.childLines.width = width;
      return ["", " Checking layout"];
    });
    const pi16Read = tool("read", { path: "pi16.ts" }, result());
    assignToolCallId(pi16Read, "pi16-call");

    const malformedAssistant = Object.create(AssistantMessageComponent.prototype) as AssistantMessageComponent;
    const malformedFields = malformedAssistant as unknown as Record<string, unknown>;
    malformedFields.lastMessage = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Checking malformed" },
        { type: "toolCall", id: "bad-call", name: "read", arguments: { path: "bad.ts" } },
      ],
      stopReason: "toolUse",
    };
    malformedFields.isStreaming = false;
    const badContent = {
      children: [spacer, thinking],
      childLines: {
        width: 0,
        children: [spacer, thinking],
        entries: [{ kind: "lines", lines: [""] }, { kind: "lines", lines: [" Checking malformed"] }],
        height: 99,
      },
    };
    malformedFields.contentContainer = badContent;
    malformedAssistant.render = vi.fn((width: number) => {
      badContent.childLines.width = width;
      return ["", " Checking malformed"];
    });
    const badRead = tool("read", { path: "bad.ts" }, result());
    assignToolCallId(badRead, "bad-call");

    const handle = installToolGroupingPatch({ getTheme: () => theme, renderGroup: renderToolGroup });
    try {
      const pi16Lines = container(pi16Assistant, pi16Read).render(80);
      expect(pi16Lines.join("\n")).toContain("◉");
      expect(pi16Lines.join("\n")).toContain("Read 1 file");
      expect(pi16Read.render).not.toHaveBeenCalled();

      const fallbackLines = container(malformedAssistant, badRead).render(80);
      expect(fallbackLines).toEqual(["", " Checking malformed", "native read"]);
      expect(badRead.render).toHaveBeenCalledOnce();
    } finally {
      handle?.uninstall();
    }
  });
});
