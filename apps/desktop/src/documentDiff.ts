const DIFF_CONTEXT_LINES = 3
const MAX_DIFF_MATRIX_LINES = 2000

export type DiffLineKind = "context" | "added" | "removed"

export interface DiffLine {
  readonly kind: DiffLineKind
  readonly text: string
  readonly localLine: number | null
  readonly diskLine: number | null
}

export interface DiffHunk {
  readonly localStart: number
  readonly diskStart: number
  readonly lines: readonly DiffLine[]
}

function splitDocumentLines(text: string): readonly string[] {
  if (text.length === 0) {
    return []
  }
  const withoutTrailingNewline = text.endsWith("\n") ? text.slice(0, -1) : text
  if (withoutTrailingNewline.length === 0) {
    return []
  }
  return withoutTrailingNewline.split("\n")
}

function contextLine(
  text: string,
  localLine: number,
  diskLine: number,
): DiffLine {
  return { kind: "context", text, localLine, diskLine }
}

function removedLine(text: string, diskLine: number): DiffLine {
  return { kind: "removed", text, localLine: null, diskLine }
}

function addedLine(text: string, localLine: number): DiffLine {
  return { kind: "added", text, localLine, diskLine: null }
}

function buildReplacementHunk(
  localLines: readonly string[],
  diskLines: readonly string[],
): DiffHunk {
  const lines: DiffLine[] = []
  for (let index = 0; index < diskLines.length; index += 1) {
    lines.push(removedLine(diskLines[index], index + 1))
  }
  for (let index = 0; index < localLines.length; index += 1) {
    lines.push(addedLine(localLines[index], index + 1))
  }
  return {
    localStart: localLines.length > 0 ? 1 : 1,
    diskStart: diskLines.length > 0 ? 1 : 1,
    lines,
  }
}

function buildLcsTable(
  localLines: readonly string[],
  diskLines: readonly string[],
): readonly (readonly number[])[] {
  const rowCount = localLines.length + 1
  const columnCount = diskLines.length + 1
  const table = Array.from({ length: rowCount }, () =>
    Array<number>(columnCount).fill(0),
  )

  for (let localIndex = localLines.length - 1; localIndex >= 0; localIndex -= 1) {
    for (let diskIndex = diskLines.length - 1; diskIndex >= 0; diskIndex -= 1) {
      if (localLines[localIndex] === diskLines[diskIndex]) {
        table[localIndex][diskIndex] =
          table[localIndex + 1][diskIndex + 1] + 1
      } else {
        table[localIndex][diskIndex] = Math.max(
          table[localIndex + 1][diskIndex],
          table[localIndex][diskIndex + 1],
        )
      }
    }
  }

  return table
}

function diffMiddleLines(
  localLines: readonly string[],
  diskLines: readonly string[],
  localOffset: number,
  diskOffset: number,
): readonly DiffLine[] {
  const table = buildLcsTable(localLines, diskLines)
  const lines: DiffLine[] = []
  let localIndex = 0
  let diskIndex = 0

  while (localIndex < localLines.length || diskIndex < diskLines.length) {
    if (
      localIndex < localLines.length &&
      diskIndex < diskLines.length &&
      localLines[localIndex] === diskLines[diskIndex]
    ) {
      lines.push(
        contextLine(
          localLines[localIndex],
          localOffset + localIndex + 1,
          diskOffset + diskIndex + 1,
        ),
      )
      localIndex += 1
      diskIndex += 1
      continue
    }

    if (
      diskIndex < diskLines.length &&
      (localIndex === localLines.length ||
        table[localIndex][diskIndex + 1] >= table[localIndex + 1][diskIndex])
    ) {
      lines.push(
        removedLine(diskLines[diskIndex], diskOffset + diskIndex + 1),
      )
      diskIndex += 1
      continue
    }

    lines.push(addedLine(localLines[localIndex], localOffset + localIndex + 1))
    localIndex += 1
  }

  return lines
}

function commonAffixBounds(
  a: readonly string[],
  b: readonly string[],
): { readonly start: number; readonly endA: number; readonly endB: number } {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1
  }
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1
    endB -= 1
  }
  return { start, endA, endB }
}

