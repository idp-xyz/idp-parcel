import { inUnit, measureOf, offeredUnit, unitOf } from './measure-units';

const side = '(\\d+(?:\\.\\d+)?)\\s*([a-z"\\u4e00-\\u9fa5]*)';
const whole = new RegExp(`^${side}\\s*[x×*✕ ]\\s*${side}\\s*[x×*✕ ]\\s*${side}(?:\\s*/\\s*[^\\d\\s]+)?$`, 'i');

/**
 * 粘进来的一串尺寸：`40x30x20`、`40*30*20 cm`、`40cm×30cm×20cm`、`600x400x200mm/箱`。三边写的单位要一致；毫米这类表单上选不到的
 * 换成同一制里选得到的。认不出答 null。
 */
export function sidesOf(pasted: string): { length: string; width: string; height: string; lengthUnit?: string } | null {
  // 「40x30x20」里的 x 既是乘号又是字母，先换成乘号，免得被当成单位。
  const found = whole.exec(pasted.trim().replace(/(\d|\s)x(?=\s*\d)/gi, '$1*').replace(/([a-z"\u4e00-\u9fa5])x(?=\s*\d)/gi, '$1*'));
  if (!found) return null;
  const words = [found[2], found[4], found[6]].filter(Boolean);
  const units = new Set(words.map((word) => unitOf(word)));
  if (units.size > 1) return null;
  const [unit] = units;
  if (words.length && (!unit || measureOf(unit) !== 'size')) return null;
  const lengthUnit = unit && offeredUnit(unit);
  const [length, width, height] = [found[1], found[3], found[5]].map((value) => (unit && lengthUnit ? inUnit(value, unit, lengthUnit) ?? value : value));
  return { length, width, height, ...(lengthUnit ? { lengthUnit } : {}) };
}
