// 集包各张表单送什么、答回来怎么说，和一个袋子接着能办什么。纯逻辑，不带 React。

import { postMasterData } from '../catalogue-api';
import { formatInstant } from '../moment';
import { manualConsolidationDecision } from '../operator-grants';
import { good, read, type Reading, type Said, type ShipmentJob } from '../shipment-request/shipment-draft';
import { againText, notOpenedYet } from './node-ops-draft';
import type { PackGoods } from './pack-goods';
import type { ConsolidationUnitRecord } from './records-api';

// ── 能办什么 ──

export type BagStep = 'pack' | 'takeOut' | 'seal' | 'unseal' | 'close';
export const bagStepLabels: Readonly<Record<BagStep, string>> = { pack: '装货', takeOut: '取出来', seal: '封袋', unseal: '拆封', close: '关掉袋子' };
const bagStepTitles: Readonly<Record<BagStep, string>> = {
  pack: '扫货上的号，一件一件装进去',
  takeOut: '装错了的、到了要分拣的，从袋子里取出来',
  seal: '装好了，扎上封条；封了以后要拆封才能再动里面的货',
  unseal: '剪开封条，里面的货才能动',
  close: '用完了或者开错了，以后不再往里装',
};
/** 一个袋子接着能办的几件事，最该先办的在头一个。 */
export function bagSteps({ phase, memberCount }: Pick<ConsolidationUnitRecord, 'phase' | 'memberCount'>, may: (decision: string) => boolean): { step: BagStep; label: string; title: string }[] {
  if (!may(manualConsolidationDecision)) return [];
  const steps: BagStep[] = phase === 'SEALED' ? ['unseal'] : phase !== 'OPEN' ? [] : memberCount ? ['seal', 'pack', 'takeOut', 'close'] : ['pack', 'close'];
  return steps.map((step) => ({ step, label: bagStepLabels[step], title: bagStepTitles[step] }));
}

// ── 填的 ──

/** 每张表单都要的三格：谁动的手、照哪张单、什么时候。时间空着就按按下去那一刻。 */
export interface BagSlip {
  performedBy: string;
  slip: string;
  at: string;
}
/** 上一次填的：同一个人多半接着办，同一个袋子多半是同一张单。 */
export interface LastBag {
  bag: string;
  performedBy: string;
  slip: string;
}
export const noLastBag: LastBag = { bag: '', performedBy: '', slip: '' };
export function slipIssues({ performedBy, slip }: BagSlip): { performedBy?: string; slip?: string } {
  return { ...(performedBy.trim() ? {} : { performedBy: '填动手的那个人' }), ...(slip.trim() ? {} : { slip: '填装袋单的编号' }) };
}

/** 装袋表单里的一行：`id` 是这一行的编号，登记标识从它来，断了再按还是同一笔。 */
export interface PackLine {
  id: string;
  mark: string;
}
/** 每一行哪里不对：空着的不算；同一个号、认成同一件货的只装一次。 */
export function packLineIssues(lines: readonly PackLine[], known: ReadonlyMap<string, PackGoods>, landed: (line: PackLine) => boolean = () => false): ReadonlyMap<string, string> {
  const wrong = new Map<string, string>();
  const seen = new Set<string>();
  for (const line of lines) {
    const mark = line.mark.trim();
    if (!mark) continue;
    const goods = known.get(mark);
    const keys = [`号 ${mark}`, ...(goods?.kind === 'goods' ? [`货 ${goods.member}`] : [])];
    if (!landed(line)) {
      if (keys.some((key) => seen.has(key))) wrong.set(line.id, '和上面一件是同一件货');
      else if (goods?.kind === 'wrong') wrong.set(line.id, goods.text);
    }
    keys.forEach((key) => seen.add(key));
  }
  return wrong;
}

// ── 送的 ──

interface BagAnswer {
  outcome: string;
  unit?: { unitId: string; phase: string; memberCount: number };
  elsewhere?: string;
  notBefore?: string;
  directionalBasis?: { identity?: { answer: string }; serviceResult?: { answer: string; reasons?: string[] | null } };
}
const over = (text: string): Reading => ({ done: false, over: true, text });
/** 没收，后面几件都靠它：停在这里，不往下送。 */
const stopped = (text: string): Reading => ({ done: false, stop: true, refused: true, text });
const problems = {
  OUTSIDE_ADMISSION_SCOPE: notOpenedYet,
  MALFORMED_REQUEST: '有格子没填对，没有登上。号码不能太长，也不能带换行。核对一遍再登。',
  NO_ANSWER_FORMED: againText,
};
const gone = over('找不到这个袋子。刷新看看。');
const twice = (what: string) => over(`这一步刚才已经登过，内容和现在的不一样。关掉，到右栏里看${what}。`);

/** 单上的时间只写到分：和前一步在同一分钟里的，就照前一步那一刻登，先后按登的次序。 */
const minuteOf = (instant: string): number => Math.floor(Date.parse(instant) / 60_000);
const tooEarly = ({ notBefore }: BagAnswer): Said => `没有登上：时间比前一步还早。前一步是 ${notBefore ? formatInstant(notBefore) : '后来才登的'}，改成那以后的时间再登。`;

