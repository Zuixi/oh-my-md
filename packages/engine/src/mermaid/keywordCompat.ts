const SEQUENCE_COLLIDING_ACTOR_RE =
  /^(?:box|participant|actor|create|destroy|as|loop|rect|opt|alt|else|par_over|par|and|critical|option|break|end|left\s+of|right\s+of|links|link|properties|details|over|note|activate|deactivate|title|accTitle|accDescr|sequenceDiagram|autonumber|off)\b|^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/i

const SEQUENCE_CONTROL_PREFIX_RE =
  /^(?:loop|rect|opt|alt|else|par_over|par|and|critical|option|break|box|title|accTitle|accDescr|autonumber)\s+/i

const SEQUENCE_STANDALONE_KEYWORD_RE = /^(?:end|autonumber(?:\s+off)?)\s*$/i

const SEQUENCE_DECL_RE =
  /^(\s*(?:create\s+)?(?:participant|actor)\s+)([^\s@]+?)(\s*@\{[^}]*\})?(?:\s+as\s+(.+?))?\s*$/i

const SEQUENCE_LIFECYCLE_RE = /^(\s*(?:destroy|activate|deactivate)\s+)(.+?)\s*$/i

const SEQUENCE_NOTE_RE = /^(\s*note\s+(?:left\s+of|right\s+of|over)\s+)([^:]+?)(\s*:.*)?$/i

const SEQUENCE_META_RE = /^(\s*(?:links|link|properties|details)\s+)([^:]+?)(\s*:.*)$/i

const SEQUENCE_SIGNAL_RE =
  /^(\s*)(.+?)(\(\))?(<<-->>|<<->>|-->>|->>|-->|->|--x|-x|--\)|-\)|--\|\\|--\|\/|--\\\\|--\/\/|\/\|--|\\\|--|\/\/--|\\\\--|-\|\\|-\|\/|-\\\\|-\/\/|\/\|-|\\\|-|\/\/-|\\\\-)([+-])?([^:\n]+?)(\(\))?(\s*:.*)$/

const FLOWCHART_RESERVED_ID_SRC =
  "end|subgraph|graph|flowchart(?:-elk)?|swimlane-beta|style|linkStyle|classDef|class|interpolate|click|call|href|_self|_blank|_parent|_top"

const FLOWCHART_SHAPED_NODE_RE = new RegExp(
  `(^|[\\s&;|])(${FLOWCHART_RESERVED_ID_SRC})(?=\\s*(?:\\[|\\(|\\{|>|@\\{))`,
  "gi",
)

const FLOWCHART_EDGE_OP_SRC =
  "<-->|o--o|x--x|-.->|-\\.-|==>|===|-->|---|~~~|--o|--x"

const FLOWCHART_BEFORE_EDGE_RE = new RegExp(
  `(^|[\\s&;])(${FLOWCHART_RESERVED_ID_SRC})(?=\\s*(?:&|${FLOWCHART_EDGE_OP_SRC}|--\\s+-?|-\\.\\s|==\\s))`,
  "gi",
)

const FLOWCHART_AFTER_EDGE_RE = new RegExp(
  `((?:${FLOWCHART_EDGE_OP_SRC}|&)\\s*(?:\\|[^|]*\\|\\s*)?)(${FLOWCHART_RESERVED_ID_SRC})(?=$|[\\s;&])`,
  "gi",
)

const ER_COLLIDING_ENTITY_RE =
  /^(?:erDiagram|end|subgraph|style|class|classDef|direction|accTitle|accDescr|title|to|one|many|only|zero|more|optionally)$/i

const ER_RELATION_RE =
  /^(\s*)([A-Za-z_][\w-]*)(\s+(?:\|\||\|o|o\||\}o|\}\||o\{|\|\{)(?:--|\.\.)(?:\|\||\|o|o\||\}o|\}\||o\{|\|\{)\s+)([A-Za-z_][\w-]*)(\s*:.*)$/

