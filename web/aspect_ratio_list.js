import { app } from "../../scripts/app.js"

// The row under `ratios` on NearestAspectRatio, and the editor it opens.
//
// The list lives in the `ratios` STRING widget ("16:9, 4:3, ..."), which stays
// visible: it is what the workflow saves and what the prompt sends, so the node
// works from the API with no editor at all, and typing into the widget and
// using the editor are the same operation. The editor is a modal that works on
// a copy — add, delete, reset to the common list — and writes the widget only
// on OK.
//
// The "common" list is not repeated here: it is the widget's own default, read
// out of the node definition, so the reset button and a freshly added node can
// never disagree.

const NODE_NAME = "NearestAspectRatio"
const ROW_HEIGHT = 30

let commonRatios = ""

const STYLE = `
.lgav-ratio-row { display:flex; align-items:center; gap:6px; height:100%; box-sizing:border-box;
  padding:3px 6px; font:12px/1.3 sans-serif; color:#ddd; user-select:none; }
.lgav-ratio-row button, .lgav-ratio-dialog button, .lgav-ratio-dialog input {
  background:#2e2e2e; color:#ddd; border:1px solid #444; border-radius:4px; font:inherit;
  height:22px; box-sizing:border-box; }
.lgav-ratio-row button, .lgav-ratio-dialog button { cursor:pointer; padding:0 8px; white-space:nowrap; }
.lgav-ratio-row button:hover:enabled, .lgav-ratio-dialog button:hover:enabled { background:#3a3a3a; }
.lgav-ratio-row button:disabled, .lgav-ratio-dialog button:disabled { opacity:.4; cursor:default; }
.lgav-ratio-result { flex:1 1 0; min-width:0; overflow:hidden; text-overflow:ellipsis;
  white-space:nowrap; text-align:right; color:#9c9; }
.lgav-ratio-overlay { position:fixed; inset:0; z-index:10000; background:rgba(0,0,0,.5);
  display:flex; align-items:center; justify-content:center; }
.lgav-ratio-dialog { width:300px; max-width:calc(100vw - 32px); max-height:calc(100vh - 32px);
  display:flex; flex-direction:column; gap:8px; padding:12px; box-sizing:border-box;
  background:#1f1f1f; color:#ddd; border:1px solid #555; border-radius:8px;
  box-shadow:0 8px 32px rgba(0,0,0,.6); font:13px/1.4 sans-serif; }
.lgav-ratio-dialog h3 { margin:0; font-size:14px; font-weight:600; }
.lgav-ratio-dialog button, .lgav-ratio-dialog input { height:26px; }
.lgav-ratio-list { flex:1 1 auto; min-height:60px; overflow-y:auto; border:1px solid #444;
  border-radius:4px; background:#181818; }
.lgav-ratio-item { display:flex; align-items:center; gap:8px; padding:2px 4px 2px 10px; }
.lgav-ratio-item:nth-child(odd) { background:#1d1d1d; }
.lgav-ratio-item .name { flex:0 0 70px; }
.lgav-ratio-item .value { flex:1 1 0; color:#888; font-variant-numeric:tabular-nums; }
.lgav-ratio-item button { height:22px; min-width:26px; padding:0; border-color:transparent;
  background:transparent; color:#c88; }
.lgav-ratio-empty { padding:10px; color:#888; text-align:center; }
.lgav-ratio-add { display:flex; gap:6px; }
.lgav-ratio-add input { flex:1 1 0; min-width:0; padding:0 6px; cursor:text; }
.lgav-ratio-note { min-height:1.4em; font-size:12px; color:#e99; }
.lgav-ratio-footer { display:flex; gap:6px; }
.lgav-ratio-footer .spacer { flex:1 1 0; }
.lgav-ratio-footer .ok { background:#2f5d8a; border-color:#3f77ae; }
.lgav-ratio-footer .ok:hover:enabled { background:#386da1; }
`

function ensureStyle() {
  if (document.getElementById("lgav-ratio-style")) return
  const style = document.createElement("style")
  style.id = "lgav-ratio-style"
  style.textContent = STYLE
  document.head.appendChild(style)
}

const RATIO = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/

function numberText(text) {
  let [whole, fraction = ""] = text.split(".")
  whole = whole.replace(/^0+/, "") || "0"
  fraction = fraction.replace(/0+$/, "")
  return fraction ? `${whole}.${fraction}` : whole
}

