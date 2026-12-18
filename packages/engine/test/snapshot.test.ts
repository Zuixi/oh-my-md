import { describe, expect, it } from "vitest"
import { readFileSync, readdirSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { collectDecorationSpecs } from "../src/decorations/build"
import { makeState } from "./helpers"

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures")
const files = readdirSync(dir).filter(f => f.endsWith(".md"))

function specsFor(f: string, to?: number): string[] {
  const doc = readFileSync(join(dir, f), "utf8")
  const state = makeState(doc)
  return collectDecorationSpecs(state, 0, to ?? state.doc.length)
    .map(s => `${s.tag}@${s.from}-${s.to}`)
}

describe("fixture snapshots", () => {
  it("blockquote.md", () => {
    expect(specsFor("blockquote.md")).toMatchInlineSnapshot(`
      [
        "line:omd-blockquote-1@20-20",
        "replace:QuoteMark@20-22",
        "line:omd-blockquote-1@45-45",
        "replace:QuoteMark@45-47",
        "line:omd-blockquote-2@93-93",
        "replace:QuoteMark@93-95",
        "replace:QuoteMark@95-97",
        "line:omd-blockquote-2@132-132",
        "replace:QuoteMark@132-134",
        "replace:QuoteMark@134-136",
        "replace:EmphasisMark@151-153",
        "mark:omd-strong@151-159",
        "replace:EmphasisMark@157-159",
        "line:omd-blockquote-1@180-180",
        "replace:QuoteMark@180-181",
        "line:omd-blockquote-1@182-182",
        "replace:QuoteMark@182-184",
        "line:omd-blockquote-1@250-250",
        "replace:QuoteMark@250-252",
        "line:omd-blockquote-1@282-282",
        "replace:QuoteMark@282-283",
        "line:omd-blockquote-1@284-284",
        "replace:QuoteMark@284-286",
        "line:omd-blockquote-1@354-354",
        "replace:QuoteMark@354-356",
        "line:omd-blockquote-2@360-360",
        "replace:QuoteMark@360-362",
        "replace:QuoteMark@362-364",
        "line:omd-blockquote-3@370-370",
        "replace:QuoteMark@370-372",
        "replace:QuoteMark@372-374",
        "replace:QuoteMark@374-376",
        "line:omd-blockquote-1@406-406",
        "replace:QuoteMark@406-408",
        "line:omd-blockquote-1@416-416",
        "line:omd-li-1@416-416",
        "replace:QuoteMark@416-418",
        "widget:ordered-mark@418-420",
        "line:omd-blockquote-1@425-425",
        "line:omd-li-1@425-425",
        "replace:QuoteMark@425-427",
        "widget:ordered-mark@427-429",
        "line:omd-blockquote-1@434-434",
        "line:omd-li-1@434-434",
        "replace:QuoteMark@434-436",
        "replace:ListMark@436-437",
        "line:omd-blockquote-1@442-442",
        "line:omd-li-1@442-442",
        "replace:QuoteMark@442-444",
        "replace:ListMark@444-445",
        "line:omd-blockquote-1@450-450",
        "line:omd-li-1@450-450",
        "replace:QuoteMark@450-452",
        "replace:ListMark@452-453",
        "line:omd-li-1@481-481",
        "replace:ListMark@481-482",
        "line:omd-blockquote-1@487-487",
        "line:omd-quote-in-li-1@487-487",
        "replace:QuoteIndent@487-491",
        "replace:QuoteMark@491-493",
        "line:omd-blockquote-1@498-498",
        "line:omd-quote-in-li-1@498-498",
        "replace:QuoteIndent@498-502",
        "replace:QuoteMark@502-504",
        "line:omd-li-1@516-516",
        "replace:ListMark@516-517",
        "line:omd-blockquote-1@536-536",
        "replace:QuoteMark@536-538",
        "replace:EmphasisMark@541-543",
        "mark:omd-strong@541-549",
        "replace:EmphasisMark@547-549",
        "line:omd-blockquote-1@550-550",
        "replace:QuoteMark@550-551",
        "line:omd-blockquote-1@552-552",
        "replace:QuoteMark@552-554",
        "replace:LinkMark@562-563",
        "mark:omd-link@562-589",
        "replace:LinkMark@567-568",
        "replace:LinkMark@568-569",
        "replace:URL@569-588",
        "replace:LinkMark@588-589",
        "line:omd-blockquote-1@590-590",
        "replace:QuoteMark@590-591",
        "line:omd-blockquote-1@592-592",
        "replace:QuoteMark@592-594",
        "widget:image@594-623",
        "line:omd-blockquote-1@625-625",
        "replace:QuoteMark@625-627",
        "line:omd-blockquote-1@644-644",
        "replace:QuoteMark@644-645",
        "line:omd-blockquote-1@646-646",
        "replace:QuoteMark@646-648",
        "widget:block:code@648-687",
        "line:omd-blockquote-1@688-688",
        "replace:QuoteMark@688-689",
        "line:omd-blockquote-1@690-690",
        "replace:QuoteMark@690-692",
        "replace:CodeMark@698-699",
        "mark:omd-inline-code@698-721",
        "replace:CodeMark@720-721",
        "line:omd-blockquote-1@729-729",
        "line:omd-h1@729-729",
        "replace:QuoteMark@729-731",
        "replace:HeaderMark@731-733",
        "line:omd-blockquote-1@740-740",
        "line:omd-h2@740-740",
        "replace:QuoteMark@740-742",
        "replace:HeaderMark@742-745",
      ]
    `)
  })

  it("cjk.md", () => {
    expect(specsFor("cjk.md")).toMatchInlineSnapshot(`
      [
        "line:omd-h1 omd-h-active@0-0",
        "replace:HeaderMark@0-2",
        "replace:EmphasisMark@17-19",
        "mark:omd-strong@17-23",
        "replace:EmphasisMark@21-23",
        "replace:EmphasisMark@24-25",
        "mark:omd-em@24-28",
        "replace:EmphasisMark@27-28",
        "replace:CodeMark@30-31",
        "mark:omd-inline-code@30-36",
        "replace:CodeMark@35-36",
        "line:omd-blockquote-1@39-39",
        "replace:QuoteMark@39-41",
        "line:omd-blockquote-1@53-53",
        "replace:QuoteMark@53-54",
        "line:omd-blockquote-2@55-55",
        "replace:QuoteMark@55-57",
        "replace:QuoteMark@57-59",
        "replace:CodeMark@82-83",
        "mark:omd-inline-code@82-88",
        "replace:CodeMark@87-88",
        "replace:EmphasisMark@93-95",
        "mark:omd-strong@93-101",
        "replace:EmphasisMark@99-101",
        "line:omd-li-1@123-123",
        "widget:ordered-mark@123-125",
        "line:omd-li-1@130-130",
        "widget:ordered-mark@130-132",
        "line:omd-li-1@152-152",
        "widget:ordered-mark@152-154",
        "widget:block:table@160-217",
      ]
    `)
  })

  it("code-fenced.md", () => {
    expect(specsFor("code-fenced.md")).toMatchInlineSnapshot(`
      [
        "widget:block:code@28-77",
        "line:omd-codeblock@110-110",
        "replace:CodeMark@110-113",
        "line:omd-codeblock@114-114",
        "line:omd-codeblock@125-125",
        "replace:CodeMark@125-128",
        "line:omd-codeblock@152-152",
        "line:omd-codeblock@174-174",
      ]
    `)
  })

  it("code-inline.md", () => {
    expect(specsFor("code-inline.md")).toMatchInlineSnapshot(`
      [
        "replace:CodeMark@4-5",
        "mark:omd-inline-code@4-17",
        "replace:CodeMark@16-17",
        "replace:CodeMark@91-93",
        "mark:omd-inline-code@91-112",
        "replace:CodeMark@110-112",
        "replace:CodeMark@167-170",
        "mark:omd-inline-code@167-192",
        "replace:CodeMark@189-192",
        "replace:EmphasisMark@218-220",
        "mark:omd-strong@218-230",
        "replace:EmphasisMark@228-230",
        "replace:EmphasisMark@235-236",
        "mark:omd-em@235-243",
        "replace:EmphasisMark@242-243",
        "replace:CodeMark@263-264",
        "mark:omd-inline-code@263-269",
        "replace:CodeMark@268-269",
      ]
    `)
  })

  it("emphasis.md", () => {
    expect(specsFor("emphasis.md")).toMatchInlineSnapshot(`
      [
        "replace:EmphasisMark@6-7",
        "mark:omd-em@6-14",
        "replace:EmphasisMark@13-14",
        "replace:EmphasisMark@19-21",
        "mark:omd-strong@19-27",
        "replace:EmphasisMark@25-27",
        "replace:EmphasisMark@42-44",
        "mark:omd-strong@42-53",
        "replace:EmphasisMark@46-47",
        "mark:omd-em@46-49",
        "replace:EmphasisMark@48-49",
        "replace:EmphasisMark@51-53",
        "replace:EmphasisMark@73-74",
        "mark:omd-em@73-92",
        "replace:EmphasisMark@91-92",
        "replace:EmphasisMark@97-99",
        "mark:omd-strong@97-116",
        "replace:EmphasisMark@114-116",
        "replace:EmphasisMark@126-127",
        "mark:omd-em@126-143",
        "replace:EmphasisMark@127-129",
        "mark:omd-strong@127-142",
        "replace:EmphasisMark@140-142",
        "replace:EmphasisMark@142-143",
        "replace:StrikethroughMark@174-176",
        "mark:omd-del@174-190",
        "replace:StrikethroughMark@188-190",
        "replace:EmphasisMark@204-206",
        "mark:omd-strong@204-231",
        "replace:CodeMark@216-217",
        "mark:omd-inline-code@216-222",
        "replace:CodeMark@221-222",
        "replace:EmphasisMark@229-231",
      ]
    `)
  })

  it("footnote.md", () => {
    expect(specsFor("footnote.md")).toMatchInlineSnapshot(`
      [
        "replace:FootnoteMark@20-22",
        "mark:omd-footnote@20-24",
        "replace:FootnoteMark@23-24",
        "replace:FootnoteMark@70-72",
        "mark:omd-footnote@70-79",
        "replace:FootnoteMark@78-79",
        "line:omd-footnote-def@95-95",
        "replace:FootnoteMark@95-101",
        "line:omd-footnote-def@133-133",
        "replace:FootnoteMark@133-144",
        "line:omd-footnote-def@176-176",
      ]
    `)
  })

  it("heading.md", () => {
    expect(specsFor("heading.md")).toMatchInlineSnapshot(`
      [
        "line:omd-h1 omd-h-active@0-0",
        "replace:HeaderMark@0-2",
        "line:omd-h2@12-12",
        "replace:HeaderMark@12-15",
        "line:omd-h3@25-25",
        "replace:HeaderMark@25-29",
        "line:omd-h4@39-39",
        "replace:HeaderMark@39-44",
        "line:omd-h5@54-54",
        "replace:HeaderMark@54-60",
        "line:omd-h6@70-70",
        "replace:HeaderMark@70-77",
        "line:omd-h1@88-88",
        "replace:HeaderMark@98-109",
        "line:omd-h2@110-110",
        "replace:HeaderMark@120-131",
      ]
    `)
  })

  it("hr.md", () => {
    expect(specsFor("hr.md")).toMatchInlineSnapshot(`
      [
        "widget:block:hr@20-23",
        "widget:block:hr@52-55",
        "widget:block:hr@89-92",
      ]
    `)
  })

  it("front-matter.md", () => {
    // specsFor anchors the cursor at doc start, inside the block: the source
    // view (one styled line per row) renders instead of the chip.
    expect(specsFor("front-matter.md")).toMatchInlineSnapshot(`
      [
        "line:omd-front-matter@0-0",
        "line:omd-front-matter@4-4",
        "line:omd-front-matter@32-32",
        "line:omd-front-matter@45-45",
        "line:omd-h1@50-50",
        "replace:HeaderMark@50-52",
      ]
    `)
  })

  it("image.md", () => {
    expect(specsFor("image.md")).toMatchInlineSnapshot(`
      [
        "widget:image@11-45",
        "widget:image@55-92",
      ]
    `)
  })

  it("math.md", () => {
    expect(specsFor("math.md")).toMatchInlineSnapshot(`
      [
        "widget:inline-math@12-20",
        "widget:block:math@62-81",
        "widget:block:math@107-135",
      ]
    `)
  })

  it("links.md", () => {
    expect(specsFor("links.md")).toMatchInlineSnapshot(`
      [
        "replace:LinkMark@18-19",
        "mark:omd-link@18-64",
        "replace:LinkMark@26-27",
        "replace:LinkMark@27-28",
        "replace:URL@28-47",
        "replace:LinkTitle@47-63",
        "replace:LinkMark@63-64",
        "replace:LinkMark@98-99",
        "mark:omd-link@98-106",
        "replace:LinkMark@102-103",
        "replace:LinkLabel@103-106",
        "replace:LinkMark@173-174",
        "mark:omd-link@173-183",
        "replace:LinkMark@182-183",
        "replace:LinkMark@277-278",
        "mark:omd-link@277-307",
        "replace:LinkMark@306-307",
        "replace:LinkMark@321-322",
        "mark:omd-link@321-334",
        "replace:LinkMark@333-334",
        "mark:omd-link@353-377",
      ]
    `)
  })

  it("list-tasks.md", () => {
    expect(specsFor("list-tasks.md")).toMatchInlineSnapshot(`
      [
        "line:omd-li-1@17-17",
        "replace:ListMark@17-18",
        "line:omd-li-1@30-30",
        "replace:ListMark@30-31",
        "line:omd-li-1@44-44",
        "replace:ListMark@44-45",
        "replace:EmphasisMark@62-64",
        "mark:omd-strong@62-70",
        "replace:EmphasisMark@68-70",
        "line:omd-li-1@87-87",
        "widget:ordered-mark@87-89",
        "line:omd-li-1@94-94",
        "widget:ordered-mark@94-96",
        "line:omd-li-1@101-101",
        "widget:ordered-mark@101-103",
        "line:omd-li-1@125-125",
        "replace:ListMark@125-126",
        "line:omd-li-2@133-133",
        "replace:ListIndent@133-135",
        "replace:ListMark@135-136",
        "line:omd-li-2@145-145",
        "replace:ListIndent@145-147",
        "replace:ListMark@147-148",
        "line:omd-li-3@157-157",
        "replace:ListIndent@157-161",
        "replace:ListMark@161-162",
        "line:omd-li-1@175-175",
        "replace:ListMark@175-176",
        "line:omd-li-1@204-204",
        "replace:ListMark@204-205",
        "widget:checkbox@206-209",
        "line:omd-li-1@225-225",
        "replace:ListMark@225-226",
        "widget:checkbox@227-230",
        "line:omd-li-1@247-247",
        "replace:ListMark@247-248",
        "widget:checkbox@249-252",
      ]
    `)
  })

  it("mermaid.md", () => {
    expect(specsFor("mermaid.md")).toMatchInlineSnapshot(`
      [
        "widget:block:mermaid@14-80",
      ]
    `)
  })

  it("table.md", () => {
    expect(specsFor("table.md")).toMatchInlineSnapshot(`
      [
        "widget:block:table@14-105",
        "widget:block:table@123-226",
        "widget:block:table@251-286",
      ]
    `)
  })
})

// Sanity check: every fixture file in the directory must be covered above.
// If you add a new .md fixture, add a corresponding `it()` block too.
describe("fixture coverage", () => {
  it("covers every .md file in fixtures/", () => {
    const covered = [
      "blockquote.md",
      "cjk.md",
      "code-fenced.md",
      "code-inline.md",
      "emphasis.md",
      "footnote.md",
      "front-matter.md",
      "heading.md",
      "hr.md",
      "image.md",
      "large.md",
      "links.md",
      "list-tasks.md",
      "math.md",
      "mermaid.md",
      "table.md",
    ]
    expect(files.sort()).toEqual([...covered].sort())
  })
})
