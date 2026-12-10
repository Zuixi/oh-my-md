export interface MarkdownSlice {
  sliceString(from: number, to: number): string
}

export interface ReferenceTarget {
  readonly href: string
  readonly title: string | null
}

export interface MarkdownReferenceContext extends MarkdownSlice {
  resolveReference(label: string): ReferenceTarget | null
}

export interface ReferenceDefinition extends ReferenceTarget {
  readonly from: number
  readonly to: number
  readonly label: string
}

export type ReferenceResolver = (label: string) => ReferenceTarget | null
export type SliceFn = (from: number, to: number) => string

export function normalizeReferenceLabel(raw: string): string {
  let label = raw.trim()
  if (label.startsWith("[") && label.endsWith("]")) label = label.slice(1, -1)
  return label.trim().replace(/\s+/g, " ").toLowerCase()
}

export function buildReferenceTargets(
  defs: readonly ReferenceDefinition[],
): Map<string, ReferenceTarget> {
  const targets = new Map<string, ReferenceTarget>()
  for (const def of defs) {
    if (!targets.has(def.label)) targets.set(def.label, { href: def.href, title: def.title })
  }
  return targets
}

export function sameReferenceTargets(
  a: ReadonlyMap<string, ReferenceTarget>,
  b: ReadonlyMap<string, ReferenceTarget>,
): boolean {
  if (a.size !== b.size) return false
  for (const [label, target] of a) {
    const other = b.get(label)
    if (!other || other.href !== target.href || other.title !== target.title) return false
  }
  return true
}

export function makeReferenceResolver(
  targets: ReadonlyMap<string, ReferenceTarget>,
): ReferenceResolver {
  return label => {
    const key = normalizeReferenceLabel(label)
    return (key && targets.get(key)) || null
  }
}

export function createReferenceContextFromDefinitions(
  defs: readonly ReferenceDefinition[],
  slice: SliceFn,
): MarkdownReferenceContext {
  return {
    sliceString: slice,
    resolveReference: makeReferenceResolver(buildReferenceTargets(defs)),
  }
}
