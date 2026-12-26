# WebVM 构建流程

[首页](../README.md) · [配置与插件](configuration.md) · [JS 指令表](isa.md)

## 各阶段的输入与输出

| 阶段 | 实现 | 行为 |
| --- | --- | --- |
| 读取项目 | [project.js](../src/config/project.js) | 读取 UTF-8 JSON 和版本标识，允许 BOM |
| 校验与解析 | [validate.js](../src/config/validate.js)、[resolve.js](../src/config/resolve.js) | 校验字段后应用档位、项目字段与点路径覆盖 |
| 文件预览 | [plan.js](../src/packer/plan.js) | 核对物理路径、名称冲突和文件类型，计算输入大小并列出文件动作 |
| 暂存 | [index.js](../src/packer/index.js)、[html.js](../src/packer/html.js) | 按需加载编译器和 HTML 解析器，准备本次需要写入的文件 |
| 清单与体积 | [verify.js](../src/packer/verify.js)、[index.js](../src/packer/index.js) | 计算本次文件摘要，检查最终总字节数 |
| 发布 | [publish.js](../src/packer/publish.js) | 新目录整体移入，已有目录只替换本次文件，失败时按记录逆序恢复 |
| 离线核验 | [CLI](../bin/sah-pack.js)、[verify.js](../src/packer/verify.js) | 对照磁盘文件与清单，报告缺失、变化、额外文件 |

## 文件处理约定

输入为构建完成的静态站点。Vue、React 和 TypeScript 项目先使用各自的构建工具。默认处理 `.js`、`.html` 与 `.htm`，扩展名识别忽略大小写。按[脚本范围](configuration.md#脚本范围)可额外选中 `.mjs`。CSS、WASM 和其他资源原样保留。源映射沿用上游构建结果，仅对应转换前的文件。

| 预览中的 `action` | 构建行为 |
| --- | --- |
| `copy` | 逐字节复制到独立输出目录 |
| `keep` | 原地处理时保留原文件，计入输出体积和可选清单 |
| `javascript` | 交给已启用的 JavaScript 转换步骤处理，实际转换数量见构建报告 |
| `html` | 根据页面位置写入所需的脚本引用 |

`transformed` 统计发生 VM 转换的文件数，`virtualized` 统计相关函数数。跳过 VM 的文件仍可能经过 AST 处理。AST 处理失败时采用上一步的结果，文件名列入 `warnings`。严格模式会在发布前中止有此警告的构建。

HTML 处理使用 parse5 读取源码位置，按偏移插入脚本，保留文档开头的 BOM、doctype、前置元数据、原有引号和字符实体。注释、模板内容与脚本字符串中的标签不参与已有脚本匹配。按脚本类型分别去重，区分普通脚本、模块与 JSON 等数据块。外部脚本比较规范化的相对引用并保留查询串，内联脚本按解析后的文本比较。插入模块时保留文档头部已有的导入映射顺序。

需要 VM 时输出 `sah-runtime.js`。HTML 可使用内联内容或相对路径引用运行时。检测器配置决定是否生成 `sah-guard.js`。客户端运行时与服务端示例分开部署，静态打包只处理站点文件。

## 发布与恢复

构建先在目标的父目录创建 `.webvm-` 开头的临时目录。需要该目录的写入权限，且目标卷应有足够空间容纳待写入的文件。原地构建且全部文件均保留、没有新增文件时，可直接返回统计结果。

1. 所有待写文件先进入 `next/`。编译、清单或体积检查失败时，目标文件保持原样。
2. 新输出目录通过一次重命名移入。已有目录会逐文件检查目标是否发生变化，将待替换的旧文件移到 `previous/`，再装入新文件。清单最后写入目标。无关文件保持原样。
3. 替换期间遇到可捕获的错误，按相反顺序移除本次装入的文件并恢复旧版。仅清理由本次创建的空目录。
4. 恢复也失败时，错误消息列出保留的临时目录。先暂停对该目录的写入，备份当前结果，再根据 `previous/` 中的相对路径核对和恢复原文件。恢复完成后再清理临时目录。

同一输出目录同时只运行一次构建。已有目录逐文件更新，读取方在替换过程中可能看到两个版本的文件。进程被强制结束或断电时无法执行自动恢复。需要整站同时切换版本时，构建到独立版本目录，核验通过后再由部署系统切换入口。

## 清单与报告

`sah-manifest.json` 使用相对路径和 SHA-256 十六进制字符串。根清单排除自身，子目录内的同名资源照常记录。生成和核验文件摘要共用 64 KiB 读缓冲区。`outputBytes` 包含根清单的 UTF-8 字节、当前站点文件和生成脚本，排除无关旧文件。`durationMs` 是 `pack()` 的本次耗时，包含扫描、暂存与发布。

核验只读。`checked` 是实际计算摘要的文件数，包含内容发生变化的文件，缺失项另列。清单用于核对文件内容，发布者签名由发行流程管理。浏览器端摘要实现与文件清单各自维护。

## 函数统计

`pack()` 返回 `coverage`。统计范围是已选脚本中进入 VM 分析的源函数，包含闭包与方法。未选脚本列在 `preservedScripts`，关闭 VM 时函数计数为零。`transformed` 计入至少生成一个 VM 定义的文件，`skipped` 也可能包含仅执行 AST 处理的文件。

| 结果 | 解释 |
| --- | --- |
| `nested` | 实际生成内层定义 |
| `single` | 生成单层定义，原因包括 `nested_disabled`、`generator`、`upvalue`、`nested_unsupported` |
| `fallback` | 源函数保留原生执行，具体原因见 `reason` |
| `skipped` | 筛选策略跳过的函数 |

`total` 等于四类之和，`virtualized` 等于 `nested + single`。编译器为内部执行添加的辅助定义排除在统计之外。`coverage.functions` 的 `file` 为项目相对路径，行列均从 1 起算。`name` 可从赋值语句推断，`selectorName` 是筛选器实际使用的名称，未显式命名的函数可以显示为 `(anonymous)`。

`coverage.dynamicScopeFiles` 列出含直接 `eval` 或 `with` 的脚本，包括只在顶层出现且源函数数为零的文件。0.15.0 起，部分脚本可在内层执行并保留原生词法操作，`nativeScope` 标记为 `direct_eval` 或 `with`。未支持的形式保留整份脚本。两类都跳过 AST 重写。`--fail-on-fallback` 在暂存阶段检查结果，CLI 的失败 JSON 会保留覆盖详情。报告描述静态编译决策。页面上的 `__sah.executionStats().nested` 按源函数 ID 统计本次加载后的调用次数、内层指令数和原生作用域调用次数。

## 配置面板

[本地 HTTP 服务](../src/panel/server.js)监听 `127.0.0.1`。`GET /api/state` 返回项目字段和解析结果，`POST /api/resolve` 用于预览。`POST /api/config` 比较文件版本，在同目录写入临时文件，替换前再次核对磁盘版本。发生冲突返回 409，原始文件暂时无法解析时也保留草稿。请求正文上限为 1 MiB。

面板比较项目文件内的原始字段。档位切换影响的派生值在表单中显示。撤销恢复到最近载入或保存的版本，导出只包含项目字段。编辑器使用的 [JSON Schema](../src/config/editor-schema.js) 和面板共用同一份选项定义。
