# WebVM 兼容性测试

[项目首页](../README.md) · [配置与插件](../docs/configuration.md)

## 运行

使用 Node.js 18.20 或更新版本。在仓库根目录运行下列命令。测试依赖由本目录的 [package-lock.json](package-lock.json) 单独锁定，安装时保留开发依赖和本机平台的可选依赖。

```sh
npm ci
npm --prefix integration ci --ignore-scripts
npm run test:integration
```

该命令执行 [TypeScript 5.9.3 类型检查](typecheck.ts)和 Node 集成套件。Node 里的 Vite 模块测试使用 `--experimental-vm-modules` 读取原始 ESM 导出。业务项目使用 WebVM 时无需添加这个参数。

## 构建与执行

[示例项目](fixtures.mjs)使用 Vite 6.4.6 与 Webpack 5.114.4 分别构建 React 19.2.7 和 Vue 3.5.28。站点包含计数按钮、异步业务分块、CSS、源映射、中文文件名、JSON 请求和锚点路由。临时项目位于 `integration/dist/` 下，测试结束后清理。

| 套件 | 验证范围 |
| --- | --- |
| [基础构建](verify-plugins.mjs) | 比较原始构建和 `off` 产物字节。单独启用清单时，核对每个文件的 SHA-256，并检查体积上限和错误传递 |
| [输出目标](verify-targets.mjs) | 重复发布和目录冲突预检。Vite 的 SSR、库、多输出、写入失败。Webpack 的 Node、Worker、库、内存输出、取消写入和哈希路径 |
| [动态模块](verify-matrix.mjs) | 执行四种项目组合和五档配置生成的动态业务分块，逐项检查计数功能及回绕边界 |
| [浏览器交互](browser/site.spec.mjs) | 在真实引擎中打开打包页面，检查首屏、样式、异步请求、路由、点击次数和分块下载次数 |

[五档样本](matrix.mjs)共用同一个基准项目。`target.includeScripts` 只选中 `lazy/` 下的动态业务分块，`vm.include` 显式选择 `increment`，使基础档也实际执行转换。每份开启转换的样本都断言该函数已转换、框架入口字节保持一致、清单严格核验通过。`off` 档验证原始模块不变。结果适用于这个文件选择策略。将整个框架或第三方依赖一并转换的应用需要单独验证。

## 浏览器测试

GitHub Actions 使用独立任务分别运行 Chromium、Firefox、WebKit。每个引擎打开 20 个页面，WebKit 使用 390 × 844 的视口。视口测试只检查该宽度下的页面行为。SSR 和库构建的测试验证插件会跳过这些任务。

从仓库根目录安装集成依赖后，在 `integration/` 内执行下列命令。首次使用需要下载安装浏览器及平台依赖。

```sh
npx playwright install --with-deps chromium firefox webkit
npm run test:browser
```

使用 `npm run test:browser -- --project=firefox` 可单独复测一个引擎。测试会临时构建样本站点，由 Vite 在回环地址提供，结束后关闭预览并清理目录。
