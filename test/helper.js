function registerAll(sb, defs) {
  for (const d of defs) sb.__sah.define(d.id, d);
  if (defs.some((d) => d.nested) && sb.__sah.__miniReady !== true) {
    const { buildMiniVmDefinition } = require('../src/compiler');
    const mm = buildMiniVmDefinition(900001, { opcodeRandomization: false });
    sb.__sah.define(mm.id, mm);
    sb.__sah.setMiniId(mm.id);
    sb.__sah.__miniReady = true;
  }
}
module.exports = { registerAll };
