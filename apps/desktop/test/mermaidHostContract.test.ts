// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest"
import { mermaidLabels } from "@omd/engine"
import { createEditor } from "../src/Editor"
import { setLocale } from "../src/i18n"

afterEach(async () => {
  await setLocale("en")
})

describe("desktop Mermaid host contract", () => {
  it("injects localized Mermaid widget labels into the engine facet", async () => {
    await setLocale("zh")
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = createEditor(parent, {
      doc: "```mermaid\n```\n\ntail",
      tabId: 1,
      documentId: 1,
      getDocPath: () => null,
      getDocumentId: () => 1,
      onDocumentUpdate: () => {},
      onError: () => {},
    })
    try {
      const labels = view.state.facet(mermaidLabels)
      expect(labels.empty).toBe("空白 Mermaid 图表")
      expect(labels.loading).toBe("正在渲染图表…")
      expect(labels.errorTitle).toBe("Mermaid 语法错误")
      expect(labels.errorDetails).toBe("错误详情")
      expect(labels.editSource).toBe("编辑源码")
      expect(labels.expand).toBe("放大查看图表")
      expect(labels.copySource).toBe("复制源码")
      expect(labels.copiedSource).toBe("已复制源码")
      expect(labels.viewSource).toBe("查看源码")
      expect(labels.errorLine(4)).toBe("第 4 行")
      expect(labels.errorLine(4, 9)).toBe("第 4 行，第 9 列")

      // Switching locale after EditorState creation updates every label dynamically
      // so existing tabs never show mixed-language error cards.
      await setLocale("en")
      expect(labels.empty).toBe("Empty Mermaid diagram")
      expect(labels.loading).toBe("Rendering diagram…")
      expect(labels.errorTitle).toBe("Mermaid syntax error")
      expect(labels.errorDetails).toBe("Error details")
      expect(labels.editSource).toBe("Edit source")
      expect(labels.expand).toBe("Zoom diagram")
      expect(labels.copySource).toBe("Copy source")
      expect(labels.copiedSource).toBe("Source copied")
      expect(labels.viewSource).toBe("View source")
      expect(labels.errorLine(4)).toBe("Line 4")
    } finally {
      view.destroy()
      parent.remove()
    }
  })
})