function stripMatchingAffixes(
  localLines: readonly string[],
  diskLines: readonly string[],
): {
  readonly prefixLines: readonly DiffLine[]
  readonly localMiddle: readonly string[]
  readonly diskMiddle: readonly string[]
  readonly suffixLines: readonly DiffLine[]
  readonly localPrefixLength: number
  readonly diskPrefixLength: number
} {
  const { start, endA: localEnd, endB: diskEnd } = commonAffixBounds(localLines, diskLines)
  const prefixLines = localLines.slice(0, start).map((text, index) =>
    contextLine(text, index + 1, index + 1),
  )
  const suffixLines = localLines.slice(localEnd).map((text, index) =>
    contextLine(
      text,
      localEnd + index + 1,
      diskEnd + index + 1,
    ),
  )

  return {
    prefixLines,
    localMiddle: localLines.slice(start, localEnd),
    diskMiddle: diskLines.slice(start, diskEnd),
    suffixLines,
    localPrefixLength: start,
    diskPrefixLength: start,
  }
}

function hunkStartLine(
  lines: readonly DiffLine[],
  side: "localLine" | "diskLine",
): number {
  return lines.find(line => line[side] !== null)?.[side] ?? 1
}

function groupIntoHunks(lines: readonly DiffLine[]): readonly DiffHunk[] {
  const changedIndices: number[] = []
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].kind !== "context") {
      changedIndices.push(index)
    }
  }

  if (changedIndices.length === 0) {
    return []
  }

  const ranges: Array<{ start: number; end: number }> = changedIndices.map(
    index => ({
      start: Math.max(0, index - DIFF_CONTEXT_LINES),
      end: Math.min(lines.length - 1, index + DIFF_CONTEXT_LINES),
    }),
  )

  ranges.sort((left, right) => left.start - right.start)
  const merged: Array<{ start: number; end: number }> = []
  for (const range of ranges) {
    const previous = merged[merged.length - 1]
    if (previous && range.start <= previous.end + 1) {
      previous.end = Math.max(previous.end, range.end)
      continue
    }
    merged.push({ ...range })
  }

  return merged.map(range => {
    const hunkLines = lines.slice(range.start, range.end + 1)
    return {
      localStart: hunkStartLine(hunkLines, "localLine"),
      diskStart: hunkStartLine(hunkLines, "diskLine"),
      lines: hunkLines,
    }
  })
}

export function unifiedDiff(local: string, disk: string): readonly DiffHunk[] {
  if (local === disk) {
    return []
  }

  const localLines = splitDocumentLines(local)
  const diskLines = splitDocumentLines(disk)
  const {
    prefixLines,
    localMiddle,
    diskMiddle,
    suffixLines,
    localPrefixLength,
    diskPrefixLength,
  } = stripMatchingAffixes(localLines, diskLines)

  if (
    localMiddle.length > MAX_DIFF_MATRIX_LINES ||
    diskMiddle.length > MAX_DIFF_MATRIX_LINES
  ) {
    return [buildReplacementHunk(localLines, diskLines)]
  }

  const middleLines = diffMiddleLines(
    localMiddle,
    diskMiddle,
    localPrefixLength,
    diskPrefixLength,
  )
  return groupIntoHunks([...prefixLines, ...middleLines, ...suffixLines])
}

export interface LineRegion {
  readonly fromA: number
  readonly toA: number
  readonly fromB: number
  readonly toB: number
}

export function changedLineRegions(
  a: readonly string[],
  b: readonly string[],
): readonly LineRegion[] | null {
  const { start, endA, endB } = commonAffixBounds(a, b)
  const middleA = a.slice(start, endA)
  const middleB = b.slice(start, endB)
  if (middleA.length > MAX_DIFF_MATRIX_LINES || middleB.length > MAX_DIFF_MATRIX_LINES) return null
  return lcsRegions(middleA, middleB, start)
}

function lcsRegions(
  a: readonly string[],
  b: readonly string[],
  offset: number,
): readonly LineRegion[] {
  const table = buildLcsTable(a, b)
  const regions: LineRegion[] = []
  let open: { fromA: number; fromB: number } | null = null
  let i = 0
  let j = 0
  const close = () => {
    if (!open) return
    regions.push({ fromA: open.fromA, toA: offset + i, fromB: open.fromB, toB: offset + j })
    open = null
  }
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      close()
      i += 1
      j += 1
      continue
    }
    if (!open) open = { fromA: offset + i, fromB: offset + j }
    if (j < b.length && (i === a.length || table[i][j + 1] >= table[i + 1][j])) j += 1
    else i += 1
  }
  close()
  return regions
}
