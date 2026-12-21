# opencode-plugin-web-timeline

为 OpenCode **网页版**（本地 `opencode serve` + 浏览器打开）补上会话时间线导航：

- **Timeline 侧栏面板**：列出当前会话的全部轮次（我的消息 / AI 回复），显示时间、
  摘要和步数；**点击任意轮次，主会话视图直接跳转到那条消息并高亮**。
- **当前阅读位置同步**：视口顶部所在的消息在面板中保持选中高亮。
- **过滤**：一键"只看我的消息"。
- **打开方式**（纯点击，无快捷键）：侧栏"+"添加 Timeline 标签页，或在输入框输入
  `/timeline`。

底层使用 OpenCode GUI 插件 API（contract 1.22）的 `Timeline` 服务
（`Turns` / `ScrollToMessage` / `ActiveMessage`），只读、无特权能力。

## 安装

```sh
./install.sh
```

然后刷新浏览器里的 OpenCode 页面，确认一次"启用插件"弹窗即可。

重复运行 `install.sh` 是安全的：如果已安装的正是当前源码版本，脚本什么都不做
（不触碰文件，因此不会触发重新启用弹窗）；源码有变化时才更新安装。

开发模式（改源码后只需刷新页面重新启用，无需重装）：

```sh
./install.sh --link
```

卸载（一键）：

```sh
./uninstall.sh
```

## 已知边界

- 每次插件文件内容变化后，客户端会因哈希校验重新询问一次"启用"（OpenCode 的
  安全机制），属正常现象。
- 插件同时适用于 OpenCode Desktop（同一 GUI 插件体系）；TUI 自带
  `<leader>g` 时间线，无需本插件。

## 文件结构

```
install.sh          一键安装（幂等）/ 更新 / 开发链接
uninstall.sh        一键卸载
web-timeline/       插件本体（GUI 插件目录）
  plugin.toml       清单
  init.ts           窗口半体：面板 + 打开命令
```
