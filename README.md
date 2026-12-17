# dsh-custom-theme

DeepSeek Harness WebUI 的自定义主题工作室插件：在左侧栏提供独立的「主题」管理入口，支持多套主题方案库、多选定时轮换、统一默认方案 + 单方案独立覆写、6 种平铺与构图方式、定向渐变遮罩、动图/视频动态控制以及性能降级兜底。

![自定义主题工作室界面预览](docs/studio-preview.jpg)

> 安装启用即内置 **DeepSeek、ChatGPT、Claude、Gemini** 4 套默认主题壁纸开箱即用（默认激活 DeepSeek，且 4 套均已加入轮播池，支持 `Alt+Shift+T` 一键切换），也随时可一键恢复宿主纯默认外观或导入你自己的图片、动图与视频。

## 内置初始壁纸预览

| DeepSeek（默认） | ChatGPT |
| :---: | :---: |
| ![DeepSeek 默认壁纸](docs/preview.jpg) | ![ChatGPT 壁纸](docs/preview-chatgpt.jpg) |
| **Claude** | **Gemini** |
| ![Claude 壁纸](docs/preview-claude.jpg) | ![Gemini 壁纸](docs/preview-gemini.jpg) |

## 核心特性

- **左侧栏专属入口**：注册到 DSH 左侧导航栏（`sidebar.panellist` + `main`），点击「主题」直接进入全页面主题工作室，无需翻找深层设置项。
- **全局默认 + 单方案覆写闭环**：
  - 「全局默认方案」管理通用参数（平铺方式、遮罩、界面通透度、毛玻璃、配色等）。
  - 每套独立主题方案默认继承全局参数，按需对任意项单独覆写；已覆写项带有明确角标高亮，支持**单项恢复继承**、**整套重置**与**一键同步为全局默认（Promote to Global）**。
- **多选方案库与定时轮换**：
  - 支持一次批量导入多张本地图片 / 动图（GIF / WebP / APNG）/ 视频，自动托管进 IndexedDB 防止裂图，并根据宽高比与平均亮度智能初始化推荐构图。
  - 支持网络 URL 导入（优先本地缓存，受 CORS 限制时回退直连并带离线渐变兜底）。
  - 支持收藏置顶、多选勾选加入轮播池、按设定间隔顺序或随机定时切换，以及手动上一张/下一张与快捷键（`Alt+Shift+T`）。
- **多种平铺与精细构图**：
  - 6 种平铺模式：`cover`（铺满裁剪）、`contain`（完整适应）、`contain-blur`（完整适应 + 离屏预渲染模糊补边）、`stretch`（拉伸铺满）、`tile`（平铺重复）、`center`（原图居中）。
  - 9 宫格对齐锚点 + 缩放比例（50%–250%）+ X/Y 百分比位移（-50%–50%）。
- **可读性与性能兜底**：
  - 6 种定向渐变遮罩（均匀 / 左暗右透 / 右暗左透 / 上暗下透 / 下暗上透 / 四周暗角）。
  - 壁纸自动提色经明度/饱和度钳制与 WCAG 对比度兜底；支持代码块不透明度下限保护与方案锁定浅/深色模式。
  - `contain-blur` 采用离屏 Canvas 预渲染静态模糊缓存避免实时 GPU 掉帧；支持窗口失焦自动暂停视频/动图、视频强制静音、一键「省电/关闭特效」降级开关与窄屏自动降级。
  - 支持 JSON 配置导出与导入。

## 开发与验证

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm build
pnpm verify:pack
pnpm test
```

## 安装到 DeepSeek Harness

```bash
# 从 npm 安装（推荐）
dsh plugin --profile web add @nzyaltair/dsh-custom-theme

# 桌面版（Desktop profile）
dsh plugin --profile desktop add @nzyaltair/dsh-custom-theme
```

卸载插件后所有 DOM 样式、CSS 变量与 Token 覆写会自动撤回，界面完整恢复默认。
