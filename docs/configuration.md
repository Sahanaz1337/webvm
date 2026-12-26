# 配置与集成

[首页](../README.md) · [架构](architecture.md) · [更新记录](changelog.md)

## 项目文件

| 命令 | 行为 |
| --- | --- |
| `sah-pack init` | 在当前目录创建 `sah.config.json`，保留已有文件 |
| `sah-pack validate --json` | 校验字段名称、类型、枚举、范围和点路径 |
| `sah-pack plan --json` | 显示配置来源、绝对路径、档位和解析结果，不写构建目录 |
| `sah-pack build --json` | 返回本次文件数量、生成文件、跳过项、警告及摘要 |
| `sah-pack ui --port 7331` | 在回环地址启动面板，端口 `0` 由系统分配 |
| `sah-pack --version` | 打印安装包版本 |

每个项目命令都支持 `--config <文件>`，简写为 `-c`。`init` 与 `ui` 可以创建新配置。其余命令显式指定的文件必须存在。省略参数时读取当前目录的 `sah.config.json`，缺省时使用内置默认值。输入与输出相对于配置文件目录解析。

使用 `--json` 时，成功和失败结果都写到标准输出。发生错误时进程返回非零状态并输出 `{"ok":false,"errors":[...]}`。批处理应先检查退出码。`plan --json` 包含项目实际设置，共享日志前请检查其中的个人路径和自定义值。

## 合并规则

1. 从[模板](../root/sahanaz1337/sah.config.full.json)读取默认值。空对象 `{}` 有效。
2. 套用[档位](../root/sahanaz1337/sah.profiles.json)。`plan` 和 `build` 的 `--strength` 仅对当次命令生效。可选值为 `off`、`basic`、`standard`、`strong`、`max`。
3. 应用项目中与模板默认值不同的字段。这样由 `init` 复制的整份模板也能切换档位。
4. 应用 `overrides` 中的点路径。若要固定一个恰好等于模板默认值的字段，请放在这里。`strength`、`locale`、`version` 等项目元数据保留在顶层。
5. 解析器沿用已有的关联开关规则。最终值可在面板或 `plan --json` 的 `resolved` 中核对。

例如 `basic` 预设的 `vm.coverage` 为 0.3。要固定为模板中的 1，可写成下列配置。

```json
{ "strength": "basic", "overrides": { "vm.coverage": 1 } }
```

`vm.coverage`、`ast.controlFlowFlattening.threshold` 和 `ast.deadCode.rate` 使用 0 到 1 的数值。数组字段使用 JSON 字符串数组。完整字段见[选项表](../root/sahanaz1337/sah.config.schema.json)。这是面板和解析器使用的选项描述文件。

## 通过插件接入

Vite 的 CommonJS 配置示例

```js
const { webvm } = require('webvm/src/plugins/vite');
module.exports = { plugins: [webvm({ config: 'sah.config.json' })] };
```

Webpack 的 CommonJS 配置示例

```js
const { WebvmPlugin } = require('webvm/src/plugins/webpack');
module.exports = { plugins: [new WebvmPlugin({ config: 'sah.config.json' })] };
```

插件从 Vite 的 `root` 或 Webpack 的 `context` 解析相对路径。输出目录默认跟随打包工具，`outDir` 可覆盖它。两个插件均在磁盘上处理刚生成的文件。Vite 使用 `closeBundle`，Webpack 使用 `done`。内存文件系统与增量复用已处理文件的场景应改用独立目录的 CLI。

配置层按 `fullConfig`、文件、`config` 对象、`fullOverride` 顺序合并，后层覆盖前层，嵌套对象递归合并，数组整体替换。`config` 为字符串时指定文件，`configPath` 优先。仅传 `config` 对象时直接使用对象。省略二者会尝试读取项目根目录的配置。`logger: false` 可关闭插件的常规日志。

## 构建目录与迁移

- 普通 CLI 构建建议使用同级输入和输出目录。目录互相嵌套、文件树中的符号链接及特殊文件会在写入前报错。
- 根目录中的 `sah-runtime.js`、`sah-guard.js`、`sah-manifest.json` 为保留文件名。若上次原地构建已生成这些文件，请重新生成原始站点后再处理。
- 旧输出目录中的无关文件保持原状并列入 `warnings`。发布前请选择干净目录，避免将上次构建残留一起发布。
- 升级时先执行 `validate`。旧配置里曾被忽略的拼写错误、非法枚举和越界值现在会显示字段路径。面板并发编辑发生冲突时先保留未保存的改动，再刷新读取新版本。
