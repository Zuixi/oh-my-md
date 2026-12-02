# Mermaid QA Fixture

## Narrow Control Flowchart

```mermaid
flowchart TD
  A[Start] --> B{Valid?}
  B -->|Yes| C[Done]
  B -->|No| D[Retry]
```

## Wide Flowchart with Edge Labels

```mermaid
flowchart LR
  S1[Client Request] -->|HTTPS + Auth Token| S2[API Gateway]
  S2 -->|Rate Limit Check| S3[Auth Middleware]
  S3 -->|Validated Claims| S4[Document Router]
  S4 -->|Parse AST| S5[Markdown Engine]
  S5 -->|Render Blocks| S6[Mermaid Pipeline]
  S6 -->|Serialize SVG| S7[Export Bundler]
  S7 -->|Write Artifact| S8[HTML / PDF Output]
  S8 -->|Verify Checksum| S9[Release Archive]
```

## Sequence Diagram

```mermaid
sequenceDiagram
  participant User
  participant Editor
  participant Engine
  participant Host
  User->>Editor: Open document
  Editor->>Engine: Parse & decorate
  Engine-->>Editor: Live preview widgets
  User->>Host: Export HTML
  Host->>Engine: exportRichHtml(state)
  Engine-->>Host: Standalone HTML
```

## Wide Gantt Chart

```mermaid
gantt
  title Quarterly Release Schedule
  dateFormat  YYYY-MM-DD
  section Planning
  Architecture review           :done,    p1, 2026-01-01, 2026-01-20
  Security model sign-off       :done,    p2, after p1, 18d
  section Engine
  Mermaid accessible palette    :active,  e1, 2026-02-08, 24d
  Offline KaTeX font bundling   :         e2, after e1, 20d
  Inline natural width scroll   :         e3, after e2, 22d
  section Desktop & QA
  Lightbox zoom ergonomics      :         d1, 2026-03-10, 25d
  Cross-platform verification   :         d2, after d1, 30d
  Release candidate             :         d3, after d2, 14d
```

## Pie Chart

```mermaid
pie showData
  title Documentation Block Distribution
  "Prose" : 42
  "Code" : 24
  "Tables" : 15
  "Mermaid" : 11
  "Math" : 8
```

## Class Diagram

```mermaid
classDiagram
  class BlockWidget {
    +string src
    +number pos
    +toDOM(view) HTMLElement
    +renderInto(el) Promise
  }
  class MermaidWidget {
    +renderPlaceholder(el)
    +renderError(el, err)
  }
  BlockWidget <|-- MermaidWidget
```

## State Diagram

```mermaid
stateDiagram-v2
  [*] --> Loading
  Loading --> Rendered : valid syntax
  Loading --> SyntaxError : parse failure
  Rendered --> Editing : click edit
  SyntaxError --> Editing : click edit
  Editing --> Loading : caret leaves
```

## Mindmap

```mermaid
mindmap
  root((oh-my-md))
    Engine
      Lezer Markdown
      Live Preview
      Mermaid Palette
    Desktop
      CodeMirror Host
      Lightbox Viewer
    Export
      Standalone HTML
      Native PDF
      High-DPI PNG
```

## Empty Mermaid Fence

```mermaid
```

## Invalid Mermaid Syntax

```mermaid
flowchart LR
  A[Start] -->
  ??? broken syntax here ???
```
