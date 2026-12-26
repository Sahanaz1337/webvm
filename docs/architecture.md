# WebVM 构建流程

[首页](../README.md) · [配置与插件](configuration.md) · [JS 指令表](isa.md)

## 各阶段的输入与输出

| 阶段 | 实现 | 行为 |
| --- | --- | --- |
| 读取项目 | [project.js](../src/config/project.js) | 支持带 BOM 的 UTF-8 JSON。配置文件与包内模板分离 |
| 校验与解析 | [validate.js](../src/config/validate.js)、[resolve.js](../src/config/resolve.js) | 根据 184 项选项定义检查输入，再合并档位、项目字段和显式覆盖 |
| 目录检查 | [packer](../src/packer/index.js) | 核对物理路径、保留名称、文件类型并建立本轮文件列表 |
| JavaScript | [compiler](../src/compiler/index.js)、[AST 处理](../src/compiler/obfuscate.js) | 对符合条件的函数进行转换，按配置运行 AST 处理 |
| 静态资源 | [packer](../src/packer/index.js) | 为 HTML 写入所需的脚本引用，复制其余资源 |
| 清单与报告 | [CLI](../bin/sah-pack.js) | 可选生成 SHA-256 清单，输出实际生成项和警告 |

## 文件处理约定

输入为构建完成的静态站点。Vue、React 和 TypeScript 项目先使用各自的构建工具。打包器按文件扩展名处理 `.js` 和 `.html`，包括 CSS、WASM、`.mjs` 和源映射在内的其他资源按文件复制。源映射是否公开由上游构建配置决定。

JavaScript 的 VM 和 AST 转换都关闭时，原始字节保持不变。启用转换时，编译器按函数选择可处理的部分。跳过 VM 的函数仍可能经过 AST 处理。`transformed` 统计发生 VM 转换的文件数，`virtualized` 统计相关函数数。AST 处理失败会沿用上一步输出并在 `warnings` 中列出文件名。

需要 VM 时输出 `sah-runtime.js`。HTML 可以使用内联内容或相对路径引用运行时。按检测器配置决定是否另行生成 `sah-guard.js`。客户端运行时与服务端示例属于不同部署单元。静态打包不会启动服务端或创建线上会话。

`sah-manifest.json` 按相对路径排序，摘要基于最终输出字节，覆盖本次站点文件及生成的脚本，排除清单自身。嵌套目录下的同名资源照常记录。浏览器端的 JavaScript 摘要实现与清单使用的 Node SHA-256 分开维护。

## 配置面板

[本地 HTTP 服务](../src/panel/server.js)监听 `127.0.0.1`，仅提供指定的页面、脚本和样式。`GET /api/state` 同时返回项目原始字段和解析结果，`POST /api/resolve` 预览改动。`POST /api/config` 校验项目字段，比较读取时的版本标识，再通过同目录临时文件替换配置。冲突时返回 409，请求正文上限为 1 MiB。

## 兼容性检查

[测试目录](../test/)覆盖 JavaScript 语义、输出目录、插件钩子、配置、面板 HTTP 接口和 npm 打包清单。Node 服务端示例与 Rust 示例各有独立测试。生产接入还需用项目自己的浏览器、路由与静态资源路径验证页面。