const ER_BLOCK_RE = /^(\s*)([A-Za-z_][\w-]*)(\s*\{.*)$/

const CLASS_COLLIDING_NAME_RE =
  /^(?:class|classDiagram(?:-v2)?|namespace|style|classDef|cssClass|note|link|click|callback|direction|end|title|accTitle|accDescr)$/i

const CLASS_RELATION_RE =
  /^(\s*)([A-Za-z_][\w-]*)(\s*(?:"[^"]*"\s*)?(?:<\|--|--\|>|\*--|--\*|o--|--o|<--|-->|<\.\.|\.\.>|\.\.\|>|<\|\.\.|--|\.\.)\s*(?:"[^"]*"\s*)?)([A-Za-z_][\w-]*)(.*)$/

const CLASS_DECL_RE = /^(\s*class\s+)([A-Za-z_][\w-]*)(\s*(?:\{.*)?)$/

const CLASS_MEMBER_RE = /^(\s*)([A-Za-z_][\w-]*)(\s*:\s*.+)$/

const STATE_COLLIDING_ID_RE =
  /^(?:state|stateDiagram(?:-v2)?|note|end|scale|style|class|classDef|direction|click|href|as|hide)$/i

const STATE_TRANSITION_RE =
  /^(\s*)(\[\*\]|[A-Za-z_][\w-]*)(\s*-->\s*)(\[\*\]|[A-Za-z_][\w-]*)(\s*(?::.*)?)$/

export interface MermaidRenderResult {
  readonly svg: string
  readonly bindFunctions?: (element: Element) => void
}

export async function renderMermaidWithCompat(
  render: (id: string, text: string, container?: Element) => Promise<MermaidRenderResult>,
  renderId: string,
  src: string,
  acquireContainer: () => HTMLDivElement | undefined,
  cleanContainer: (id: string) => void,
): Promise<MermaidRenderResult> {
  try {
    return await render(renderId, src, acquireContainer())
  } catch (primaryError) {
    cleanContainer(renderId)
    const disambiguated = disambiguateMermaidKeywords(src)
    if (disambiguated === src) throw primaryError
    try {
      return await render(renderId, disambiguated, acquireContainer())
    } catch {
      throw primaryError
    }
  }
}

export function disambiguateMermaidKeywords(src: string): string {
  if (!src) return src
  const lines = src.split(/\r?\n/)
  const headerIndex = findDiagramHeaderIndex(lines)
  if (headerIndex < 0) return src
  const header = lines[headerIndex].trim()
  const prefix = chooseSafePrefix(src)

  if (/^sequenceDiagram\b/.test(header)) {
    return disambiguateSequenceDiagram(lines, headerIndex, prefix) ?? src
  }
  if (/^(?:flowchart|graph)\b/.test(header)) {
    return disambiguateFlowchart(lines, headerIndex, prefix) ?? src
  }
  if (/^erDiagram\b/.test(header)) {
    return disambiguateErDiagram(lines, headerIndex) ?? src
  }
  if (/^classDiagram(?:-v2)?\b/.test(header)) {
    return disambiguateClassDiagram(lines, headerIndex) ?? src
  }
  if (/^stateDiagram(?:-v2)?\b/.test(header)) {
    return disambiguateStateDiagram(lines, headerIndex, prefix) ?? src
  }
  return src
}

function chooseSafePrefix(src: string): string {
  let prefix = "__omd_kw_"
  while (src.includes(prefix)) {
    prefix += "x_"
  }
  return prefix
}

function findDiagramHeaderIndex(lines: readonly string[]): number {
  let index = 0
  while (index < lines.length && lines[index].trim() === "") {
    index += 1
  }
  if (index < lines.length && lines[index].trim() === "---") {
    index += 1
    while (index < lines.length && lines[index].trim() !== "---") {
      index += 1
    }
    if (index < lines.length) index += 1
  }
  let inDirective = false
  while (index < lines.length) {
    const trimmed = lines[index].trim()
    if (trimmed === "") {
      index += 1
      continue
    }
    if (inDirective) {
      if (trimmed.includes("}%%")) inDirective = false
      index += 1
      continue
    }
    if (trimmed.startsWith("%%{")) {
      if (!trimmed.includes("}%%")) inDirective = true
      index += 1
      continue
    }
    if (trimmed.startsWith("%%")) {
      index += 1
      continue
    }
    return index
  }
  return -1
}

function isCollidingSequenceActor(actorId: string): boolean {
  const trimmed = actorId.trim()
  if (!trimmed || (trimmed.startsWith("\"") && trimmed.endsWith("\""))) return false
  return SEQUENCE_COLLIDING_ACTOR_RE.test(trimmed)
}

function disambiguateSequenceDiagram(
  lines: readonly string[],
  headerIndex: number,
  prefix: string,
): string | null {
  const declared = new Set<string>()
  const collidingIds = new Map<string, string>()
  let hasUndeclaredColliding = false
  let nextIndex = 0

  const ensureSafeId = (rawId: string): string => {
    const existing = collidingIds.get(rawId)
    if (existing) return existing
    const allocated = `${prefix}${nextIndex}`
    nextIndex += 1
    collidingIds.set(rawId, allocated)
    return allocated
  }

  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const decl = SEQUENCE_DECL_RE.exec(lines[i])
    if (!decl) continue
    const rawId = decl[2].trim()
    declared.add(rawId)
    if (isCollidingSequenceActor(rawId)) {
      ensureSafeId(rawId)
    }
  }

  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("%%") || SEQUENCE_STANDALONE_KEYWORD_RE.test(trimmed)) continue
    if (SEQUENCE_DECL_RE.test(line)) continue
    const lifecycle = SEQUENCE_LIFECYCLE_RE.exec(line)
    if (lifecycle) {
      const id = lifecycle[2].trim()
      if (isCollidingSequenceActor(id)) {
        ensureSafeId(id)
        if (!declared.has(id)) hasUndeclaredColliding = true
      }
      continue
    }
    const note = SEQUENCE_NOTE_RE.exec(line)
    if (note) {
      for (const part of note[2].split(",")) {
        const id = part.trim()
        if (isCollidingSequenceActor(id)) {
          ensureSafeId(id)
          if (!declared.has(id)) hasUndeclaredColliding = true
        }
      }
      continue
    }
    const meta = SEQUENCE_META_RE.exec(line)
    if (meta) {
      const id = meta[2].trim()
      if (isCollidingSequenceActor(id)) {
        ensureSafeId(id)
        if (!declared.has(id)) hasUndeclaredColliding = true
      }
      continue
    }
    const signal = SEQUENCE_SIGNAL_RE.exec(line)
    if (signal) {
      const left = signal[2].trim()
      if (!declared.has(left) && SEQUENCE_CONTROL_PREFIX_RE.test(left)) continue
      const right = signal[6].trim()
      for (const id of [left, right]) {
        if (isCollidingSequenceActor(id)) {
          ensureSafeId(id)
          if (!declared.has(id)) hasUndeclaredColliding = true
        }
      }
    }
  }

  if (collidingIds.size === 0) return null

  const emittedActors = new Set<string>(declared)
  const out: string[] = lines.slice(0, headerIndex + 1)

  const predeclareIfNeeded = (indent: string, rawId: string): void => {
    if (emittedActors.has(rawId)) return
    const safeId = collidingIds.get(rawId)
    if (safeId) {
      emittedActors.add(rawId)
      out.push(`${indent}participant ${safeId} as ${rawId}`)
      return
    }
    if (hasUndeclaredColliding && /^[^\s<>:,;@]+$/.test(rawId)) {
      emittedActors.add(rawId)
      out.push(`${indent}participant ${rawId}`)
    }
  }

  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("%%") || SEQUENCE_STANDALONE_KEYWORD_RE.test(trimmed)) {
      out.push(line)
      continue
    }
    const decl = SEQUENCE_DECL_RE.exec(line)
    if (decl) {
      const rawId = decl[2].trim()
      const safeId = collidingIds.get(rawId)
      if (!safeId) {
        out.push(line)
        continue
      }
      const config = decl[3] ?? ""
      const alias = decl[4]?.trim() || rawId
      out.push(`${decl[1]}${safeId}${config} as ${alias}`)
      continue
    }
    const lifecycle = SEQUENCE_LIFECYCLE_RE.exec(line)
    if (lifecycle) {
      const id = lifecycle[2].trim()
      const indent = /^(\s*)/.exec(line)?.[1] ?? ""
      predeclareIfNeeded(indent, id)
      const mapped = collidingIds.get(id) ?? id
      out.push(`${lifecycle[1]}${mapped}`)
      continue
    }
    const note = SEQUENCE_NOTE_RE.exec(line)
    if (note) {
      const indent = /^(\s*)/.exec(line)?.[1] ?? ""
      const mappedActors = note[2].split(",").map(part => {
        const id = part.trim()
        predeclareIfNeeded(indent, id)
        return collidingIds.get(id) ?? id
      })
      out.push(`${note[1]}${mappedActors.join(", ")}${note[3] ?? ""}`)
      continue
    }
    const meta = SEQUENCE_META_RE.exec(line)
    if (meta) {
      const id = meta[2].trim()
      const indent = /^(\s*)/.exec(line)?.[1] ?? ""
      predeclareIfNeeded(indent, id)
      const mapped = collidingIds.get(id) ?? id
      out.push(`${meta[1]}${mapped}${meta[3]}`)
      continue
    }
    const signal = SEQUENCE_SIGNAL_RE.exec(line)
    if (signal) {
      const indent = signal[1]
      const left = signal[2].trim()
      if (!declared.has(left) && SEQUENCE_CONTROL_PREFIX_RE.test(left)) {
        out.push(line)
        continue
      }
      const right = signal[6].trim()
      predeclareIfNeeded(indent, left)
      predeclareIfNeeded(indent, right)
      const mappedLeft = collidingIds.get(left) ?? left
      const mappedRight = collidingIds.get(right) ?? right
      out.push(
        `${indent}${mappedLeft}${signal[3] ?? ""}${signal[4]}${signal[5] ?? ""}${mappedRight}${signal[7] ?? ""}${signal[8]}`,
      )
      continue
    }
    out.push(line)
  }

  return out.join("\n")
}

