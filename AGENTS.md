# AGENTS.md

`dsh-custom-theme` 项目开发规范。

## 项目概览

DeepSeek Harness WebUI 的自定义主题工作室插件：
- **入口**：通过 DSH 官方扩展点注册左侧栏按钮（`sidebar.panellist`）、专属主题管理页（`main`）、悬浮实时调参窗（`shell.overlay`）与对话顶栏快捷按钮（`conversation.session.header.utilities`），以及 `ctx.theme.overrideTokens()` / `ctx.theme.setTheme()`。
- **零核心改动 & 完全可逆**：所有样式、背景层、监听器和定时轮换都在 `ctx.effect` 清理函数中完整撤回，卸载即恢复默认。
- **自包含 UI 控件**：不导入 `@deepseek-ai/dsh-client-ui-primitives` 等宿主内部 UI 组件包，全部使用自有 React 组件 + `--dsw-alias-*` Token + CSS Modules（`.module.css`）。

## 模块结构

- `src/theme-schema.ts`：领域模型、默认配置、继承合并、覆写判断/重置/提升、清洗校验与 JSON 导出导入（纯 TS，无 DOM）。
- `src/index.ts` / `src/invariant.ts`：Host 侧入口（零运行时依赖）与包所有权声明。
- `src/client/color.ts`：色彩数学、WCAG 对比度、提色明度/饱和度钳制与安全色板派生。
- `src/client/tokens.ts`：`--dsw-*` Token 覆写计算与内置浅/深预设。
- `src/client/media-db.ts`：IndexedDB（`dsh-custom-theme-assets`）Blob 存储与孤儿清理。
- `src/client/default-wallpaper.ts` / `src/client/assets/{deepseek,chatgpt,claude,gemini}.webp`：内置 4 套初始壁纸资产（默认激活 DeepSeek），构建时内联至客户端产物并按需写入 IndexedDB（不进 `localStorage`）。
- `src/client/media-pipeline.ts`：图片/动图（GIF/WebP/APNG）/视频导入、首帧封面与缩略图生成、`contain-blur` 离屏预渲染模糊缓存与智能初始化。
- `src/client/applier.ts`：DOM 背景层（6 种平铺模式、9 宫格 + 缩放位移、6 种整屏/定向渐变遮罩与按区域无缝遮罩）、独立对话及右侧栏文字区底板、对话区 4 种对齐方式与自定义列宽、失焦暂停、浅/深色绑定、窄屏降级及 DSH 宿主布局兼容 CSS。
- `src/client/rotation.ts`：多选方案轮播池的顺序/随机定时调度器。
- `src/client/store.ts` / `locales.ts` / `ThemeSidebarIcon.tsx` / `ThemeStudioPage.tsx` / `ThemeLiveTuner.tsx` / `ThemeHeaderTunerButton.tsx` / `index.ts`：客户端状态、双语文案、左侧图标、主题工作室界面与悬浮实时调参窗。

## 关键约束

- 背景层 `#dsw-theme-bg` 始终沉底在 `position: fixed; z-index: -1`，严禁给 `#root` 添加 `position`/`z-index`/`backdrop-filter`。
- 侧边栏与输入框毛玻璃必须挂载在 `::before` 伪元素上，避免形成 fixed 包含块或 Backdrop Root 裁剪斜杠菜单。
- 浅色弹窗选择器使用零特异性 `:where(#root, body)`，避免 ID 权重压过深色模式规则。
- 媒体资产与缓存 Blob 全部存 IndexedDB，严禁塞入 `localStorage`；删除/替换方案时同步清理旧 Blob。
- `lib/` 为构建产物，不手改；改动后运行 `pnpm typecheck && pnpm lint && pnpm build && pnpm verify:pack && pnpm test`。
