// 字段类型 → 造页面元素的函数。每种类型的文件在加载时登记自己；加新类型的做法见 docs/architecture.md「给面板加一种字段类型」。
export const FIELDS = {};
export const registerField = (type, make) => { FIELDS[type] = make; };
