import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

// Session timeline rail for the OpenCode web UI.
//
// A slim rail of ticks floats at the left edge of the chat area, one tick per
// question the user asked. Hovering the rail expands it to the right into a
// list of those questions; clicking one scrolls the session to that message
// and pulses it. The question being read stays highlighted. Nothing to open,
// no keybind.
//
// The rail sits on the left because the chat's vertical scrollbar owns the
// right edge: there the rail would cover it and take its drags. In Side-Tabs
// layout, window.overlay starts at the whole window, so the navigation sidebar
// width must be included in the pin position below.
//
// The questions come from the server, not from the host's Timeline service:
// the timeline loads a session's history a page at a time, so its turn list
// holds only what the view has loaded (nothing at all in a freshly forked
// session until the reader scrolls up). Timeline still provides the jump and
// the reading position.

declare const task: any

const MIN_TURNS = 2 // a single question needs no rail
const DEFAULT_NAV_SIDEBAR_WIDTH = 240 // OpenCode's default Side-Tabs navigation width
const RAIL_OFFSET = 20 // from the chat area's left edge
const MAX_NAV_SIDEBAR_WIDTH = 640
const RAIL_MAX_H = 440
const PANEL_W = 264
const PANEL_MAX_H = 560
const PANEL_FREE_H = 140 // window height left free above and below the panel
const PANEL_PAD = 6
const ROW_H = 32 // one-line row: 18 of text and 7 of padding on each side
const ROW_GAP = 2
const ROW_CHARS = 120
const COLLAPSE_SECONDS = 0.18
const POLL_SECONDS = 0.25
const PAGE_SIZE = 200 // the most messages the server returns in one page
const MAX_PAGES = 50
const REFETCH_SECONDS = 0.3

const TICK = Object.freeze({ w: 12, h: 3, gap: 5 })
const TICK_SMALL = Object.freeze({ w: 10, h: 2, gap: 3 })
const TICK_ACTIVE_W = 20
const STYLE_ROW_ACTIVE = Object.freeze({ size: 12.5, lineHeight: 18, color: "text-strong" })
const STYLE_ROW_IDLE = Object.freeze({ size: 12.5, lineHeight: 18, color: "text-base" })
const STYLE_MORE = Object.freeze({ size: 11.5, lineHeight: 18, color: "text-weaker" })

// One question in the rail.
type Entry = { id: string; messageId: string; text: string; timestamp: number }

function clip(text: string, max: number): string {
  const s = (text ?? "").replace(/\s+/g, " ").trim()
  return s.length > max ? s.slice(0, max - 1) + "…" : s
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high)
}

// A user message from the server. `text` holds the whole message, quotes
// included; `metadata.displayText` is what the host shows and is empty for a
// message that is only a comment on a quoted passage.
function entryFromMessage(m: any): Entry {
  const metadata = m.metadata ?? {}
  return {
    id: m.id,
    messageId: m.id,
    text: m.text || metadata.displayText || "",
    timestamp: m.time ? m.time.created : 0,
  }
}

function entryFromTurn(t: any): Entry {
  return { id: t.messageId, messageId: t.messageId, text: t.text ?? "", timestamp: t.timestamp ?? 0 }
}

// Index in `users` of the question the session view is currently reading: the
// last question at or above the message anchored at the top of the view. The
// anchor is always in the loaded turn list, which is how it is placed.
function activeIndex(users: Entry[], turns: any[], activeId: string | null): number {
  const last = users.length - 1
  if (!activeId) return last
  const pos = turns.findIndex((t: any) => t.messageId === activeId)
  if (pos < 0) return last
  for (let i = pos; i >= 0; i--) {
    if (turns[i].role !== "user") continue
    const at = users.findIndex((u: Entry) => u.messageId === turns[i].messageId)
    if (at >= 0) return at
    break
  }
  // The question is not in the list yet, or the anchor sits above every
  // loaded question: order by time instead.
  const at = turns[pos].timestamp ?? 0
  if (at <= 0) return 0
  for (let i = last; i >= 0; i--) if (users[i].timestamp <= at) return i
  return 0
}

