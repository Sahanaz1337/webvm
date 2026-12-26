'use strict';

const { optionScopes } = require('../src/config/resolve');
const { options } = require('../src/config/validate');
const labels = require('../root/sahanaz1337/i18n/ZH_CN.json');

function reference() {
  const groups = optionScopes();
  const lines = [
    '# 配置字段索引', '',
    '[首页](../README.md) · [升级指南](configuration.md#迁移到-0150) · [原始字段表](../root/sahanaz1337/sah.config.schema.json)', '',
    '运行 `node scripts/option-reference.js` 可以从字段表重新生成本页。每个字段只列一次。默认值来自基础模板，各档位的合并结果见 `plan --json`。', '',
    '用途说明字段由哪部分读取。受上级开关限制的配置、仅用于描述的字段，以及服务端参数，都不能用来推断某个文件已转换。通过 `build --json` 查看实际结果。', '',
    '| 用途 | 字段数 |', '| --- | ---: |'
  ];
  const order = ['project', 'metadata', 'build', 'browser', 'shared', 'server', 'legacy'];
  for (const scope of order) lines.push('| ' + labels.scope[scope] + ' | ' + groups[scope].length + ' |');
  for (const scope of order) {
    lines.push('', '## ' + labels.scope[scope], '');
    const legacy = scope === 'legacy';
    if (legacy) lines.push('旧项目出现这些键时，解析器会提示并移除。非空 `buildSecret` 直接报错。', '');
    lines.push(legacy ? '| 旧字段 | 原用途 |' : '| 字段 | 说明 | 模板默认值 |',
      legacy ? '| --- | --- |' : '| --- | --- | --- |');
    for (const key of groups[scope]) {
      const suffix = legacy ? '' : ' `' + JSON.stringify(options.get(key).default) + '` |';
      lines.push('| `' + key + '` | ' + labels.options[key] + ' |' + suffix);
    }
  }
  return lines.join('\n') + '\n';
}

if (require.main === module) {
  const fs = require('node:fs');
  const path = require('node:path');
  fs.writeFileSync(path.resolve(__dirname, '../docs/options.md'), reference());
}
module.exports = { reference };
