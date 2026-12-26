# WebVM · 0.8.0

WebVM 处理已经构建好的前端目录。它可以转换 JavaScript 函数、给 HTML 引入运行时，并生成文件摘要清单。CLI、Vite 和 Webpack 共用一套配置，适合先在独立输出目录里核对页面和构建结果。

[配置与集成](docs/configuration.md) · [构建流程](docs/architecture.md) · [指令表](docs/isa.md) · [更新记录](docs/changelog.md) · [CC0-1.0](LICENSE)

## 从仓库运行

使用 Node.js 18.20 或更新版本和 npm。在源码根目录安装依赖并创建项目配置。已有的配置文件会保留。

```sh
npm ci
node bin/sah-pack.js init
node bin/sah-pack.js validate
node bin/sah-pack.js plan
```

将网站构建结果放入 `dist/`。先用 `off` 复制一份，确认输入、输出和资源路径。第二条命令按项目配置处理原始输入。

```sh
node bin/sah-pack.js build --strength off
node bin/sah-pack.js build --json
```

默认输出目录为 `dist-protected/`。请从该目录启动本地静态服务器，检查入口页、子页面和交互。处理另一个项目时，可传入 `--config ../site/sah.config.json`。相对路径按配置文件所在目录解析。

## 0.8.0 更新

- **配置面板**支持简体中文、繁体中文和英文，可搜索字段、筛选未保存的改动、逐项还原。磁盘内容发生变化时，面板保留当前编辑并提示冲突。
- **命令行**提供 `validate --json`、`plan --json`、`build --json`。无效字段和路径会返回非零退出码。项目缺省配置与包内模板分开存放。
- **构建结果**列出本次生成的文件、转换数量和警告。关闭转换后保留原始字节。重复使用输出目录时，旧文件单独报告，清单只覆盖本次产物。
- **包与插件**补齐 npm 安装所需的源码、运行时和面板资源。Vite 和 Webpack 从项目根目录读取设置，构建失败时跳过处理。

## 本地编辑

```sh
npm run ui
```

浏览器打开终端打印的地址，默认为 `http://127.0.0.1:7331`。切换档位会重新计算显示值。点击保存后才会写入项目的 `sah.config.json`。也可直接维护精简配置。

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

该示例保留原文件，额外生成 `sah-manifest.json`。清单中的 SHA-256 便于比对构建内容，发布者签名由发行流程管理。

## 在已有项目使用

从本仓库执行 `npm pack` 生成 `webvm-0.8.0.tgz`，然后在目标项目中安装本地包。

```sh
npm install --save-dev /path/to/webvm-0.8.0.tgz
npx sah-pack init
npx sah-pack plan --json
```

也可以从 CommonJS 加载 `require('webvm').pack`、`require('webvm/src/plugins/vite').webvm` 或 `require('webvm/src/plugins/webpack').WebvmPlugin`。插件直接处理构建目录，每次应从前端构建工具新生成的目录开始。详见[示例与迁移说明](docs/configuration.md)。

## 维护

| 入口 | 内容 |
| --- | --- |
| [配置目录](root/sahanaz1337/) | 184 项配置定义、五档预设、三套翻译 |
| [CLI](bin/sah-pack.js) 与 [面板](src/panel/) | 项目读写、预览、错误提示 |
| [打包器](src/packer/) 与 [插件](src/plugins/) | 文件处理、HTML 引用、清单 |
| [编译器](src/compiler/) 与 [运行时](src/runtime/) | JavaScript 转换、字节码执行和浏览器端组件 |
| [Node 服务端示例](src/server/attest.js) | 配套协议参考实现 |
| [测试](test/) | 编译、运行、打包、配置面板与插件回归 |

运行 `npm test` 执行完整 Node 测试，`npm run test:tooling` 只运行 CLI、安装包、插件和面板测试。仓库内另有 Rust 示例，可单独在 `examples/rust-axum/` 运行 `cargo test --locked`。