/** One `W:H` entry as `{ label, value }`, or null. Same rules as the server's `parse_ratios`. */
export function parseRatio(token) {
  const match = RATIO.exec(token.trim())
  if (!match) return null
  const w = Number(match[1])
  const h = Number(match[2])
  if (!(w > 0) || !(h > 0)) return null
  return { label: `${numberText(match[1])}:${numberText(match[2])}`, value: w / h }
}

/** The list text split into valid entries (repeats dropped) and the tokens that are not ratios. */
export function parseRatioList(text) {
  const entries = []
  const rejected = []
  const seen = new Set()
  for (const token of String(text ?? "").split(/[\s,;]+/)) {
    if (!token) continue
    const entry = parseRatio(token)
    if (!entry) rejected.push(token)
    else if (!seen.has(entry.label)) {
      seen.add(entry.label)
      entries.push(entry)
    }
  }
  return { entries, rejected }
}

function element(tag, className, text) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text != null) el.textContent = text
  return el
}

function button(text, title, onClick, className) {
  const el = element("button", className, text)
  el.type = "button"
  if (title) el.title = title
  el.addEventListener("click", onClick)
  return el
}

/** The modal. Works on a copy of the list; `onAccept(text)` runs on OK only. */
class RatioEditor {
  constructor(text, onAccept) {
    this.onAccept = onAccept
    const { entries, rejected } = parseRatioList(text)
    this.entries = entries
    this.build()
    this.renderList()
    if (rejected.length) {
      this.setNote(`Not ratios, dropped on OK: ${rejected.join(", ")}`)
    }
    document.body.appendChild(this.overlay)
    this.input.focus()
  }

  build() {
    ensureStyle()
    this.overlay = element("div", "lgav-ratio-overlay")
    this.overlay.addEventListener("pointerdown", (e) => {
      if (e.target === this.overlay) this.close()
    })
    // Keys typed here must not reach the graph (Delete would remove the node).
    this.overlay.addEventListener("keydown", (e) => {
      e.stopPropagation()
      if (e.key === "Escape") this.close()
    })
    for (const type of ["keyup", "keypress", "wheel", "paste", "copy", "cut"]) {
      this.overlay.addEventListener(type, (e) => e.stopPropagation())
    }

    const dialog = element("div", "lgav-ratio-dialog")
    dialog.setAttribute("role", "dialog")
    dialog.setAttribute("aria-modal", "true")
    dialog.appendChild(element("h3", null, "Aspect ratios"))

    this.list = element("div", "lgav-ratio-list")
    dialog.appendChild(this.list)

    const add = element("div", "lgav-ratio-add")
    this.input = element("input")
    this.input.type = "text"
    this.input.placeholder = "W:H, e.g. 16:9"
    this.input.spellcheck = false
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault()
        this.add()
      }
    })
    this.input.addEventListener("input", () => this.setNote(""))
    add.appendChild(this.input)
    add.appendChild(button("Add", "Add this ratio to the list", () => this.add()))
    dialog.appendChild(add)

    this.note = element("div", "lgav-ratio-note")
    dialog.appendChild(this.note)

    const footer = element("div", "lgav-ratio-footer")
    footer.appendChild(
      button("Reset", "Replace the list with the common aspect ratios", () => this.reset()),
    )
    footer.appendChild(element("div", "spacer"))
    footer.appendChild(button("Cancel", "Close without changing the list", () => this.close()))
    this.ok = button("OK", "Use this list", () => this.accept(), "ok")
    footer.appendChild(this.ok)
    dialog.appendChild(footer)

    this.overlay.appendChild(dialog)
  }

  setNote(text) {
    this.note.textContent = text
  }

  renderList() {
    this.list.replaceChildren()
    if (!this.entries.length) {
      this.list.appendChild(element("div", "lgav-ratio-empty", "The list is empty."))
    }
    for (const entry of this.entries) {
      const item = element("div", "lgav-ratio-item")
      item.appendChild(element("span", "name", entry.label))
      item.appendChild(element("span", "value", entry.value.toFixed(3)))
      item.appendChild(
        button("✕", `Remove ${entry.label}`, () => {
          this.entries = this.entries.filter((other) => other !== entry)
          this.setNote("")
          this.renderList()
        }),
      )
      this.list.appendChild(item)
    }
    // The node cannot choose from nothing.
    this.ok.disabled = !this.entries.length
  }

  add() {
    const tokens = this.input.value.split(/[\s,;]+/).filter(Boolean)
    if (!tokens.length) return
    const parsed = tokens.map(parseRatio)
    const bad = tokens.filter((_, i) => !parsed[i])
    if (bad.length) {
      this.setNote(`"${bad[0]}" is not a ratio — write W:H, e.g. 16:9`)
      return
    }
    const fresh = []
    for (const entry of parsed) {
      const known = [...this.entries, ...fresh].some((other) => other.label === entry.label)
      if (!known) fresh.push(entry)
    }
    if (!fresh.length) {
      this.setNote(`${parsed[0].label} is already in the list`)
      return
    }
    this.entries.push(...fresh)
    this.input.value = ""
    this.setNote("")
    this.renderList()
    this.list.scrollTop = this.list.scrollHeight
    this.input.focus()
  }

  reset() {
    this.entries = parseRatioList(commonRatios).entries
    this.setNote("")
    this.renderList()
    this.list.scrollTop = 0
  }

  accept() {
    if (!this.entries.length) return
    this.onAccept(this.entries.map((entry) => entry.label).join(", "))
    this.close()
  }

  close() {
    this.overlay.remove()
  }
}

