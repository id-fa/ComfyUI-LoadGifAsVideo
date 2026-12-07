import { app } from "../../scripts/app.js"
import { api } from "../../scripts/api.js"

// The panel for `LoadVideoTrim`: a scrubbable preview of the chosen file, the
// frame range and crop box as draggable overlays, and the loop assist, which
// asks the server for frames that look like the one under the playhead.
//
// Everything the Python node reads is a plain widget (`file`, `start_frame`,
// `end_frame`, `crop_*`); the panel only drives them and reads them back, so
// typing a number into a widget and dragging a handle are the same operation.
// Panel-only state (playhead, search results, search settings) is kept in
// `node.properties.loop_assist`, which the workflow serializes but the prompt
// never sends.
//
// The file is previewed with a <video> element pointed at `/view`, which is
// what plays natively; a container the browser cannot decode (MKV, AVI...)
// fails that element's load, and the panel then shows server-rendered frames
// instead, with stepping but no playback. Frame numbers come from the server's
// index (`/loadgifasvideo/video/info`) and never from `video.duration`, which
// is approximate; the start/end thumbnails are server frames too, so what they
// show is exactly what the node will cut.

const NODE_CLASS = "LoadVideoTrim"
const PROP = "loop_assist"
const ROUTE = "/loadgifasvideo/video"
const ACCENT = "#38bdf8"
const MATCH = "#f59e0b"
const MIN_WIDTH = 620
const PANEL_MIN_HEIGHT = 585
const MAX_SPEED = 4 // mirrors MAX_SPEED in load_video_trim_node.py
const THUMB_SIZE = 256
const PREVIEW_SIZE = 768
const FINGERPRINT_SIZES = [16, 32, 48, 64, 96, 128, 192, 256, 384, 512, 640]
const FINGERPRINT_DEFAULT = 32
const METRICS = [
  ["pixels", "pixels"],
  ["motion", "motion-weighted"],
]
const HANDLE_GRAB = 8 // px either side of a range handle that grabs it
const TRACK_HEIGHT = 28
const WAVE_TRACK_HEIGHT = 64 // the track's height while it carries the waveform
const WAVE_BINS = 8192 // the route's maximum: a zoomed track spreads a fraction of them over its width
const ZOOM_STEP = 1.5 // per button press or Ctrl+wheel notch
const MIN_VIEW_FRAMES = 16 // the track never zooms in past this many frames across
const WAVE_COLOR = "#9aa4b1"

const MB = 1024 * 1024
const DEFAULT_UPLOAD_LIMIT_MB = 100 // ComfyUI's --max-upload-size default

// What to tell someone whose upload ran into ComfyUI's request size limit.
// `limit` is the server's own figure in bytes when the 413 carried one; `sure`
// is false when the limit is only the likely reason (the connection dropped).
function uploadLimitAdvice(file, limit, sure) {
  const mb = (n) => (n >= 10 * MB ? Math.round(n / MB) : (n / MB).toFixed(1))
  const cap = limit ? `${mb(limit)} MB` : `${DEFAULT_UPLOAD_LIMIT_MB} MB unless changed`
  return (
    `Upload failed: "${file.name}" (${mb(file.size)} MB) is ${sure ? "" : "probably "}over ComfyUI's upload limit (${cap}). ` +
    `Copy the file into ComfyUI's input folder and press R to refresh the file list, ` +
    `or restart ComfyUI with a higher --max-upload-size (in MB).`
  )
}

const ASPECTS = [
  ["Free", 0],
  ["Original", -1],
  ["1:1", 1],
  ["4:3", 4 / 3],
  ["3:4", 3 / 4],
  ["16:9", 16 / 9],
  ["9:16", 9 / 16],
  ["3:2", 3 / 2],
  ["2:3", 2 / 3],
  ["21:9", 21 / 9],
]

const STYLE = `
.lgav-root { display:flex; flex-direction:column; gap:5px; height:100%; box-sizing:border-box;
  padding:6px; font:12px/1.3 sans-serif; color:#ddd; background:#1b1b1b; border-radius:6px;
  overflow:hidden; outline:none; user-select:none; }
.lgav-root:focus-within { box-shadow: inset 0 0 0 1px ${ACCENT}55; }
.lgav-row { display:flex; align-items:center; gap:5px; flex-wrap:wrap; min-height:22px; flex-shrink:0; }
.lgav-row .lgav-grow { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.lgav-root button { background:#2e2e2e; color:#ddd; border:1px solid #444; border-radius:4px;
  padding:2px 7px; font:inherit; cursor:pointer; line-height:16px; white-space:nowrap; }
.lgav-root button:hover { background:#3a3a3a; }
.lgav-root button:disabled { opacity:.45; cursor:default; }
.lgav-root button.lgav-on { background:${ACCENT}; color:#000; border-color:${ACCENT}; }
.lgav-root input, .lgav-root select { background:#111; color:#ddd; border:1px solid #444; border-radius:3px;
  font:inherit; padding:1px 4px; height:20px; box-sizing:border-box; }
.lgav-root input[type=number] { width:62px; text-align:right; }
.lgav-root input.lgav-small { width:48px; }
.lgav-root input[type=range] { width:60px; padding:0; border:none; background:none; accent-color:${ACCENT}; cursor:pointer; }
.lgav-root input[type=range]:disabled { opacity:.45; cursor:default; }
.lgav-row .lgav-status.lgav-wrap { white-space:normal; overflow:visible; user-select:text; }
.lgav-muted { color:#888; }
.lgav-accent { color:${ACCENT}; }
.lgav-error { color:#ff6b6b; }
@keyframes lgav-spin { to { transform:rotate(360deg); } }
@keyframes lgav-slide { to { background-position:40px 0; } }
@keyframes lgav-pulse { 50% { border-color:${ACCENT}; box-shadow:0 0 6px ${ACCENT}88; } }
.lgav-spinner::before { content:""; display:inline-block; width:10px; height:10px; margin-right:6px;
  vertical-align:-1px; border-radius:50%; border:2px solid #555; border-top-color:${ACCENT};
  animation:lgav-spin .8s linear infinite; }
.lgav-progress { display:none; height:3px; border-radius:2px; flex-shrink:0;
  background:repeating-linear-gradient(90deg, ${ACCENT} 0 20px, ${ACCENT}33 20px 40px); background-size:40px 3px;
  animation:lgav-slide .7s linear infinite; }
.lgav-busy .lgav-progress { display:block; }
.lgav-busy .lgav-results { opacity:.4; pointer-events:none; }
.lgav-busy .lgav-status { color:${ACCENT}; }
.lgav-busy button.lgav-search { animation:lgav-pulse 1.2s ease-in-out infinite; }
.lgav-preview { position:relative; flex:1 1 0; min-height:100px; background:#000; border-radius:4px;
  overflow:hidden; display:flex; align-items:center; justify-content:center; }
.lgav-preview video, .lgav-preview img.lgav-still { max-width:100%; max-height:100%; width:100%; height:100%;
  object-fit:contain; display:block; }
.lgav-drop { position:absolute; inset:0; display:none; align-items:center; justify-content:center;
  background:${ACCENT}22; border:2px dashed ${ACCENT}; color:#fff; font-size:14px; pointer-events:none; }
.lgav-empty { position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
  color:#777; text-align:center; padding:12px; pointer-events:none; }
.lgav-crop { position:absolute; border:1px dashed ${ACCENT}; box-sizing:border-box; cursor:move;
  box-shadow:0 0 0 9999px rgba(0,0,0,.55); }
.lgav-crop .lgav-grid { position:absolute; pointer-events:none; border-color:rgba(255,255,255,.25); border-style:dashed; border-width:0; }
.lgav-handle { position:absolute; width:14px; height:14px; box-sizing:border-box; border:0 solid ${ACCENT}; }
.lgav-timeline { display:flex; flex-direction:column; gap:2px; flex-shrink:0; }
.lgav-ruler { position:relative; height:12px; font-size:10px; color:#999; }
.lgav-ruler span { position:absolute; top:0; transform:translateX(-50%); white-space:nowrap; }
.lgav-ruler span:first-child { transform:none; }
.lgav-ruler span:last-child { transform:translateX(-100%); }
.lgav-track { position:relative; height:${TRACK_HEIGHT}px; background:#0f0f0f; border-radius:4px; cursor:pointer;
  box-shadow:inset 0 1px 3px rgba(0,0,0,.6); overflow:hidden; touch-action:none; }
.lgav-track.lgav-waveon { height:${WAVE_TRACK_HEIGHT}px; }
.lgav-wave { position:absolute; inset:0; width:100%; height:100%; display:none; pointer-events:none; }
.lgav-waveon .lgav-wave { display:block; }
.lgav-wavenote { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); padding:3px 10px;
  font-size:14px; color:#fff; background:rgba(0,0,0,.7); border-radius:5px; white-space:nowrap; pointer-events:none; }
.lgav-wavenote:empty { display:none; }
/* The big notices: reading a file takes a full decode, and the one-line status was easy to miss. */
.lgav-loading { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); display:none; z-index:2;
  max-width:90%; box-sizing:border-box; padding:10px 18px; font-size:16px; color:#fff; background:rgba(0,0,0,.78);
  border-radius:8px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; pointer-events:none; }
.lgav-loading.lgav-spinner::before, .lgav-wavenote.lgav-spinner::before { width:13px; height:13px; margin-right:8px; vertical-align:-2px; }
.lgav-lane { position:absolute; top:0; bottom:0; left:0; width:100%; pointer-events:none; }
.lgav-scroll { position:relative; height:8px; background:#0f0f0f; border-radius:4px; touch-action:none; }
.lgav-thumb-bar { position:absolute; top:1px; bottom:1px; min-width:8px; background:#333; border-radius:3px; pointer-events:none; }
.lgav-scroll.lgav-zoomed { cursor:grab; }
.lgav-scroll.lgav-zoomed .lgav-thumb-bar { background:${ACCENT}; }
.lgav-fill { position:absolute; top:0; bottom:0; background:${ACCENT}33; pointer-events:none; }
.lgav-marker { position:absolute; top:0; bottom:0; width:2px; margin-left:-1px; background:${MATCH}; opacity:.85; pointer-events:none; }
.lgav-marker.lgav-query { background:#fff; }
.lgav-rhandle { position:absolute; top:0; bottom:0; width:6px; margin-left:-3px; background:${ACCENT}; pointer-events:none;
  box-shadow:0 0 3px #000; }
.lgav-playhead { position:absolute; top:0; bottom:0; width:2px; margin-left:-1px; background:#ff4d4d; pointer-events:none; }
.lgav-playhead::before { content:""; position:absolute; top:0; left:-4px; border:5px solid transparent; border-top-color:#ff4d4d; }
.lgav-results { max-height:132px; min-height:22px; flex-shrink:0; overflow-y:auto; background:#111; border:1px solid #333; border-radius:4px;
  padding:2px; display:flex; flex-direction:column; gap:1px; transition:opacity .2s; }
.lgav-res { display:flex; align-items:center; gap:6px; padding:1px 4px; border-radius:3px; cursor:pointer; font-size:13px; }
.lgav-res:hover { background:#222; }
.lgav-res.lgav-sel { background:${ACCENT}33; }
.lgav-res.lgav-qrow { border-left:3px solid #fff; padding-left:3px; margin-bottom:2px; }
.lgav-res.lgav-nrow { opacity:.55; }
.lgav-marker.lgav-near { opacity:.35; }
.lgav-res.lgav-qrow .lgav-accent { color:#fff; }
.lgav-res .lgav-grow { flex:1; }
.lgav-res button { padding:0 5px; line-height:16px; }
.lgav-thumbs { display:flex; gap:6px; flex-shrink:0; }
.lgav-thumb { flex:1 1 0; min-width:0; display:flex; flex-direction:column; gap:2px; align-items:stretch; }
.lgav-thumb .lgav-img { height:80px; background:#000; border-radius:3px; display:flex; align-items:center; justify-content:center; overflow:hidden; }
.lgav-thumb img { max-width:100%; max-height:100%; object-fit:contain; }
.lgav-thumb .lgav-cap { font-size:13px; text-align:center; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
`

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v
    else if (k === "style") Object.assign(node.style, v)
    else if (k === "text") node.textContent = v
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v)
    else if (v !== undefined) node.setAttribute(k, v)
  }
  for (const c of children) if (c) node.appendChild(c)
  return node
}

