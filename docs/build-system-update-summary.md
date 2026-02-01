# 配置更新总结（已修正）

此文档为本仓库当前构建/打包相关配置的简要说明（基于仓库中实际存在的文件）。此前的版本中提及的一些辅助脚本和配置文件（如 pixi.toml、switch-to-*.ps1、.vscodeignore.webpack/.vscodeignore.tsc、专用 PowerShell 打包脚本、以及若干 .vscode 调试配置示例）并未包含在当前仓库中。为避免误导，本文件保留并纠正对实际可用内容的说明。

## 当前仓库中的重要构建资产

- 根目录 package.json：定义了扩展的元信息、激活事件、contributes、以及若干构建脚本（包括切换 main 字段的便捷脚本）。
  - 注意：当前 package.json 中确实包含两个用于切换入口点的便捷脚本：
    - `use:webpack` —— 将 package.json 的 `main` 字段切换为 `./dist/extension.js`（用于 Webpack 打包后运行）
    - `use:tsc` —— 将 package.json 的 `main` 字段切换为 `./out/extension.js`（用于 tsc 编译输出运行）

- packages/webview：Quasar/Vue 前端项目，包含自己的 package.json（`packages/webview/package.json`），并通过工作区脚本与主仓库构建流程协作。
  - 常用前端脚本：`dev`、`build`、`lint` 等（见 packages/webview/package.json）。

- BuildNovelHelper.nsi：存在于仓库根目录，用于生成 Windows Installer（NSIS）安装包的脚本（若你打算制作独立安装包，可参考此文件）。

## 如何在本仓库进行常见操作（基于现有脚本）

- 构建 Webview（前端）

  在仓库根目录：
  - 构建前端 SPA：
    npm run build:webview
  - 本地开发（热重载）：
    npm run dev:webview

- 打包/构建扩展主体

  根 package.json 中已有多种脚本：
  - 使用 esbuild 打包扩展（单文件打包到 out/extension.js）：
    npm run bundle:ext
  - 使用 webpack（若配置并且你在本地维护 webpack 配置）：
    npm run build:extension
  - 也有 tsc 的 `compile`/`watch` 等脚本用于 TypeScript 编译

- 切换 `main` 字段（简易方式）
  - 切换到 Webpack 模式（将 main 指向 dist）:
    npm run use:webpack
  - 切换到 TypeScript 模式（将 main 指向 out）:
    npm run use:tsc

  这些脚本只是对 package.json 的 `main` 字段做修改，真实运行前请确保对应的构建输出已存在（例如 dist/extension.js 或 out/extension.js）。

## 关于此前文档中提及但当前仓库并不存在的项

有历史/外部文档提及的下列辅助文件或自动化脚本并不在本仓库中（截至当前提交）：
- pixi.toml
- switch-to-webpack.ps1 / switch-to-tsc.ps1 / package.ps1
- `.vscodeignore.webpack` / `.vscodeignore.tsc`（多版本 .vscodeignore）
- 某些定制的 .vscode/launch.json 示例（若需可手工添加到本地 .vscode/）

如果你的工作流程需要这些脚本或配置，请谨慎从外部模板引入，或按需编写并在仓库中提交，以保证团队一致性。

## 打包与发布建议（简明）

- 开发调试：优先在前端运行 `npm --workspace=packages/webview run dev`，并在扩展上使用 `use:tsc` + watch/webpack 的组合以快速迭代。
- 发布打包：确保前端 SPA（packages/webview/dist/spa/）先生成，再构建扩展主体；若使用 Webpack 模式，确保 `main` 指向 `./dist/extension.js` 并包含所有必要的原生模块。

## 校验打包产物

打包前用工具检查生成的 VSIX 内容（示例）：

- 手动检查 dist 或 out 目录是否包含扩展入口文件
- 确保前端产物存在于 `packages/webview/dist/spa/`（若扩展依赖于预构建的 SPA）

## 小结

- 当前仓库确实提供了切换 `main` 字段的辅助脚本（`use:webpack` / `use:tsc`）以及标准的前端/后端构建脚本。
- 许多以前文档中提及的“辅助配置/脚本”并非仓库内文件；若需要相应的自动化，请在团队内统一添加并提交。

（本文旨在反映仓库当前真实内容，避免因参考不存在文件而导致的误操作）
