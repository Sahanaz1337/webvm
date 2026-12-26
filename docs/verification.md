# WebVM 实测记录

[首页](../README.md) · [配置迁移](configuration.md#迁移到-0150) · [服务端接入](attestation.md) · [字段索引](options.md)

## 五档性能和语义复测

从仓库根目录运行以下命令。每个档位只设置 `strength`，使用默认的函数选择规则。脚本与运行时须来自同一次构建。

```sh
node --test test/profile-semantics.js test/scheduling.js
npm run bench:profiles -- --runs 7 --count 1000
```

### 性能

Node.js 24.24.0，Linux x64。六个函数放在同一份订单脚本中，使用独立的 JS 上下文。在每个样本预热 100 次后，轮换各档执行顺序，记录 7 轮的中位数。单位为毫秒，每轮 1,000 次调用。每轮校验总和，构建、文件读取、预热与结果校验均在计时范围外。低于 1 毫秒的耗时易受调度和即时编译影响。

| 档位 | 订单计算 | 异步报价 | 同步生成器 | 循环求和 | BigInt 幂 | 运费分段 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 原生 JS | 0.125 | 0.383 | 0.200 | 0.103 | 0.536 | 0.110 |
| `off` | 0.128 | 0.300 | 0.177 | 0.106 | 0.709 | 0.124 |
| `basic` | 0.157 | 0.253 | 0.201 | 0.102 | 0.522 | 3.196 |
| `standard` | 42.463 | 30.470 | 9.872 | 235.100 | 8.655 | 69.715 |
| `strong` | 45.197 | 35.203 | 9.964 | 242.252 | 0.527 | 65.365 |
| `max` | 52.967 | 46.637 | 11.847 | 298.120 | 8.380 | 77.716 |

`off` 关闭 VM。`basic` 仅选中运费分段。`strong` 跳过 BigInt 幂。`standard` 和 `max` 均选中全部六个函数，其中订单计算、异步报价、循环求和与运费分段使用嵌套 VM，同步生成器与 BigInt 幂使用单层 VM。函数选择受同一文件中其他函数影响。脚本的 `routes` 给出每个样本的构建路径，`samplesMs` 保留逐轮结果。

### 语义对照

[五档回归测试](../test/profile-semantics.js)包含 38 组固定输入和 33 组业务输入。原脚本和产物在独立上下文执行，对照返回值、异常类型与业务代码记录的副作用。测试保留 BigInt、负零、NaN 和 undefined。下表的函数数量基于这批样本的构建报告，包含内部闭包，和上方六个性能样本分开统计。

| 档位 | 结果一致 | 嵌套 | 单层 | 整函数回退 | 策略跳过 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `off` | 71/71 | 关闭 | 关闭 | — | — |
| `basic` | 71/71 | 0 | 0 | 0 | 66 |
| `standard` | 71/71 | 39 | 25 | 2 | 0 |
| `strong` | 71/71 | 39 | 25 | 2 | 0 |
| `max` | 71/71 | 39 | 25 | 2 | 0 |

两处整函数回退为含 `finally` 的函数和包含计算属性复合赋值的函数。`eval` 和 `with` 的两个固定样本仍使用宿主词法操作。各档在 Node.js 18、20、22、24 均跑过本表测试。浏览器另用订单页面，检查除法、闭包、解构、剩余参数、接收对象、严格模式和异步生成器。

### 调度暂停与返回值一致性

在 [2a7825d](https://github.com/Sahanaz1337/webvm/commit/2a7825d2d24ae9303e24f0c1393095ede91c68a9) 上，同时运行四个 Node 版本的整套测试时，曾各出现一次结果错误。最初日志只保留了返回值。独立复现时，在比对失败后额外记录了当时的诊断信息。

| 场景 | 原生期望 | 历史值 | 并行复现示例 |
| --- | --- | --- | --- |
| Node 20.20.2 的 `1 / 0` | `Infinity` | `5968` | `1145` |
| Node 22.24.0 中替换 `eval` 的返回值 | 原对象引用 | `54620` | `79722` |

复现时，错误上下文都出现了相同的耗时异常记录。忙碌的系统可能在两次读钟之间暂停进程。旧默认配置会据此替换业务返回值，后续调用也受影响。`strong` 和 `max` 现与其他档位一致，默认只记录计时异常。显式配置的项目请核对[合并规则](configuration.md#合并规则)，已有构建需要重新生成。

并行对照在 Node 20 与 22 之间平均分配进程。每轮检查 8 个除法结果、1 次对象引用和恢复后的 1 次数值计算。两批均使用 `max` 默认配置。表中统计每次比对，多个错误可能源于同一次暂停。

| 并发进程 | 每进程轮数 | 每版检查数 | 原版错误 | 修复版错误 |
| ---: | ---: | ---: | ---: | ---: |
| 12 | 40 | 4,800 | 2 | 0 |
| 16 | 110 | 17,600 | 10 | 0 |
| 合计 | | 22,400 | 12 | 0 |

[调度暂停测试](../test/scheduling.js)使用逻辑时钟，对照同一上下文内的连续运算、对象身份和后续读取。五档、两类用例和三组时钟步长构成 30 个子测试。旧默认配置通过 22 项，修复后通过全部 30 项。浏览器订单页面也在页面内比较引用，恢复原函数后再次核对数值。

修复后完整并行复测两轮。Node 18.20.8、20.20.2、22.24.0 和 24.24.0 每轮各通过 327 项检查（66 项脚本检查和 261 项 Node 测试），无跳过。五档各 71 组语义输入在四个版本的两轮中合计比对 2,840 次，全部一致。性能测试在并行任务结束后单独执行。

## 异步函数与生成器基准测试

在同一台机器上以 Node.js 24.24.0 对比 [PR 原提交 269fc9b](https://github.com/Sahanaz1337/webvm/commit/269fc9b6c96737985466c976f3bebc30cff83371) 和优化后的代码。每个版本先预热 100 次，再交替执行 7 轮，每轮 1,000 次调用，表中为每轮耗时中位数。脚本检查返回值总和，计时排除构建、预热、文件操作和结果核对。

| 样本 | 原提交 | 优化后 |
| --- | ---: | ---: |
| 异步函数 `quote`，等待输入后加 4 | 552.451 ms | 33.888 ms |
| 同步生成器 `sequence`，一次产出、一次返回 | 100.925 ms | 4.652 ms |

两个样本均启用 VM，异步函数走嵌套路径，同步生成器走单层路径。测试关闭了 `defense` 和 `detectors`，只反映重复调用这两个短函数的执行开销。业务负载和 `max` 整体性能需要另测。

从当前分支的仓库根目录执行以下命令，使用新的 `../webvm-base` 目录保存原提交。两个检出目录都需要安装锁文件指定的依赖。

```sh
git worktree add --detach ../webvm-base 269fc9b6c96737985466c976f3bebc30cff83371
npm ci --ignore-scripts
npm --prefix ../webvm-base ci --ignore-scripts
npm run bench:suspended -- --baseline ../webvm-base --runs 7 --count 1000
```

以下测试另行验证数值转换、迭代器关闭、异步生成器的等待与委托、闭包和并发恢复。缓存测试创建 256 个异步调用和 256 个生成器，按逆序恢复，核对每次调用的结果。两个定义分别解码一次，共复用 510 次。

```sh
node --test test/numeric-operators.js test/iterator-lifecycle.js test/execution.js
```

## edd0efd 的兼容性复测

在 Node.js 18.20.8、20.20.2、22.24.0 和 24.24.0 上各通过 287 项检查（66 项脚本测试和 221 项 Node 测试），另通过 22 项集成测试。下节固定样本仍有 17/17 个函数实际进入内层，38/38 组输入结果与原生一致。新增的生成器样本走单层 VM，单独统计。

## 0.15.0 的复核结果

[固定样本](https://github.com/Sahanaz1337/webvm/blob/main/test/language-fixtures.js)与 [0.14.0](https://github.com/Sahanaz1337/webvm/tree/142c00e5d56120e89df37dbbd3a1ba902c2aea30) 相同。每次在独立上下文执行原生和打包脚本。测试同时比对函数名称、执行次数、内层指令计数和原生结果。仅靠构建报告中的标记无法通过测试。

| 项目 | 0.14.0 | 0.15.0 |
| --- | ---: | ---: |
| 源函数 | 17 | 17 |
| 进入内层 | 9（52.94%） | 17（100%） |
| 仅执行单层 | 5 | 0 |
| 整个函数回退原生 | 3 | 0 |
| 策略跳过 | 0 | 0 |
| 原生结果或异常类型一致 | 38/38 | 38/38 |

17 个函数中有 15 个无需原生词法操作，2 个含 `nativeScope` 标记。`subtotal` 的直接求值和 `lookup` 的外层名称读取需要宿主支持。`--fail-on-fallback` 仍拦截这两份脚本。上表按实际进入内层的源函数计数，只代表这组样本。

Node 18、20、22、24 每版通过 252 项检查。另有 22 项集成测试。参见[执行路径测试](https://github.com/Sahanaz1337/webvm/blob/main/test/language-compat.js)、[额外输入](https://github.com/Sahanaz1337/webvm/blob/main/test/native-edge.js)和[浏览器对照](https://github.com/Sahanaz1337/webvm/blob/main/integration/browser/language.spec.mjs)。

## 0.14.0 的复核结果

沿用 0.13.0 的 16 份脚本、17 个源函数和 38 组输入。38 组结果全部与原生一致，9 个函数嵌套、5 个单层、3 个原生回退，策略跳过 0 个。嵌套比例为 9/17（52.94%），与上版相同。14/17（82.35%）进入至少一层 VM。新增样本单独统计。

| 检查 | 输入与实测 |
| --- | --- |
| [调用路径](https://github.com/Sahanaz1337/webvm/blob/main/test/call-semantics.js) | 每种调用分别测试 0 至 7 个实参及 9 个实参，切换 1、3、8 条路径。普通调用、方法、构造器共 81 组，逐次核对返回值、接收对象、构造器及路径计数 |
| 8 路计数 | 每类调用得到 `[2, 1, 1, 1, 1, 1, 1, 1]`。7 和 9 个实参走通用路径，0 至 6 各走一条专用路径 |
| 方法求值顺序 | 先读键、取方法，再求实参，最后使用原接收对象调用。属性读取抛错时不求实参，方法值不可调用时先求实参再抛出 TypeError |
| [数值与闭包](https://github.com/Sahanaz1337/webvm/blob/main/test/execution.js) | 两种执行路径均核对前置和后置的增减、写回、负零、NaN、BigInt、字符串和异常。带 `Symbol.toPrimitive` 的对象只收到一次 `number`，闭包连续三次写回的结果与原生一致 |
| [浏览器诊断](https://github.com/Sahanaz1337/webvm/blob/main/test/client-diagnostics.js) | `report` 记录事件，`warn` 每类只警告一次。控制台抛错时仍保留业务返回值。旧全局值在兼容模式下产生迁移诊断 |

`handlerVariants` 统计按实参数量选择的调用路径，统计值不代表每个操作码有多个随机变体。`max` 的全局诊断默认值变为 `report`，单项响应优先级及旧文件处理见[迁移说明](configuration.md#迁移到-0140)。

## 0.13.0 的执行统计

保留 0.12.0 的全部 16 份脚本、17 个函数和 38 组输入。Node 18、20、22、24 每版均为 38/38 一致。两版均有 9 个嵌套、5 个单层、3 个原生回退，嵌套比例为 52.94%。下表只统计另外的[执行实例测试](https://github.com/Sahanaz1337/webvm/blob/main/test/execution.js)。

| 检查 | 结果 |
| --- | --- |
| `max` 下调用 `invoice` 16 次 | 8 个执行实例各用 2 次，合并 48 对指令，结束时占用 0 |
| 同一输入切换合并选项 | 单次 `invoice` 的合并次数分别为 3 和 0，返回值及 getter 访问顺序一致 |
| 两个实例发生三层重入 | 临时分配 1 次，内部抛出的对象保持身份，外层正常返回 52 |
| 单个实例复用 | 两个闭包保持独立，异常后可以复用，异步函数和生成器挂起时占用 0 |

## 0.15.0 新进入内层的 8 个函数

[原始样本](https://github.com/Sahanaz1337/webvm/blob/main/test/language-fixtures.js)中 `account` 与 `add` 共用同一文件。8 个函数合计 7 份脚本、13 组原有输入，额外的[行为测试](https://github.com/Sahanaz1337/webvm/blob/main/test/observable-behavior.js)按函数单独核对。浏览器测试将原生脚本与产物放在两个独立的页面中。

| 函数 | 内层操作 | 对照结果 |
| --- | --- | --- |
| `invoice` | 读取属性并按顺序执行乘减运算 | 属性读取和数值转换顺序相同。Node 中 `null` 和 `undefined` 的异常消息与原生一致 |
| `account` | 创建捕获共享变量的闭包 | 多次创建的闭包各自保留状态 |
| `add` | 读取并更新捕获的 `start` | 函数名为 `add`，`length` 为 1，转换失败后仍保留原来的值 |
| `quote` | 在 `await` 处暂停并恢复原栈 | 微任务顺序为 `m1, 5, m2, m3`，拒绝原因保留对象身份，thenable 的 `then` 只读取一次 |
| `validate` | 分支判断、构造和抛出异常 | 负数抛出 `RangeError`，对象与负零原样返回 |
| `peak` | 读取方法、展开迭代器、保留接收对象和调用顺序 | 自定义迭代器先完成取值再进行数值转换，抛错时保留原异常 |
| `subtotal` | 初始化局部常量，由原生 `eval` 执行字面量表达式 | 直接 `eval` 读取参数与局部变量，数值和字符串结果分别为 `10` 和 `'82'` |
| `lookup` | 检查属性、屏蔽标记及原词法环境 | `with` 保留继承属性的接收对象与 `Symbol.unscopables` 语义 |

附加测试覆盖闭包重入、两次异步暂停、迭代器中途抛错、宿主禁止字符串求值、替换 `eval`、Proxy 访问顺序、缺失名称及可变外层绑定。未支持的动态作用域脚本另有原始字节对照。

## 旧版 max 的 8 项预设

对照 [0.10.0 预设](https://github.com/Sahanaz1337/webvm/blob/aa6416b9dd3242bb76d25ecde2c7b0a68b40d8c8/root/sahanaz1337/sah.profiles.json)和 [0.11.0 预设](https://github.com/Sahanaz1337/webvm/blob/25d89cf1ef7e7fdd4a9734b3f3af260ffd9b549c/root/sahanaz1337/sah.profiles.json)，从 `max` 移除的 8 项赋值现已全部完成并接入构建与运行时。下表汇总各项实测状态。

| 字段 | 0.10.0 值 | 当前实测状态 |
| --- | --- | --- |
| `protocol.token.bind.ipPrefix` | `true` | 同网段通过，跨网段拒绝。缺少地址时拒绝签票。覆盖 IPv4、IPv6 和 IPv4 映射地址 |
| `server.edgeFingerprint.enabled` | `true` | 宿主标记缺失时拒绝签票，标记变更时拒绝首次请求和后续 Cookie 请求 |
| `protocol.pow.maxDifficulty` | `28` | 通过上限校验，越界则配置解析失败。严格模式下不发挑战，兼容模式才使用挑战难度 |
| `vm.isa.enginePoolSize` | `8` | 8 个同步引擎轮换执行 16 次，每个独立解码一次、复用缓存一次，均执行了指令 |
| `vm.isa.handlerVariants` | `8` | 编译期为每条语义操作码分配 8 个随机局部编号与 `vmap`，运行期按变体分派至 8 套语义等价 handler，并保留按实参数量特化的 8 条调用路径；[变体测试](https://github.com/Sahanaz1337/webvm/blob/main/test/handler-variants.js)覆盖 1/3/6/8 变体与 `vmap` 篡改检测 |
| `vm.isa.superOps` | `true` | 四种相邻指令合并均有独立计数，关闭后四项均为零 |
| `defense.response` | `decoy` | 支持 `perCheck` / `report` / `warn` / `decoy` / `disrupt` / `deny`；`max` 启用全局 `decoy`，命中后真实执行加密诱饵字节码区域（单层与嵌套均保留 `meta.decoy`）并返回类型保真仿真结果，同时保持显式 `report` 单项不误伤合法脚本 |
| `defense.vmSelfDefense.workflowDisruption.mode` | `disrupt` | 恢复 `workflowDisruption.enabled` 与 `mode`（`report` / `decoy` / `disrupt` / `deny`）；`strong` 与 `max` 默认 `disrupt`，触发后执行动态熵漂移、多轮诱饵混淆及移动靶探测面污染 |

`vm.isa.metamorphic`、`vm.isa.threadedDispatch`、`vm.isa.keyedDispatch`、`vm.registers.indexXor`、`vm.registers.valueXor`、`shell.chunkEncryption.*` 和 `shell.nestedVm.*` 也仍是旧字段。实际嵌套选项为 `vm.nested.enabled`。所有旧键都保留在字段表内，普通校验报告 `ignored`，严格校验失败。

## 另外接入的 5 项通用设置

| 字段 | 测试方式 | 预期结果 |
| --- | --- | --- |
| `protocol.token.bind.ua` | 打开后缺少 User-Agent 或中途改变它 | 拒绝签票或拒绝会话请求 |
| `protocol.attest.maxBytes` | 原始头等于上限、超过一字节、含多字节字符 | 等于上限可通过，超限的新会话请求返回 431 |
| `protocol.pow.enabled` | 在兼容模式下切换开关 | 开启允许发起挑战，关闭拒绝高风险请求 |
| `protocol.challenge.status` | 兼容模式下设置为 429，再尝试 200 | 429 生效，200 被配置校验拒绝 |
| `server.rateLimit.enabled` | 每分钟限额设为 1，检查地址、会话、60 秒边界和关闭状态 | 同一计数器超限返回 429，到时重置，关闭后不计数 |

[服务端设置测试](https://github.com/Sahanaz1337/webvm/blob/main/test/server-options.js)覆盖只传档位、传入解析后的配置和显式覆盖。[上下文测试](https://github.com/Sahanaz1337/webvm/blob/main/test/request-context.js)枚举 3 个绑定开关的全部 8 种组合。[面板测试](https://github.com/Sahanaz1337/webvm/blob/main/test/panel-ui.js)检查迁移、撤销、保存和关联设置的状态。

## 0.11.0 与 0.12.0 的行为对照

同一份[测试样本](https://github.com/Sahanaz1337/webvm/blob/main/test/language-compat.js)包含 16 份文件、17 个函数和 38 组输入。对照版本为 `25d89cf`。每组先在独立环境执行原始脚本，再加载打包产物并执行同一输入，逐项比较返回值或异常类型。

| 场景 | 0.11.0 | 0.12.0 与原生结果 |
| --- | --- | --- |
| `n = 4`，返回 `n++` | `undefined` | `4` |
| `n = 4`，返回 `++n` | `undefined` | `5` |
| `n = 4`，返回 `n += 4` | `undefined` | `8` |
| 未走入返回分支，执行到函数末尾 | `0` | `undefined` |
| 执行 `return;` | `0` | `undefined` |

结果一致的输入由 33/38 增至 38/38。两版均为 9 个嵌套、5 个单层、3 个原生回退、0 个策略跳过。嵌套比例均为 9/17（52.9%），仅代表这份样本。测试还逐文件核对转换状态，防止原生回退掩盖错误。

[浏览器用例](https://github.com/Sahanaz1337/webvm/blob/main/integration/browser/language.spec.mjs)另选 8 个已支持的函数和 18 组输入，分别在两个页面执行原始文件和产物，检查缺参、字符串、正负零、`NaN` 及返回结果。这组定向回归用例单独统计。

## 调用方文件名回归

浏览器实测时，Chromium 和 Firefox 的调用结果与上述 Node 样本出现差异。在独立环境下对同一份产物传入相同参数，只将调用方文件名从 `Dashboard.js` 改为 `DebuggerPanel.js`，旧策略会把预期的 `4` 替换成其他数字。

`strong` 和 `max` 现在默认记录调用栈提示，保留函数原始返回值。新的独立用例核对首次调用、提示记录以及后续正常调用。它单独计数，未加入 38 组输入的对照样本。

## 复现

在源码仓库根目录运行以下命令。`npm test` 包含语言和服务端测试，单独执行 `node --test` 可快速复核本次改动。

```sh
npm ci
node --test test/language-compat.js test/observable-behavior.js test/native-edge.js test/execution.js test/call-semantics.js test/client-diagnostics.js test/panel-ui.js
npm test
npm --prefix integration ci --ignore-scripts
npm run test:integration
npm --prefix integration exec -- playwright install chromium firefox webkit
npm --prefix integration run test:browser
```

## 开源项目参考

- [QuickJS 的 Test262 运行器](https://bellard.org/quickjs/quickjs.html)与 [TC39 Test262](https://github.com/tc39/test262)提供了按用例跟踪差异和检查可观察行为的思路。这里使用仓库自编样本，保留单项断言与汇总计数。上述结果只统计本仓库用例。
- [Express 代理配置](https://expressjs.com/en/guide/behind-proxies.html)和 [express-rate-limit 的 IP 标识](https://express-rate-limit.mintlify.app/reference/helpers)用于核对代理信任和地址规范化设计。WebVM 由宿主提供地址，分别处理完整地址的限流与网段绑定。
