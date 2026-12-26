# 配置与集成

[首页](../README.md) · [架构](architecture.md) · [更新记录](changelog.md)

以下命令以已安装的 `sah-pack` 为例。从源码目录运行时，使用 `node bin/sah-pack.js` 替换 `sah-pack`。

## 命令行

| 命令 | 行为 |
| --- | --- |
| `sah-pack init` | 创建 `sah.config.json`，保留已有文件 |
| `sah-pack validate --json` | 校验字段名称、类型、枚举、范围和点路径，列出迁移诊断 |
| `sah-pack schema --locale ZH_CN` | 将编辑器使用的 JSON Schema 输出到标准输出 |
| `sah-pack plan --json` | 显示配置来源、路径、档位和解析结果，允许输入目录尚未创建 |
| `sah-pack build --dry-run --json` | 扫描实际文件和目标目录，预览处理动作，不编译或写入 |
| `sah-pack build --strict --max-bytes 10485760 --json` | 执行构建。发布前出现警告或产物超过 10 MiB 时失败 |
| `sah-pack build --fail-on-fallback --json` | 出现原生回退、动态作用域保留或 AST 处理失败时在发布前终止 |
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

将 `"$schema": "./webvm.schema.json"` 加入同目录项目文件的顶层。请使用 UTF-8 保存。命令省略语言时使用 `ZH_CN`，另支持 `TW_ZH` 和 `Eng`。生成结果使用 Draft-07，识别 126 个现行字段和 60 个旧字段。旧字段标记为 `deprecated`、`readOnly`。字段用途见[字段索引](options.md)。升级版本后可重新生成。仓库内的[选项表](../root/sahanaz1337/sah.config.schema.json)为面板与校验程序提供元数据。

面板的“查看更改”列出项目文件的字段差异。保存后可查看本次已保存的内容。单项“还原”或“撤销全部”将草稿恢复到最近一次载入或保存的状态。磁盘冲突发生后，先用“导出 JSON”下载草稿，再选择“载入磁盘版本”。重载被取消或读取失败时，草稿继续留在页面内。导出结果只含项目字段，保存配置保留已有的 UTF-8 BOM 与 CRLF 换行。

## 合并规则

1. 从[模板](../root/sahanaz1337/sah.config.full.json)读取默认值。空对象 `{}` 有效。
2. 套用[档位](../root/sahanaz1337/sah.profiles.json)。`plan` 和 `build` 的 `--strength` 仅对当次命令生效。可选值为 `off`、`basic`、`standard`、`strong`、`max`。
3. 应用项目中与模板默认值不同的字段。由 `init` 复制的整份模板也可切换档位。
4. 应用 `overrides` 中的点路径。要固定一个恰好等于模板默认值的字段，请放在这里。`strength`、`locale`、`version` 和 `$schema` 保留在顶层。
5. 解析器沿用已有的关联开关规则。最终值可在面板或 `plan --json` 的 `resolved` 中核对。