export default plugin.defineWindow((ctx: any) => {
  const Timeline = ctx.GetService("Timeline")
  const Layout = ctx.GetService("Layout")
  const Sessions = ctx.GetService("Sessions")
  const Server = ctx.GetService("Server")
  const Store = ctx.GetService("Store")

  const changed = ctx.CreateSignal()
  const hidden = Store.Memory("rail-hidden", false)
  const navSidebarWidth = Store.Value("navigation-sidebar-width", DEFAULT_NAV_SIDEBAR_WIDTH)
  const navSidebarWidthEditor = ctx.CreateEditor(String(DEFAULT_NAV_SIDEBAR_WIDTH))
  navSidebarWidthEditor.SetText(String(navSidebarWidth.Get()))

  function setNavSidebarWidth(text: string) {
    const parsed = Number.parseInt(text.trim(), 10)
    if (!Number.isFinite(parsed)) {
      navSidebarWidthEditor.SetText(String(navSidebarWidth.Get()))
      return
    }
    const width = Math.min(Math.max(parsed, 0), MAX_NAV_SIDEBAR_WIDTH)
    navSidebarWidth.Set(width)
    navSidebarWidthEditor.SetText(String(width))
  }

  navSidebarWidth.Changed.Connect((width: number) => {
    navSidebarWidthEditor.SetText(String(width))
    changed.Fire()
  })

  ctx.AddSetting({
    id: "navigation-sidebar-width",
    title: "Navigation sidebar width",
    description: "Width in points reserved for the left navigation sidebar. Use 0 with Top-Tabs layout.",
    keywords: "timeline sidebar navigation width side tabs layout",
    render: (view: any) =>
      ui.row({ gap: 8, align: "center" }, [
        ui.field({
          key: "navigation-sidebar-width-field",
          editor: navSidebarWidthEditor,
          placeholder: String(DEFAULT_NAV_SIDEBAR_WIDTH),
          mono: true,
          onSubmit: view.Handler((event: any) => setNavSidebarWidth(event.text ?? "")),
        }),
        ui.button({
          key: "navigation-sidebar-width-reset",
          text: "Reset",
          size: "small",
          onPress: view.Handler(() => setNavSidebarWidth(String(DEFAULT_NAV_SIDEBAR_WIDTH))),
        }),
      ]),
  })

  let expanded = false
  let listOffset: number | null = null // first row of a paged list; null follows the reading position
  let collapseTask: any = null
  let pollTask: any = null
  let fetchTimer: any = null
  let fetching = false
  let fetchAgain = false
  let disposed = false
  let narrow = Layout.Narrow()
  let loadedSig = "" // what the loaded turn list looked like when the questions were last read
  let full: { sessionId: string; users: Entry[]; version: number } | null = null

  // --- Questions --------------------------------------------------------------

  async function fetchUsers(sessionId: string): Promise<Entry[]> {
    const base = `/api/session/${Server.EncodeUri(sessionId)}/message?type=user&limit=${PAGE_SIZE}`
    const users: Entry[] = []
    let path = `${base}&order=asc`
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await Server.RequestAsync("GET", path)
      if (!res.ok) throw new Error(res.error ?? `HTTP ${res.status}`)
      const body = res.json ?? {}
      const data: any[] = Array.isArray(body.data) ? body.data : []
      if (data.length === 0) break
      for (const m of data) users.push(entryFromMessage(m))
      const next = body.cursor ? body.cursor.next : null
      if (!next) break
      path = `${base}&cursor=${Server.EncodeUri(next)}`
    }
    return users
  }

  function startFetch() {
    if (disposed) return
    if (fetching) {
      fetchAgain = true
      return
    }
    const routed = Sessions.Routed()
    if (!routed) return
    const sessionId = routed.id
    fetching = true
    task.spawn(async () => {
      try {
        const users = await fetchUsers(sessionId)
        if (disposed) return
        full = { sessionId, users, version: (full ? full.version : 0) + 1 }
        changed.Fire()
      } catch (err) {
        console.warn("[web-timeline] could not read the session's questions:", err)
      } finally {
        fetching = false
        if (fetchAgain && !disposed) {
          fetchAgain = false
          startFetch()
        }
      }
    })
  }

  function scheduleFetch(seconds: number) {
    if (disposed || fetchTimer) return
    fetchTimer = task.delay(seconds, () => {
      fetchTimer = null
      startFetch()
    })
  }

  // The server list, plus any question the view already shows that the last
  // read has not caught up with. Until the first read lands, the loaded turns
  // stand in, so the rail never waits for the server to appear. A loaded
  // turn's own text wins over the server's, which for a comment on a quoted
  // passage starts with the quoted words instead of what the user wrote.
  function userEntries(sessionId: string, turns: any[]): Entry[] {
    const loaded = turns.filter((t: any) => t.role === "user")
    if (!full || full.sessionId !== sessionId) return loaded.map(entryFromTurn)
    const known = new Set(full.users.map((u: Entry) => u.messageId))
    const extra = loaded.filter((t: any) => !known.has(t.messageId)).map(entryFromTurn)
    const users = extra.length ? full.users.concat(extra) : full.users
    const own = new Map<string, string>()
    for (const t of loaded) if (t.text) own.set(t.messageId, t.text)
    if (own.size === 0) return users
    return users.map((u: Entry) => (own.has(u.messageId) ? { ...u, text: own.get(u.messageId) as string } : u))
  }

  Timeline.Changed.Connect(() => {
    changed.Fire()
    const routed = Sessions.Routed()
    if (!routed) return
    const turns = (Timeline.Turns(routed.id) ?? []) as any[]
    const sig = turns.length + ":" + (turns.length ? turns[turns.length - 1].id : "")
    if (sig === loadedSig) return
    loadedSig = sig
    scheduleFetch(REFETCH_SECONDS)
  })
  Timeline.ActiveMessageChanged.Connect(() => changed.Fire())
  Sessions.RoutedChanged.Connect(() => {
    changed.Fire()
    loadedSig = ""
    scheduleFetch(0.01)
  })
  hidden.Changed.Connect(() => changed.Fire())
  scheduleFetch(0.01)

  // The host does not redraw the overlay when the window changes shape, so
  // watch the one layout fact the rail depends on.
  function pollLayout() {
    if (disposed) return
    const nextNarrow = Layout.Narrow()
    if (nextNarrow !== narrow) {
      narrow = nextNarrow
      changed.Fire()
    }
    pollTask = task.delay(POLL_SECONDS, pollLayout)
  }
  pollTask = task.delay(POLL_SECONDS, pollLayout)

  function cancelCollapse() {
    if (!collapseTask) return
    collapseTask.cancel()
    collapseTask = null
  }

  // The rail and the panel are one node whose bounds grow, so the pointer
  // stays inside it while it expands. The short delay absorbs a stray leave
  // as the pointer crosses from the rail into the panel.
  function onHover(ev: any) {
    if (ev.entered) {
      cancelCollapse()
      if (expanded) return
      expanded = true
      listOffset = null
      changed.Fire()
      return
    }
    if (!expanded) return
    cancelCollapse()
    collapseTask = task.delay(COLLAPSE_SECONDS, () => {
      collapseTask = null
      if (!expanded) return
      expanded = false
      changed.Fire()
    })
  }

  ctx.Disposing.Connect(() => {
    disposed = true
    cancelCollapse()
    if (pollTask) pollTask.cancel()
    if (fetchTimer) fetchTimer.cancel()
  })

  // --- Collapsed rail ---------------------------------------------------------

  function tickNode(t: Entry, active: boolean, size: { w: number; h: number }) {
    return ui.box({
      key: t.id,
      w: active ? TICK_ACTIVE_W : size.w,
      h: size.h,
      radius: size.h / 2,
      fill: active ? "text-strong" : "border-base",
    })
  }

  function moreNode(key: string) {
    return ui.box({ key, w: 4, h: 4, radius: 2, fill: "border-base", opacity: 0.55 })
  }

  // Ticks shrink to fit a long session; past that the rail shows a window of
  // ticks around the question being read, with a dot marking each hidden end.
  function railNode(users: Entry[], active: number, maxH: number) {
    let size: { w: number; h: number; gap: number } = TICK
    if (users.length * (TICK.h + TICK.gap) - TICK.gap > maxH) size = TICK_SMALL
    const pitch = size.h + size.gap
    const maxCount = Math.max(3, Math.floor((maxH + size.gap) / pitch))
    let start = 0
    let end = users.length
    if (users.length > maxCount) {
      start = clamp(active - Math.floor(maxCount / 2), 0, users.length - maxCount)
      end = start + maxCount
    }
    const ticks: any[] = []
    if (start > 0) ticks.push(moreNode("more-top"))
    for (let i = start; i < end; i++) ticks.push(tickNode(users[i], i === active, size))
    if (end < users.length) ticks.push(moreNode("more-bottom"))
    return ui.col({ key: "ticks", gap: size.gap, align: "start", px: 4, py: 6 }, ticks)
  }

  // --- Expanded panel ---------------------------------------------------------

  function rowNode(t: Entry, sessionId: string, active: boolean) {
    const props: any = {
      key: t.id,
      w: "full",
      h: ROW_H,
      px: 10,
      align: "center",
      radius: 8,
      hover: "surface-hover",
      press: "surface-press",
      cursor: "pointer",
      onPress: () => Timeline.ScrollToMessage(sessionId, t.messageId, { highlight: true }),
    }
    if (active) props.fill = "surface-selected"
    return ui.row(props, [
      ui.text(clip(t.text, ROW_CHARS) || "(无文本)", active ? STYLE_ROW_ACTIVE : STYLE_ROW_IDLE, {
        w: "full",
        maxLines: 1,
        truncate: true,
      }),
    ])
  }

  function moreRowNode(key: string, label: string, onPress: () => void) {
    return ui.row(
      {
        key,
        w: "full",
        h: ROW_H,
        px: 10,
        align: "center",
        radius: 8,
        hover: "surface-hover",
        press: "surface-press",
        cursor: "pointer",
        onPress,
      },
      [ui.text(label, STYLE_MORE, { w: "full", maxLines: 1, truncate: true })],
    )
  }

  // The overlay layer gets no wheel events, so the list never scrolls: it shows
  // every question that fits and, in a longer session, a window of questions
  // around the one being read, with a row above and below that pages further.
  function panelNode(users: Entry[], sessionId: string, active: number, maxH: number) {
    const pitch = ROW_H + ROW_GAP
    const fit = Math.max(3, Math.floor((maxH - PANEL_PAD * 2 + ROW_GAP) / pitch))
    const rows: any[] = []
    let shown = 0

    if (users.length <= fit) {
      for (let i = 0; i < users.length; i++) rows.push(rowNode(users[i], sessionId, i === active))
      shown = users.length
    } else {
      const room = fit - 2
      const lastStart = users.length - room
      const start =
        listOffset == null ? clamp(active - Math.floor(room / 2), 0, lastStart) : clamp(listOffset, 0, lastStart)
      const page = (to: number) => () => {
        listOffset = clamp(to, 0, lastStart)
        changed.Fire()
      }
      if (start > 0) {
        rows.push(moreRowNode("more-top", `↑ 前面还有 ${start} 条`, page(start - room)))
        shown++
      }
      for (let i = start; i < start + room; i++) rows.push(rowNode(users[i], sessionId, i === active))
      shown += room
      if (start + room < users.length) {
        rows.push(moreRowNode("more-bottom", `↓ 后面还有 ${users.length - start - room} 条`, page(start + room)))
        shown++
      }
    }

    return ui.col(
      {
        key: "panel",
        w: PANEL_W,
        h: shown * pitch - ROW_GAP + PANEL_PAD * 2,
        pad: PANEL_PAD,
        gap: ROW_GAP,
        radius: 12,
        fill: "surface-1",
        border: "border-weak",
        shadow: "floating",
        clip: 12,
        enter: "fade",
        exit: "fade",
      },
      rows,
    )
  }

  // --- Slot -------------------------------------------------------------------

  ctx.AddSlot({
    id: "rail",
    at: "window.overlay",
    render: (view: any, props: any) => {
      const sessionId = props.sessionId
      if (!sessionId || narrow || hidden.Get()) return null

      const turns = (Timeline.Turns(sessionId) ?? []) as any[]
      const users = userEntries(sessionId, turns)
      if (users.length < MIN_TURNS) return null

      const activeId = Timeline.ActiveMessage()
      const height: number = props.height ?? 800
      const active = activeIndex(users, turns, activeId)
      const version = [
        sessionId,
        users.length,
        users.length ? users[users.length - 1].id : "",
        activeId ?? "",
        navSidebarWidth.Version(),
        expanded ? "x" : "c",
        listOffset ?? "f",
        full ? full.sessionId + ":" + full.version : "none",
        changed.Version(),
        hidden.Version(),
      ].join(":")

      return view.Memo("rail", version, () => {
        const railMax = Math.min(RAIL_MAX_H, Math.round(height * 0.6))
        const panelMax = Math.max(railMax + 20, Math.min(PANEL_MAX_H, height - PANEL_FREE_H))
        const body = expanded ? panelNode(users, sessionId, active, panelMax) : railNode(users, active, railMax)
        const railLeft = navSidebarWidth.Get() + RAIL_OFFSET

        return ui.col(
          {
            key: "root",
            pin: { left: railLeft, top: 0, bottom: 0 },
            justify: "center",
            align: "start",
          },
          [ui.col({ key: "rail", align: "start", layout: true, onHover }, [body])],
        )
      })
    },
  })

  // --- Command ---------------------------------------------------------------

  ctx.AddCommand({
    id: "toggle",
    title: "Timeline: 显示/隐藏时间线",
    description: "在聊天区左侧显示或隐藏提问时间线",
    keywords: "timeline 历史 轨迹 消息 跳转",
    slash: { name: "timeline" },
    requiresSession: true,
    run: () => {
      hidden.Set(!hidden.Get())
    },
  })
})
