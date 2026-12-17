// 字段类型：每个文件在加载时登记自己（见 registry.js）。这里统一加载，并按声明造出页面元素。
import { el } from '../dom.js';
import { FIELDS } from './registry.js';
import './choice.js';
import './simple.js';
import './images.js';
import './order.js';
import './region.js';
import './table.js';

/** 一条字段声明 → 一个页面元素（有 .value，改了冒 change）。extra.url(path) 把图片路径换成取图地址 */
export function makeField(f, extra) {
  const make = FIELDS[f.type];
  if (!make) return el('p', 'muted', `（这个页面不认识「${f.type}」这种字段，可能需要刷新）`);
  return make(f, extra);
}
