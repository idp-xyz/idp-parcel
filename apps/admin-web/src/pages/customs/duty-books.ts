// 「税费与扣货」列表看法里的五本册：每一册列哪几格、怎么写成人话。
import type { CatalogueConditions } from '../catalogue-query';
import { momentText } from '../network/network-fields';
import { listDutyCollaborations, listDutyVerifications, listExternalResults, listRestrictions, registryConditions } from './api';
import { book } from './BookRegister';
import { guardedSteps, stepLabel } from './customs-book';
import { coverageWords, deltaWords, validityWords } from './duty-book';
import { sourceText } from './duty-tree';

/** 按出库到派送的先后写。 */
const stepsText = (codes: readonly string[]) => guardedSteps.filter((step) => codes.includes(step)).map((step) => stepLabel(step)).join('、');

const batch = ['batch', '哪一批'] as const;
const assessed = (conditions: CatalogueConditions, after: string | null) => listExternalResults({ ...conditions, filters: { layer: ['ASSESSED_DUTY'] } }, after);

export const dutyBooks = {
  assessed: book('海关核的税', '报关批次或税单号', [['text', '海关怎么写的'], ['duty', '税单号'], batch, ['when', '何时核的'], ['corrects', '更正哪一份']], assessed, (body) =>
    body.results.map((r) => ({
      key: r.source,
      subject: r.scope ?? '',
      status: r.layerConflict ? { tone: 'bad' as const, label: '和另一份对不上' } : undefined,
      cells: { text: r.rawSemantics ?? '没写', duty: sourceText(r.source), batch: r.scope ?? '没归到哪一批', when: momentText(r.occurredAt ?? r.recordedAt), corrects: r.correctsSource ? sourceText(r.correctsSource) : '' },
      technical: [{ label: '来源标识', value: r.source }],
    })),
  ),
  told: book('谁付', '报关批次、税单号或纳税人编号', [batch, ['duty', '哪一笔'], ['obligor', '谁该付'], ['target', '交给谁办'], ['requirement', '照哪份文件'], ['when', '何时定的']], listDutyCollaborations, (body, names) =>
    body.collaborations.map((r) => ({
      key: `${r.scope}:${r.duty ?? ''}:${r.kind}`,
      subject: r.scope,
      cells: { batch: r.scope, duty: [r.duty ? sourceText(r.duty) : '', r.noPayBasis ? `不用付：${r.noPayBasis}` : ''].filter(Boolean).join('，'), obligor: names.name(r.obligor), target: names.name(r.target), requirement: r.requirement, when: momentText(r.formedAt) },
      technical: [{ label: '税费标识', value: r.duty }],
    })),
  ),
  paid: book('付款核对', '税单号、付款流水或报关批次', [batch, ['duty', '哪一笔'], ['funds', '哪笔付款'], ['coverage', '付上多少'], ['delta', '差多少'], ['validity', '这笔钱'], ['basis', '凭什么认定'], ['when', '何时对的']], listDutyVerifications, (body) =>
    body.verifications.map((r) => ({
      key: `${r.duty}:${r.funds}:${r.version}`,
      subject: r.scope,
      cells: { batch: r.scope, duty: sourceText(r.duty), funds: r.funds, coverage: coverageWords[r.coverage] ?? r.coverage, delta: deltaWords[r.delta] ?? r.delta, validity: validityWords[r.validity] ?? r.validity, basis: r.basis, when: momentText(r.verifiedAt) },
      technical: [{ label: '付款流水的版本', value: r.fundsVersion }, { label: '清关方式', value: r.procedure }, { label: '核对版本', value: r.version }],
    })),
  ),
  customs: book('海关扣货', '报关批次、扣货编号或决定', [batch, ['decision', '照哪条决定'], ['steps', '拦哪几步'], ['since', '何时起'], ['end', '何时放的']], (c, after) => listRestrictions(registryConditions('regulatory', c), after), (body) =>
    body.restrictions.map((r) => ({
      key: r.restriction,
      subject: r.scope,
      status: r.releasedAt ? { tone: 'muted' as const, label: '放了' } : { tone: 'bad' as const, label: '扣着' },
      cells: { batch: r.scope, decision: sourceText(r.decision), steps: stepsText(r.constrains), since: momentText(r.effectiveAt), end: r.releasedAt ? momentText(r.releasedAt) : '' },
      technical: [{ label: '扣货编号', value: r.restriction }, { label: '放货凭据', value: r.releasedBy }],
    })),
  ),
  own: book('公司扣货', '报关批次、包裹、谁扣的或扣货编号', [['scope', '扣了什么'], ['source', '谁扣的'], ['basis', '为什么'], ['steps', '拦哪几步'], ['condition', '怎样才能放'], ['since', '何时起'], ['who', '谁登的']], (c, after) => listRestrictions(registryConditions('internal', c), after), (body, names) =>
    body.restrictions.map((r) => {
      const released = new Set(r.decisions.filter((d) => d.kind === 'RELEASE').flatMap((d) => d.covers.map((c) => `${c.action} ${c.scope}`)));
      const left = r.coverage.filter((c) => !released.has(`${c.action} ${c.scope}`)).length;
      return {
        key: r.restriction,
        subject: r.coverage[0]?.scope ?? '',
        status: left ? { tone: 'bad' as const, label: left < r.coverage.length ? '放了一部分' : '扣着' } : { tone: 'muted' as const, label: '放了' },
        cells: { scope: [...new Set(r.coverage.map((c) => c.scope))].join('、'), source: r.source, basis: r.basis, steps: stepsText(r.coverage.map((c) => c.action)), condition: r.condition, since: momentText(r.startedAt), who: r.mode === 'RULE' ? '系统按规则扣的' : names.person(r.decidedBy) },
        technical: [{ label: '扣货编号', value: r.restriction }],
      };
    }),
  ),
} as const;
export type DutyBookId = keyof typeof dutyBooks;