function ensureStyle() {
  if (document.getElementById("lgav-trim-style")) return
  document.head.appendChild(el("style", { id: "lgav-trim-style", text: STYLE }))
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

function fmtTime(seconds) {
  if (!isFinite(seconds)) return "0:00.00"
  const m = Math.floor(seconds / 60)
  const s = seconds - m * 60
  return `${m}:${s.toFixed(2).padStart(5, "0")}`
}

// Python's round(): half to even, so the frame count shown matches the node's.
function roundHalfEven(v) {
  const f = Math.floor(v)
  const d = v - f
  if (d > 0.5) return f + 1
  if (d < 0.5) return f
  return f % 2 === 0 ? f : f + 1
}

function splitName(name) {
  const i = name.lastIndexOf("/")
  return i < 0 ? ["", name] : [name.slice(0, i), name.slice(i + 1)]
}

class TrimPanel {
  constructor(node) {
    this.node = node
    this.widgets = {}
    for (const name of ["file", "start_frame", "end_frame", "crop_x", "crop_y", "crop_w", "crop_h", "speed"]) {
      this.widgets[name] = node.widgets?.find((w) => w.name === name)
    }
    this.info = null
    this.frame = 0
    this.playing = false
    this.imageMode = false
    this.cropOn = false
    this.waveOn = false
    this.zoom = 1 // track zoom; with `viewStart` it is the visible span, never saved
    this.viewStart = 0 // frame at the track's left edge
    this.soundOn = false
    this.volume = 1 // preview only; the node's audio output is never scaled
    this.wave = null // { key, data | error } for the file the waveform was asked for
    this.aspect = 0
    this.results = null
    this.query = null
    this.selected = null
    this.matchFrames = 1
    this.similarity = 98
    this.fingerprint = FINGERPRINT_DEFAULT
    this.rangeOnly = false
    this.cropOnly = true
    this.metric = "pixels"
    this.blur = 0
    this.busy = false
    this.busyTimer = null
    this.configuring = false
    this.loadedFile = null
    this.raf = null
    this.saveTimer = null
    this.thumbTimer = null
    this.abort = null

    this.build()
    this.hookWidgets()
    this.refreshAll()
  }

  // ---- widgets --------------------------------------------------------------

  wv(name) {
    const w = this.widgets[name]
    const v = w ? Number(w.value) : 0
    return isFinite(v) ? v : 0
  }

  setW(name, value) {
    const w = this.widgets[name]
    if (!w) return
    if (w.value === value) return
    w.value = value
    this.node.graph?.setDirtyCanvas(true, true)
  }

  get file() {
    const w = this.widgets.file
    return w && typeof w.value === "string" ? w.value : ""
  }

  get frames() {
    return this.info?.frames ?? 0
  }

  get fps() {
    return this.info?.fps > 0 ? this.info.fps : 1
  }

  // The effective range: `end_frame` is exclusive and 0 means the end of the file.
  get start() {
    return clamp(Math.round(this.wv("start_frame")), 0, Math.max(0, this.frames - 1))
  }

  get end() {
    const n = this.frames
    const e = Math.round(this.wv("end_frame"))
    return e <= 0 || e > n ? n : e
  }

  // The `speed` widget's value; a node saved before the widget existed has none, which is 1.
  get speed() {
    const w = this.widgets.speed
    if (!w) return 1
    const v = Number(w.value)
    return isFinite(v) ? clamp(v, -MAX_SPEED, MAX_SPEED) : 1
  }

  hookWidgets() {
    const hook = (name, fn) => {
      const w = this.widgets[name]
      if (!w) return
      const orig = w.callback
      w.callback = (...args) => {
        const r = orig?.apply(w, args)
        fn()
        return r
      }
    }
    hook("file", () => this.onFileChanged(!this.configuring))
    for (const name of ["start_frame", "end_frame"]) hook(name, () => this.onRangeChanged())
    for (const name of ["crop_x", "crop_y", "crop_w", "crop_h"]) hook(name, () => this.refreshCrop())
    hook("speed", () => this.onSpeedChanged())
  }

  // The preview plays at |speed| so the slider can be judged by eye; the
  // browser cannot play backwards, so a negative speed previews forwards and
  // the range label says "reversed". The node bakes the real thing.
  onSpeedChanged() {
    const rate = clamp(Math.abs(this.speed) || 1, 0.0625, 16)
    const v = this.ui.video
    v.defaultPlaybackRate = rate
    try {
      v.playbackRate = rate
    } catch {}
    this.refreshRange()
  }

  // ---- persistence ---------------------------------------------------------

  // Scrubbing calls this per frame, so the write is debounced; anything that
  // changes the search state writes at once with `saveNow`.
  save() {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.saveNow(), 150)
  }

  saveNow() {
    clearTimeout(this.saveTimer)
    this.node.properties ??= {}
    this.node.properties[PROP] = {
      frame: this.frame,
      query: this.query,
      results: this.results,
      matchFrames: this.matchFrames,
      similarity: this.similarity,
      fingerprint: this.fingerprint,
      rangeOnly: this.rangeOnly,
      cropOnly: this.cropOnly,
      metric: this.metric,
      blur: this.blur,
      cropOn: this.cropOn,
      waveOn: this.waveOn,
      soundOn: this.soundOn,
      volume: this.volume,
      aspect: this.aspect,
    }
  }

  restore() {
    const p = this.node.properties?.[PROP]
    if (!p || typeof p !== "object") return
    this.frame = Number(p.frame) || 0
    this.query = p.query == null ? null : Number(p.query)
    this.results = p.results && Array.isArray(p.results.matches) ? p.results : null
    this.matchFrames = clamp(Math.round(Number(p.matchFrames) || 1), 1, 16)
    this.similarity = clamp(Number(p.similarity) || 98, 0, 100)
    this.fingerprint = FINGERPRINT_SIZES.includes(Number(p.fingerprint)) ? Number(p.fingerprint) : FINGERPRINT_DEFAULT
    this.ui.fingerprint.value = String(this.fingerprint)
    this.rangeOnly = !!p.rangeOnly
    this.ui.rangeOnly.checked = this.rangeOnly
    this.cropOnly = p.cropOnly == null ? true : !!p.cropOnly
    this.ui.cropOnly.checked = this.cropOnly
    this.metric = METRICS.some(([v]) => v === p.metric) ? p.metric : "pixels"
    this.ui.metric.value = this.metric
    this.blur = clamp(Math.round(Number(p.blur) || 0), 0, 4)
    this.ui.blur.value = this.blur
    this.cropOn = !!p.cropOn
    this.waveOn = !!p.waveOn
    this.soundOn = !!p.soundOn
    this.ui.video.muted = !this.soundOn
    this.volume = p.volume == null ? 1 : clamp(Number(p.volume) || 0, 0, 1)
    this.ui.video.volume = this.volume
    this.ui.volume.value = String(Math.round(this.volume * 100))
    this.aspect = Number(p.aspect) || 0
    this.ui.matchFrames.value = this.matchFrames
    this.ui.similarity.value = this.similarity
    this.ui.aspect.value = String(this.aspect)
  }

  // ---- DOM -----------------------------------------------------------------

  build() {
    ensureStyle()
    const ui = (this.ui = {})
    const root = (this.root = el("div", { class: "lgav-root", tabindex: "0" }))
    root.addEventListener("keydown", (e) => this.onKey(e))
    root.addEventListener("pointerdown", () => root.focus({ preventScroll: true }))
    // Wheel events are claimed in the capture phase on the document: both node
    // UIs wrap a DOM widget in a container that captures `wheel` and forwards it
    // to the canvas as a zoom before the widget's own listeners ever run. The
    // document's capture listener fires before that container's, so the track
    // can scrub and the results list can scroll; everything else is left to
    // the canvas, so the graph still zooms over the rest of the panel.
    this.onWheelCapture = (e) => {
      if (ui.track.contains(e.target)) {
        if (!this.info || !e.deltaY) return
        e.preventDefault()
        e.stopPropagation()
        if (e.ctrlKey || e.metaKey) {
          // Zoom about the frame under the pointer, which stays where it is.
          const r = ui.track.getBoundingClientRect()
          const frac = clamp((e.clientX - r.left) / r.width, 0, 1)
          this.zoomAt(e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, this.viewStart + frac * this.viewSpan, frac)
          return
        }
        if (this.playing) this.pause()
        this.seek(this.frame + Math.sign(e.deltaY) * (e.shiftKey ? 10 : 1))
      } else if (ui.scroll.contains(e.target)) {
        if (!this.info || this.zoom <= 1 || !e.deltaY) return
        e.preventDefault()
        e.stopPropagation()
        this.setView(this.zoom, this.viewStart + Math.sign(e.deltaY) * this.viewSpan * 0.1)
      } else if (ui.results.contains(e.target) && ui.results.scrollHeight > ui.results.clientHeight) {
        e.stopPropagation()
      }
    }
    document.addEventListener("wheel", this.onWheelCapture, { capture: true, passive: false })

    // Toolbar
    ui.fileInput = el("input", {
      type: "file",
      accept: "video/*,.mkv,.avi,.mov,.m4v,.webm,.mp4,.wmv,.flv,.mpg,.mpeg,.ts,.m2ts",
      style: { display: "none" },
      onchange: (e) => {
        const f = e.target.files?.[0]
        if (f) this.upload(f)
        e.target.value = ""
      },
    })
    ui.upload = el("button", { text: "Upload", title: "Upload a video to the input directory", onclick: () => ui.fileInput.click() })
    // Basis 0, not the text's own width: the row wraps on the sum of its items'
    // bases, and the info line is the one item that can simply be cut short.
    ui.info = el("span", { class: "lgav-grow lgav-muted", style: { flex: "1 1 0" }, text: "No file" })
    // Sound and volume sit in the toolbar: the transport row has no room left
    // at the node's minimum width. The preview is muted until asked: a node that makes noise the moment
    // Space is pressed is a surprise. Playback always starts from a click or a
    // key, so the browser's autoplay rule never blocks the unmuted case.
    ui.sound = el("button", { text: "🔇", onclick: () => this.toggleSound() })
    ui.volume = el("input", { type: "range", min: "0", max: "100", step: "1", value: "100" })
    // Moving the slider is asking to hear something, so it also unmutes.
    ui.volume.addEventListener("input", () => {
      this.volume = clamp(Number(ui.volume.value) / 100, 0, 1)
      this.ui.video.volume = this.volume
      if (!this.soundOn && this.volume > 0) this.toggleSound()
      else this.refreshTransport()
      this.save()
    })
    ui.volume.addEventListener("keydown", (e) => e.stopPropagation())
    ui.volume.addEventListener("pointerdown", (e) => e.stopPropagation())
    ui.waveBtn = el("button", {
      text: "Wave",
      title: "Show the audio waveform on the timeline (scaled to the file's loudest peak)",
      onclick: () => this.toggleWave(),
    })
    ui.cropBtn = el("button", { text: "Crop", title: "Show the crop box on the preview", onclick: () => this.toggleCrop() })
    ui.aspect = el("select", { title: "Lock the crop box to an aspect ratio" })
    for (const [label, v] of ASPECTS) ui.aspect.appendChild(el("option", { value: String(v), text: label }))
    ui.aspect.addEventListener("change", () => {
      this.aspect = Number(ui.aspect.value)
      this.applyAspect()
      this.save()
    })
    ui.cropW = el("input", { class: "lgav-small", type: "text", title: "Crop width in pixels" })
    ui.cropH = el("input", { class: "lgav-small", type: "text", title: "Crop height in pixels" })
    const onSize = (isW) => () => this.setCropSize(isW)
    for (const [inp, isW] of [[ui.cropW, true], [ui.cropH, false]]) {
      inp.addEventListener("change", onSize(isW))
      inp.addEventListener("keydown", (e) => {
        e.stopPropagation()
        if (e.key === "Enter") onSize(isW)()
      })
    }
    ui.cropClear = el("button", { text: "Clear", title: "Remove the crop", onclick: () => this.clearCrop() })
    ui.cropTools = el("div", { class: "lgav-row", style: { display: "none", gap: "3px" } }, [
      ui.aspect,
      ui.cropW,
      el("span", { class: "lgav-muted", text: "×" }),
      ui.cropH,
      ui.cropClear,
    ])
    root.appendChild(el("div", { class: "lgav-row" }, [ui.upload, ui.fileInput, ui.info, ui.cropTools, ui.sound, ui.volume, ui.waveBtn, ui.cropBtn]))

    // Preview
    ui.video = el("video", { preload: "metadata", playsinline: "", muted: "" })
    ui.video.muted = true
    ui.video.loop = false
    ui.video.addEventListener("error", () => this.onVideoError())
    ui.video.addEventListener("loadedmetadata", () => this.refreshCrop())
    ui.still = el("img", { class: "lgav-still", style: { display: "none" }, draggable: "false" })
    ui.empty = el("div", { class: "lgav-empty", text: "Choose or drop a video file" })
    ui.drop = el("div", { class: "lgav-drop", text: "Drop to upload" })
    ui.crop = this.buildCropBox()
    ui.loading = el("div", { class: "lgav-loading lgav-spinner" })
    ui.preview = el("div", { class: "lgav-preview" }, [ui.video, ui.still, ui.empty, ui.crop, ui.drop, ui.loading])
    this.bindDrop(ui.preview)
    root.appendChild(ui.preview)
    this.resizeObserver = new ResizeObserver(() => {
      this.refreshCrop()
      this.drawWave()
    })
    this.resizeObserver.observe(ui.preview)

    // Transport
    ui.play = el("button", { text: "▶", title: "Play / pause the range (Space)", onclick: () => this.togglePlay() })
    ui.frameInput = el("input", { type: "number", min: "0", step: "1", title: "Playhead frame" })
    ui.frameInput.addEventListener("change", () => this.seek(Number(ui.frameInput.value) || 0))
    ui.frameInput.addEventListener("keydown", (e) => e.stopPropagation())
    ui.time = el("span", { class: "lgav-muted", text: "" })
    ui.setStart = el("button", { text: "Set start", title: "start_frame = playhead ([)", onclick: () => this.setStart(this.frame) })
    ui.setEnd = el("button", { text: "Set end", title: "end_frame = playhead (]); the range stops before this frame", onclick: () => this.setEnd(this.frame) })
    const step = (d, title) => el("button", { text: `${d > 0 ? "+" : ""}${d}f`, title, onclick: () => this.seek(this.frame + d) })
    ui.zoomOut = el("button", { text: "−", title: "Zoom the timeline out (Ctrl+wheel over the bar)", onclick: () => this.zoomStep(1 / ZOOM_STEP) })
    ui.zoomIn = el("button", { text: "+", title: "Zoom the timeline in around the playhead (Ctrl+wheel over the bar zooms around the pointer)", onclick: () => this.zoomStep(ZOOM_STEP) })
    ui.zoomAll = el("button", { text: "All", title: "Show the whole file", onclick: () => this.setView(1, 0) })
    ui.zoomRange = el("button", { text: "Range", title: "Zoom the timeline to the start_frame..end_frame range", onclick: () => this.zoomToRange() })
    ui.zoomLabel = el("span", { class: "lgav-muted", text: "×1", style: { minWidth: "26px", textAlign: "center" } })
    // Seconds are converted at the file's fps on each click, at least one frame.
    const stepSec = (s) =>
      el("button", {
        text: `${s > 0 ? "+" : ""}${s}s`,
        title: `${s > 0 ? "Forward" : "Back"} ${Math.abs(s)} second${Math.abs(s) === 1 ? "" : "s"}`,
        onclick: () => this.seek(this.frame + Math.sign(s) * Math.max(1, Math.round(Math.abs(s) * this.fps))),
      })
    // Two rows: with the second steps in it, one row wraps at MIN_WIDTH.
    root.appendChild(
      el("div", { class: "lgav-row" }, [
        el("button", { text: "|◀", title: "Go to start_frame (Home)", onclick: () => this.seek(this.start) }),
        stepSec(-5),
        stepSec(-1),
        step(-10, "Back 10 frames (Shift+←)"),
        step(-1, "Back one frame (←)"),
        ui.play,
        step(1, "Forward one frame (→)"),
        step(10, "Forward 10 frames (Shift+→)"),
        stepSec(1),
        stepSec(5),
        el("button", { text: "▶|", title: "Go to end_frame (End)", onclick: () => this.seek(this.end - 1) }),
      ])
    )
    root.appendChild(
      el("div", { class: "lgav-row" }, [
        ui.frameInput,
        ui.time,
        el("span", { class: "lgav-grow" }),
        el("span", { class: "lgav-muted", text: "Zoom" }),
        ui.zoomOut,
        ui.zoomLabel,
        ui.zoomIn,
        ui.zoomAll,
        ui.zoomRange,
        ui.setStart,
        ui.setEnd,
      ])
    )

    // Timeline
    ui.ruler = el("div", { class: "lgav-ruler" })
    ui.markers = el("div")
    ui.fill = el("div", { class: "lgav-fill" })
    ui.hStart = el("div", { class: "lgav-rhandle" })
    ui.hEnd = el("div", { class: "lgav-rhandle" })
    ui.playhead = el("div", { class: "lgav-playhead" })
    // The waveform is the track's own background rather than a strip of its
    // own: it then shares the track's frame-to-pixel mapping, and the range
    // band, the handles, the playhead and the wheel all work across it.
    ui.wave = el("canvas", { class: "lgav-wave" })
    ui.waveNote = el("span", { class: "lgav-wavenote" })
    // Zooming widens the lane, not the track: everything on it is placed in
    // percent of the whole file, so only the lane's width and offset change.
    // The waveform canvas stays the size of the track and draws the visible part.
    ui.lane = el("div", { class: "lgav-lane" }, [ui.fill, ui.markers, ui.hStart, ui.hEnd, ui.playhead])
    ui.track = el("div", { class: "lgav-track", title: "Click or drag to scrub; mouse wheel steps one frame (Shift: ten), Ctrl+wheel zooms" }, [ui.wave, ui.lane, ui.waveNote])
    this.bindTrack(ui.track)
    ui.thumbBar = el("div", { class: "lgav-thumb-bar" })
    ui.scroll = el("div", { class: "lgav-scroll", title: "The part of the file the zoomed bar shows; drag or use the wheel to move it" }, [ui.thumbBar])
    this.bindScroll(ui.scroll)
    this.resizeObserver.observe(ui.track)
    ui.rangeLabel = el("div", { class: "lgav-row lgav-muted", style: { minHeight: "16px" } })
    root.appendChild(el("div", { class: "lgav-timeline" }, [ui.ruler, ui.track, ui.scroll, ui.rangeLabel]))

    // Loop assist
    ui.matchFrames = el("input", {
      type: "number",
      min: "1",
      max: "16",
      step: "1",
      value: "1",
      title: "Consecutive frames that must all match (1 = the frame alone). 2–3 also checks that the motion continues the same way, but real footage rarely matches that long.",
    })
    ui.similarity = el("input", {
      type: "number",
      min: "0",
      max: "100",
      step: "0.01",
      value: "98",
      title: "Similarity threshold in percent. 100 is identical; a re-encode of the same frame scores about 99.5, neighbouring frames of slow motion about 98–99.",
    })
    for (const inp of [ui.matchFrames, ui.similarity]) {
      inp.addEventListener("keydown", (e) => e.stopPropagation())
      inp.addEventListener("change", () => {
        this.matchFrames = clamp(Math.round(Number(ui.matchFrames.value) || 1), 1, 16)
        this.similarity = clamp(Number(ui.similarity.value) || 0, 0, 100)
        ui.matchFrames.value = this.matchFrames
        ui.similarity.value = this.similarity
        this.saveNow()
      })
    }
    ui.fingerprint = el("select", {
      title:
        "Fingerprint grid used to compare frames. Each frame is averaged down to this many cells per side before comparing, so motion finer than a cell is invisible at 32; raise it when a visible movement is not telling frames apart. The first search at a new size re-reads the whole file (and uses proportionally more memory).",
    })
    for (const s of FINGERPRINT_SIZES) ui.fingerprint.appendChild(el("option", { value: String(s), text: `${s}×${s}` }))
    ui.fingerprint.value = String(FINGERPRINT_DEFAULT)
    ui.fingerprint.addEventListener("change", () => {
      this.fingerprint = Number(ui.fingerprint.value) || FINGERPRINT_DEFAULT
      this.saveNow()
    })
    ui.rangeOnly = el("input", { type: "checkbox", id: `lgav-range-${this.node.id}` })
    ui.rangeOnly.addEventListener("change", () => {
      this.rangeOnly = ui.rangeOnly.checked
      this.saveNow()
    })
    ui.rangeOnlyLabel = el("label", {
      for: ui.rangeOnly.id,
      class: "lgav-muted",
      style: { display: "inline-flex", alignItems: "center", gap: "3px", cursor: "pointer" },
      title:
        "Search only the frames between start_frame and end_frame, and fingerprint only those. Memory then depends on the range length instead of the file, so the fine grids (256 and up) become affordable: pick the rough range first, then search within it.",
    }, [ui.rangeOnly, el("span", { text: "range only" })])
    ui.cropOnly = el("input", { type: "checkbox", id: `lgav-crop-${this.node.id}` })
    ui.cropOnly.checked = true
    ui.cropOnly.addEventListener("change", () => {
      this.cropOnly = ui.cropOnly.checked
      this.saveNow()
    })
    ui.cropOnlyLabel = el("label", {
      for: ui.cropOnly.id,
      class: "lgav-muted",
      style: { display: "inline-flex", alignItems: "center", gap: "3px", cursor: "pointer" },
      title:
        "Compare only what is inside the crop box (when one is set). The subject then fills the whole grid instead of sharing it with the background, so the same grid resolves finer movement. Does nothing without a crop.",
    }, [ui.cropOnly, el("span", { text: "crop only" })])
    ui.metric = el("select", {
      title:
        "pixels: plain average difference over the grid — the background dominates when the subject is small.\nmotion-weighted: every cell is weighted by how much it changes across the searched frames, so still background counts for nothing and the moving subject carries the comparison. Scores run lower than with pixels; lower the similarity threshold to match.",
    })
    for (const [v, label] of METRICS) ui.metric.appendChild(el("option", { value: v, text: label }))
    ui.metric.addEventListener("change", () => {
      this.metric = ui.metric.value
      this.saveNow()
    })
    ui.blur = el("input", {
      type: "number",
      min: "0",
      max: "4",
      step: "1",
      value: "0",
      class: "lgav-small",
      title: "Box blur, in grid cells, applied to the fingerprints before comparing. 1–2 takes the edge off codec noise and grain on fine grids; 0 is off.",
    })
    ui.blur.addEventListener("keydown", (e) => e.stopPropagation())
    ui.blur.addEventListener("change", () => {
      this.blur = clamp(Math.round(Number(ui.blur.value) || 0), 0, 4)
      ui.blur.value = this.blur
      this.saveNow()
    })
    ui.search = el("button", { class: "lgav-search", text: "Find similar", title: "List frames that look like the frame under the playhead", onclick: () => this.search() })
    ui.status = el("span", { class: "lgav-grow lgav-muted lgav-status", text: "" })
    root.appendChild(
      el("div", { class: "lgav-row" }, [
        el("span", { class: "lgav-accent", text: "Loop assist" }),
        el("span", { class: "lgav-muted", text: "frames" }),
        ui.matchFrames,
        el("span", { class: "lgav-muted", text: "similarity %" }),
        ui.similarity,
        el("span", { class: "lgav-muted", text: "grid" }),
        ui.fingerprint,
        el("span", { class: "lgav-muted", text: "metric" }),
        ui.metric,
        el("span", { class: "lgav-muted", text: "blur" }),
        ui.blur,
      ])
    )
    root.appendChild(
      el("div", { class: "lgav-row" }, [
        ui.rangeOnlyLabel,
        ui.cropOnlyLabel,
        ui.search,
        ui.status,
      ])
    )
    // An indeterminate bar while the search runs: the request is one round trip
    // and the server reports nothing in between, so this (with the spinner,
    // the dimmed list and the elapsed seconds) is what says "still working".
    ui.progress = el("div", { class: "lgav-progress" })
    root.appendChild(ui.progress)
    ui.results = el("div", { class: "lgav-results" })
    root.appendChild(ui.results)

    // Thumbnails
    ui.thumbStart = this.buildThumb("Start")
    ui.thumbEnd = this.buildThumb("End")
    root.appendChild(el("div", { class: "lgav-thumbs" }, [ui.thumbStart.box, ui.thumbEnd.box]))
  }

  buildThumb(label) {
    const img = el("img", { draggable: "false" })
    const cap = el("div", { class: "lgav-cap", text: label })
    const box = el("div", { class: "lgav-thumb" }, [el("div", { class: "lgav-img" }, [img]), cap])
    return { box, img, cap }
  }

  buildCropBox() {
    const box = el("div", { class: "lgav-crop", style: { display: "none" } })
    for (const p of [33.33, 66.67]) {
      box.appendChild(el("div", { class: "lgav-grid", style: { left: `${p}%`, top: 0, bottom: 0, borderLeftWidth: "1px" } }))
      box.appendChild(el("div", { class: "lgav-grid", style: { top: `${p}%`, left: 0, right: 0, borderTopWidth: "1px" } }))
    }
    const handles = {
      tl: [{ top: "-2px", left: "-2px" }, { borderTopWidth: "4px", borderLeftWidth: "4px" }, "nwse-resize"],
      tr: [{ top: "-2px", right: "-2px" }, { borderTopWidth: "4px", borderRightWidth: "4px" }, "nesw-resize"],
      bl: [{ bottom: "-2px", left: "-2px" }, { borderBottomWidth: "4px", borderLeftWidth: "4px" }, "nesw-resize"],
      br: [{ bottom: "-2px", right: "-2px" }, { borderBottomWidth: "4px", borderRightWidth: "4px" }, "nwse-resize"],
      t: [{ top: "-2px", left: "50%", marginLeft: "-7px" }, { borderTopWidth: "4px" }, "ns-resize"],
      b: [{ bottom: "-2px", left: "50%", marginLeft: "-7px" }, { borderBottomWidth: "4px" }, "ns-resize"],
      l: [{ left: "-2px", top: "50%", marginTop: "-7px" }, { borderLeftWidth: "4px" }, "ew-resize"],
      r: [{ right: "-2px", top: "50%", marginTop: "-7px" }, { borderRightWidth: "4px" }, "ew-resize"],
    }
    for (const [key, [pos, border, cursor]] of Object.entries(handles)) {
      const h = el("div", { class: "lgav-handle", style: { ...pos, ...border, cursor } })
      h.addEventListener("pointerdown", (e) => this.cropDown(e, key))
      box.appendChild(h)
    }
    box.addEventListener("pointerdown", (e) => {
      if (e.target === box) this.cropDown(e, "move")
    })
    return box
  }

  bindDrop(target) {
    let depth = 0
    const isVideo = (f) => f && (f.type.startsWith("video/") || /\.(mp4|webm|mkv|avi|mov|m4v|wmv|flv|mpg|mpeg|ts|m2ts)$/i.test(f.name))
    target.addEventListener("dragenter", (e) => {
      if (!e.dataTransfer?.types?.includes("Files")) return
      e.preventDefault()
      e.stopPropagation()
      if (++depth === 1) this.ui.drop.style.display = "flex"
    })
    target.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types?.includes("Files")) return
      e.preventDefault()
      e.stopPropagation()
    })
    target.addEventListener("dragleave", (e) => {
      e.stopPropagation()
      if (--depth <= 0) {
        depth = 0
        this.ui.drop.style.display = "none"
      }
    })
    target.addEventListener("drop", (e) => {
      depth = 0
      this.ui.drop.style.display = "none"
      const f = e.dataTransfer?.files?.[0]
      if (!isVideo(f)) return
      e.preventDefault()
      e.stopPropagation()
      this.upload(f)
    })
  }

  // ---- file ----------------------------------------------------------------

  async upload(file) {
    const ui = this.ui
    ui.upload.disabled = true
    ui.upload.textContent = "Uploading…"
    try {
      const body = new FormData()
      body.append("image", file)
      let resp
      try {
        resp = await api.fetchApi("/upload/image", { method: "POST", body })
      } catch (err) {
        // The server answers 413 without reading the rest of the body, and a
        // browser still sending it can report that as a dropped connection
        // instead of a response. Past the default limit that is the likely cause.
        if (file.size > DEFAULT_UPLOAD_LIMIT_MB * MB) err.advice = uploadLimitAdvice(file, 0, false)
        throw err
      }
      if (resp.status === 413) {
        // aiohttp: "Maximum request body size N exceeded, actual body size M"
        const text = await resp.text().catch(() => "")
        const limit = Number(/Maximum request body size (\d+)/.exec(text)?.[1]) || 0
        const err = new Error("413 Request Entity Too Large")
        err.advice = uploadLimitAdvice(file, limit, true)
        throw err
      }
      if (resp.status !== 200) throw new Error(`${resp.status} ${resp.statusText}`)
      const data = await resp.json()
      const name = data.subfolder ? `${data.subfolder}/${data.name}` : data.name
      const w = this.widgets.file
      if (w) {
        const values = w.options?.values
        if (Array.isArray(values) && !values.includes(name)) values.push(name)
        w.value = name
        w.callback?.(name)
        this.node.graph?.setDirtyCanvas(true, true)
      }
    } catch (err) {
      console.error("[LoadVideoTrim] upload failed", err)
      if (err.advice) this.setStatus(err.advice, true, true)
      else this.setStatus(`Upload failed: ${err.message || err}`, true)
    } finally {
      ui.upload.disabled = false
      ui.upload.textContent = "Upload"
    }
  }

  onFileChanged(reset) {
    const name = this.file
    if (reset) {
      this.pause()
      for (const k of ["start_frame", "end_frame", "crop_x", "crop_y", "crop_w", "crop_h"]) this.setW(k, 0)
      this.frame = 0
      this.query = null
      this.results = null
      this.selected = null
      this.saveNow()
    }
    if (name === this.loadedFile && this.info) {
      this.refreshAll()
      return
    }
    this.loadedFile = name
    this.info = null
    this.wave = null
    this.zoom = 1
    this.viewStart = 0
    this.imageMode = false
    if (this.busy) this.setBusy(false)
    this.abort?.abort()
    this.abort = null
    const ui = this.ui
    ui.still.style.display = "none"
    ui.video.style.display = ""
    ui.video.removeAttribute("src")
    ui.video.load()
    this.renderResults()
    this.setLoading("")
    if (!name) {
      ui.empty.style.display = "flex"
      ui.info.textContent = "No file"
      this.refreshAll()
      return
    }
    ui.empty.style.display = "none"
    ui.video.src = this.viewURL(name)
    ui.info.textContent = `${name} — indexing…`
    ui.info.classList.add("lgav-spinner")
    this.setLoading(`Reading ${splitName(name)[1]}… indexing frames`)
    this.fetchInfo(name)
  }

  // The notice over the preview while a file is being indexed; "" hides it.
  setLoading(text) {
    this.ui.loading.textContent = text
    this.ui.loading.style.display = text ? "block" : "none"
  }

  async fetchInfo(name) {
    const ctrl = (this.abort = new AbortController())
    try {
      const resp = await api.fetchApi(`${ROUTE}/info?file=${encodeURIComponent(name)}`, { signal: ctrl.signal })
      const data = await resp.json()
      if (ctrl.signal.aborted || name !== this.loadedFile) return
      this.ui.info.classList.remove("lgav-spinner")
      this.setLoading("")
      if (!resp.ok) throw new Error(data.error || resp.statusText)
      this.info = data
      this.frame = clamp(this.frame, 0, data.frames - 1)
      const [, base] = splitName(name)
      const seconds = data.frames / (data.fps || 1)
      this.ui.info.textContent = `${base} — ${data.width}×${data.height}, ${data.frames} frames, ${(+data.fps.toFixed(3))} fps, ${seconds.toFixed(2)} s`
      this.ui.info.title = name
      this.refreshAll()
      this.seek(this.frame, true)
    } catch (err) {
      if (ctrl.signal.aborted) return
      console.error("[LoadVideoTrim] info failed", err)
      this.ui.info.classList.remove("lgav-spinner")
      this.setLoading("")
      this.ui.info.textContent = `${name} — ${err.message || err}`
      this.ui.info.classList.add("lgav-error")
      setTimeout(() => this.ui.info.classList.remove("lgav-error"), 4000)
    }
  }

  onVideoError() {
    // The browser cannot play this container; fall back to server-rendered frames.
    if (!this.file) return
    this.imageMode = true
    this.pause()
    this.ui.video.style.display = "none"
    this.ui.still.style.display = ""
    this.seek(this.frame, true)
    this.refreshTransport()
  }

  viewURL(name) {
    const [subfolder, base] = splitName(name)
    return api.apiURL(`/view?filename=${encodeURIComponent(base)}&type=input&subfolder=${encodeURIComponent(subfolder)}`)
  }

  frameURL(frame, size, crop = null) {
    const v = this.info?.key ? `&v=${encodeURIComponent(this.info.key)}` : ""
    const c = crop && crop.active ? `&crop=${crop.x},${crop.y},${crop.w},${crop.h}` : ""
    return api.apiURL(`${ROUTE}/frame?file=${encodeURIComponent(this.file)}&frame=${frame}&size=${size}${v}${c}`)
  }

  // ---- waveform ------------------------------------------------------------

  toggleWave() {
    this.waveOn = !this.waveOn
    this.saveNow()
    this.refreshWave()
    // The taller track needs room; grow the node rather than squeeze the preview.
    const node = this.node
    const [, h] = node.computeSize()
    if (this.waveOn && node.size[1] < h) node.setSize([node.size[0], h])
    node.graph?.setDirtyCanvas(true, true)
  }

  // Shows or hides the waveform and, when shown, fetches it once per file.
  refreshWave() {
    const ui = this.ui
    ui.waveBtn.classList.toggle("lgav-on", this.waveOn)
    ui.track.classList.toggle("lgav-waveon", this.waveOn)
    let note = ""
    let loading = false
    if (this.waveOn && this.info) {
      const key = `${this.loadedFile}|${this.info.key}`
      if (this.wave?.key !== key) this.fetchWave(key)
      const w = this.wave
      loading = !w.data && !w.error
      if (w.error) note = `waveform: ${w.error}`
      else if (loading) note = "reading audio…"
      else if (!w.data.audio) note = "no audio track"
    }
    ui.waveNote.textContent = note
    ui.waveNote.classList.toggle("lgav-spinner", loading)
    this.drawWave()
  }

  async fetchWave(key) {
    const name = this.loadedFile
    const wave = (this.wave = { key, data: null, error: null })
    try {
      const resp = await api.fetchApi(
        `${ROUTE}/waveform?file=${encodeURIComponent(name)}&bins=${WAVE_BINS}&v=${encodeURIComponent(this.info.key)}`
      )
      const data = await resp.json()
      if (!resp.ok) throw new Error(data.error || resp.statusText)
      wave.data = data
    } catch (err) {
      console.error("[LoadVideoTrim] waveform failed", err)
      wave.error = err.message || String(err)
    }
    if (this.wave === wave) this.refreshWave()
  }

  drawWave() {
    const ui = this.ui
    const canvas = ui.wave
    const cw = ui.track.clientWidth
    const ch = ui.track.clientHeight
    if (!this.waveOn || !cw || !ch) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const W = Math.round(cw * dpr)
    const H = Math.round(ch * dpr)
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W
      canvas.height = H
    }
    const g = canvas.getContext("2d")
    g.clearRect(0, 0, W, H)
    const d = this.wave?.data
    if (!d?.audio) return
    const n = d.bins
    // Scaled to the file's own peak, so a quiet track is still readable; the
    // floor keeps a track that is nothing but noise from filling the height.
    let peak = 8
    for (let i = 0; i < n; i++) peak = Math.max(peak, -d.low[i], d.high[i])
    const mid = H / 2
    const amp = (mid - 1) / peak
    g.fillStyle = WAVE_COLOR
    // The bins cover the whole file; the canvas shows the track's visible part.
    const first = (this.viewStart / this.denom) * n
    const per = n / (W * this.zoom) // bins per canvas column
    for (let x = 0; x < W; x++) {
      const a = clamp(Math.floor(first + x * per), 0, n - 1)
      const b = Math.min(n, Math.max(a + 1, Math.floor(first + (x + 1) * per)))
      let lo = 0
      let hi = 0
      for (let i = a; i < b; i++) {
        if (d.low[i] < lo) lo = d.low[i]
        if (d.high[i] > hi) hi = d.high[i]
      }
      g.fillRect(x, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp))
    }
  }

  // ---- playhead ------------------------------------------------------------

  seek(frame, force = false) {
    if (!this.info) return
    frame = clamp(Math.round(frame), 0, this.frames - 1)
    const changed = frame !== this.frame
    this.frame = frame
    if (this.imageMode) {
      if (changed || force) this.ui.still.src = this.frameURL(frame, PREVIEW_SIZE)
    } else if (changed || force) {
      // Mid-frame time: browsers show the frame whose interval contains currentTime.
      this.ui.video.currentTime = (frame + 0.5) / this.fps
    }
    this.refreshPlayhead()
    this.save()
  }

  toggleSound() {
    this.soundOn = !this.soundOn
    this.ui.video.muted = !this.soundOn
    this.saveNow()
    this.refreshTransport()
  }

  togglePlay() {
    if (this.playing) this.pause()
    else this.play()
  }

  play() {
    if (!this.info || this.imageMode) return
    const v = this.ui.video
    if (this.frame < this.start || this.frame >= this.end) this.seek(this.start)
    this.playing = true
    this.onSpeedChanged()
    v.play().catch(() => {
      this.playing = false
      this.refreshTransport()
    })
    const tick = () => {
      if (!this.playing) return
      const f = Math.floor(v.currentTime * this.fps)
      if (f >= this.end || f < this.start || v.ended) {
        v.currentTime = (this.start + 0.5) / this.fps
        if (v.ended) v.play().catch(() => {})
        this.frame = this.start
      } else {
        this.frame = f
      }
      this.refreshPlayhead()
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
    this.refreshTransport()
  }

  pause() {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = null
    if (!this.playing) return
    this.playing = false
    this.ui.video.pause()
    this.seek(this.frame, true)
    this.refreshTransport()
    this.save()
  }

  onKey(e) {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
    const big = e.shiftKey ? 10 : 1
    const handled = {
      ArrowLeft: () => this.seek(this.frame - big),
      ArrowRight: () => this.seek(this.frame + big),
      Home: () => this.seek(this.start),
      End: () => this.seek(this.end - 1),
      " ": () => this.togglePlay(),
      "[": () => this.setStart(this.frame),
      "]": () => this.setEnd(this.frame),
    }[e.key]
    if (!handled) return
    e.preventDefault()
    e.stopPropagation()
    if (this.playing && e.key !== " ") this.pause()
    handled()
  }

  // ---- range ---------------------------------------------------------------

  setStart(frame) {
    if (!this.info) return
    frame = clamp(Math.round(frame), 0, this.frames - 1)
    this.setW("start_frame", frame)
    if (this.end <= frame) this.setW("end_frame", 0)
    this.onRangeChanged()
  }

  setEnd(frame) {
    if (!this.info) return
    frame = clamp(Math.round(frame), 1, this.frames)
    this.setW("end_frame", frame >= this.frames ? 0 : frame)
    if (this.start >= frame) this.setW("start_frame", 0)
    this.onRangeChanged()
  }

  onRangeChanged() {
    this.refreshRange()
    clearTimeout(this.thumbTimer)
    this.thumbTimer = setTimeout(() => this.refreshThumbs(), 120)
  }

  bindTrack(track) {
    let drag = null
    const frameAt = (e) => {
      const r = track.getBoundingClientRect()
      const x = clamp(e.clientX - r.left, 0, r.width)
      return Math.round(clamp(this.viewStart + (x / r.width) * this.viewSpan, 0, this.denom))
    }
    const px = (frame) => ((frame - this.viewStart) / this.viewSpan) * track.getBoundingClientRect().width
    track.addEventListener("pointerdown", (e) => {
      if (!this.info || e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      const x = e.clientX - track.getBoundingClientRect().left
      const dStart = Math.abs(x - px(this.start))
      const dEnd = Math.abs(x - px(this.end))
      if (dStart <= HANDLE_GRAB && dStart <= dEnd) drag = "start"
      else if (dEnd <= HANDLE_GRAB) drag = "end"
      else drag = "play"
      if (this.playing) this.pause()
      try {
        track.setPointerCapture(e.pointerId)
      } catch {}
      apply(e)
    })
    const apply = (e) => {
      const f = frameAt(e)
      if (drag === "start") {
        this.setW("start_frame", Math.min(f, this.end - 1))
        this.refreshRange()
        this.seek(this.start)
      } else if (drag === "end") {
        const end = Math.max(f, this.start + 1)
        this.setW("end_frame", end >= this.frames ? 0 : end)
        this.refreshRange()
        this.seek(this.end - 1)
      } else {
        this.seek(f)
      }
    }
    track.addEventListener("pointermove", (e) => {
      if (drag) apply(e)
    })
    const up = (e) => {
      if (!drag) return
      if (drag !== "play") this.onRangeChanged()
      drag = null
      try {
        track.releasePointerCapture(e.pointerId)
      } catch {}
    }
    track.addEventListener("pointerup", up)
    track.addEventListener("pointercancel", up)
  }

  // ---- zoom ----------------------------------------------------------------

  get denom() {
    return Math.max(1, this.frames - 1)
  }

  // Frames across the visible track.
  get viewSpan() {
    return this.denom / this.zoom
  }

  setView(zoom, viewStart) {
    zoom = clamp(zoom, 1, Math.max(1, this.frames / MIN_VIEW_FRAMES))
    if (zoom < 1.01) zoom = 1
    this.zoom = zoom
    this.viewStart = clamp(viewStart, 0, this.denom - this.denom / zoom)
    this.refreshView()
  }

  // Zooms by `factor` keeping `frame` at `frac` (0..1) of the track's width.
  zoomAt(factor, frame, frac) {
    const zoom = clamp(this.zoom * factor, 1, Math.max(1, this.frames / MIN_VIEW_FRAMES))
    this.setView(zoom, frame - (frac * this.denom) / zoom)
  }

  // The buttons zoom about the playhead: where it is if visible, else centred.
  zoomStep(factor) {
    let frac = (this.frame - this.viewStart) / this.viewSpan
    if (!(frac >= 0 && frac <= 1)) frac = 0.5
    this.zoomAt(factor, this.frame, frac)
  }

  zoomToRange() {
    const s = this.start
    const count = Math.max(1, Math.min(this.end, this.denom) - s)
    const pad = count * 0.05
    this.setView(this.denom / (count + 2 * pad), s - pad)
  }

  // Keeps the playhead on a zoomed track: a page at a time during playback,
  // by the least movement otherwise.
  revealPlayhead() {
    if (this.zoom <= 1) return
    const span = this.viewSpan
    const f = this.frame
    if (f >= this.viewStart - 1e-6 && f <= this.viewStart + span + 1e-6) return
    this.setView(this.zoom, this.playing || f < this.viewStart ? f : f - span)
  }

  refreshView() {
    const ui = this.ui
    const z = this.zoom
    const left = this.viewStart / this.denom
    ui.lane.style.width = `${z * 100}%`
    ui.lane.style.left = `${-left * z * 100}%`
    ui.thumbBar.style.left = `${left * 100}%`
    ui.thumbBar.style.width = `${100 / z}%`
    ui.scroll.classList.toggle("lgav-zoomed", z > 1)
    ui.zoomLabel.textContent = `×${z < 10 ? +z.toFixed(1) : Math.round(z)}`
    const ok = !!this.info
    ui.zoomOut.disabled = ui.zoomAll.disabled = !ok || z <= 1
    ui.zoomIn.disabled = !ok || z >= this.frames / MIN_VIEW_FRAMES
    ui.zoomRange.disabled = !ok
    this.refreshRuler()
    this.drawWave()
  }

  refreshRuler() {
    const ui = this.ui
    const n = this.frames
    ui.ruler.replaceChildren()
    if (n <= 0) return
    const ticks = 5
    for (let i = 0; i <= ticks; i++) {
      const f = Math.round(clamp(this.viewStart + (this.viewSpan * i) / ticks, 0, n - 1))
      ui.ruler.appendChild(el("span", { style: { left: `${(i / ticks) * 100}%` }, text: String(f) }))
    }
  }

  // The bar under the track: the thumb is the visible part of the file.
  bindScroll(bar) {
    let grab = null // pointer's offset into the thumb, as a fraction of the bar
    const frac = (e) => {
      const r = bar.getBoundingClientRect()
      return (e.clientX - r.left) / r.width
    }
    const move = (e) => this.setView(this.zoom, (frac(e) - grab) * this.denom)
    bar.addEventListener("pointerdown", (e) => {
      if (!this.info || e.button !== 0 || this.zoom <= 1) return
      e.preventDefault()
      e.stopPropagation()
      const f = frac(e)
      const left = this.viewStart / this.denom
      const width = 1 / this.zoom
      // A press beside the thumb centres it there first.
      grab = f >= left && f <= left + width ? f - left : width / 2
      try {
        bar.setPointerCapture(e.pointerId)
      } catch {}
      move(e)
    })
    bar.addEventListener("pointermove", (e) => {
      if (grab != null) move(e)
    })
    const up = (e) => {
      if (grab == null) return
      grab = null
      try {
        bar.releasePointerCapture(e.pointerId)
      } catch {}
    }
    bar.addEventListener("pointerup", up)
    bar.addEventListener("pointercancel", up)
  }

  // ---- crop ----------------------------------------------------------------

  // The crop box as the node sees it: pixels, with 0 width/height meaning "to the edge".
  cropRect() {
    const W = this.info?.width ?? 0
    const H = this.info?.height ?? 0
    let x = clamp(Math.round(this.wv("crop_x")), 0, Math.max(0, W - 1))
    let y = clamp(Math.round(this.wv("crop_y")), 0, Math.max(0, H - 1))
    let w = Math.round(this.wv("crop_w"))
    let h = Math.round(this.wv("crop_h"))
    w = w <= 0 ? W - x : Math.min(w, W - x)
    h = h <= 0 ? H - y : Math.min(h, H - y)
    return { x, y, w, h, W, H, active: x > 0 || y > 0 || w < W || h < H }
  }

  writeCrop(x, y, w, h) {
    const W = this.info?.width ?? 0
    const H = this.info?.height ?? 0
    x = clamp(Math.round(x), 0, Math.max(0, W - 1))
    y = clamp(Math.round(y), 0, Math.max(0, H - 1))
    w = clamp(Math.round(w), 1, W - x)
    h = clamp(Math.round(h), 1, H - y)
    this.setW("crop_x", x)
    this.setW("crop_y", y)
    this.setW("crop_w", x === 0 && w === W ? 0 : w)
    this.setW("crop_h", y === 0 && h === H ? 0 : h)
    this.refreshCrop()
  }

  // Where the picture sits inside the preview box (object-fit: contain).
  mediaRect() {
    const box = this.ui.preview
    const W = this.info?.width || this.ui.video.videoWidth || 0
    const H = this.info?.height || this.ui.video.videoHeight || 0
    const cw = box.clientWidth
    const ch = box.clientHeight
    if (!W || !H || !cw || !ch) return null
    const scale = Math.min(cw / W, ch / H)
    const rw = W * scale
    const rh = H * scale
    return { left: (cw - rw) / 2, top: (ch - rh) / 2, scale, W, H }
  }

  toggleCrop() {
    this.cropOn = !this.cropOn
    if (this.cropOn && this.playing) this.pause()
    this.refreshCrop()
    this.save()
  }

  clearCrop() {
    for (const k of ["crop_x", "crop_y", "crop_w", "crop_h"]) this.setW(k, 0)
    this.refreshCrop()
  }

  aspectRatio() {
    if (this.aspect === -1) return this.info ? this.info.width / this.info.height : 0
    return this.aspect > 0 ? this.aspect : 0
  }

  applyAspect() {
    const ar = this.aspectRatio()
    if (!ar || !this.info) return
    const c = this.cropRect()
    let w = c.w
    let h = Math.round(w / ar)
    if (h > c.H) {
      h = c.H
      w = Math.round(h * ar)
    }
    this.writeCrop(Math.min(c.x, c.W - w), Math.min(c.y, c.H - h), w, h)
  }

  setCropSize(isWidth) {
    if (!this.info) return
    const c = this.cropRect()
    let w = parseInt(this.ui.cropW.value) || c.w
    let h = parseInt(this.ui.cropH.value) || c.h
    const ar = this.aspectRatio()
    if (ar) {
      if (isWidth) h = Math.round(w / ar)
      else w = Math.round(h * ar)
    }
    w = clamp(w, 1, c.W)
    h = clamp(h, 1, c.H)
    this.writeCrop(Math.min(c.x, c.W - w), Math.min(c.y, c.H - h), w, h)
  }

  cropDown(e, mode) {
    if (!this.cropOn || !this.info || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const m = this.mediaRect()
    if (!m) return
    const c0 = this.cropRect()
    const ar = this.aspectRatio()
    const x0 = e.clientX
    const y0 = e.clientY
    const target = e.target
    try {
      target.setPointerCapture(e.pointerId)
    } catch {}
    const move = (ev) => {
      const dx = (ev.clientX - x0) / m.scale
      const dy = (ev.clientY - y0) / m.scale
      let { x, y, w, h } = c0
      const right = c0.x + c0.w
      const bottom = c0.y + c0.h
      if (mode === "move") {
        x = clamp(c0.x + dx, 0, c0.W - c0.w)
        y = clamp(c0.y + dy, 0, c0.H - c0.h)
      } else {
        if (mode.includes("l")) x = clamp(c0.x + dx, 0, right - 1)
        if (mode.includes("r")) w = clamp(c0.w + dx, 1, c0.W - c0.x)
        if (mode.includes("t")) y = clamp(c0.y + dy, 0, bottom - 1)
        if (mode.includes("b")) h = clamp(c0.h + dy, 1, c0.H - c0.y)
        if (mode.includes("l")) w = right - x
        if (mode.includes("t")) h = bottom - y
        if (ar) {
          // Keep the ratio by deriving the axis that was not dragged (or the
          // shorter one on a corner), then re-anchor the moving edges.
          const horizontal = mode === "l" || mode === "r"
          const vertical = mode === "t" || mode === "b"
          if (horizontal) h = w / ar
          else if (vertical) w = h * ar
          else if (w / ar >= h) w = h * ar
          else h = w / ar
          if (mode.includes("l")) x = right - w
          if (mode.includes("t")) y = bottom - h
          if (horizontal) y = clamp(c0.y + (c0.h - h) / 2, 0, c0.H - h)
          if (vertical) x = clamp(c0.x + (c0.w - w) / 2, 0, c0.W - w)
          // Clamp to the frame without breaking the ratio.
          if (x < 0 || x + w > c0.W || y < 0 || y + h > c0.H) {
            const maxW = Math.min(mode.includes("l") ? right : c0.W - x, (mode.includes("t") ? bottom : c0.H - y) * ar)
            w = Math.max(1, Math.min(w, maxW))
            h = w / ar
            if (mode.includes("l")) x = right - w
            if (mode.includes("t")) y = bottom - h
            x = clamp(x, 0, c0.W - w)
            y = clamp(y, 0, c0.H - h)
          }
        }
      }
      this.writeCrop(x, y, w, h)
    }
    const up = () => {
      target.removeEventListener("pointermove", move)
      target.removeEventListener("pointerup", up)
      target.removeEventListener("pointercancel", up)
      try {
        target.releasePointerCapture(e.pointerId)
      } catch {}
    }
    target.addEventListener("pointermove", move)
    target.addEventListener("pointerup", up)
    target.addEventListener("pointercancel", up)
  }

  refreshCrop() {
    const ui = this.ui
    const c = this.cropRect()
    // The thumbnails show the cropped picture, so a changed box re-renders them
    // (debounced: this runs on every drag step and on every resize).
    if (this.info && this.thumbCropKey !== undefined && this.thumbCropKey !== `${c.x},${c.y},${c.w},${c.h}`) {
      clearTimeout(this.thumbTimer)
      this.thumbTimer = setTimeout(() => this.refreshThumbs(), 150)
    }
    const show = this.cropOn && !!this.info
    ui.cropBtn.classList.toggle("lgav-on", this.cropOn)
    ui.cropBtn.textContent = c.active && !this.cropOn ? `Crop ${c.w}×${c.h}` : "Crop"
    ui.cropTools.style.display = show ? "flex" : "none"
    const m = show ? this.mediaRect() : null
    if (!m) {
      ui.crop.style.display = "none"
      return
    }
    if (document.activeElement !== ui.cropW) ui.cropW.value = c.w
    if (document.activeElement !== ui.cropH) ui.cropH.value = c.h
    Object.assign(ui.crop.style, {
      display: "block",
      left: `${m.left + c.x * m.scale}px`,
      top: `${m.top + c.y * m.scale}px`,
      width: `${c.w * m.scale}px`,
      height: `${c.h * m.scale}px`,
    })
  }

  // ---- loop assist ---------------------------------------------------------

  // `wrap` lets a message that carries instructions run over several lines
  // instead of being cut off with an ellipsis like the one-line statuses.
  setStatus(text, error = false, wrap = false) {
    this.ui.status.textContent = text
    this.ui.status.classList.toggle("lgav-error", error)
    this.ui.status.classList.toggle("lgav-wrap", wrap)
  }

  // Everything that says "a search is running": the root class drives the
  // CSS (spinner, bar, dimmed list, pulsing button), the button's label
  // changes, and the status line counts the seconds, which is what tells a
  // 30-second re-index apart from a hang.
  setBusy(on, text = "") {
    this.busy = on
    const ui = this.ui
    this.root.classList.toggle("lgav-busy", on)
    ui.status.classList.toggle("lgav-spinner", on)
    ui.search.disabled = on || !this.info
    ui.search.textContent = on ? "Searching…" : "Find similar"
    clearInterval(this.busyTimer)
    this.busyTimer = null
    if (!on) return
    const started = performance.now()
    this.setStatus(text)
    this.busyTimer = setInterval(() => {
      const s = Math.round((performance.now() - started) / 1000)
      if (s >= 2) this.setStatus(`${text} ${s} s`)
    }, 1000)
  }

  async search() {
    if (!this.info || this.busy) return
    if (this.playing) this.pause()
    const name = this.file
    const query = this.frame
    const fp = this.fingerprint
    const rangeOnly = this.rangeOnly
    const rs = this.start
    const re = this.end
    if (rangeOnly && (query < rs || query >= re)) {
      this.setStatus(`The playhead (#${query}) is outside the range #${rs}–#${re - 1}; move it inside, or untick "range only".`, true)
      return
    }
    const crop = this.cropRect()
    const cropKey = this.cropOnly && crop.active ? `${crop.x},${crop.y},${crop.w},${crop.h}` : ""
    const last = this.results
    const lastCrop = last?.crop ? last.crop.join(",") : ""
    const reindex =
      !last ||
      fp !== last.fingerprint_size ||
      cropKey !== lastCrop ||
      rangeOnly !== (last.start > 0 || last.end < this.frames) ||
      (rangeOnly && (last.start !== rs || last.end !== re))
    const where = (rangeOnly ? ` within #${rs}–#${re - 1}` : "") + (cropKey ? ", crop only" : "")
    const how = (this.metric === "motion" ? ", motion-weighted" : "") + (this.blur > 0 ? `, blur ${this.blur}` : "")
    this.setBusy(true, `Searching for frames like #${query} on a ${fp}×${fp} grid${where}${how}${reindex ? " (reading the frames for this grid first)" : ""}…`)
    try {
      const range = rangeOnly ? `&start=${rs}&end=${re}` : ""
      const cropParam = cropKey ? `&crop=${cropKey}` : ""
      const url = `${ROUTE}/search?file=${encodeURIComponent(name)}&frame=${query}&match_frames=${this.matchFrames}&similarity=${this.similarity}&fingerprint=${fp}${range}${cropParam}&metric=${this.metric}&blur=${this.blur}`
      const resp = await api.fetchApi(url)
      const data = await resp.json()
      if (!resp.ok) throw new Error(data.error || resp.statusText)
      if (name !== this.file) return
      this.setBusy(false)
      this.query = query
      this.results = data
      this.selected = null
      this.renderResults()
      this.saveNow()
    } catch (err) {
      console.error("[LoadVideoTrim] search failed", err)
      this.setBusy(false)
      this.setStatus(`Search failed: ${err.message || err}`, true)
    } finally {
      if (this.busy) this.setBusy(false)
    }
  }

  renderResults() {
    const ui = this.ui
    ui.results.replaceChildren()
    ui.markers.replaceChildren()
    const r = this.results
    if (!r || !this.info) {
      if (!this.busy) this.setStatus(this.info ? "Scrub to a frame, then Find similar." : "")
      return
    }
    const n = r.matches.length
    const note = r.truncated ? ` — showing the best ${n} of ${r.total}; raise the similarity` : ""
    const ranged = r.start != null && (r.start > 0 || r.end < this.frames)
    const grid =
      (r.fingerprint_size ? ` on ${r.fingerprint_size}×${r.fingerprint_size}` : "") +
      (ranged ? ` within #${r.start}–#${r.end - 1}` : "") +
      (r.crop ? ", crop only" : "") +
      (r.metric === "motion" ? ", motion-weighted" : "") +
      (r.blur > 0 ? `, blur ${r.blur}` : "")
    this.setStatus(`#${r.query}: ${n} match${n === 1 ? "" : "es"} at ≥ ${r.threshold}%${grid}${r.match_frames > 1 ? ` over ${r.match_frames} frames` : ""}${note}`)
    const denom = Math.max(1, this.frames - 1)
    ui.markers.appendChild(el("div", { class: "lgav-marker lgav-query", style: { left: `${(r.query / denom) * 100}%` } }))
    // The query frame heads the list so one click brings the playhead back to
    // it; the search is often run before the range has been set from it.
    const addRow = (frame, extra, score, cls) => {
      const row = el("div", { class: "lgav-res" + cls + (this.selected === frame ? " lgav-sel" : "") }, [
        el("span", { class: "lgav-accent", text: `#${frame}` }),
        el("span", { class: "lgav-muted", text: extra }),
        el("span", { class: "lgav-grow lgav-muted", text: fmtTime(frame / this.fps) }),
        el("span", { text: score }),
        el("button", {
          text: "start",
          title: `start_frame = ${frame}`,
          onclick: (e) => {
            e.stopPropagation()
            this.setStart(frame)
          },
        }),
        el("button", {
          text: "end",
          title: `end_frame = ${frame} (the range stops before it, so the loop returns to start_frame here)`,
          onclick: (e) => {
            e.stopPropagation()
            this.setEnd(frame)
          },
        }),
      ])
      row.addEventListener("click", () => {
        this.selected = frame
        for (const other of ui.results.children) other.classList.toggle("lgav-sel", other === row)
        if (this.playing) this.pause()
        this.seek(frame)
      })
      ui.results.appendChild(row)
    }
    const qs = r.query_run_start ?? r.query
    const qe = r.query_run_end ?? r.query
    addRow(r.query, qe > qs ? ` query (${qs}–${qe})` : " query", "", " lgav-qrow")
    for (const m of r.matches) {
      ui.markers.appendChild(el("div", { class: "lgav-marker", style: { left: `${(m.frame / denom) * 100}%` } }))
      const run = m.run_end > m.run_start ? ` (${m.run_start}–${m.run_end})` : ""
      addRow(m.frame, run, `${m.score.toFixed(2)}%`, "")
    }
    if (n === 0) {
      // A threshold low enough that the matches never break is not "no match":
      // the query's own run has swallowed the candidates. Say so.
      const span = qe - qs + 1
      const text =
        span >= this.frames
          ? `Every frame clears ${r.threshold}%, so the whole clip is one run around #${r.query} and there is nothing to separate. Raise the similarity.`
          : span > 1
            ? `No other frame reaches the threshold. Frames ${qs}–${qe} around #${r.query} all match and count as the query itself; if a repeat you expect lies inside that run, raise the similarity.`
            : "No other frame reaches the threshold."
      ui.results.appendChild(el("div", { class: "lgav-muted", style: { padding: "2px 4px", whiteSpace: "normal" }, text }))
    }
    // Near misses: the best frames that fell short, dimmed, so the threshold
    // can be set from what the scores actually are.
    for (const m of r.near ?? []) {
      ui.markers.appendChild(el("div", { class: "lgav-marker lgav-near", style: { left: `${(m.frame / denom) * 100}%` } }))
      addRow(m.frame, " near miss", `${m.score.toFixed(2)}%`, " lgav-nrow")
    }
  }

  // ---- refresh -------------------------------------------------------------

  refreshAll() {
    this.setView(this.zoom, this.viewStart) // re-clamps to the file and redraws the ruler
    this.refreshRange()
    this.refreshPlayhead()
    this.refreshTransport()
    this.refreshCrop()
    this.renderResults()
    this.refreshThumbs()
    this.refreshWave()
  }

  refreshTransport() {
    const ui = this.ui
    const ok = !!this.info
    ui.play.textContent = this.playing ? "❚❚" : "▶"
    ui.play.disabled = !ok || this.imageMode
    ui.play.title = this.imageMode ? "This container cannot be played by the browser; step through frames instead" : "Play / pause the range (Space)"
    ui.sound.textContent = this.soundOn ? "🔊" : "🔇"
    ui.sound.classList.toggle("lgav-on", this.soundOn)
    ui.sound.disabled = !ok || this.imageMode
    ui.sound.title = this.imageMode
      ? "This container cannot be played by the browser, so there is no sound to preview"
      : this.soundOn
        ? "Preview sound is on; click to mute"
        : "Preview is muted; click to hear the audio while the range plays"
    ui.volume.disabled = !ok || this.imageMode
    ui.volume.title = `Preview volume ${Math.round(this.volume * 100)}% — the preview only; the audio the node outputs is unchanged`
    ui.search.disabled = !ok || this.busy
    ui.search.textContent = this.busy ? "Searching…" : "Find similar"
    ui.setStart.disabled = ui.setEnd.disabled = !ok
    ui.cropBtn.disabled = !ok
  }

  refreshPlayhead() {
    const ui = this.ui
    this.revealPlayhead()
    const denom = Math.max(1, this.frames - 1)
    ui.playhead.style.left = `${(clamp(this.frame, 0, denom) / denom) * 100}%`
    if (document.activeElement !== ui.frameInput) ui.frameInput.value = this.frame
    ui.frameInput.max = String(Math.max(0, this.frames - 1))
    ui.time.textContent = this.info ? fmtTime(this.frame / this.fps) : ""
  }

  refreshRange() {
    const ui = this.ui
    const n = this.frames
    const denom = Math.max(1, n - 1)
    const s = this.start
    const e = this.end
    const pct = (f) => `${(clamp(f, 0, denom) / denom) * 100}%`
    ui.hStart.style.left = pct(s)
    ui.hEnd.style.left = pct(e)
    ui.fill.style.left = pct(s)
    ui.fill.style.width = `${(clamp(e - s, 0, denom) / denom) * 100}%`
    ui.rangeLabel.replaceChildren()
    if (!this.info) return
    const count = Math.max(0, e - s)
    const endText = e >= n ? `end of file (#${n})` : `end #${e} (excluded)`
    ui.rangeLabel.appendChild(el("span", { text: `start #${s} → ${endText}: ${count} frames, ${fmtTime(count / this.fps)}` }))
    const speed = this.speed
    if (speed !== 1 && count > 0) {
      // Mirrors speed_order(): round(count / |speed|) frames at the file's own rate.
      const out = speed === 0 ? 0 : Math.max(1, roundHalfEven(count / Math.abs(speed)))
      const text =
        speed === 0
          ? "speed 0 is not allowed; the node will refuse to run"
          : `speed ×${Number(Math.abs(speed).toFixed(2))}${speed < 0 ? " reversed" : ""} → ${out} frames, ${fmtTime(out / this.fps)}, no audio`
      ui.rangeLabel.appendChild(el("span", { class: speed === 0 ? "lgav-error" : "lgav-accent", style: { marginLeft: "8px" }, text }))
    }
  }

  refreshThumbs() {
    const ui = this.ui
    if (!this.info) {
      this.thumbCropKey = undefined
      for (const t of [ui.thumbStart, ui.thumbEnd]) {
        t.img.removeAttribute("src")
        t.cap.textContent = t === ui.thumbStart ? "Start" : "End"
      }
      return
    }
    const s = this.start
    const e = this.end
    const crop = this.cropRect()
    this.thumbCropKey = `${crop.x},${crop.y},${crop.w},${crop.h}`
    ui.thumbStart.img.src = this.frameURL(s, THUMB_SIZE, crop)
    ui.thumbStart.cap.textContent = `Start #${s}`
    if (e >= this.frames) {
      ui.thumbEnd.img.src = this.frameURL(this.frames - 1, THUMB_SIZE, crop)
      ui.thumbEnd.cap.textContent = `Last #${this.frames - 1} (end of file)`
      ui.thumbEnd.cap.title = "The range runs to the end of the file; this is its last frame."
    } else {
      ui.thumbEnd.img.src = this.frameURL(e, THUMB_SIZE, crop)
      ui.thumbEnd.cap.textContent = `End #${e} (excluded, loop returns here)`
      ui.thumbEnd.cap.title = "This frame is not part of the range. When the range loops, it jumps from the frame before this back to Start, so for a seamless loop this should look like Start."
    }
  }

  // ---- lifecycle -----------------------------------------------------------

  onConfigure() {
    // Widget values and properties have been restored; sync the panel to them.
    this.configuring = true
    try {
      this.restore()
      this.refreshWave()
      this.onFileChanged(false)
      this.onSpeedChanged()
    } finally {
      this.configuring = false
    }
  }

  destroy() {
    this.pause()
    document.removeEventListener("wheel", this.onWheelCapture, { capture: true })
    this.abort?.abort()
    clearTimeout(this.saveTimer)
    clearTimeout(this.thumbTimer)
    clearInterval(this.busyTimer)
    this.resizeObserver?.disconnect()
    this.ui.video.removeAttribute("src")
    this.ui.video.load()
  }
}

app.registerExtension({
  name: "LoadGifAsVideo.LoadVideoTrim.panel",
  nodeCreated(node) {
    if (node.comfyClass !== NODE_CLASS) return
    const panel = new TrimPanel(node)
    node.lgavPanel = panel

    const widget = node.addDOMWidget("trim_panel", "LGAV_TRIM", panel.root, {
      hideOnZoom: false,
      getMinHeight: () => PANEL_MIN_HEIGHT + (panel.waveOn ? WAVE_TRACK_HEIGHT - TRACK_HEIGHT : 0),
      getValue: () => "",
      setValue: () => {},
    })
    widget.serialize = false

    const onConfigure = node.onConfigure
    node.onConfigure = function (info) {
      const r = onConfigure?.apply(this, arguments)
      panel.onConfigure(info)
      return r
    }
    const onRemoved = node.onRemoved
    node.onRemoved = function () {
      panel.destroy()
      return onRemoved?.apply(this, arguments)
    }

    requestAnimationFrame(() => {
      const [w, h] = node.computeSize()
      node.setSize([Math.max(node.size[0], MIN_WIDTH, w), Math.max(node.size[1], h)])
      node.graph?.setDirtyCanvas(true, true)
    })
  },
})