function disambiguateFlowchart(
  lines: readonly string[],
  headerIndex: number,
  prefix: string,
): string | null {
  const mappedIds = new Map<string, string>()
  const labeledKeys = new Set<string>()
  let nextIndex = 0
  let changed = false

  const safeIdFor = (raw: string): string => {
    const existing = mappedIds.get(raw)
    if (existing) return existing
    const allocated = `${prefix}${nextIndex}`
    nextIndex += 1
    mappedIds.set(raw, allocated)
    return allocated
  }

  const out = lines.slice()
  for (let i = headerIndex + 1; i < out.length; i += 1) {
    const line = out[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("%%")) continue
    if (/^(?:subgraph|direction|classDef|linkStyle)\b/i.test(trimmed)) continue
    if (/^end\s*(?:%%.*)?$/.test(trimmed)) continue
    if (/^(?:style|class|click)\s+/i.test(trimmed) && !/(?:-->|---|-\.->|-\.-|==>|===|~~~)/.test(trimmed)) {
      continue
    }

    let updated = line.replace(FLOWCHART_SHAPED_NODE_RE, (_full, lead: string, raw: string) => {
      changed = true
      labeledKeys.add(raw)
      return `${lead}${safeIdFor(raw)}`
    })

    const replaceBare = (raw: string): string => {
      changed = true
      const safe = safeIdFor(raw)
      if (labeledKeys.has(raw)) return safe
      labeledKeys.add(raw)
      return `${safe}["${raw.replace(/"/g, "#quot;")}"]`
    }

    updated = updated.replace(FLOWCHART_BEFORE_EDGE_RE, (_full, lead: string, raw: string) => (
      `${lead}${replaceBare(raw)}`
    ))
    updated = updated.replace(FLOWCHART_AFTER_EDGE_RE, (_full, lead: string, raw: string) => (
      `${lead}${replaceBare(raw)}`
    ))
    out[i] = updated
  }

  if (!changed) return null

  for (let i = headerIndex + 1; i < out.length; i += 1) {
    const line = out[i]
    const styleMatch = /^(\s*(?:style|click)\s+)(\S+)(\s+.*)$/i.exec(line)
    if (styleMatch && mappedIds.has(styleMatch[2])) {
      out[i] = `${styleMatch[1]}${mappedIds.get(styleMatch[2])}${styleMatch[3]}`
      continue
    }
    const classMatch = /^(\s*class\s+)(\S+)(\s+\S+\s*)$/i.exec(line)
    if (classMatch && !/(?:-->|---|-\.->|-\.-|==>|===|~~~)/.test(line)) {
      const targets = classMatch[2].split(",").map(id => mappedIds.get(id) ?? id).join(",")
      if (targets !== classMatch[2]) {
        out[i] = `${classMatch[1]}${targets}${classMatch[3]}`
      }
    }
  }

  return out.join("\n")
}

