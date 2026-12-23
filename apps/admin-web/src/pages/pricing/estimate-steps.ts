// 「怎么算的」：计价引擎留下的步骤是给核查用的，写着规则编号、单位代码，和一笔没变的取整。给人看时换成费用名称和中文单位，去掉没变的那几步；
// 原句一字不动地留在技术详情里。认不出的步骤照原样摆，不丢。
import { lengthUnitLabels, weightUnitLabels } from '../../vocabulary/price-card';
import type { FeeItem } from './price-card-content';

export type RuleNames = ReadonlyMap<string, { name: string; deduct: boolean }>;

/**
 * 价卡上各条规则叫什么：`surcharge:编号`、`fixed:编号` → 费用名称。两类分开记：编号是录卡的人自己起的，附加费和固定费用可以同号，
 * 也可以就叫「1」。
 */
export function ruleNamesOf(items: readonly Pick<FeeItem, 'key' | 'name' | 'deduct'>[]): RuleNames {
  return new Map(items.flatMap(({ key, name, deduct }) => (/^(surcharge|fixed):/.test(key) && name ? [[key, { name, deduct: !!deduct }] as const] : [])));
}

const units: Readonly<Record<string, string>> = { ...weightUnitLabels, ...lengthUnitLabels };
const unitCode = new RegExp(`(?<=[\\d)] |/)(${Object.keys(units).join('|')})(?![A-Za-z0-9-])`, 'g');
const measured = new RegExp(`(?<![\\w@./-])\\d+\\.\\d{7,}(?=(?: × [\\d.]+)* (?:${Object.keys(units).join('|')})(?![A-Za-z0-9-]))`, 'g');
/**
 * 换算出来的重量和尺寸留四位小数，前面写「约」。汇率、费率和金额一位不动；贴着整数或半档的（2.00000001 磅进到 3 磅）也照原样写，
 * 缩短了就看不出为什么多进一档。
 */
function shortened(n: string): string {
  const cut = Number(n).toFixed(4);
  return cut.endsWith('00') ? n : `约 ${Number(cut)}`;
}
/** 换算的系数、截断到几位是核查用的，不上屏。 */
const plain = (text: string) =>
  text
    .replace(/（系数 [^（）]*）/g, '')
    .replace(measured, shortened)
    .replace(unitCode, (code) => units[code])
    .replace(/\[(\S+), ∞\) (\S+)/g, '$1 $2起')
    .replace(/\[(\S+), (\S+)\) (\S+)/g, '$1 $3起、不到 $2 $3')
    .replace(/^价表格 \S+：/, '运费表：')
    .replace(/不进位，进位单位 [^；]+；/, '不进位；')
    .replace(/（[A-Z][A-Z_]+）$/, '');
const heads = [
  ['附加费 ', 'surcharge:'],
  ['固定费用 ', 'fixed:'],
] as const;

export function plainSteps(steps: readonly string[], rules: RuleNames): string[] {
  return steps.flatMap((step) => {
    const rounding = /^金额取整（([^ ）]*)(?: ([^）]*))?）：(.+?) → (.+?)（(.*)）$/.exec(step);
    if (rounding) {
      const [, , subject = '', before, after, how] = rounding;
      if (before === after) return [];
      const what = subject.startsWith('base:') ? '基础运费' : subject === '' ? '合计' : (rules.get(subject)?.name ?? (subject.startsWith('bound:') ? '补差' : subject.slice(subject.indexOf(':') + 1)));
      return [`${what}取整：${before} → ${after}（${how}）`];
    }
    // 编号只在引擎写编号的那几处换成名称，别处的字可能碰巧和编号一样：编号叫「1」时，金额里的 1 不能跟着换。
    for (const [word, kind] of heads) {
      if (!step.startsWith(word)) continue;
      const rest = step.slice(word.length);
      // 一个编号可能是另一个的开头，取最长的。
      const id = [...rules.keys()].filter((key) => key.startsWith(kind) && rest.startsWith(key.slice(kind.length) + ' ')).sort((a, b) => b.length - a.length)[0];
      if (!id) break;
      const { name, deduct } = rules.get(id)!;
      // 引擎对附加费一律写「收」，减项不改口就和合计对不上。
      const said = deduct ? rest.slice(id.length - kind.length).replace(/^ (按件)?收/, ' $1减').replace('，收 ', '，减 ') : rest.slice(id.length - kind.length);
      const yields = / 里让位给 (.+)$/.exec(said);
      if (yields && said.includes('：在互斥组 ')) return [`${name}${said.slice(0, said.indexOf('：在互斥组 '))}：同一组只收一项，让给${rules.get(kind + yields[1])?.name ?? yields[1]}`];
      return [name + plain(said)];
    }
    return [plain(step)];
  });
}
