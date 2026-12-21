import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

// Session timeline rail for the OpenCode web UI.
//
// A slim rail of ticks floats at the right edge of the chat area, one tick per
// question the user asked. Hovering the rail expands it into a list of those
// questions; clicking one scrolls the session to that message and pulses it.
// The question being read stays highlighted. Nothing to open, no keybind.

declare const task: any

const MIN_TURNS = 2 // a single question needs no rail
const RAIL_OFFSET = 20 // from the chat area's right edge, clear of its scrollbar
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

const TICK = Object.freeze({ w: 12, h: 3, gap: 5 })
const TICK_SMALL = Object.freeze({ w: 10, h: 2, gap: 3 })
const TICK_ACTIVE_W = 20
const STYLE_ROW_ACTIVE = Object.freeze({ size: 12.5, lineHeight: 18, color: "text-strong" })
const STYLE_ROW_IDLE = Object.freeze({ size: 12.5, lineHeight: 18, color: "text-base" })
const STYLE_MORE = Object.freeze({ size: 11.5, lineHeight: 18, color: "text-weaker" })

function clip(text: string, max: number): string {
  const s = (text ?? "").replace(/\s+/g, " ").trim()
  return s.length > max ? s.slice(0, max - 1) + "…" : s
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high)
}

// Index in `users` of the question the session view is currently reading:
// the last question at or above the message anchored at the top of the view.
function activeUserIndex(turns: any[], users: any[], activeId: string | null): number {
  const last = users.length - 1
  if (!activeId) return last
  const pos = turns.findIndex((t: any) => t.messageId === activeId)
  if (pos < 0) return last
  for (let i = pos; i >= 0; i--) {
    if (turns[i].role !== "user") continue
    const at = users.findIndex((u: any) => u.id === turns[i].id)
    return at < 0 ? last : at
  }
  return 0
}

export default plugin.defineWindow((ctx: any) => {
  const Timeline = ctx.GetService("Timeline")
  const Layout = ctx.GetService("Layout")
  const Sessions = ctx.GetService("Sessions")
  const Store = ctx.GetService("Store")

  const changed = ctx.CreateSignal()
  const hidden = Store.Memory("rail-hidden", false)

  let expanded = false
  let listOffset: number | null = null // first row of a paged list; null follows the reading position
  let collapseTask: any = null
  let pollTask: any = null
  let disposed = false
  let narrow = Layout.Narrow()
  let side = 0 // width the open side panel takes from the chat area's right edge

  Timeline.Changed.Connect(() => changed.Fire())
  Timeline.ActiveMessageChanged.Connect(() => changed.Fire())
  hidden.Changed.Connect(() => changed.Fire())

  // The host does not redraw the overlay when the side panel opens or closes,
  // so watch the layout facts the rail depends on. SideWidth keeps reporting a
  // width while the region is closed, hence RegionOpen.
  function pollLayout() {
    if (disposed) return
    const routed = Sessions.Routed()
    const nextSide = routed && Layout.RegionOpen(routed.id) ? Layout.SideWidth() : 0
    const nextNarrow = Layout.Narrow()
    if (nextSide !== side || nextNarrow !== narrow) {
      side = nextSide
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
  })

  // --- Collapsed rail ---------------------------------------------------------

  function tickNode(t: any, active: boolean, size: { w: number; h: number }) {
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
  function railNode(users: any[], activeIndex: number, maxH: number) {
    let size: { w: number; h: number; gap: number } = TICK
    if (users.length * (TICK.h + TICK.gap) - TICK.gap > maxH) size = TICK_SMALL
    const pitch = size.h + size.gap
    const maxCount = Math.max(3, Math.floor((maxH + size.gap) / pitch))
    let start = 0
    let end = users.length
    if (users.length > maxCount) {
      start = clamp(activeIndex - Math.floor(maxCount / 2), 0, users.length - maxCount)
      end = start + maxCount
    }
    const ticks: any[] = []
    if (start > 0) ticks.push(moreNode("more-top"))
    for (let i = start; i < end; i++) ticks.push(tickNode(users[i], i === activeIndex, size))
    if (end < users.length) ticks.push(moreNode("more-bottom"))
    return ui.col({ key: "ticks", gap: size.gap, align: "end", px: 4, py: 6 }, ticks)
  }

  // --- Expanded panel ---------------------------------------------------------

  function rowNode(t: any, sessionId: string, active: boolean) {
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
  function panelNode(users: any[], sessionId: string, activeIndex: number, maxH: number) {
    const pitch = ROW_H + ROW_GAP
    const fit = Math.max(3, Math.floor((maxH - PANEL_PAD * 2 + ROW_GAP) / pitch))
    const rows: any[] = []
    let shown = 0

    if (users.length <= fit) {
      for (let i = 0; i < users.length; i++) rows.push(rowNode(users[i], sessionId, i === activeIndex))
      shown = users.length
    } else {
      const room = fit - 2
      const lastStart = users.length - room
      const start =
        listOffset == null ? clamp(activeIndex - Math.floor(room / 2), 0, lastStart) : clamp(listOffset, 0, lastStart)
      const page = (to: number) => () => {
        listOffset = clamp(to, 0, lastStart)
        changed.Fire()
      }
      if (start > 0) {
        rows.push(moreRowNode("more-top", `↑ 前面还有 ${start} 条`, page(start - room)))
        shown++
      }
      for (let i = start; i < start + room; i++) rows.push(rowNode(users[i], sessionId, i === activeIndex))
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
      const users = turns.filter((t: any) => t.role === "user")
      if (users.length < MIN_TURNS) return null

      const activeId = Timeline.ActiveMessage()
      const height: number = props.height ?? 800
      const activeIndex = activeUserIndex(turns, users, activeId)
      const version = [
        sessionId,
        users.length,
        users.length ? users[users.length - 1].id : "",
        activeId ?? "",
        expanded ? "x" : "c",
        listOffset ?? "f",
        changed.Version(),
        hidden.Version(),
      ].join(":")

      return view.Memo("rail", version, () => {
        const railMax = Math.min(RAIL_MAX_H, Math.round(height * 0.6))
        const panelMax = Math.max(railMax + 20, Math.min(PANEL_MAX_H, height - PANEL_FREE_H))
        const body = expanded
          ? panelNode(users, sessionId, activeIndex, panelMax)
          : railNode(users, activeIndex, railMax)

        return ui.col(
          {
            key: "root",
            pin: { right: side + RAIL_OFFSET, top: 0, bottom: 0 },
            justify: "center",
            align: "end",
          },
          [ui.col({ key: "rail", align: "end", layout: true, onHover }, [body])],
        )
      })
    },
  })

  // --- Command ---------------------------------------------------------------

  ctx.AddCommand({
    id: "toggle",
    title: "Timeline: 显示/隐藏时间线",
    description: "在聊天区右侧显示或隐藏提问时间线",
    keywords: "timeline 历史 轨迹 消息 跳转",
    slash: { name: "timeline" },
    requiresSession: true,
    run: () => {
      hidden.Set(!hidden.Get())
    },
  })
})
