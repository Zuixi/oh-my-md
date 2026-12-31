import { describe, expect, it } from "vitest"
import { history, isolateHistory } from "@codemirror/commands"
import { forceParsing } from "@codemirror/language"
import { EditorSelection, EditorState, Transaction, type Extension } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { editorExtensions, toggleBold } from "../src/index"
import { tableAt } from "../src/tables/navigate"
import { planTableSelectionEdit } from "../src/tables/selectionGuard"
import { revealTableSource } from "../src/tables/sourceReveal"

const DOC = "intro\n\n| Name | Value |\n| --- | --- |\n| input | **bold** |\n| alpha | end |\n\ntail"

function mount(
  doc = DOC,
  extra: Extension[] = [],
  options?: Parameters<typeof editorExtensions>[0],
): EditorView {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [history(), editorExtensions(options), ...extra],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  return view
}

const pipes = (doc: string) => doc.split("\n").slice(2, 6).map(line => (line.match(/\|/g) ?? []).length)

describe("planTableSelectionEdit", () => {
  it("edits only the cell text of a cross-cell range and puts typed text in the first cell", () => {
    const view = mount()
    const from = DOC.indexOf("input") + 2
    const to = DOC.indexOf("**bold**") + 4
    const plan = planTableSelectionEdit(view.state, from, to, "Q")!
    const next = view.state.update({ changes: plan.changes }).state.doc.toString()
    expect(next.split("\n")[4]).toBe("| inQ | ld** |")
    expect(pipes(next)).toEqual([3, 3, 3, 3])
    view.destroy()
  })

  it("clears without inserting when the replacement is empty", () => {
    const view = mount()
    const plan = planTableSelectionEdit(view.state, DOC.indexOf("Name"), DOC.indexOf("alpha") + 2, "")!
    const next = view.state.update({ changes: plan.changes }).state.doc.toString()
    expect(pipes(next)).toEqual([3, 3, 3, 3])
    expect(next.startsWith("intro\n\n|")).toBe(true)
    expect(next.endsWith("\n\ntail")).toBe(true)
    view.destroy()
  })

  it("escapes a typed pipe so it cannot add a column", () => {
    const view = mount()
    const plan = planTableSelectionEdit(view.state, DOC.indexOf("input"), DOC.indexOf("alpha") + 1, "|")!
    const next = view.state.update({ changes: plan.changes }).state.doc.toString()
    expect(pipes(next).every(count => count >= 3)).toBe(true)
    expect(next).toContain("\\|")
    view.destroy()
  })

  it("leaves a selection inside one cell to the cell session unless asked", () => {
    const view = mount()
    const from = DOC.indexOf("input")
    expect(planTableSelectionEdit(view.state, from, from + 3, "Q")).toBeNull()
    expect(planTableSelectionEdit(view.state, from, from + 3, "Q", true)).not.toBeNull()
    view.destroy()
  })

  it("ignores a range outside any table", () => {
    const view = mount()
    expect(planTableSelectionEdit(view.state, 0, 3, "Q")).toBeNull()
    view.destroy()
  })

  it("allows full-table covering selections (e.g. Ctrl+A + Delete) to delete the whole table", () => {
    const view = mount()
    const tableFrom = DOC.indexOf("| Name")
    const tableTo = DOC.indexOf("\n\ntail")
    expect(planTableSelectionEdit(view.state, 0, DOC.length, "")).toBeNull()
    expect(planTableSelectionEdit(view.state, tableFrom, tableTo, "")).toBeNull()
    view.destroy()
  })

  it("protects pipes on an outside-in selection that starts before the table and ends inside it", () => {
    const view = mount()
    const from = DOC.indexOf("ro")
    const to = DOC.indexOf("input") + 3
    const plan = planTableSelectionEdit(view.state, from, to, "")!
    expect(plan).not.toBeNull()
    const next = view.state.update({ changes: plan.changes }).state.doc.toString()
    expect(next.startsWith("int| ")).toBe(true)
    const tableLines = next.split("\n").filter(line => line.includes("|"))
    expect(tableLines.map(line => (line.match(/\|/g) ?? []).length)).toEqual([3, 3, 3, 3])
    expect(next).toContain("| ut | **bold** |")
    view.destroy()
  })

  it("converts newlines to <br> when pasting multiline text into a rendered table selection", () => {
    const view = mount()
    const from = DOC.indexOf("input")
    const plan = planTableSelectionEdit(view.state, from, from + 5, "a\nb|c", true)!
    const next = view.state.update({ changes: plan.changes }).state.doc.toString()
    expect(next).toContain("| a<br>b\\|c | **bold** |")
    view.destroy()
  })

  it("ignores beforeinput edits when the editor state is read-only", () => {
    const view = mount(DOC, [EditorState.readOnly.of(true)])
    try {
      const from = DOC.indexOf("input")
      view.dispatch({ selection: { anchor: from, head: from + 5 } })
      const event = new InputEvent("beforeinput", {
        inputType: "insertText",
        data: "X",
        bubbles: true,
        cancelable: true,
      })
      view.contentDOM.dispatchEvent(event)
      expect(view.state.doc.toString()).toBe(DOC)
    } finally {
      view.destroy()
    }
  })

  it("preserves GFM column counts when clearing outer cells of pipeless and ragged-pipeless rows", () => {
    const raggedPipeless = "A | B | C\n--- | --- | ---\n1 | 2"
    const view = mount(raggedPipeless)
    try {
      const headerPlan = planTableSelectionEdit(view.state, 0, raggedPipeless.indexOf("B") + 1, "")!
      expect(headerPlan).not.toBeNull()
      const afterHeader = view.state.update({ changes: headerPlan.changes, selection: { anchor: headerPlan.caret } }).state
      expect(afterHeader.doc.line(1).text).toBe("|  |  | C")
      expect(headerPlan.caret).toBe(2)

      const rowFrom = raggedPipeless.indexOf("1")
      const rowTo = raggedPipeless.indexOf("2") + 1
      const raggedPlan = planTableSelectionEdit(view.state, rowFrom, rowTo, "")!
      expect(raggedPlan).not.toBeNull()
      const next = view.state.update({ changes: raggedPlan.changes, selection: { anchor: raggedPlan.caret } }).state
      expect(next.doc.line(3).text).toBe("|  |  |")
      expect(raggedPlan.caret).toBe(rowFrom + 2)
      const checkView = mount(next.doc.toString())
      try {
        const parsed = tableAt(checkView.state, 0)
        expect(parsed?.data.header.cells).toHaveLength(3)
        expect(parsed?.data.rows[0]?.cells.filter(Boolean)).toHaveLength(2)
      } finally {
        checkView.destroy()
      }
    } finally {
      view.destroy()
    }
  })

  it("protects rendered tables in multi-change transactions without dropping prose edits", () => {
    const view1 = mount()
    try {
      const r1From = DOC.indexOf("Name")
      const r1To = DOC.indexOf("Value") + 5
      const r2From = DOC.indexOf("input")
      const r2To = DOC.indexOf("**bold**") + 8
      view1.dispatch({
        changes: [
          { from: r1From, to: r1To, insert: "X|Y" },
          { from: r2From, to: r2To, insert: "P|Q" },
        ],
        selection: EditorSelection.create([
          EditorSelection.cursor(r1From),
          EditorSelection.cursor(r2From),
        ]),
        userEvent: "input.type",
      })
      const doc1 = view1.state.doc.toString()
      expect(doc1).toContain("| X\\|Y |  |")
      expect(doc1).toContain("| P\\|Q |  |")
      const table1 = tableAt(view1.state, doc1.indexOf("| X"))
      expect(table1?.data.header.cells).toHaveLength(2)
      expect(table1?.data.rows[0]?.cells).toHaveLength(2)
    } finally {
      view1.destroy()
    }

    const viewSingle = mount()
    try {
      const c1 = DOC.indexOf("input")
      const c2 = DOC.indexOf("alpha")
      viewSingle.dispatch({
        changes: [
          { from: c1, to: c1 + 5, insert: "a|b" },
          { from: c2, to: c2 + 5, insert: "c|d" },
        ],
        selection: EditorSelection.create([
          EditorSelection.cursor(c1),
          EditorSelection.cursor(c2),
        ]),
        userEvent: "input.type",
      })
      const docSingle = viewSingle.state.doc.toString()
      expect(docSingle).toContain("| a\\|b | **bold** |")
      expect(docSingle).toContain("| c\\|d | end |")
    } finally {
      viewSingle.destroy()
    }

    const view2 = mount()
    try {
      const proseFrom = 0
      const proseTo = 5
      const tFrom = DOC.indexOf("input")
      const tTo = DOC.indexOf("**bold**") + 8
      view2.dispatch({
        changes: [
          { from: proseFrom, to: proseTo, insert: "HELLO" },
          { from: tFrom, to: tTo, insert: "Z" },
        ],
        userEvent: "input.type",
      })
      const doc2 = view2.state.doc.toString()
      expect(doc2.startsWith("HELLO\n\n")).toBe(true)
      expect(doc2).toContain("| Z |  |")
      expect(pipes(doc2)).toEqual([3, 3, 3, 3])
    } finally {
      view2.destroy()
    }
  })

  it("preserves exact userEvent and history annotations when rewriting rendered-table edits", () => {
    const seen: Transaction[] = []
    const view = mount(DOC, [
      EditorView.updateListener.of(update => {
        for (const tr of update.transactions) seen.push(tr)
      }),
    ])
    try {
      const from = DOC.indexOf("input")
      const to = DOC.indexOf("**bold**") + 4
      view.dispatch({
        changes: { from, to, insert: "PASTED" },
        userEvent: "input.paste",
        annotations: [
          Transaction.time.of(12_345),
          Transaction.addToHistory.of(false),
          isolateHistory.of("full"),
        ],
      })
      const tr = seen[seen.length - 1]
      expect(tr.annotation(Transaction.userEvent)).toBe("input.paste")
      expect(tr.annotation(Transaction.time)).toBe(12_345)
      expect(tr.annotation(Transaction.addToHistory)).toBe(false)
      expect(tr.annotation(isolateHistory)).toBe("full")

      const c1 = view.state.doc.toString().indexOf("Name")
      const c2 = view.state.doc.toString().indexOf("alpha")
      view.dispatch({
        changes: [
          { from: c1, to: c1 + 4, insert: "" },
          { from: c2, to: c2 + 5, insert: "" },
        ],
        userEvent: "delete.selection",
        annotations: [Transaction.time.of(67_890), isolateHistory.of("before")],
      })
      const multi = seen[seen.length - 1]
      expect(multi.annotation(Transaction.userEvent)).toBe("delete.selection")
      expect(multi.annotation(Transaction.time)).toBe(67_890)
      expect(multi.annotation(isolateHistory)).toBe("before")
    } finally {
      view.destroy()
    }
  })

  it("does not re-filter beforeinput cross-cell dispatches into multi-cursor or double-escaped pipes", () => {
    const pipeless = "intro\n\nA | B\n--- | ---\nfoo | bar\n\ntail"
    const view = mount(pipeless)
    try {
      const from = pipeless.indexOf("foo")
      const to = pipeless.indexOf("bar") + 3
      view.dispatch({ selection: { anchor: from, head: to } })
      const event = new InputEvent("beforeinput", {
        inputType: "insertText",
        data: "x",
        bubbles: true,
        cancelable: true,
      })
      view.contentDOM.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(view.state.selection.ranges).toHaveLength(1)
      expect(view.state.selection.main.empty).toBe(true)
      const row = view.state.doc.toString().split("\n")[4]
      expect(row).toBe("x |  |")
    } finally {
      view.destroy()
    }
  })

  it("keeps text typed immediately after a rendered table outside the table across 0, 1, and 2 trailing newlines", () => {
    const rawTable = [
      "|fdafds|fdasfs |",
      "|---|--- |",
      "|fs1|fdfdd3 |",
      "| fasfd | fasfd |",
    ].join("\n")

    for (const suffix of ["", "\n", "\n\n", "\n\nafter"]) {
      const initial = `${rawTable}${suffix}`
      const view = mount(initial)
      try {
        const insertAt = suffix === "" ? rawTable.length : rawTable.length + 1
        view.dispatch({
          changes: { from: insertAt, to: insertAt, insert: "1.hhhs" },
          selection: { anchor: insertAt + "1.hhhs".length },
          userEvent: "input.type",
        })
        const out = view.state.doc.toString()
        expect(out.startsWith(`${rawTable}\n\n1.hhhs`)).toBe(true)
        const parsed = tableAt(view.state, 0)!
        expect(parsed.data.rows).toHaveLength(2)
      } finally {
        view.destroy()
      }
    }
  })

  it("inserts typed text into the nearest cell instead of dropping input when a selection spans only pipes or empty cells", () => {
    const emptyCellsDoc = "| A | B |\n| --- | --- |\n|  |  |"
    const view = mount(emptyCellsDoc)
    try {
      const rowStart = emptyCellsDoc.lastIndexOf("|  |  |")
      view.dispatch({ selection: { anchor: rowStart, head: emptyCellsDoc.length - 1 } })
      const event = new InputEvent("beforeinput", {
        inputType: "insertText",
        data: "hello",
        bubbles: true,
        cancelable: true,
      })
      view.contentDOM.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(view.state.doc.toString()).toBe("| A | B |\n| --- | --- |\n| hello |  |")

      const pipeFrom = view.state.doc.toString().indexOf(" | B |")
      view.dispatch({
        changes: { from: pipeFrom, to: pipeFrom + 3, insert: "" },
        userEvent: "delete.selection",
      })
      expect(view.state.doc.toString()).toBe("| A | B |\n| --- | --- |\n| hello |  |")
    } finally {
      view.destroy()
    }
  })

  it("sanitizes single-cell rendered paste transactions while leaving inline formatting commands untouched", () => {
    const tableDoc = [
      "| 配置项               | 说明                       |",
      "| -------------------- | -------------------------- |",
      "| 授权方               | 数据所属账户               |",
      "| 被授权方             | 获得访问数据               |",
      "| 组织架构             | 双方的组织架构关系，是或否 |",
      "| 授权内容（数据范围） | 允许访问的数据归属细类；   |",
    ].join("\n")
    const view = mount(tableDoc)
    try {
      const from = tableDoc.indexOf("访问数据")
      const to = from + "访问数据".length
      view.dispatch({
        changes: { from, to, insert: "| 授权方               | 数据所属账户               |\n第二行" },
        selection: { anchor: from },
        userEvent: "input.paste",
      })
      expect(view.state.doc.lines).toBe(6)
      expect(tableAt(view.state, 0)?.data.rows).toHaveLength(4)
      expect(view.state.doc.line(4).text).toContain("获得\\| 授权方               \\| 数据所属账户               \\|<br>第二行")

      const boldFrom = view.state.doc.toString().indexOf("授权方")
      const boldTo = boldFrom + "授权方".length
      view.dispatch({ selection: { anchor: boldFrom, head: boldTo } })
      expect(toggleBold(view)).toBe(true)
      expect(view.state.selection.ranges).toHaveLength(1)
      expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("授权方")
      expect(view.state.doc.line(3).text).toContain("**授权方**")
    } finally {
      view.destroy()
    }
  })

  it("sanitizes single-cell paste/drop in global Source Mode without intercepting typing, deletes, delimiter rows, or out-of-slot edits", () => {
    const sourceDoc = [
      "intro",
      "",
      "| A | B |",
      "| --- | --- |",
      "|  | foo |",
      "> | q1 | q2 |",
      "| only |",
    ].join("\n")
    for (const userEvent of ["input.paste", "input.drop"] as const) {
      const view = mount(sourceDoc, [], { defaultLivePreview: false })
      try {
        const emptySlotPos = sourceDoc.indexOf("|  | foo |") + 2
        view.dispatch({
          changes: { from: emptySlotPos, to: emptySlotPos, insert: "l1\nl2|x" },
          selection: { anchor: emptySlotPos + 7 },
          userEvent,
        })
        expect(view.state.doc.line(5).text).toBe("| l1<br>l2\\|x | foo |")
        expect(tableAt(view.state, view.state.doc.line(3).from)?.data.rows.length).toBeGreaterThanOrEqual(1)
      } finally {
        view.destroy()
      }
    }

    const view = mount(DOC, [], { defaultLivePreview: false })
    try {
      const cellPos = DOC.indexOf("input")
      view.dispatch({
        changes: { from: cellPos, to: cellPos + 5, insert: "a\\|b<br>c" },
        userEvent: "input.paste",
      })
      expect(view.state.doc.line(5).text).toBe("| a\\|b<br>c | **bold** |")

      const typePos = view.state.doc.toString().indexOf("alpha")
      view.dispatch({
        changes: { from: typePos, to: typePos, insert: "|\n" },
        userEvent: "input.type",
      })
      expect(view.state.doc.toString()).toContain("|\nalpha")

      const viewRaw = mount(DOC, [], { defaultLivePreview: false })
      try {
        const headerLine = viewRaw.state.doc.line(3)
        viewRaw.dispatch({
          changes: { from: headerLine.from, to: headerLine.from, insert: "pre\n" },
          userEvent: "input.paste",
        })
        expect(viewRaw.state.doc.line(3).text).toBe("pre")

        const delimLine = viewRaw.state.doc.line(5)
        viewRaw.dispatch({
          changes: { from: delimLine.from + 2, to: delimLine.from + 5, insert: "x\ny" },
          userEvent: "input.paste",
        })
        expect(viewRaw.state.doc.toString()).toContain("| x\ny |")
      } finally {
        viewRaw.destroy()
      }

      const viewEdge = mount("| A | B |\n| --- | --- |\n| 1 | 2 |", [], { defaultLivePreview: false })
      try {
        const endPos = viewEdge.state.doc.length
        viewEdge.dispatch({
          changes: { from: endPos, to: endPos, insert: "\nafter" },
          userEvent: "input.paste",
        })
        expect(viewEdge.state.doc.toString()).toBe("| A | B |\n| --- | --- |\n| 1 | 2 |\nafter")
      } finally {
        viewEdge.destroy()
      }

      const viewSpan = mount("| A | B |\n| --- | --- |\n| 1 | 2 |", [], { defaultLivePreview: false })
      try {
        const spanFrom = viewSpan.state.doc.toString().indexOf("1")
        const spanTo = viewSpan.state.doc.toString().indexOf("2") + 1
        viewSpan.dispatch({
          changes: { from: spanFrom, to: spanTo, insert: "x\ny" },
          userEvent: "input.paste",
        })
        expect(viewSpan.state.doc.toString()).toBe("| A | B |\n| --- | --- |\n| x\ny |")
      } finally {
        viewSpan.destroy()
      }

      const viewQuoted = mount("> | A | B |\n> | --- | --- |\n> | 1 | 2 |", [], { defaultLivePreview: false })
      try {
        const cellFrom = viewQuoted.state.doc.toString().indexOf("1")
        viewQuoted.dispatch({
          changes: { from: cellFrom, to: cellFrom + 1, insert: "p\nq|r" },
          userEvent: "input.paste",
        })
        expect(viewQuoted.state.doc.line(3).text).toBe("> | p<br>q\\|r | 2 |")
      } finally {
        viewQuoted.destroy()
      }

      const viewRagged = mount("| A | B | C |\n| --- | --- | --- |\n| only |", [], { defaultLivePreview: false })
      try {
        const onlyPos = viewRagged.state.doc.toString().indexOf("only")
        viewRagged.dispatch({
          changes: { from: onlyPos, to: onlyPos + 4, insert: "r1\nr2" },
          userEvent: "input.paste",
        })
        expect(viewRagged.state.doc.line(3).text).toBe("| r1<br>r2 |")
      } finally {
        viewRagged.destroy()
      }

      const viewMulti = mount("| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |", [], { defaultLivePreview: false })
      try {
        const p1 = viewMulti.state.doc.toString().indexOf("1")
        const p2 = viewMulti.state.doc.toString().indexOf("4")
        viewMulti.dispatch({
          changes: [
            { from: p1, to: p1 + 1, insert: "a\nb" },
            { from: p2, to: p2 + 1, insert: "c|d" },
          ],
          selection: EditorSelection.create([
            EditorSelection.cursor(p1),
            EditorSelection.cursor(p2),
          ]),
          userEvent: "input.paste",
        })
        expect(viewMulti.state.doc.line(3).text).toBe("| a<br>b | 2 |")
        expect(viewMulti.state.doc.line(4).text).toBe("| 3 | c\\|d |")
      } finally {
        viewMulti.destroy()
      }
    } finally {
      view.destroy()
    }
  })

  it("sanitizes single-cell paste/drop/move.drop on source-revealed tables while preserving raw typing and deletes", () => {
    const tableDoc = "| A | B |\n| --- | --- |\n| 1 | 2 |"
    const view = mount(tableDoc)
    try {
      const cellPos = tableDoc.indexOf("1")
      view.dispatch({
        selection: { anchor: cellPos },
        effects: revealTableSource.of(null),
      })
      view.dispatch({
        changes: { from: cellPos, to: cellPos + 1, insert: "m1\nm2|m3" },
        selection: { anchor: cellPos },
        userEvent: "input.paste",
      })
      expect(view.state.doc.line(3).text).toBe("| m1<br>m2\\|m3 | 2 |")

      const afterPos = view.state.doc.toString().lastIndexOf("2")
      view.dispatch({
        changes: { from: afterPos, to: afterPos + 1, insert: "x|y" },
        userEvent: "input.type",
      })
      expect(view.state.doc.line(3).text).toBe("| m1<br>m2\\|m3 | x|y |")

      const delFrom = view.state.doc.toString().indexOf("x|y")
      view.dispatch({
        changes: { from: delFrom, to: delFrom + 2, insert: "" },
        userEvent: "delete.selection",
      })
      expect(view.state.doc.line(3).text).toBe("| m1<br>m2\\|m3 | y |")

      const endPos = view.state.doc.length
      view.dispatch({
        changes: { from: endPos, to: endPos, insert: "tail" },
        userEvent: "input.paste",
      })
      expect(view.state.doc.toString().endsWith("|tail")).toBe(true)
    } finally {
      view.destroy()
    }

    const revealedMoveDoc = "p1\np2|p3\n\n| A | B |\n| --- | --- |\n| 1 | 2 |"
    const moveView = mount(revealedMoveDoc)
    try {
      const target = revealedMoveDoc.lastIndexOf("1")
      moveView.dispatch({
        selection: { anchor: target },
        effects: revealTableSource.of(null),
      })
      moveView.dispatch({
        changes: [
          { from: 0, to: 8, insert: "" },
          { from: target, to: target, insert: "p1\np2|p3" },
        ],
        userEvent: "move.drop",
      })
      expect(moveView.state.doc.toString()).toContain("| p1<br>p2\\|p31 | 2 |")
      expect(moveView.state.selection.ranges).toHaveLength(1)
    } finally {
      moveView.destroy()
    }
  })

  it("guards move.drop into rendered and source-mode tables without leaving duplicate cursors", () => {
    const renderedDoc = "a\nb|c\n\n| A | B |\n| --- | --- |\n| 1 | 2 |"
    const view = mount(renderedDoc)
    try {
      const target = renderedDoc.indexOf("1")
      view.dispatch({ selection: { anchor: 0, head: 5 } })
      view.dispatch({
        changes: [
          { from: 0, to: 5, insert: "" },
          { from: target, to: target, insert: "a\nb|c" },
        ],
        userEvent: "move.drop",
      })
      expect(view.state.doc.toString()).toContain("| a<br>b\\|c1 | 2 |")
      expect(view.state.selection.ranges).toHaveLength(1)
    } finally {
      view.destroy()
    }

    const srcView = mount(renderedDoc, [], { defaultLivePreview: false })
    try {
      const target = renderedDoc.indexOf("1")
      srcView.dispatch({ selection: { anchor: 0, head: 5 } })
      srcView.dispatch({
        changes: [
          { from: 0, to: 5, insert: "" },
          { from: target, to: target, insert: "a\nb|c" },
        ],
        userEvent: "move.drop",
      })
      expect(srcView.state.doc.toString()).toContain("| a<br>b\\|c1 | 2 |")
      expect(srcView.state.selection.ranges).toHaveLength(1)
    } finally {
      srcView.destroy()
    }
  })

  it("does not teleport delimiter-row paste into neighbor cells in rendered Live Preview", () => {
    const view = mount()
    try {
      const delimLine = view.state.doc.line(4)
      const plan = planTableSelectionEdit(view.state, delimLine.from + 2, delimLine.from + 5, "pasted", true)
      expect(plan).toEqual({ changes: [], caret: delimLine.from + 2 })
      view.dispatch({
        changes: { from: delimLine.from + 2, to: delimLine.from + 5, insert: "pasted\nmore" },
        userEvent: "input.paste",
      })
      expect(view.state.doc.toString()).toBe(DOC)
    } finally {
      view.destroy()
    }
  })

  it("preserves separating newlines on outside-in prose paste so table headers stay valid GFM", () => {
    const view = mount()
    try {
      const from = DOC.indexOf("ro")
      const to = DOC.indexOf("input") + 3
      const plan = planTableSelectionEdit(view.state, from, to, "x\ny")!
      expect(plan).not.toBeNull()
      const next = view.state.update({ changes: plan.changes, selection: { anchor: plan.caret } }).state
      expect(next.doc.toString()).toContain("intx\ny\n\n|  |  |")
      expect(next.doc.toString()).toContain("| ut | **bold** |")
      const checkView = mount(next.doc.toString())
      try {
        const parsed = tableAt(checkView.state, next.doc.toString().indexOf("|  |  |"))
        expect(parsed?.data.header.cells).toHaveLength(2)
        expect(parsed?.data.rows).toHaveLength(2)
      } finally {
        checkView.destroy()
      }
    } finally {
      view.destroy()
    }
  })

  it("sanitizes collapsed paste/drop at table.from on pipeless rendered tables while preserving post-table inserts", () => {
    const pipeless = "A | B\n--- | ---\n1 | 2"
    const view = mount(pipeless)
    try {
      view.dispatch({
        changes: { from: 0, to: 0, insert: "x\ny|z" },
        selection: { anchor: 5 },
        userEvent: "input.paste",
      })
      expect(view.state.doc.line(1).text).toBe("x<br>y\\|zA | B")
      expect(tableAt(view.state, 0)?.data.header.cells).toHaveLength(2)
    } finally {
      view.destroy()
    }
  })
})
