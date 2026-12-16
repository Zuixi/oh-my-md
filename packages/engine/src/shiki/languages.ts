export type LanguageLoader = () => Promise<{ default: unknown }>

export const LANGUAGE_ALIASES: Record<string, string> = Object.assign(Object.create(null), {
  js:         "javascript",
  ts:         "typescript",
  py:         "python",
  sh:         "bash",
  shell:      "bash",
  zsh:        "bash",
  yml:        "yaml",
  md:         "markdown",
  "c++":      "cpp",
  cc:         "cpp",
  cs:         "csharp",
  rb:         "ruby",
  kt:         "kotlin",
  kts:        "kotlin",
  ps1:        "powershell",
  pwsh:       "powershell",
  tf:         "terraform",
  proto:      "protobuf",
  gql:        "graphql",
  jl:         "julia",
  hs:         "haskell",
  erl:        "erlang",
  clj:        "clojure",
  fs:         "fsharp",
  "f#":       "fsharp",
  asm:        "asm",
  s:          "asm",
  rs:         "rust",
  dockerfile: "docker",
  latex:      "tex",
  lt:         "tex",
  nginx:      "nginx",
  vim:        "vim",
  diff:       "diff",
  patch:      "diff",
  objc:       "objective-c",
  scss:       "scss",
  less:       "less",
  svg:        "xml",
})

export const LANGUAGE_LOADERS: Record<string, LanguageLoader> = Object.assign(Object.create(null), {
  javascript:   () => import("shiki/langs/javascript.mjs"),
  typescript:   () => import("shiki/langs/typescript.mjs"),
  jsx:          () => import("shiki/langs/jsx.mjs"),
  tsx:          () => import("shiki/langs/tsx.mjs"),
  html:         () => import("shiki/langs/html.mjs"),
  css:          () => import("shiki/langs/css.mjs"),
  scss:         () => import("shiki/langs/scss.mjs"),
  less:         () => import("shiki/langs/less.mjs"),
  vue:          () => import("shiki/langs/vue.mjs"),
  svelte:       () => import("shiki/langs/svelte.mjs"),
  graphql:      () => import("shiki/langs/graphql.mjs"),
  c:            () => import("shiki/langs/c.mjs"),
  cpp:          () => import("shiki/langs/cpp.mjs"),
  rust:         () => import("shiki/langs/rust.mjs"),
  go:           () => import("shiki/langs/go.mjs"),
  java:         () => import("shiki/langs/java.mjs"),
  kotlin:       () => import("shiki/langs/kotlin.mjs"),
  swift:        () => import("shiki/langs/swift.mjs"),
  "objective-c": () => import("shiki/langs/objective-c.mjs"),
  csharp:       () => import("shiki/langs/csharp.mjs"),
  python:       () => import("shiki/langs/python.mjs"),
  ruby:         () => import("shiki/langs/ruby.mjs"),
  php:          () => import("shiki/langs/php.mjs"),
  perl:         () => import("shiki/langs/perl.mjs"),
  lua:          () => import("shiki/langs/lua.mjs"),
  r:            () => import("shiki/langs/r.mjs"),
  julia:        () => import("shiki/langs/julia.mjs"),
  dart:         () => import("shiki/langs/dart.mjs"),
  scala:        () => import("shiki/langs/scala.mjs"),
  haskell:      () => import("shiki/langs/haskell.mjs"),
  elixir:       () => import("shiki/langs/elixir.mjs"),
  erlang:       () => import("shiki/langs/erlang.mjs"),
  clojure:      () => import("shiki/langs/clojure.mjs"),
  fsharp:       () => import("shiki/langs/fsharp.mjs"),
  ocaml:        () => import("shiki/langs/ocaml.mjs"),
  bash:         () => import("shiki/langs/bash.mjs"),
  powershell:   () => import("shiki/langs/powershell.mjs"),
  docker:       () => import("shiki/langs/docker.mjs"),
  terraform:    () => import("shiki/langs/terraform.mjs"),
  nginx:        () => import("shiki/langs/nginx.mjs"),
  apache:       () => import("shiki/langs/apache.mjs"),
  sql:          () => import("shiki/langs/sql.mjs"),
  json:         () => import("shiki/langs/json.mjs"),
  yaml:         () => import("shiki/langs/yaml.mjs"),
  toml:         () => import("shiki/langs/toml.mjs"),
  xml:          () => import("shiki/langs/xml.mjs"),
  csv:          () => import("shiki/langs/csv.mjs"),
  protobuf:     () => import("shiki/langs/protobuf.mjs"),
  markdown:     () => import("shiki/langs/markdown.mjs"),
  tex:          () => import("shiki/langs/tex.mjs"),
  diff:         () => import("shiki/langs/diff.mjs"),
  asm:          () => import("shiki/langs/asm.mjs"),
  vim:          () => import("shiki/langs/vim.mjs"),
  groovy:       () => import("shiki/langs/groovy.mjs"),
  solidity:     () => import("shiki/langs/solidity.mjs"),
  zig:          () => import("shiki/langs/zig.mjs"),
  nim:          () => import("shiki/langs/nim.mjs"),
  crystal:      () => import("shiki/langs/crystal.mjs"),
  matlab:       () => import("shiki/langs/matlab.mjs"),
  prolog:       () => import("shiki/langs/prolog.mjs"),
})

const hasOwn = (obj: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key)

export function getLanguageLoader(canonicalLang: string): LanguageLoader | undefined {
  return hasOwn(LANGUAGE_LOADERS, canonicalLang)
    ? LANGUAGE_LOADERS[canonicalLang]
    : undefined
}

export function resolveCodeLanguage(lang: string): string | null {
  const key = lang.trim().toLowerCase()
  if (!key) return null
  const canonical = hasOwn(LANGUAGE_ALIASES, key) ? LANGUAGE_ALIASES[key] : key
  return hasOwn(LANGUAGE_LOADERS, canonical) ? canonical : null
}

export const SUPPORTED_LANGUAGES: readonly string[] = Object.freeze(
  Object.keys(LANGUAGE_LOADERS).sort(),
)

export function supportedLanguages(): readonly string[] {
  return SUPPORTED_LANGUAGES
}
