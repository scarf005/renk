import { Component, createRef, Ref } from "preact"
import { EditorState, Extension, Transaction } from "@codemirror/state"
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view"
import {
  bracketMatching,
  codeFolding,
  defaultHighlightStyle,
  foldKeymap,
  indentOnInput,
  StreamLanguage,
  StringStream,
  syntaxHighlighting,
} from "@codemirror/language"
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands"
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeAnyWord,
} from "@codemirror/autocomplete"
import { json } from "@codemirror/lang-json"
import { rust } from "@codemirror/lang-rust"
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search"

type CodeLanguage = "renk" | "rust" | "json" | "text"

type RenkStringFrame = { depth: number; interpolated: boolean }
type RenkState = {
  strings: RenkStringFrame[]
  interpolationDepth: number
  pendingFormatString: boolean
}

const RUST_INTERPOLATION_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "const",
  "continue",
  "crate",
  "dyn",
  "else",
  "enum",
  "extern",
  "fn",
  "for",
  "if",
  "impl",
  "in",
  "let",
  "loop",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "self",
  "Self",
  "static",
  "struct",
  "super",
  "trait",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
  "yield",
  "try",
  "gen",
])

const RUST_PRIMITIVES = new Set([
  "bool",
  "char",
  "str",
  "usize",
  "isize",
  "u8",
  "u16",
  "u32",
  "u64",
  "u128",
  "i8",
  "i16",
  "i32",
  "i64",
  "i128",
  "f32",
  "f64",
])