五个默认档位均将 `defense.virtualDebug.breakpointNeutralization.response` 设为 `report`。调度暂停、垃圾回收和等待异步操作都会增加耗时，单独的耗时记录不会更改业务返回值。现有项目中的显式覆盖仍按上述顺序生效。升级后请重新构建，旧产物仍使用构建时的配置。见[并行复核记录](verification.md#调度暂停与返回值一致性)。

例如 `basic` 预设的 `vm.coverage` 为 0.3。要固定为模板中的 1，可写成下列配置。

```json
{ "strength": "basic", "overrides": { "vm.coverage": 1 } }
```

数组字段使用 JSON 字符串数组。`vm.coverage`、`ast.controlFlowFlattening.threshold` 和 `ast.deadCode.rate` 使用 0 到 1 的数值。

## 脚本范围

`target.includeScripts` 与 `target.excludeScripts` 按构建目录里的相对文件名筛选，先包含再排除。被排除的文件不进入任何 JavaScript 转换步骤，仍计入体积和清单。HTML 引用处理由页面配置决定。

| 配置 | 结果 |
| --- | --- |
| 两个数组为空或省略 | 处理所有 `.js`，保留 `.mjs` |
| 只配置 `excludeScripts` | 从默认的 `.js` 范围中排除匹配项 |
| `includeScripts: ["lazy/**/*.js"]` | 只处理 `lazy/` 及子目录中的 JS |
| `includeScripts: ["**/*.mjs"]` | 只处理匹配的浏览器 ES 模块 |
| 两项同时匹配 | 排除规则优先 |

匹配区分大小写。写法使用 `/`，兼容 Windows 反斜杠。路径以输入目录为起点，支持 `*` 和 `**`。绝对路径、上级目录、空白模式和前缀 `!` 会报错。使用 `**/*` 也会选中 `.mjs`。模块化应用应按打包后的实际文件名配置，源码目录名可能在构建时改变。

`build --dry-run --json` 返回文件动作和 `preservedScripts`。启用转换且包含规则最终未选中任何脚本时产生警告，严格模式会中止。文件被选中后，函数是否被转换仍取决于档位和函数选择设置。检查实际结果时请看 `transformed` 与 `virtualized`。在 `off` 档位下，仅设置路径不会启用转换。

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
  plugins: [webvm({ config: 'sah.config.json', publishDir: 'release', maxBytes: 10485760 })]
};
```

Webpack 的 CommonJS 配置示例

```js
const { WebvmPlugin } = require('webvm/src/plugins/webpack');
module.exports = {
  plugins: [new WebvmPlugin({ config: 'sah.config.json', publishDir: 'release', maxBytes: 10485760 })]
};
```

插件从 Vite 的 `root` 或 Webpack 的 `context` 解析插件选项里的相对路径。默认读取构建工具实际写出的站点，`outDir` 可覆盖这个输入位置。建议将 WebVM 放在其他资源写入插件之后。各插件按自身钩子顺序运行，WebVM 的回滚范围仅包含它自己的文件操作。

- `publishDir` 指定独立发布目录。适用于重复构建和保留上游原始产物。目录要与构建目录分离，不能互相嵌套。省略时原地处理，每次从新生成的站点开始。
- Vite 在写入完成后记录实际目录，多次写到同一目录只处理一次。多个不同目录分别发布，独立检查体积与回滚。多目录构建请分别指定发布任务，单个 `publishDir` 只接受一个输入目录。SSR、库模式、未写盘的任务会跳过。
- Webpack 读取本次已写出的路径，支持 `[fullhash]` 名称。Node、Worker、库目标、取消写入与内存构建会跳过。开发服务器可先输出到磁盘，再通过 CLI 处理。
- 构建工具可能每次生成新的哈希文件名。普通模式保留发布目录内的旧文件并发出警告，清单仅覆盖本次产物。严格模式下，请为每个版本使用新发布目录。

配置层按 `fullConfig`、文件、`config` 对象、`fullOverride` 顺序合并，后层覆盖前层，嵌套对象递归合并，数组整体替换。`config` 为字符串时指定文件，`configPath` 优先。仅传 `config` 对象时直接使用对象。省略二者会尝试读取项目根目录的配置。`strict`、`failOnFallback`、`maxBytes`、`logger` 属于插件选项。`logger: false` 可关闭常规日志。

## 迁移到 0.15.0

脚本和运行时需同时更新。`max` 的 8 个同步解释器引擎依次接收调用，各自维护执行栈、局部变量、解码缓存和运行统计。`__sah.executionStats().engines` 中的 `decodedPrograms`、`cacheHits` 和 `instructions` 可用于核对每个引擎实际处理过的程序与指令。超出池容量的重入调用、异步函数和生成器使用独立引擎。

异步函数和生成器按函数定义共享已解码的程序。每次调用仍有独立的栈、参数和局部变量。`__sah.executionStats().suspended` 返回这类调用的程序解码次数 `decodedPrograms` 和缓存复用次数 `cacheHits`。多个嵌套函数可能使用同一个内层解释器程序。缓存以定义对象为弱键，载入新定义后重新解码。

`coverage.functions` 给出构建路径，`__sah.executionStats().nested` 给出实际执行次数。`calls` 统计进入内层的调用，`steps` 统计读取的内层指令，`nativeScopeCalls` 统计回到原词法环境的次数。`nativeScope` 字段表示函数在构建时保留了以下操作。

| 字段值 | 适用形式 | 交给宿主的操作 |
| --- | --- | --- |
| `direct_eval` | 单独脚本中的同步函数，简单形参、可选的只读常量声明，最后直接返回对固定表达式的 `eval` | 原生直接求值，沿用该页面的求值权限与当时的 `eval` 绑定 |
| `with` | 单独脚本中的同步函数，`with` 对象来自形参，内部只返回一个名称 | 对象没有提供可见属性时，读取原作用域中的同名变量 |

原生作用域操作会保留在 `dynamicScopeFiles` 中。`--fail-on-fallback` 对这些脚本仍生效。运行时字符串、动态写入、多函数混合脚本及其他超出上述范围的动态作用域形式均保留原始文件。应用自行声明的 `eval` 绑定和浏览器对字符串求值的限制继续生效。

内层可处理普通函数和方法的调用参数展开，支持混合普通参数、可迭代对象及多次展开。数组、对象字面量和构造器中的展开仍可能回退。生成器和带 `try` 的函数继续使用已支持的单层路径。查阅[实测数据](verification.md)时请区分进入内层的函数数和依赖宿主作用域的函数数。

## 迁移到 0.14.0

运行 `sah-pack plan --strength max --json` 检查 `resolved`、`inactive` 和 `diagnostics`。构建后同步部署脚本与 `sah-runtime.js`，旧版运行时无法执行新增的[两条指令](isa.md#操作码表)。

| 字段 | 基础值 | max | 生效范围 |
| --- | --- | --- | --- |
| `vm.isa.handlerVariants` | 1 | 8 | 为每个语义操作码分配多套随机局部编号与语义等价 handler 变体，并按实参数量选择调用路径，范围 1 至 8 |
| `defense.response` | `perCheck` | `decoy` | 全局防御响应，可选 `perCheck`、`report`、`warn`、`decoy`、`disrupt`、`deny` |
| `defense.vmSelfDefense.workflowDisruption.enabled` | `true` | `true` | 启用分析流程干扰引擎 |
| `defense.vmSelfDefense.workflowDisruption.mode` | `decoy` | `disrupt` | 流程干扰模式，可选 `report`、`decoy`、`disrupt`、`deny` |

`handlerVariants` 设为 1 时，所有操作码共用单一处理器并走通用调用路径。设为 2 至 8 时，编译器为每个语义操作码分配对应数量的随机局部编号并在指令发射时随机抽取变体写入 `meta.vmap`，解释器按变体分派至独立实现的语义等价 handler，并同时按实参数量特化 0 到 6 参调用路径。`__sah.executionStats().variantHits` 与各引擎的 `variantHits` 记录实际命中的变体指令数。

`__sah.executionStats().callHandlers` 提供 `plain`、`method` 和 `construct` 三个计数数组。下标 0 对应通用路径，下标 1 到 7 分别对应 0 到 6 个实参。数组长度等于本次构建使用的路径数。

`perCheck` 沿用各检查自身的响应。`report` 只记录事件，`warn` 还会将每类事件的名字写入控制台一次；此两项覆盖单项响应，并在 `inactive` 中列出受控字段。`decoy` 在触发主动检查时执行加密的诱饵字节码区域（`meta.decoy`）并返回类型保真的仿真结果，同时保留显式设为 `report` 的弱信号检查（如 `stackValidation`）以防合法脚本名误触发；`disrupt` 与 `deny` 分别升级为分析流程干扰与拒绝执行。`workflowDisruption.mode` 控制检测命中后的流程干扰级别：`report` 仅记录，`decoy` 输出会话内稳定的诱饵值，`disrupt` 启用跨调用动态熵漂移与移动靶探测面污染，`deny` 抛出受保护运行时异常并锁定拒绝。可通过 `__sahDefense.snapshot()` 查看 `response`、`decoyExecutions`、`decoySteps` 与 `workflowDisruption` 状态。

## 迁移到 0.13.0

| 配置项 | 基础值 | max | 用途 |
| --- | ---: | ---: | --- |
| `vm.isa.enginePoolSize` | 1 | 8 | 同一解释器可复用的同步执行实例数，接受 1 至 32 的整数 |
| `vm.isa.superOps` | `false` | `true` | 执行时合并相邻指令，原始指令序列及跳转位置保持不变 |

配置解析器按现有规则处理旧文件。0.10 完整模板中的实例数为 4，保留该值会覆盖 `max` 的 8。使用 `plan --strength max --json` 核对合并结果。需要在 `max` 下固定使用 1 个实例或关闭合并时，将点路径写入 `overrides`。

同步调用依次使用空闲实例。嵌套调用占满实例时，临时分配独立空间。正常返回和抛错都会清空实例的操作栈与局部变量。异步函数和生成器有独立的存储，暂停时不占用同步实例。各实例共享同一份解释器逻辑。

在已加载产物的页面中，`__sah.executionStats()` 返回一份快照。`calls` 按实例统计使用次数，`busy` 为当前占用数，`overflow` 记录临时分配的同步调用次数。`fusedPairs` 统计合并执行的相邻指令对。该统计与源函数数量分开计算。

启用 VM 时，如果文件中所有函数都回退原生，打包器保留整份文件的原始字节，`--fail-on-fallback` 仍会阻止发布。包含已转换函数的混合文件按原流程处理。

## 迁移到 0.12.0

`strong` 和 `max` 的 `defense.vmSelfDefense.stackValidation.mode` 默认设为 `report`，避免合法调用方的文件名改变业务结果。已显式指定其他响应策略的项目会保留原设置。
1. 用 `validate --json` 检查原文件。8 个服务端字段恢复解析，面板迁移时会保留这些字段及其覆盖值。旧项目在 0.11 已经保存清理结果时，只能从原配置或版本历史找回自定义值。默认值和档位值可以直接用 `plan --json` 查看。
2. 查看[服务端接入](attestation.md)。`strong` 和 `max` 默认绑定 IP 网段，`max` 还绑定宿主提供的边缘标记。0.10 完整模板的 `protocol.token.bind.ua` 为 `true`，沿用该文件会启用 User-Agent 绑定。新模板默认为 `false`。需要固定与模板相同的值时，将点路径写入 `overrides`。
3. 在所有档位中，合并后的 `protocol.pow.baseDifficulty` 必须小于或等于 `protocol.pow.maxDifficulty`。严格模式下，挑战相关设置在 `inactive` 内列出。启用挑战的兼容模式升级时，需要重新申请尚未完成的挑战。
4. 使用 `build --json` 查看逐函数结果，再用相同输入比较原脚本和输出脚本的返回值与异常。可参照[实测与复现](verification.md)。从 0.10 直接升级的项目还应核对下节中的字段改名和单次票据要求。

## 迁移到 0.11.0

1. 使用 `validate --json` 检查原配置。`diagnostics` 的 `ignored` 表示旧键已停用，`alias` 表示旧枚举值将被转换。普通模式兼容读取旧键，`validate --strict`、`plan --strict` 与 `build --strict` 遇到诊断返回失败。旧配置中的非空 `defense.virtualDebug.antiLLM.buildSecret` 必须先移除。
2. 执行 `sah-pack ui`。旧字段会在单独的迁移区列出。点击“清理旧字段并更新名称”，复核差异后保存。此前随模板生成的默认值可以移除，原有有效覆盖值会保留。`ast.stringArray.encoding` 的旧名 `blake3-xof` 和 `rc4` 均归为 `xor-base64`，按原有编码实现命名。旧的 `detectors.mode: block` 归为 `score`。
3. 执行 `plan --json`。`scopes` 区分工具、浏览器、服务端、项目、描述字段与旧键。`resolved` 展示合并结果，`inactive` 列出可由配置提前判断的部分失效条件和相关开关。Node 示例的严格模式升级见[单次票据说明](attestation.md)。
4. 使用 `build --json` 比较实际覆盖结果。`--fail-on-fallback` 只适用于真实构建，能和 `--strict` 一起使用。插件和编程接口对应 `failOnFallback: true`。策略跳过及已采用单层 VM 的函数不触发此选项。旧输出目录在拦截时保持原样。

### 如何理解档位

`vm.coverage` 控制候选选取比例。显式 `vm.include` 对匹配项跳过评分与比例筛选，`vm.exclude` 优先。筛选针对根候选，随父函数一起处理的闭包按实际产物统计。`max` 保留现有逐函数编号映射与可选占位，执行实例共用一套指令处理逻辑。变形、线程化分发和键控分发仍是旧字段。旧版 `vm.registers.*`、`shell.chunkEncryption.*`、`shell.nestedVm.*` 等字段退出预设和解析结果。

- `vm.nested.enabled` 允许尝试嵌套。内层支持数值、控制流、部分对象访问、闭包捕获、异常和异步语法，实际路径以构建报告和执行统计为准。
- `shell.enabled` 与 `shell.integrity.enabled` 共同决定是否生成文件清单。`shell.loaderStub.polymorphicPerBuild` 只添加随机构建注释。
- `target.framework` 和 `target.mode` 是描述字段。实际脚本选取由路径匹配配置决定。Node 示例的参数需要由服务端显式加载。
- `detectors.items.isTrusted` 的内置检测结果固定为假，单独打开该项不会产生可信事件判定。`protocol.fingerprintHeader.enabled` 关闭时，客户端省略对应请求头以及信号中的 `fph`。

## 迁移到 0.10.0

- 0.8.0 和 0.9.0 项目可沿用原有配置和文件清单，重新安装依赖后执行 `validate` 和 `build --dry-run`。
- CLI 推荐同级输入和输出目录。互相嵌套的目录、树中的符号链接、特殊文件和文件与目录重名会在写入前报错。路径内请使用可移植的文件名。
- 输入根目录的 `sah-runtime.js`、`sah-guard.js`、`sah-manifest.json` 为保留名称。上次原地构建已生成这些文件时，请先重新生成原始站点。
- 切换为关闭清单时，已有根清单会触发预检错误。选择新输出目录可保留原站点，避免沿用上一版摘要。
- 旧输出中的无关文件保持原状并列入 `warnings`。切换配置或删除资源后，推荐在新版本目录里构建。临时空间与失败恢复步骤见[发布与恢复](architecture.md#发布与恢复)。