function disambiguateErDiagram(lines: readonly string[], headerIndex: number): string | null {
  let changed = false
  const out = lines.slice()
  for (let i = headerIndex + 1; i < out.length; i += 1) {
    const line = out[i]
    const rel = ER_RELATION_RE.exec(line)
    if (rel) {
      const left = ER_COLLIDING_ENTITY_RE.test(rel[2]) ? `"${rel[2]}"` : rel[2]
      const right = ER_COLLIDING_ENTITY_RE.test(rel[4]) ? `"${rel[4]}"` : rel[4]
      if (left !== rel[2] || right !== rel[4]) {
        changed = true
        out[i] = `${rel[1]}${left}${rel[3]}${right}${rel[5]}`
      }
      continue
    }
    const block = ER_BLOCK_RE.exec(line)
    if (block && ER_COLLIDING_ENTITY_RE.test(block[2])) {
      changed = true
      out[i] = `${block[1]}"${block[2]}"${block[3]}`
    }
  }
  return changed ? out.join("\n") : null
}

function disambiguateClassDiagram(lines: readonly string[], headerIndex: number): string | null {
  let changed = false
  const out = lines.slice()
  for (let i = headerIndex + 1; i < out.length; i += 1) {
    const line = out[i]
    const rel = CLASS_RELATION_RE.exec(line)
    if (rel) {
      const left = CLASS_COLLIDING_NAME_RE.test(rel[2]) ? `\`${rel[2]}\`` : rel[2]
      const right = CLASS_COLLIDING_NAME_RE.test(rel[4]) ? `\`${rel[4]}\`` : rel[4]
      if (left !== rel[2] || right !== rel[4]) {
        changed = true
        out[i] = `${rel[1]}${left}${rel[3]}${right}${rel[5]}`
      }
      continue
    }
    const decl = CLASS_DECL_RE.exec(line)
    if (decl && CLASS_COLLIDING_NAME_RE.test(decl[2])) {
      changed = true
      out[i] = `${decl[1]}\`${decl[2]}\`${decl[3]}`
      continue
    }
    const member = CLASS_MEMBER_RE.exec(line)
    if (member && CLASS_COLLIDING_NAME_RE.test(member[2]) && !/^note$/i.test(member[2])) {
      changed = true
      out[i] = `${member[1]}\`${member[2]}\`${member[3]}`
    }
  }
  return changed ? out.join("\n") : null
}

