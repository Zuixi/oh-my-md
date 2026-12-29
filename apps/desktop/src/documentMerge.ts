import { changedLineRegions, type LineRegion } from "./documentDiff"

export interface TextChange {
  readonly from: number
  readonly to: number
  readonly insert: string
}

export interface MergeInput {
  readonly synced: string
  readonly saved: string
  readonly local: string
  readonly disk: string
}

export type MergeResult =
  | { readonly kind: "merged"; readonly changes: readonly TextChange[]; readonly restored: boolean }
  | { readonly kind: "conflict" }

const CONFLICT: MergeResult = { kind: "conflict" }
const NO_CHANGES: MergeResult = { kind: "merged", changes: [], restored: false }
const LINE_PATTERN = /[^\n]*\n|[^\n]+$/g

export function mergeDocuments(input: MergeInput): MergeResult {
  const { synced, saved, local, disk } = input
  if (disk === saved || disk === local) return NO_CHANGES
  const savedLines = splitLines(saved)
  const syncedLines = synced === saved ? savedLines : splitLines(synced)
  const localLines = splitLines(local)
  const diskLines = splitLines(disk)
  const fromSaved = changedLineRegions(savedLines, diskLines)
  const fromSynced = synced === saved ? fromSaved : changedLineRegions(syncedLines, diskLines)
  if (!fromSaved || !fromSynced) return wholeDocument(input)
  const useSynced = lineCost(fromSynced) < lineCost(fromSaved)
  if (!useSynced && synced !== saved && revertsAuthoredText(syncedLines, savedLines, fromSaved)) {
    return CONFLICT
  }
  const localRegions = changedLineRegions(useSynced ? syncedLines : savedLines, localLines)
  if (!localRegions) return wholeDocument(input)
  return threeWay(localRegions, useSynced ? fromSynced : fromSaved, localLines, diskLines, useSynced)
}

interface SidedRegion extends LineRegion {
  readonly side: "local" | "disk"
}

function threeWay(
  localRegions: readonly LineRegion[],
  diskRegions: readonly LineRegion[],
  localLines: readonly string[],
  diskLines: readonly string[],
  restored: boolean,
): MergeResult {
  const regions: SidedRegion[] = [
    ...localRegions.map(region => ({ ...region, side: "local" as const })),
    ...diskRegions.map(region => ({ ...region, side: "disk" as const })),
  ].sort((x, y) => x.fromA - y.fromA || x.toA - y.toA)
  const offsets = lineOffsets(localLines)
  const changes: TextChange[] = []
  let localShift = 0
  let diskShift = 0
  let index = 0
  while (index < regions.length) {
    const cluster = [regions[index]]
    let clusterTo = regions[index].toA
    index += 1
    while (index < regions.length && regions[index].fromA <= clusterTo) {
      cluster.push(regions[index])
      clusterTo = Math.max(clusterTo, regions[index].toA)
      index += 1
    }
    const clusterFrom = cluster[0].fromA
    const localDelta = sideDelta(cluster, "local")
    const diskDelta = sideDelta(cluster, "disk")
    const hasLocal = cluster.some(region => region.side === "local")
    const hasDisk = cluster.some(region => region.side === "disk")
    if (hasDisk) {
      const localFrom = clusterFrom + localShift
      const localTo = clusterTo + localShift + localDelta
      const insert = diskLines.slice(clusterFrom + diskShift, clusterTo + diskShift + diskDelta).join("")
      if (hasLocal && insert !== localLines.slice(localFrom, localTo).join("")) return CONFLICT
      if (!hasLocal) changes.push({ from: offsets[localFrom], to: offsets[localTo], insert })
    }
    localShift += localDelta
    diskShift += diskDelta
  }
  return { kind: "merged", changes, restored }
}

function wholeDocument({ synced, saved, local, disk }: MergeInput): MergeResult {
  if (local !== saved || saved !== synced) return CONFLICT
  return { kind: "merged", changes: [{ from: 0, to: local.length, insert: disk }], restored: false }
}

export function toEditorText(text: string): string {
  return text.indexOf("\r") === -1 ? text : text.replace(/\r\n?/g, "\n")
}

function revertsAuthoredText(
  syncedLines: readonly string[],
  savedLines: readonly string[],
  fromSaved: readonly LineRegion[],
): boolean {
  const authored = changedLineRegions(syncedLines, savedLines)
  if (!authored) return true
  return fromSaved.some(disk => authored.some(user => touchesAuthoredRegion(user, disk)))
}

function touchesAuthoredRegion(user: LineRegion, disk: LineRegion): boolean {
  if (user.toB > user.fromB) {
    if (disk.toA > disk.fromA) return disk.fromA < user.toB && user.fromB < disk.toA
    return user.fromB < disk.fromA && disk.fromA < user.toB
  }
  return disk.fromA <= user.fromB && user.fromB <= disk.toA
}

function sideDelta(cluster: readonly SidedRegion[], side: SidedRegion["side"]): number {
  return cluster
    .filter(region => region.side === side)
    .reduce((sum, region) => sum + (region.toB - region.fromB) - (region.toA - region.fromA), 0)
}

function lineCost(regions: readonly LineRegion[]): number {
  return regions.reduce((sum, region) => sum + (region.toA - region.fromA) + (region.toB - region.fromB), 0)
}

function lineOffsets(lines: readonly string[]): readonly number[] {
  const offsets = [0]
  for (const line of lines) offsets.push(offsets[offsets.length - 1] + line.length)
  return offsets
}

function splitLines(text: string): readonly string[] {
  return text.match(LINE_PATTERN) ?? []
}
