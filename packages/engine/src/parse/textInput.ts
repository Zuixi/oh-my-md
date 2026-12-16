import type { Text, TextIterator } from "@codemirror/state"
import type { Input } from "@lezer/common"

/** Streams a CodeMirror `Text` rope into `@lezer/common` without flattening it to a string. */
export class TextInput implements Input {
  readonly length: number
  private readonly cursor: TextIterator
  private cursorPos = 0
  private string = ""

  constructor(private readonly doc: Text) {
    this.length = doc.length
    this.cursor = doc.iter()
  }

  private syncTo(pos: number): void {
    this.string = this.cursor.next(pos - this.cursorPos).value
    this.cursorPos = pos + this.string.length
  }

  chunk(pos: number): string {
    this.syncTo(pos)
    return this.string
  }

  get lineChunks(): boolean {
    return true
  }

  read(from: number, to: number): string {
    const stringStart = this.cursorPos - this.string.length
    if (from < stringStart || to >= this.cursorPos) return this.doc.sliceString(from, to)
    return this.string.slice(from - stringStart, to - stringStart)
  }
}
