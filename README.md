# WebVM · 0.15.0

WebVM 处理已经构建好的前端目录，支持 JavaScript 函数转换、HTML 脚本引用和文件摘要清单。CLI、Vite 和 Webpack 共用一套配置。0.15.0 扩充了嵌套解释器的语法支持。固定样本的 17 个函数都执行了内层指令，38 组输入均与原生结果一致。其中 2 个函数还依赖原生词法作用域。详见[逐函数实测](docs/verification.md)。

[配置与集成](docs/configuration.md) · [字段索引](docs/options.md) · [构建流程](docs/architecture.md) · [指令表](docs/isa.md) · [更新记录](docs/changelog.md) · [CC0-1.0](LICENSE)

## 从 0.14 升级

请同步部署脚本和运行时。`build --json` 中的 `coverage.functions[].nativeScope` 标出依赖宿主作用域的操作。`__sah.executionStats().nested` 提供各函数的实际执行次数和内层指令数。`--fail-on-fallback` 仍会拦截含动态作用域的脚本。见[升级说明](docs/configuration.md#迁移到-0150)。

## 从 0.13 升级

`max` 根据实参数量选择调用路径，`__sah.executionStats().callHandlers` 分别记录普通函数、方法和构造器的调用次数。浏览器诊断默认使用 `report`，只记录事件，优先于各检查的响应设置。旧的全局响应值会产生迁移提示。请[检查有效配置](docs/configuration.md#迁移到-0140)，并同时更新构建产物与运行时。

## 从 0.12 升级

`max` 默认使用 8 个可复用的同步执行实例，打开相邻指令合并。加载打包结果后，`__sah.executionStats()` 返回实际使用次数和合并次数。详见[配置说明](docs/configuration.md#迁移到-0130)。函数是否进入嵌套执行仍看 `build --json` 的 `coverage`。

## 从 0.10 或 0.11 升级

先运行 `node bin/sah-pack.js validate --json` 和 `node bin/sah-pack.js plan --json`。面板可以预览迁移差异，并保留已恢复的服务端字段。

使用 [Node 服务端示例](docs/attestation.md)时，`strong` 与 `max` 现在要求宿主提供可信的 `clientIp`，`max` 还要求稳定的 `edgeFingerprint`。签票、首次请求和后续会话都需要这些值。严格模式需要服务端单次票据。静态打包无需这些请求参数。

`max` 选择全部符合筛选规则的根候选函数。实际转换情况由源码决定。`build --json` 中的 `coverage` 列出嵌套、单层、原生回退和策略跳过。内层支持部分调用参数展开及受限的动态作用域操作。未支持的动态作用域脚本按原字节保留。详见[迁移与兼容性](docs/configuration.md#迁移到-0150)。

## 从仓库运行

使用 Node.js 18.20 或更新版本及 npm。先在仓库根目录创建配置。已有的 `sah.config.json` 会保留。

```sh
npm ci
node bin/sah-pack.js init
node bin/sah-pack.js validate
node bin/sah-pack.js plan
```

将前端构建结果放入 `dist/`。下面的命令先列出要处理的文件，再按项目配置构建到 `dist-protected/`，最后核对清单。默认配置启用清单。自定义配置关闭清单时，可使用下一节的示例单独启用。

```sh
node bin/sah-pack.js build --dry-run
node bin/sah-pack.js build --strict --json
node bin/sah-pack.js verify --strict
```

使用 `--config ../site/sah.config.json` 处理其他项目，输入和输出路径按配置文件所在目录解析。核验完成后，可从输出目录启动静态服务器，检查页面、路由和交互。

## React 和 Vue 项目

前端应用通常把框架、启动代码和业务分块一起放在构建目录里。下面的例子假设业务分块位于 `lazy/`，框架入口位于其他目录。先用 `build --dry-run --json` 检查实际文件名，再调整匹配范围。

```json
{
  "strength": "standard",
  "target": {
    "includeScripts": ["lazy/**/*.js", "modules/**/*.mjs"],
    "excludeScripts": ["**/vendor-*.js", "**/*.worker.js"]
  }
}
```

只有选中的脚本参与转换。其余脚本保留原始字节并列入 `preservedScripts`。省略筛选时沿用原有的 `.js` 处理方式。Vite 和 Webpack 用户可以加上插件选项 `publishDir: 'release'`，将本次处理结果与打包工具的输出分开。详见[脚本范围](docs/configuration.md#脚本范围)和[插件设置](docs/configuration.md#通过插件接入)。

[浏览器回归](https://github.com/Sahanaz1337/webvm/tree/main/integration/browser)使用 Vite、Webpack 分别构建 React 和 Vue 的示例站点，在 Chromium、Firefox、WebKit 中检查五个档位。用例对动态业务分块执行转换，保留框架入口，检查首屏、样式、JSON 请求、路由与三次点击。

## 保留原文件并生成清单

将下列配置保存为 `sah.config.json`，即可逐字节复制站点，并在输出根目录额外写入 `sah-manifest.json`。

```json
{
  "strength": "off",
  "input": "dist",
  "output": "dist-protected",
  "overrides": {
    "shell.enabled": true,
    "shell.integrity.enabled": true
  }
}
```

使用同一份配置和独立的输出目录，在流水线里限制本次产物总量。下例设为 10 MiB，包含清单本身。核验也可以在复制到另一台机器后单独运行。

```sh
node bin/sah-pack.js build --strict --max-bytes 10485760 --json
node bin/sah-pack.js verify --dir dist-protected --strict --json
```

| 需要确认的内容 | 入口 |
| --- | --- |
| 哪些字段可用 | `plan --json` 显示用途、条件限制、旧字段与合并值 |
| 哪些函数保留原生执行 | `build --json` 查看原因，`--fail-on-fallback` 可在发布前终止 |
| 哪些文件会被处理 | `build --dry-run --json` 列出文件、动作、输入字节数和旧文件警告 |
| 产物是否符合要求 | `build --strict` 在写入目标前检查构建警告，`--max-bytes` 检查产物体积 |
| 交付后哪些文件变化 | `verify` 列出缺失、内容变化和额外文件。`--strict` 将额外文件也计为失败 |

WebVM 在同级临时目录准备产物。已有输出目录中的无关文件会被保留。发布过程中发生可捕获的替换错误时，打包器会尝试恢复原文件。磁盘空间、并发写入和恢复步骤见[发布与恢复](docs/architecture.md#发布与恢复)。

## 编辑配置

执行 `npm run ui`，打开终端打印的地址，默认是 `http://127.0.0.1:7331`。面板支持简体中文、繁体中文和英文。通过“查看更改”对照原始值与草稿值，可逐项还原或撤销全部。保存时发生磁盘版本冲突，可先导出 JSON，再选择载入磁盘版本。

使用编辑器时，执行 `node bin/sah-pack.js schema > webvm.schema.json` 生成 Draft-07 JSON Schema。在项目配置顶层加入 `"$schema": "./webvm.schema.json"` 即可使用字段补全和范围提示。详见[字段与覆盖规则](docs/configuration.md)。

## 安装与开发

从仓库执行 `npm pack`，再在目标项目中安装构建出的本地包。

```sh
npm install --save-dev /path/to/webvm-0.15.0.tgz
npx sah-pack init
npx sah-pack plan --json
```

包入口提供 `planBuild`、`pack`、`verifyManifest` 和 `injectTags`，附带 [TypeScript 声明](src/packer/index.d.ts)。[Vite 与 Webpack 插件](docs/configuration.md#通过插件接入)直接处理构建工具的磁盘输出。

| 源码入口 | 用途 |
| --- | --- |
| [配置目录](root/sahanaz1337/) | 126 个现行字段、60 个旧字段的迁移信息、五档预设与三套翻译 |
| [CLI](bin/sah-pack.js) 与 [面板](src/panel/) | 配置编辑、文件预览、输出核验 |
| [打包器](src/packer/) 与 [插件](src/plugins/) | 整理资源、处理 HTML、生成清单和发布文件 |
| [编译器](src/compiler/) 与 [运行时](src/runtime/) | JavaScript 转换和字节码执行 |
| [Node 服务端示例](src/server/attest.js) | 配套协议参考实现 |

在源码仓库运行 `npm test` 执行 Node 测试，`npm run test:tooling` 运行构建工具、面板、语言兼容性和 Node 服务端测试。Rust 示例可在 `examples/rust-axum/` 执行 `cargo test --locked`。

[真实构建测试](https://github.com/Sahanaz1337/webvm/tree/main/integration)使用单独的依赖目录，覆盖 TypeScript、Vite 与 Webpack 对 React 和 Vue 站点的处理。基准脚本用新 CLI 进程构建同一份静态样本，逐项检查输出字节与清单。

```sh
npm --prefix integration ci --ignore-scripts
npm run test:integration
npm run bench -- --runs 7
npm run bench:suspended -- --runs 7 --count 1000
npm run bench:profiles -- --runs 7 --count 1000
```

`bench:profiles` 对照原生 JavaScript 和五个默认档位，输出逐轮耗时、中位数和每个函数的构建路径。见[五档性能和语义复测](docs/verification.md#五档性能和语义复测)。

`bench:suspended` 分别测量异步函数和同步生成器。可加 `--baseline <原版本检出目录>` 对同一输入交替计时。详见[复现方法](docs/verification.md#异步函数与生成器基准测试)。