type Cells = Partial<Record<'asset' | 'member' | 'seal' | 'basis', string>>;
function bagJob(id: string, action: string, bag: string, cells: Cells, slip: BagSlip, words: Readonly<Record<string, Said | ((body: BagAnswer) => Said)>>, name?: string, settle: (reading: Reading) => Reading = (reading) => reading): ShipmentJob {
  const request = { sourceId: `MANUAL-BAG-${id}`, action, unit: bag, ...cells, performedBy: slip.performedBy.trim(), originalDocument: slip.slip.trim() };
  return {
    key: `bag/${id}`,
    ...(name ? { name } : {}),
    content: { ...request, at: slip.at },
    run: async (pressed) => {
      const send = (occurredAt: string) => postMasterData<BagAnswer>('/node-operations/manual-consolidation-work', { ...request, occurredAt });
      let answer = await send(slip.at || pressed);
      const last = answer.kind === 'outcome' && answer.body.outcome === 'EARLIER_THAN_PRECEDING_STEP' ? answer.body.notBefore : undefined;
      if (last && minuteOf(last) === minuteOf(slip.at || pressed)) answer = await send(last);
      return settle(read(answer, { UNIT_NOT_FOUND: gone, EXISTING_RESULT: good('已经登过了，没有再记一次。'), EARLIER_THAN_PRECEDING_STEP: tooEarly, ...words }, problems));
    },
  };
}
export const bagKey = (id: string): string => `bag/${id}`;

/** 开袋：袋牌号用过的不能再开。没开成就停下，不把货装进别人那一袋。 */
export function openBagJob(id: string, bag: string, asset: string, slip: BagSlip): ShipmentJob {
  const tag = bag.trim();
  return bagJob(
    id,
    'OPEN_UNIT',
    tag,
    { asset: asset.trim() || tag },
    slip,
    {
      OPENED: good('开好了。'),
      EXISTING: `袋牌号 ${tag} 已经开过了。换一个新的牌号；要接着往那一袋里装，关掉这里，到清单里点开它。`,
      SOURCE_CONFLICT: twice('开成了哪一个'),
      NOT_ACCEPTED: '没有开成：时间不能晚于现在。改好再登。',
    },
    `袋子 ${tag}`,
    (reading) => (reading.done || reading.stop ? reading : stopped(reading.text)),
  );
}

/** 装进去以后要人留意的：货照样记着装进去了。 */
function packedNote({ directionalBasis }: BagAnswer): string {
  if (directionalBasis?.serviceResult?.reasons?.includes('CANCELLED')) return '，可它的运单已经取消了，别跟着发走';
  if (directionalBasis?.serviceResult?.answer === 'MISSING') return '，可它的服务已经结束了，核对要不要发';
  return directionalBasis?.identity?.answer === 'MISSING' ? '，还没认出来是谁的' : '';
}
/** `nested`：装进去的是一个小袋子，它自己不对着哪张运单，不说「没认出来是谁的」。 */
export function packJob(line: PackLine, bag: string, member: string, slip: BagSlip, nested = false): ShipmentJob {
  return bagJob(
    line.id,
    'ADD_MEMBER',
    bag.trim(),
    { member },
    slip,
    {
      MEMBER_ADDED: (body) => good(`装进去了${nested ? '' : packedNote(body)}。`),
      MEMBER_ALREADY_CONTAINED: good('已经在这个袋子里了，没有再记一次。'),
      MEMBER_ELSEWHERE_CONTAINED: ({ elsewhere }) => `现在装在 ${elsewhere ?? '别的袋子'} 里，先从那里取出来。`,
      CONTAINMENT_CYCLE: '没有装进去：这个袋子就装在它里面，核对是不是装反了。',
      SOURCE_CONFLICT: twice('装了哪几件'),
      NOT_ACCEPTED: '没有装进去：袋子封着或者关掉了，也可能时间晚于现在。刷新看看。',
    },
    line.mark.trim(),
  );
}
export function takeOutJob(id: string, bag: string, member: string, name: string, slip: BagSlip): ShipmentJob {
  return bagJob(id, 'REMOVE_MEMBER', bag, { member }, slip, { MEMBER_REMOVED: good('取出来了。'), SOURCE_CONFLICT: twice('里面还有哪几件'), NOT_ACCEPTED: '没有取出来：袋子封着、关掉了，或者它已经不在里面，也可能时间晚于现在。刷新看看。' }, name);
}
export function sealJob(id: string, bag: string, seal: string, slip: BagSlip): ShipmentJob {
  return bagJob(id, 'SEAL_UNIT', bag, { seal: seal.trim(), basis: slip.slip.trim() }, slip, {
    SEALED: (body) => good(`封好了，里面 ${body.unit?.memberCount ?? ''} 件。`),
    SOURCE_CONFLICT: twice('封的是哪一条'),
    NOT_ACCEPTED: '没有封上：里面要有货，封条要用新的，时间不能晚于现在。刷新看看袋子是不是已经封了。',
  });
}
export function unsealJob(id: string, bag: string, why: string, slip: BagSlip): ShipmentJob {
  return bagJob(id, 'UNSEAL_UNIT', bag, { basis: why.trim() }, slip, { UNSEALED: good('拆开了，里面的货可以动了。'), SOURCE_CONFLICT: twice('拆没拆开'), NOT_ACCEPTED: '没有拆开：袋子没有封着，也可能时间晚于现在。刷新看看。' });
}
export function closeBagJob(id: string, bag: string, whereTo: string, slip: BagSlip): ShipmentJob {
  return bagJob(id, 'CLOSE_UNIT', bag, whereTo.trim() ? { basis: whereTo.trim() } : {}, slip, { CLOSED: good('关掉了，以后不再往里装。'), SOURCE_CONFLICT: twice('关没关掉'), NOT_ACCEPTED: '没有关掉：袋子还封着，或者里面还有货没说去了哪，也可能时间晚于现在。刷新看看。' });
}
