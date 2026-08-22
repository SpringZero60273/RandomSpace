/* ============================================================
 * 《随机空间》game — util.js（全局纯工具）
 * ------------------------------------------------------------
 * 从 game.js 抽取的零依赖工具函数，加载顺序需在 game.js 之前。
 * 说明：经典脚本顶层 const/function 写入全局词法环境，
 *       后续加载的 game.js 及渲染层均可直接引用。
 * 依赖：无。
 * ============================================================ */
"use strict";

/* ---- DOM 取元素（简写） ---- */
const $ = (id) => document.getElementById(String(id).replace(/^#/,''));

/* ---- 数值工具 ---- */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const fmt = (v, d = 1) => (v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v.toFixed(d));
const rand = (a, b) => a + Math.random() * (b - a);

/* 解析 "#rrggbb" → Phaser 可直接使用的数字色 */
function parseC(hex){
  if(!hex) return 0xffffff;
  if(hex[0]==='#') return parseInt(hex.slice(1),16);
  return hex;
}