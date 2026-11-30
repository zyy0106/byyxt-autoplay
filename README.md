# byyxt-autoplay

博雅云学堂的浏览器启动、任务播放和本地进度工具。请使用自己的账号和获准的课程，并遵守学校和平台要求。

## Windows 使用

[中文新手指南](docs/新手指南.md) · [常见问题排查](docs/常见问题.md)

1. 下载仓库 ZIP 并解压到可写目录，双击 `点击这里一键开始.bat`。首次运行需要联网准备 Node.js 和 Playwright。Windows 默认优先使用已安装的 Edge，检测不到时才下载 Chromium。
2. 在云学堂从课程进入「学习任务」，复制地址栏中的任务详情页地址（包含 `statudentsHomeDetails`、`training_id` 和 `spu_guid`），按终端提示粘贴一次。
3. 如需登录，在程序打开的浏览器中完成官方登录和验证。有效会话可在下次启动时继续使用。浏览器若提示需点击播放，请使用页面上的播放按钮。
4. 设备超限或访问被拒绝时程序停止。已完成以任务列表所显示的状态为准。

配置、独立浏览器资料、运行日志和进度位于 `%LOCALAPPDATA%\byyxt-autoplay`。首次保存任务地址后，可编辑其中的 `config.local.json`，也可以清空其中的 `targetUrl`，下次启动时重新选择。旧版源码目录内的配置及会话资料需要留在原处，新版首次运行会重新初始化。

## 常见问题

- 下载失败时检查联网和剩余空间。系统若限制运行 PowerShell 脚本，可请管理员按设备管理规则安装受支持的 Node.js 和 npm。
- 播放结束后若平台还显示未完成，请在平台任务列表核对。跳过和超时会报告为未完成或超时。
- 强制关闭后如果提示有遗留锁，先确认程序和它打开的浏览器都已关闭，再删除数据目录里的 `.run.lock`。
- 第一次双击中文入口时会尝试在桌面创建同名快捷方式，图标是蓝底白色播放键。

## 其他入口

- macOS / Linux 可运行 `bash start.sh`，需要可用的图形桌面和浏览器系统依赖。
- 油猴用户可安装 `byyxt-autoplay.user.js`，在已登录的任务页使用悬浮面板。它遵循浏览器自身的播放限制。
- Node.js 需要 20 或以上。可用 `node start.js --help` 查看启动参数。依赖由 `package-lock.json` 锁定。运行 `npm run check` 检查 JavaScript 语法。维护者可用 `start.bat --check` 检查配置和依赖，再运行 `npm test` 执行本地测试。自检和测试均不打开课程网站。
- `config.example.json` 是用户数据目录的配置参考。`browser` 支持 `auto`（默认）、`edge`、`chrome` 和 `chromium`；`limit` 为 0 时不限制本次处理数量。两个超时字段使用毫秒。
- 旧版 OCR 源文件保留供历史维护，现行启动流程不加载它、不安装 Python 依赖。登录凭据只在官方浏览器页面输入。

## License

[MIT](LICENSE) © 2026 zyy0106
