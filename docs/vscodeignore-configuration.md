# .vscodeignore 配置说明（已修订）

## 重要提示

本说明介绍在打包 VS Code 扩展时需要注意的 `.vscodeignore` 配置要点。仓库中可能会有不同团队或流程下的变体，但当前仓库并未包含多个并行的 `.vscodeignore.*` 文件（如 `.vscodeignore.webpack` / `.vscodeignore.tsc`）。如果你在团队中制定了多种打包模式，可以选择在仓库中添加对应的变体并在打包脚本中切换，但在当前代码树中请以实际存在的 `.vscodeignore` 为准。

## 最重要的一点：前端 SPA 产物必须包含在 VSIX（若扩展运行依赖前端静态产物）

对于本项目，前端位于 `packages/webview`，构建输出通常放在 `packages/webview/dist/spa/`。若扩展在运行时依赖这些静态文件（即 webview 使用预构建产物），请确保这些产物不会被 `.vscodeignore` 排除。

推荐的关键规则示例：

```gitignore
# 先排除 webview 源码（如果希望不带源码进包）
packages/webview/**

# 再明确保留构建产物目录
!packages/webview/dist/
!packages/webview/dist/spa/
!packages/webview/dist/spa/**
```

该组合保证了：
- 不把前端源码（packages/webview/src/）包含到 VSIX（减少体积），
- 但保留 Quasar/Vite/webpack 构建出的静态产物（dist/spa），这些文件对运行时的 webview 至关重要。

## 关于多模式（Webpack vs tsc）

- 如果你的打包流程为“Webpack 模式”，通常会把 node_modules 中的大部分依赖打包进 bundle，此时 VSIX 可以不包含完整的 node_modules，从而减小体积；但需要保留原生模块（例如 `@vscode/sqlite3`）或在打包后把它们特殊处理以确保运行时可用。

- 如果你的打包流程为“TypeScript 模式”（直接使用 out/ 下的 JS 与完整 node_modules 运行），则需要在 `.vscodeignore` 中谨慎不要排除运行时所需的 node_modules 项目。

注意：上述两套策略需要团队在打包脚本中明确同步（即切换 `main` 字段、切换 .vscodeignore 版本等），但当前仓库没有内置的 `.vscodeignore.webpack` / `.vscodeignore.tsc`，如需采用请在仓库中加入并把切换脚本一并提交。

## 常见问题与排查

- 问：扩展安装后 webview 空白或静态资源 404？
  - 答：确认 `packages/webview/dist/spa/` 是否包含于 VSIX 中（未被 .vscodeignore 排除），并且扩展在运行时加载路径正确。

- 问：WebPack 模式下某些原生模块缺失？
  - 答：确认 `.vscodeignore` 未排除必要的 native 模块（示例：`!node_modules/@vscode/sqlite3/**`）。

## 操作建议

- 在本地生成 VSIX 前，先在本地构建前端：

  cd packages/webview && npm run build

- 打包前检查将要包含的文件：

  npx vsce ls --tree

  或者使用类似工具预览将被包含在 VSIX 中的文件列表，确保 `packages/webview/dist/spa/` 存在。

## 结论

- 核心原则：不要把运行时必需的静态产物误排除。对于本仓库，这通常意味着必须保留 `packages/webview/dist/spa/`。
- 若采用多种打包策略（Webpack / tsc），请显式在仓库中维护对应的 `.vscodeignore` 变体和切换脚本，以避免打包不一致导致的问题。
