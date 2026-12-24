// 重量与长度的单位：各种写法认成哪一个，同一制里按十进制精确换算。公制与英制之间换出来是一长串小数，不替客户改他报的数，答 null。

type Measure = 'weight' | 'size';

/** 同一制里以哪个为准、一个合多少。 */
const scales: Record<string, { measure: Measure; base: 'KG' | 'LB' | 'CM' | 'IN'; by: string; words: string }> = {
  KG: { measure: 'weight', base: 'KG', by: '1', words: 'kg kgs kilogram kilograms 千克 公斤' },
  G: { measure: 'weight', base: 'KG', by: '0.001', words: 'g gram grams 克' },
  斤: { measure: 'weight', base: 'KG', by: '0.5', words: '斤 市斤' },
  吨: { measure: 'weight', base: 'KG', by: '1000', words: '吨' },
  LB: { measure: 'weight', base: 'LB', by: '1', words: 'lb lbs pound pounds 磅' },
  OZ: { measure: 'weight', base: 'LB', by: '0.0625', words: 'oz ounce ounces 盎司' },
  CM: { measure: 'size', base: 'CM', by: '1', words: 'cm cms 厘米 公分' },
  MM: { measure: 'size', base: 'CM', by: '0.1', words: 'mm 毫米' },
  M: { measure: 'size', base: 'CM', by: '100', words: 'm 米' },
  IN: { measure: 'size', base: 'IN', by: '1', words: 'in inch inches 英寸 "' },
  FT: { measure: 'size', base: 'IN', by: '12', words: 'ft feet 英尺' },
};
/** 表单上选得到的单位，和从那一制的基准换过去要乘多少。 */
const offered: Record<string, string> = { KG: '1', G: '1000', LB: '1', OZ: '16', CM: '1', IN: '1' };

const byWord = new Map(Object.entries(scales).flatMap(([unit, { words }]) => words.split(' ').map((word) => [word, unit] as const)));

export const unitOf = (word: string): string | undefined => byWord.get(word.trim().toLowerCase());
export const unitWords = (measure: Measure): string[] => [...byWord].flatMap(([word, unit]) => (scales[unit].measure === measure ? [word] : []));
export const measureOf = (unit: string): Measure | undefined => scales[unit]?.measure;
/** 表单上选不到的（斤、毫米）换到同一制里选得到的那一个。 */
export const offeredUnit = (unit: string): string => (unit in offered ? unit : scales[unit]?.base ?? unit);

function times(value: string, factor: string): string {
  const parts = [value, factor].map((each) => {
    const [whole, fraction = ''] = each.split('.');
    return { digits: BigInt(whole + fraction), scale: fraction.length };
  });
  const scale = parts[0].scale + parts[1].scale;
  const text = (parts[0].digits * parts[1].digits).toString().padStart(scale + 1, '0');
  const fraction = scale ? text.slice(-scale).replace(/0+$/, '') : '';
  const whole = scale ? text.slice(0, -scale) : text;
  return fraction ? `${whole}.${fraction}` : whole;
}

/** 换成另一个单位；单位没变的原样交回，换不精确的（磅换千克）答 null。 */
export function inUnit(value: string, from: string, to: string): string | null {
  if (from === to) return value;
  const [source, target] = [scales[from], scales[to]];
  if (!source || !target || source.base !== target.base || !(to in offered) || !/^\d+(\.\d+)?$/.test(value)) return null;
  return times(times(value, source.by), offered[to]);
}
