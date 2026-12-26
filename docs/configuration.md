# 配置与集成

[首页](../README.md) · [架构](architecture.md) · [更新记录](changelog.md)

以下命令以已安装的 `sah-pack` 为例。从源码目录运行时，使用 `node bin/sah-pack.js` 替换 `sah-pack`。

## 命令行

| 命令 | 行为 |
| --- | --- |
| `sah-pack init` | 创建 `sah.config.json`，保留已有文件 |
| `sah-pack validate --json` | 校验字段名称、类型、枚举、范围和点路径 |
| `sah-pack schema --locale ZH_CN` | 将编辑器使用的 JSON Schema 输出到标准输出 |
| `sah-pack plan --json` | 显示配置来源、路径、档位和解析结果，允许输入目录尚未创建 |
| `sah-pack build --dry-run --json` | 扫描实际文件和目标目录，预览处理动作，不编译或写入 |
| `sah-pack build --strict --max-bytes 10485760 --json` | 执行构建。发布前出现警告或产物超过 10 MiB 时失败 |
| `sah-pack verify --strict --json` | 核对配置指定的输出目录，额外文件也视作失败 |
| `sah-pack verify --dir path --json` | 独立核验指定目录，跳过项目配置 |
| `sah-pack ui --port 7331` | 在回环地址启动面板，端口 `0` 由系统分配 |
| `sah-pack --version` | 打印安装包版本 |

读取项目的命令支持 `--config <文件>`，简写为 `-c`。`init` 与 `ui` 可以创建新配置。其余命令显式指定的项目文件必须存在。省略参数时读取当前目录的 `sah.config.json`，缺省时使用内置默认值。输入与输出相对于配置文件目录解析。`verify --dir` 的路径相对于当前工作目录，与 `--config` 互斥。

`--max-bytes` 接受非负十进制安全整数，包含本次所有站点文件和新增清单，排除旧目录里的无关文件。等于上限时允许发布。预览阶段没有实际产物大小，`--dry-run` 与 `--max-bytes` 互斥。`--strict` 在预览时检查目录警告，实际构建还会检查处理过程中的警告。

### 自动化判断

使用 `--json` 时，结果写入标准输出，退出码 `0` 表示成功。命令或配置错误返回 `1` 和 `{"ok":false,"errors":[...]}`。严格预览发现旧文件时返回 `1`，保留完整预览与 `warnings`。清单核验发现差异时也保留完整报告。

```json
{
  "output": "/project/dist-protected",
  "ok": false,
  "checked": 2,
  "missing": ["assets/missing.css"],
  "changed": ["index.html"],
  "extra": ["notes.txt"]
}
```

`missing` 或 `changed` 非空时核验失败。只有 `extra` 非空时默认通过，`--strict` 下失败。核验要求输出根目录已有 `sah-manifest.json`，不会重新生成或改写文件。`plan --json` 包含实际设置，共享构建日志前请检查项目路径和自定义值。

## 编辑器与面板

```sh
sah-pack schema --locale ZH_CN > webvm.schema.json
```

将 `"$schema": "./webvm.schema.json"` 加入同目录项目文件的顶层。请使用 UTF-8 保存。命令省略语言时使用 `ZH_CN`，另支持 `TW_ZH` 和 `Eng`。生成结果使用 Draft-07，覆盖 184 个选项和 180 个可覆盖路径。升级版本后可重新生成。仓库内的[选项表](../root/sahanaz1337/sah.config.schema.json)为面板与校验程序提供元数据。

面板的“查看更改”列出项目文件的字段差异。保存后可查看本次已保存的内容。单项“还原”或“撤销全部”将草稿恢复到最近一次载入或保存的状态。磁盘冲突发生后，先用“导出 JSON”下载草稿，再选择“载入磁盘版本”。重载被取消或读取失败时，草稿继续留在页面内。导出结果只含项目字段，保存配置保留已有的 UTF-8 BOM 与 CRLF 换行。

## 合并规则