const tokenRustInterpolation = (stream: StringStream): string | null => {
  if (stream.eatSpace()) return null
  if (stream.match("//")) {
    stream.skipToEnd()
    return "comment"
  }
  if (stream.match(/^(true|false)\b/)) return "bool"
  if (
    stream.match(
      /^(?:0x[\da-fA-F_]+|0o[0-7_]+|0b[01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)(?:[iu](?:8|16|32|64|128|size)|f(?:32|64))?/,
    )
  )
    return "number"
  if (stream.match(/^b?'(?:\\.|[^'\\])'/)) return "string"
  if (stream.match(/^'[A-Za-z_][A-Za-z0-9_]*/)) return "variableName.special"
  if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*/)) {
    const token = stream.current()
    if (RUST_INTERPOLATION_KEYWORDS.has(token)) return "keyword"
    if (RUST_PRIMITIVES.has(token)) return "typeName"
    if (/^[A-Z]/.test(token)) return "typeName"

    const before = stream.string.slice(0, stream.start).trimEnd()
    const after = stream.string.slice(stream.pos)
    if (before.endsWith(".")) {
      return /^\s*\(/.test(after) ? "variableName.function" : "propertyName"
    }
    if (/^\s*!/.test(after)) return "variableName.special"
    return /^\s*\(/.test(after) ? "variableName.function" : "variableName"
  }
  if (stream.match(/^[+\-*\/%=<>!&|^?:.@]+/)) return "operator"
  if (stream.match(/^[()[\],;]/)) return "bracket"

  stream.next()
  return null
}

const renk = StreamLanguage.define<RenkState>({
  name: "renk",
  languageData: {
    commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
  },
  startState: () => ({
    strings: [],
    interpolationDepth: 0,
    pendingFormatString: false,
  }),
  token: (stream, state) => {
    if (stream.sol()) stream.eatSpace()

    const string = state.strings.at(-1)
    const inString = string?.depth === state.interpolationDepth
    if (string && inString) {
      if (string.interpolated && stream.match("{{")) return "string"
      if (string.interpolated && stream.match("{")) {
        state.interpolationDepth += 1
        return "string.special"
      }
      if (stream.match('"')) {
        state.strings.pop()
        return "string"
      }

      while (!stream.eol()) {
        if (stream.peek() === "\\") {
          stream.next()
          stream.next()
          continue
        }
        if (stream.peek() === '"') break
        if (string.interpolated && stream.peek() === "{") {
          if (stream.match("{{", false)) {
            stream.match("{{")
            continue
          }
          break
        }
        stream.next()
      }
      return "string"
    }

    if (state.interpolationDepth > 0) {
      if (stream.match("{")) {
        state.interpolationDepth += 1
        return "bracket"
      }
      if (stream.match("}")) {
        const closesInterpolation = state.interpolationDepth === 1
        state.interpolationDepth -= 1
        return closesInterpolation ? "string.special" : "bracket"
      }
      if (stream.eatSpace()) return null
      if (stream.match('"')) {
        state.strings.push({
          depth: state.interpolationDepth,
          interpolated: false,
        })
        return "string"
      }
      return tokenRustInterpolation(stream)
    }

    if (stream.eatSpace()) return null
    if (stream.match("//")) {
      stream.skipToEnd()
      return "comment"
    }
    if (stream.match(/^#!?\[[^\]]*\]/)) return "meta"
    if (stream.match('"')) {
      state.strings.push({
        depth: state.interpolationDepth,
        interpolated: state.pendingFormatString,
      })
      state.pendingFormatString = false
      return "string"
    }
    if (stream.match(/^\d[\d_]*/)) return "number"
    if (
      stream.match(
        /^(pub|struct|enum|trait|impl|fn|let|mut|if|then|else|match|while|for|loop|use|mod|macro_rules|Self|self|return|break|continue|async|unsafe)\b/,
      )
    ) {
      return "keyword"
    }
    if (
      stream.match(
        /^(bool|char|str|String|usize|isize|u8|u16|u32|u64|u128|i8|i16|i32|i64|i128|f32|f64)\b/,
      )
    ) {
      return "typeName"
    }
    if (stream.match(/^[A-Z][A-Za-z0-9_]*/)) return "typeName"
    if (stream.match(/^(println|format)(?=!)/)) {
      state.pendingFormatString = true
      return "variableName.special"
    }
    if (stream.match(/^[a-z_][A-Za-z0-9_]*(?=!)/)) {
      state.pendingFormatString = false
      return "variableName.special"
    }
    if (stream.match(/^[a-z_][A-Za-z0-9_]*/)) return "variableName"
    if (stream.match(/^[+\-*\/%=<>!&|.:]+/)) return "operator"

    stream.next()
    return null
  },
})

const languageExtension = (language: CodeLanguage): Extension => {
  if (language === "rust") return rust()
  if (language === "json") return json()
  if (language === "text") return []
  return renk
}

const extensions = ({
  language,
  label,
  editable,
  onChange,
}: {
  language: CodeLanguage
  label: string
  editable: boolean
  onChange?: (value: string) => void
}): Extension[] => [
  lineNumbers(),
  highlightSpecialChars(),
  history(),
  drawSelection(),
  dropCursor(),
  indentOnInput(),
  bracketMatching(),
  codeFolding(),
  search(),
  highlightSelectionMatches(),
  rectangularSelection(),
  EditorState.allowMultipleSelections.of(true),
  editable ? [closeBrackets(), autocompletion({ override: [completeAnyWord] })] : [],
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  languageExtension(language),
  EditorState.readOnly.of(!editable),
  EditorView.editable.of(editable),
  EditorView.contentAttributes.of({ "aria-label": label }),
  EditorView.lineWrapping,
  EditorView.theme({
    "&": {
      height: "100%",
      backgroundColor: editable ? "#ffffff" : "#f9fafb",
      color: "#000000",
      fontSize: "0.875rem",
    },
    ".cm-scroller": {
      fontFamily: "var(--font-mono)",
      lineHeight: "1.625",
    },
    ".cm-content": { padding: "1rem", minHeight: "100%" },
    ".cm-gutters": {
      backgroundColor: editable ? "#ffffff" : "#f9fafb",
      borderRight: "2px solid #000000",
      color: "#6b7280",
    },
    ".cm-focused": { outline: "none" },
    ".cm-content ::selection": {
      backgroundColor: "#000000",
      color: "#ffffff",
    },
  }),
  keymap.of([
    indentWithTab,
    ...closeBracketsKeymap,
    ...defaultKeymap,
    ...searchKeymap,
    ...historyKeymap,
    ...foldKeymap,
  ]),
  EditorView.updateListener.of((update) => {
    const isExternalSync = update.transactions.some((transaction) =>
      transaction.annotation(Transaction.remote),
    )
    if (update.docChanged && !isExternalSync) {
      onChange?.(update.state.doc.toString())
    }
  }),
]

const setRef = <T,>(ref: Ref<T> | undefined, value: T | null) => {
  if (!ref) return
  if (typeof ref === "function") ref(value)
  else ref.current = value
}

interface CodeMirrorProps {
  label: string
  value: string
  language: CodeLanguage
  editable: boolean
  onChange?: (value: string) => void
  onScroll?: () => void
  scrollRef?: Ref<HTMLElement>
}

class CodeMirror extends Component<CodeMirrorProps> {
  private hostRef = createRef<HTMLDivElement>()
  private view: EditorView | null = null
  private handleScroll = () => this.props.onScroll?.()

  override componentDidMount() {
    this.createView()
  }

  override componentDidUpdate(previous: CodeMirrorProps) {
    if (previous.scrollRef !== this.props.scrollRef && this.view) {
      setRef(previous.scrollRef, null)
      setRef(this.props.scrollRef, this.view.scrollDOM)
    }

    if (
      previous.language !== this.props.language ||
      previous.label !== this.props.label ||
      previous.editable !== this.props.editable
    ) {
      this.destroyView()
      this.createView()
      return
    }

    this.syncValue()
  }

  override componentWillUnmount() {
    this.destroyView()
  }

  private createView() {
    if (!this.hostRef.current) return

    const view = new EditorView({
      parent: this.hostRef.current,
      state: EditorState.create({
        doc: this.props.value,
        extensions: extensions({
          language: this.props.language,
          label: this.props.label,
          editable: this.props.editable,
          onChange: (next) => this.props.onChange?.(next),
        }),
      }),
    })
    view.scrollDOM.addEventListener("scroll", this.handleScroll)
    this.view = view
    setRef(this.props.scrollRef, view.scrollDOM)
  }

  private destroyView() {
    if (!this.view) return

    setRef(this.props.scrollRef, null)
    this.view.scrollDOM.removeEventListener("scroll", this.handleScroll)
    this.view.destroy()
    this.view = null
  }

  private syncValue() {
    if (!this.view) return

    const current = this.view.state.doc.toString()
    if (current === this.props.value) return
    this.view.dispatch({
      changes: { from: 0, to: current.length, insert: this.props.value },
      annotations: Transaction.remote.of(true),
    })
  }

  override render() {
    return <div ref={this.hostRef} class="h-full w-full" />
  }
}

interface InputEditorProps {
  label: string
  value: string
  language?: "renk" | "rust"
  onChange: (value: string) => void
  onScroll?: () => void
  editorRef?: Ref<HTMLElement>
}

export const InputEditor = ({
  label,
  value,
  language = "renk",
  onChange,
  onScroll,
  editorRef,
}: InputEditorProps) => (
  <CodeMirror
    label={label}
    value={value}
    language={language}
    editable
    onChange={onChange}
    onScroll={onScroll}
    scrollRef={editorRef}
  />
)

interface OutputDisplayProps {
  label: string
  value: string
  language: "renk" | "rust" | "json" | "text"
  onScroll?: () => void
  outputRef?: Ref<HTMLElement>
}

export const OutputDisplay = ({
  label,
  value,
  language,
  onScroll,
  outputRef,
}: OutputDisplayProps) => (
  <div class="relative w-full h-full bg-gray-50">
    <CodeMirror
      label={label}
      value={value}
      language={language}
      editable={false}
      onScroll={onScroll}
      scrollRef={outputRef}
    />
  </div>
)

export const ErrorBanner = ({ error }: { error: string }) => (
  <div
    role="alert"
    class="flex-none border-b-2 border-black bg-black text-white px-4 py-2 text-xs font-bold uppercase"
  >
    Transpile error: {error}
  </div>
)

export const Notice = ({ text, error }: { text: string; error?: boolean }) => (
  <div
    role={error ? "alert" : "status"}
    class={`h-full p-4 text-sm font-bold ${error ? "bg-red-50" : "bg-gray-50"}`}
  >
    {text}
  </div>
)