class RatioRow {
  constructor(node) {
    this.node = node
    this.widget = node.widgets?.find((w) => w.name === "ratios")
    ensureStyle()
    this.root = element("div", "lgav-ratio-row")
    this.edit = button(
      "Edit ratios…",
      "Add or remove aspect ratios, or reset the list to the common ones",
      () => this.open(),
    )
    this.root.appendChild(this.edit)
    this.result = element("span", "lgav-ratio-result")
    this.result.title = "The input's size and the ratio chosen for it on the last run"
    this.root.appendChild(this.result)
    // A link can be made or cut without any callback reaching the row.
    this.root.addEventListener("pointerenter", () => this.refresh())
    this.refresh()
  }

  /** Fed by a link: the list on the widget is not the one the node will get. */
  linked() {
    const w = this.widget
    if (!w) return true
    if (w.type === "converted-widget") return true
    const slot = this.node.inputs?.find((i) => i.widget?.name === "ratios")
    return slot != null && slot.link != null
  }

  refresh() {
    this.edit.disabled = this.linked()
  }

  open() {
    if (this.linked()) return
    this.editor = new RatioEditor(this.widget.value, (text) => this.write(text))
  }

  write(text) {
    const w = this.widget
    if (w.value === text) return
    w.value = text
    w.callback?.(text)
    this.setResult("")
    this.node.graph?.setDirtyCanvas(true, true)
  }

  setResult(text) {
    this.result.textContent = text
  }
}

app.registerExtension({
  name: "LoadGifAsVideo.NearestAspectRatio.list",
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== NODE_NAME) return
    commonRatios = nodeData.input?.required?.ratios?.[1]?.default ?? ""
  },
  nodeCreated(node) {
    if (node.comfyClass !== NODE_NAME) return
    const row = new RatioRow(node)
    if (!row.widget) return
    node.lgavRatioRow = row

    const widget = node.addDOMWidget("ratio_tools", "LGAV_RATIO_TOOLS", row.root, {
      hideOnZoom: false,
      serialize: false,
      getMinHeight: () => ROW_HEIGHT,
      getMaxHeight: () => ROW_HEIGHT,
      getValue: () => "",
      setValue: () => {},
    })
    widget.serialize = false

    // Directly under `ratios`, above the `exact` toggle. Safe for saved
    // workflows: a `serialize === false` widget takes no slot in
    // `widgets_values` wherever it sits.
    const from = node.widgets.indexOf(widget)
    const after = node.widgets.indexOf(row.widget)
    if (from > after + 1) {
      node.widgets.splice(from, 1)
      node.widgets.splice(after + 1, 0, widget)
    }

    const onExecuted = node.onExecuted
    node.onExecuted = function (output) {
      const r = onExecuted?.apply(this, arguments)
      const text = output?.text
      row.setResult(Array.isArray(text) ? text.join("") : (text ?? ""))
      return r
    }
    const onConnectionsChange = node.onConnectionsChange
    node.onConnectionsChange = function () {
      const r = onConnectionsChange?.apply(this, arguments)
      row.refresh()
      return r
    }
    const onRemoved = node.onRemoved
    node.onRemoved = function () {
      row.editor?.close()
      return onRemoved?.apply(this, arguments)
    }

    requestAnimationFrame(() => {
      const [w, h] = node.computeSize()
      node.setSize([Math.max(node.size[0], w), Math.max(node.size[1], h)])
      node.graph?.setDirtyCanvas(true, true)
    })
  },
})
