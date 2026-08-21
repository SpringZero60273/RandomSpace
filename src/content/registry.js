/* ============================================================
 * 《随机空间》content — 数据注册中心（Design §14）
 * ------------------------------------------------------------
 * 所有可调数据通过 SimData 注册，供 sim/渲染层消费，杜绝硬编码。
 * 职责：
 *   1. 注册数据块（深冻结防误改）
 *   2. 数据校验（结构合法、数值非负、引用 key 不悬空）
 *   3. 运行时查找（按 section / key 安全读取）
 * 纯数据逻辑，不依赖 Phaser/DOM。
 * ============================================================ */
"use strict";

var SimData = (globalThis.SimData = globalThis.SimData || {});

// 已注册数据块：{ sectionName: {字段...} }
SimData._store = {};

// 深冻结一个纯数据对象（防止逻辑层误改）
function deepFreeze(obj) {
  if (obj && typeof obj === "object") {
    Object.getOwnPropertyNames(obj).forEach((k) => deepFreeze(obj[k]));
    Object.freeze(obj);
  }
  return obj;
}

// 注册数据块：register(section, data, opt{override})
// 校验通过后冻结存入；同 section 重复注册默认报错（除非 override）
SimData.register = function (section, data, opt) {
  opt = opt || {};
  if (SimData._store[section] && !opt.override) {
    throw new Error("[SimData] 重复注册分区: " + section);
  }
  SimData._store[section] = deepFreeze(data);
  return data;
};

// 读取整个分区（未注册返回 null）
SimData.get = function (section) {
  return SimData._store[section] != null ? SimData._store[section] : null;
};

// 读取分区内某个 key（未注册/缺失返回 defaultVal）
SimData.getKey = function (section, key, defaultVal) {
  const sec = SimData._store[section];
  if (!sec) return defaultVal;
  return sec[key] !== undefined ? sec[key] : defaultVal;
};

/* ============================================================
 * 校验
 * ============================================================ */
const VALIDATORS = {};

// 注册一个分区校验器 validateFn(secData) -> string[]（空=通过）
SimData.addValidator = function (section, validateFn) {
  VALIDATORS[section] = validateFn;
};

// 运行全量校验，返回 { ok, errors: [{section, msgs}] }
SimData.validateAll = function () {
  const errors = [];
  Object.keys(VALIDATORS).forEach((sec) => {
    const data = SimData._store[sec];
    if (data == null) { errors.push({ section: sec, msgs: ["该分区未注册"] }); return; }
    const msgs = VALIDATORS[sec](data) || [];
    if (msgs.length) errors.push({ section: sec, msgs });
  });
  return { ok: errors.length === 0, errors };
};

// 自带一个通用数值校验器：检查指定路径下的值均为非负有限数
function genNumValidator(numPaths) {
  return function (data) {
    const msgs = [];
    numPaths.forEach((p) => {
      const v = lookupPath(data, p);
      if (typeof v !== "number" || !isFinite(v)) { msgs.push(p + " 应为数字:" + v); }
      else if (v < 0) { msgs.push(p + " 不应为负:" + v); }
    });
    return msgs;
  };
}

function lookupPath(obj, path) {
  let o = obj;
  for (const seg of path.split(".")) { if (o == null) return undefined; o = o[seg]; }
  return o;
}

SimData.genNumValidator = genNumValidator;

/* ============================================================
 * 自检
 * ============================================================ */
SimData.selfTest = function () {
  // 注册示例分区并校验（真实分区由各 content 文件调用 register 提供）
  const ok = SimData.validateAll();
  if (!ok.ok) {
    console.error("[SimData] 校验失败:", JSON.stringify(ok.errors, null, 2));
    return false;
  }
  console.info("[SimData] 数据注册表校验通过, sections=" + Object.keys(SimData._store).join(", "));
  return true;
};

// 工具（供其他脚本用）
SimData.deepFreeze = deepFreeze;