function disambiguateStateDiagram(
  lines: readonly string[],
  headerIndex: number,
  prefix: string,
): string | null {
  const mappedIds = new Map<string, string>()
  const declarations: string[] = []
  let nextIndex = 0

  const safeIdFor = (raw: string): string => {
    const existing = mappedIds.get(raw)
    if (existing) return existing
    const allocated = `${prefix}${nextIndex}`
    nextIndex += 1
    mappedIds.set(raw, allocated)
    declarations.push(`  state "${raw.replace(/"/g, "#quot;")}" as ${allocated}`)
    return allocated
  }

  const rewrittenBody: string[] = []
  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]
    const trans = STATE_TRANSITION_RE.exec(line)
    if (!trans) {
      rewrittenBody.push(line)
      continue
    }
    const left = trans[2] !== "[*]" && STATE_COLLIDING_ID_RE.test(trans[2])
      ? safeIdFor(trans[2])
      : trans[2]
    const right = trans[4] !== "[*]" && STATE_COLLIDING_ID_RE.test(trans[4])
      ? safeIdFor(trans[4])
      : trans[4]
    rewrittenBody.push(`${trans[1]}${left}${trans[3]}${right}${trans[5]}`)
  }

  if (mappedIds.size === 0) return null
  return [
    ...lines.slice(0, headerIndex + 1),
    ...declarations,
    ...rewrittenBody,
  ].join("\n")
}
