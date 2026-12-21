import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

// Session timeline for the OpenCode web UI.
//
// - Panel "timeline": a virtualized list of every user/assistant turn of the
//   routed session. Clicking a turn scrolls the session view to it (with a
//   pulse highlight) through the host Timeline service.
// - /timeline: open the panel (also available from the sidebar "+" launcher).
// - The turn the session view currently shows stays highlighted in the panel.
// Pure point-and-click: no keybinds.

const ROLE_LABEL_USER = "我"
const ROLE_LABEL_AI = "AI"
const SUMMARY_CHARS = 120

function pad2(n: number): string {
  return n < 10 ? "0" + n : "" + n
}

function hhmm(epochMs: number): string {
  if (!epochMs) return "--:--"
  const d = new Date(epochMs)
  return pad2(d.getHours()) + ":" + pad2(d.getMinutes())
}

function clip(text: string, max: number): string {
  const s = (text ?? "").replace(/\s+/g, " ").trim()
  return s.length > max ? s.slice(0, max - 1) + "…" : s
}

export default plugin.defineWindow((ctx: any) => {
  const Timeline = ctx.GetService("Timeline")
  const Sessions = ctx.GetService("Sessions")
  const Layout = ctx.GetService("Layout")

  // Panel state. The host re-calls render when a signal we read in it fires;
  // route it all through one signal and put its version in every memo key.
  const changed = ctx.CreateSignal()
  let onlyUser = false

  Timeline.Changed.Connect(() => changed.Fire())
  Timeline.ActiveMessageChanged.Connect(() => changed.Fire())
  Sessions.RoutedChanged.Connect(() => changed.Fire())

  function routedId(): string | null {
    const s = Sessions.Routed()
    return s ? s.id : null
  }

  function turnsOf(sessionId: string): any[] {
    return (Timeline.Turns(sessionId) ?? []) as any[]
  }

  function jumpTo(sessionId: string, messageId: string) {
    Timeline.ScrollToMessage(sessionId, messageId, { highlight: true })
  }

  // --- Panel rows -----------------------------------------------------------

  const STYLE_ROLE = Object.freeze({ size: 11, color: "text-weaker" })
  const STYLE_TIME = Object.freeze({ size: 11, color: "text-weaker" })
  const STYLE_SUMMARY_USER = Object.freeze({ size: 12.5, lineHeight: 18, color: "text-strong" })
  const STYLE_SUMMARY_AI = Object.freeze({ size: 12.5, lineHeight: 18, color: "text-base" })

  function rowNode(t: any, sessionId: string, activeId: string | null): any {
    const isUser = t.role === "user"
    const isActive = activeId != null && t.messageId === activeId
    const summary = clip(t.text ?? "", SUMMARY_CHARS) || (isUser ? "(无文本)" : "(生成中…)")
    const meta: string[] = [hhmm(t.timestamp)]
    if (!isUser && t.steps > 1) meta.push(t.steps + " 步")
    return ui.row(
      {
        key: t.id,
        w: "full",
        px: 10,
        py: 8,
        gap: 10,
        align: "start",
        radius: 8,
        fill: isActive ? "surface-selected" : isUser ? "surface-1" : "bg-weak",
        hover: "surface-hover",
        press: "surface-press",
        onPress: view0Handler(sessionId, t.messageId),
      },
      [
        ui.badge({
          key: "role",
          text: isUser ? ROLE_LABEL_USER : ROLE_LABEL_AI,
          variant: isUser ? "accent" : "neutral",
        }),
        ui.col({ key: "body", w: "full", gap: 3, shrink: true }, [
          ui.row({ key: "meta", gap: 6, align: "center" }, [
            ui.text(meta.join(" · "), STYLE_TIME),
            !t.completed ? ui.text("…", STYLE_TIME) : null,
          ]),
          ui.text(summary, isUser ? STYLE_SUMMARY_USER : STYLE_SUMMARY_AI),
        ]),
      ],
    )
  }

  // onPress closures are created per row; plain JS functions are accepted
  // directly as handlers, so no view.Handler is needed here.
  function view0Handler(sessionId: string, messageId: string) {
    return () => jumpTo(sessionId, messageId)
  }

  // --- Panel ----------------------------------------------------------------

  ctx.AddPanel({
    id: "timeline",
    title: "Timeline",
    description: "会话时间线：点击任意轮次跳转到该消息",
    icon: "list",
    width: 320,
    render: (view: any, props: any) => {
      const sessionId = props.sessionId
      if (!sessionId) {
        return ui.col({ w: "full", pad: 16 }, [
          ui.text("没有打开的会话", { color: "text-weak" }),
        ])
      }

      // Read reactive state before memoizing, and fold all of it into the
      // memo version so the list rebuilds when anything changes.
      const turns = turnsOf(sessionId)
      const activeId = Timeline.ActiveMessage()
      const userCount = turns.reduce(
        (n: number, t: any) => (t.role === "user" ? n + 1 : n),
        0,
      )

      const version =
        sessionId +
        ":" +
        turns.length +
        ":" +
        (turns.length ? turns[turns.length - 1].id : "") +
        ":" +
        (activeId ?? "") +
        ":" +
        (onlyUser ? "u" : "a") +
        ":" +
        changed.Version()

      return view.Memo("timeline", version, () => {
        const rows = onlyUser ? turns.filter((t: any) => t.role === "user") : turns
        if (rows.length === 0) {
          return ui.col({ w: "full", pad: 16, gap: 8 }, [
            ui.text(onlyUser ? "还没有你的消息" : "会话还没有内容", { color: "text-weak" }),
          ])
        }

        const header = ui.row({ key: "head", w: "full", px: 12, py: 8, gap: 8, align: "center" }, [
          ui.text(
            onlyUser ? `${userCount} 条我的消息` : `${turns.length} 个轮次`,
            { size: 11, color: "text-faint", grow: 1 },
          ),
          ui.button({
            key: "filter",
            text: onlyUser ? "显示全部" : "只看我的",
            size: "small",
            onPress: () => {
              onlyUser = !onlyUser
              changed.Fire()
            },
          }),
        ])

        const list = ui.virtualList({
          key: "list",
          w: "full",
          grow: 1,
          pad: 4,
          gap: 6,
          count: rows.length,
          estimatedRowHeight: 56,
          version: version,
          rowKey: (i: number) => rows[i].id,
          rowVersions: rows.map((t: any) =>
            (activeId != null && t.messageId === activeId ? "1" : "0") + ":" + t.id,
          ),
          renderRow: (i: number) => rowNode(rows[i], sessionId, activeId),
        })

        return ui.col({ w: "full", h: "full", fill: "bg-base", gap: 4 }, [header, list])
      })
    },
  })

  // --- Commands -------------------------------------------------------------

  ctx.AddCommand({
    id: "open",
    title: "Timeline: 打开时间线面板",
    description: "在侧栏列出本会话全部轮次，点击跳转",
    keywords: "timeline 历史 轨迹 消息 跳转",
    slash: { name: "timeline" },
    requiresSession: true,
    run: () => {
      Layout.OpenPanel("timeline")
    },
  })
})
