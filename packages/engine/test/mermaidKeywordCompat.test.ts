import { describe, expect, it, vi } from "vitest"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import {
  editorExtensions,
  exportRichHtml,
  renderMermaidSvg,
} from "../src/index"
import { disambiguateMermaidKeywords } from "../src/mermaid/keywordCompat"
import { clearMermaidSvgCache } from "../src/mermaid/renderer"
import { drainPendingLiveBuild } from "../src/decorations/build"

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

vi.mock("mermaid", async importOriginal => {
  const actual = await importOriginal<{ default: typeof import("mermaid").default }>()
  const realMermaid = actual.default
  return {
    default: {
      initialize: (config: Parameters<typeof realMermaid.initialize>[0]) => {
        realMermaid.initialize(config)
      },
      parse: (text: string) => realMermaid.parse(text),
      render: async (id: string, text: string) => {
        await realMermaid.parse(text)
        return {
          svg: `<svg id="${id}" xmlns="http://www.w3.org/2000/svg" width="640" height="320" viewBox="0 0 640 320"><text>${escapeXml(text)}</text></svg>`,
        }
      },
    },
  }
})

const USER_PAR_SEQUENCE_DIAGRAM = [
  "sequenceDiagram",
  "    participant Ar as attempt_runner（子侧）",
  "    participant CS as 子 chat state",
  "    participant Par as 父 SessionActor（updates.rs）",
  "    participant Led as ChatStateActor / UsageLedger",
  "    participant Co as SubagentCoordinator",
  "    Ar->>CS: try_get_session_usage()（CHILD_ACTOR_ACK_TIMEOUT=10s）",
  "    CS-->>Ar: UsageLedger（by_model, incomplete）",
  "    Ar->>Par: RecordSubagentUsage（by_model, parent_prompt_id, incomplete）",
  "    Par->>Led: record_subagent(attributable = parent_prompt_id == current_prompt_id, incomplete)",
  "    alt apply 成功",
  "        Led-->>Par: ok",
  "        Par-->>Ar: ack",
  "        Note over Par: 可归因 → prompt + session 账本<br/>不可归因 → 仅 session + sticky not_applied",
  "    else apply 失败（父丢 ack） / 子侧 30s 超时",
  "        Note over Ar: 不重发 fold，只标不完整",
  "        Ar->>Par: SessionCommand::MarkSubagentUsageNotApplied（30s ack）",
  "        alt 父 ack",
  "            Par->>Led: mark_usage_incomplete(prompt, session) + sticky insert",
  "        else 父未 ack",
  "            Ar->>Co: SubagentEvent::MarkUsageNotApplied",
  "            Co->>Co: usage_not_applied_prompts.insert(prompt)",
  "        end",
  "    end",
].join("\n")

describe("Mermaid reserved-keyword identifier disambiguation", () => {
  it("renders sequenceDiagram when actor IDs collide with reserved keywords while preserving aliases and Markdown source", async () => {
    clearMermaidSvgCache()
    const mermaid = (await import("mermaid")).default
    await expect(mermaid.parse(USER_PAR_SEQUENCE_DIAGRAM)).rejects.toThrow()
    await expect(mermaid.parse(disambiguateMermaidKeywords(USER_PAR_SEQUENCE_DIAGRAM))).resolves.toBeTruthy()

    const doc = [
      "完整流程与失败回退：",
      "",
      "```mermaid",
      USER_PAR_SEQUENCE_DIAGRAM,
      "```",
      "",
      "Tail.",
    ].join("\n")

    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: editorExtensions(),
      }),
    })

    try {
      drainPendingLiveBuild(view)
      const deadline = Date.now() + 8000
      let body: HTMLElement | null = null
      while (Date.now() < deadline) {
        body = parent.querySelector<HTMLElement>(".omd-mermaid .omd-block-body")
        if (body?.dataset.omdRender === "svg" || body?.dataset.omdRender === "error") break
        await new Promise(resolve => setTimeout(resolve, 40))
      }

      expect(body?.dataset.omdRender).toBe("svg")
      expect(body?.querySelector("svg")).toBeTruthy()
      expect(body?.textContent).toContain("父 SessionActor（updates.rs）")
      expect(view.state.doc.toString()).toBe(doc)

      const exported = await exportRichHtml(view.state, { theme: "dark", includeReadyScript: false })
      expect(exported).toContain("<svg")
      expect(exported).not.toContain('data-omd-mermaid-state="error"')
    } finally {
      view.destroy()
      parent.remove()
    }
  }, 15000)

  it("renders undeclared and hyphenated keyword actors in sequenceDiagram without breaking real par/alt/end blocks", async () => {
    clearMermaidSvgCache()
    const mermaid = (await import("mermaid")).default
    const src = [
      "sequenceDiagram",
      "  participant par-1 as Parallel Worker",
      "  Client->>end: handshake",
      "  par Parallel phase",
      "    end-->>par-1: dispatch",
      "  and Audit phase",
      "    par-1->>opt: record",
      "  end",
      "  Note left of end: done",
    ].join("\n")

    await expect(mermaid.parse(src)).rejects.toThrow()
    const disambiguated = disambiguateMermaidKeywords(src)
    await expect(mermaid.parse(disambiguated)).resolves.toBeTruthy()
    expect(disambiguated.indexOf("participant Client")).toBeLessThan(
      disambiguated.indexOf("as end"),
    )

    const rendered = await renderMermaidSvg(src, { theme: "light" })
    expect(rendered.svg).toContain("<svg")
    expect(rendered.svg).toContain("Parallel Worker")
  }, 10000)

  it("renders flowchart, erDiagram, classDiagram, and stateDiagram-v2 when node/entity/class/state IDs collide with keywords", async () => {
    clearMermaidSvgCache()
    const mermaid = (await import("mermaid")).default
    const diagrams = [
      [
        "flowchart LR",
        "  subgraph Pipeline",
        "    start[Start] --> style[Style Step]",
        "    style --> class[Class Step]",
        "    class --> end",
        "  end",
      ].join("\n"),
      [
        "flowchart TD",
        "  A --> end[Finish] --> subgraph[Next]",
      ].join("\n"),
      [
        "erDiagram",
        "  USER ||--o{ end : completes",
      ].join("\n"),
      [
        "classDiagram",
        "  Animal <|-- class",
      ].join("\n"),
      [
        "stateDiagram-v2",
        "  idle --> state",
        "  state --> [*]",
      ].join("\n"),
    ]

    for (const diagram of diagrams) {
      await expect(mermaid.parse(diagram)).rejects.toThrow()
      const rendered = await renderMermaidSvg(diagram, { theme: "light" })
      expect(rendered.svg).toContain("<svg")
    }
  }, 15000)

  it("rethrows the original unmodified syntax error when a diagram with a keyword actor also has invalid syntax", async () => {
    clearMermaidSvgCache()
    const broken = [
      "sequenceDiagram",
      "  participant Par as Parent",
      "  Ar->>Par: ok",
      "  ??? totally invalid ???",
    ].join("\n")

    let caught: Error | null = null
    try {
      await renderMermaidSvg(broken, { theme: "light" })
    } catch (error) {
      caught = error instanceof Error ? error : new Error(String(error))
    }
    expect(caught).toBeTruthy()
    expect(caught?.message).not.toContain("__omd_kw_")
  }, 10000)
})