1. 从[模板](../root/sahanaz1337/sah.config.full.json)读取默认值。空对象 `{}` 有效。
2. 套用[档位](../root/sahanaz1337/sah.profiles.json)。`plan` 和 `build` 的 `--strength` 仅对当次命令生效。可选值为 `off`、`basic`、`standard`、`strong`、`max`。
3. 应用项目中与模板默认值不同的字段。由 `init` 复制的整份模板也可切换档位。
4. 应用 `overrides` 中的点路径。要固定一个恰好等于模板默认值的字段，请放在这里。`strength`、`locale`、`version` 和 `$schema` 保留在顶层。
5. 解析器沿用已有的关联开关规则。最终值可在面板或 `plan --json` 的 `resolved` 中核对。

例如 `basic` 预设的 `vm.coverage` 为 0.3。要固定为模板中的 1，可写成下列配置。

```json
{ "strength": "basic", "overrides": { "vm.coverage": 1 } }
```

数组字段使用 JSON 字符串数组。`vm.coverage`、`ast.controlFlowFlattening.threshold` 和 `ast.deadCode.rate` 使用 0 到 1 的数值。

## 在代码中调用

```js
const { planBuild, pack, verifyManifest } = require('webvm');

const options = {
  input: 'dist',
  output: 'dist-protected',
  strict: true,
  maxBytes: 10 * 1024 * 1024,
  config: {
    strength: 'off',
    overrides: { 'shell.enabled': true, 'shell.integrity.enabled': true }
  }
};

const plan = planBuild(options);
console.table(plan.entries);
const result = pack(options);
console.log(result.outputBytes, result.durationMs);
const report = verifyManifest(plan.output, { strict: true });
if (!report.ok) {
  console.error(report);
  process.exitCode = 1;
}
```

这些同步接口以进程工作目录解析相对路径。`planBuild` 只提供预览，直接返回 `warnings`。`pack` 在构建时重新扫描、检查警告及体积，失败时抛出错误。`verifyManifest` 对内容差异返回结构化结果，清单缺失或格式错误时抛出错误。`injectTags(html, tags)` 可单独用于插入 HTML 脚本。完整字段见 [TypeScript 声明](../src/packer/index.d.ts)。

## 通过插件接入

Vite 的 CommonJS 配置示例

```js
const { webvm } = require('webvm/src/plugins/vite');
module.exports = {
  plugins: [webvm({ config: 'sah.config.json', strict: true, maxBytes: 10485760 })]
};
```

Webpack 的 CommonJS 配置示例

```js
const { WebvmPlugin } = require('webvm/src/plugins/webpack');
module.exports = {
  plugins: [new WebvmPlugin({ config: 'sah.config.json', strict: true, maxBytes: 10485760 })]
};
```

插件从 Vite 的 `root` 或 Webpack 的 `context` 解析相对路径。输出目录默认跟随打包工具，`outDir` 可覆盖它。Vite 在 `closeBundle`、Webpack 在 `done` 处理刚写到磁盘的产物。体积超限时 WebVM 报错并保留上游工具已写出的文件。内存文件系统和持续复用已处理文件的增量构建，可在落盘后使用独立目录的 CLI。

配置层按 `fullConfig`、文件、`config` 对象、`fullOverride` 顺序合并，后层覆盖前层，嵌套对象递归合并，数组整体替换。`config` 为字符串时指定文件，`configPath` 优先。仅传 `config` 对象时直接使用对象。省略二者会尝试读取项目根目录的配置。`strict`、`maxBytes`、`logger` 属于插件选项。`logger: false` 可关闭常规日志。

## 迁移到 0.9.0

- 0.8.0 项目可沿用原有配置和文件清单，重新安装依赖后执行 `validate` 和 `build --dry-run`。
- CLI 推荐同级输入和输出目录。互相嵌套的目录、树中的符号链接、特殊文件和文件与目录重名会在写入前报错。路径内请使用可移植的文件名。
- 输入根目录的 `sah-runtime.js`、`sah-guard.js`、`sah-manifest.json` 为保留名称。上次原地构建已生成这些文件时，请先重新生成原始站点。
- 旧输出中的无关文件保持原状并列入 `warnings`。切换配置或删除资源后，推荐在新版本目录里构建。临时空间与失败恢复步骤见[发布与恢复](architecture.md#发布与恢复)。
