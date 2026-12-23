import { useMemo, type ReactNode } from 'react';
import { Calculator, ReceiptText } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useAnswer } from '../../query/answers';
import { StateSlot } from '../../templates/state-slot';
import { moduleInfoById } from '../../navigation';
import { catalogueViewState } from '../catalogue-view';
import { shipmentDetailHash } from '../channel-selection/channel-selection-decisions';
import { formatInstant } from '../moment';
import { DetailRow } from '../party/detail-primitives';
import { linkClass, Sheet } from '../party/party-workspace-parts';
import { currencyMinorScale } from '../refdata-names';
import { technicalRows } from '../settlement/ops-ui';
import { decimalMoney } from '../shipment-request/major-unit-money';
import type { ParcelNumberCell } from '../shipment-request/parcel-numbers';
import { listPricingEvaluations, readPricingEvaluation, type EstimateMoney, type EvaluationFacts, type PricingEvaluationContent, type PricingEvaluationListResponseBody, type PricingEvaluationRecord } from './api';
import { evaluationSideWords, isShipment, measureText, repairOf, resumeHash, routeText, sidesText, subjectWord, tryHash, weightText, zoneTrouble } from './evaluation-records';
import { plainSteps } from './estimate-steps';
import { addressNatureLabels, chargeLineAmount, chargeLineName, directionLabels, evaluationIssueCodesShownAsWritten, evaluationIssueText, evidenceLevelLabels, labelOf } from './presentation';
import { priceCardHash } from './price-card-address';
import { useRuleNames } from './use-rule-names';

export const evaluationMoney = (m: EstimateMoney) => decimalMoney(m.amount, m.currency, currencyMinorScale(m.currency));
export const evaluationSideWord = (direction: string) => (direction === 'SELL' || direction === 'BUY' ? evaluationSideWords[direction] : labelOf(directionLabels, direction));

export interface EvaluationNames {
  scope: (scope: string) => string;
  product: (product: string) => string;
  /** 采购价卡是哪几家供应商的。 */
  suppliers: (planId: string) => string;
  parcel: (facts: EvaluationFacts | undefined) => ParcelNumberCell;
}

/** 一笔计费：收多少、照什么算、怎么算的，同一件货另外还算过哪几笔。没算成的说清缺什么、去哪儿补。 */
export function EvaluationSheet({ record: listed, id, names, onOpen, onClose }: { record: PricingEvaluationRecord | undefined; id: string; names: EvaluationNames; onOpen: (id: string) => void; onClose: () => void }) {
  const { answer, retry } = useAnswer(['pricing', 'evaluation', id], () => readPricingEvaluation(id));
  const content = answer?.kind === 'outcome' ? answer.body.evaluation : undefined;
  const subject = (content ?? listed?.facts)?.subject;
  // 整票收的那一笔记在运单上，看其中一件时也要看得到它。
  const kinOf = subject ? [...new Set([subject.id, names.parcel(content ?? listed?.facts).shipmentRequestId ?? subject.id])] : [];
  const others = useAnswer(['pricing', 'evaluations-of', ...kinOf], () => listPricingEvaluations({ filters: { subject: kinOf }, pageSize: 100 }), { enabled: !!subject }).answer;
  const kin = others?.kind === 'outcome' ? others.body : undefined;
  // 从右栏里又点开的那一笔多半不在左边这一页上。
  const record = listed ?? kin?.evaluations.find((row) => row.evaluationId === id);
  const failed = answer && answer.kind !== 'outcome' ? catalogueViewState(answer, 0, retry, { module: moduleInfoById['pricing-evaluation'], endpoint: 'GET /pricing-evaluations/{evaluationId}', emptyTitle: '', emptyDescription: '' }) : null;
  const facts = content ?? record?.facts;
  const cell = names.parcel(facts);
  const status = content?.status ?? record?.status ?? '';
  const title = cell.documentNumber ?? facts?.subject?.id ?? id;
  return (
    <aside aria-label="这一笔计费" className="flex h-full min-h-0 flex-col bg-idpxyz-editor">
      <Sheet
        icon={ReceiptText}
        title={title}
        intro={
          <>
            {facts && isShipment(facts) ? '整票一起算　' : cell.documentNumber ? <span className="font-mono">{facts?.subject?.id}　</span> : facts?.subject ? subjectWord(facts.subject.kind) + '　' : ''}
            {record ? `${formatInstant(record.recordedAt, { precision: 'minute' })} 算的` : ''}
          </>
        }
        onClose={onClose}
      >
        {content ? (
          <Content key={id} content={content} record={record} status={status} cell={cell} kin={kin} names={names} onOpen={onOpen} />
        ) : answer?.kind === 'outcome' ? (
          <p className="type-body text-idpxyz-text">册上没有这一笔。</p>
        ) : (
          <StateSlot state={failed && failed.kind !== 'ready' ? failed : { kind: 'loading' }} />
        )}
        {record && !content && answer ? <div className="pb-5"><Codes record={record} /></div> : null}
      </Sheet>
    </aside>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="mb-1.5 type-section font-semibold text-idpxyz-textBright">{title}</h3>
      {children}
    </section>
  );
}

function Content({ content, record, status, cell, kin, names, onOpen }: { content: PricingEvaluationContent; record: PricingEvaluationRecord | undefined; status: string; cell: ParcelNumberCell; kin: PricingEvaluationListResponseBody | undefined; names: EvaluationNames; onOpen: (id: string) => void }) {
  const rules = useRuleNames({ planId: content.plan.id, planVersion: content.plan.version, contentDigest: record?.planContentDigest ?? '' });
  const steps = useMemo(() => plainSteps(content.explanation, rules), [content.explanation, rules]);
  const { input, total } = content;
  const suppliers = content.direction === 'BUY' ? names.suppliers(content.plan.id) : '';
  const attempt = tryHash(content);
  const later = record?.laterCompletion;
  const row = 'border-b border-idpxyz-border py-1.5';
  return (
    <div className="space-y-6 pb-6">
      <div>
        <p className="type-body text-idpxyz-breadcrumb">
          {evaluationSideWord(content.direction)}
          {suppliers ? `　${suppliers}` : ''}
        </p>
        {total ? <p className="type-display font-semibold tabular-nums text-idpxyz-textBright">{evaluationMoney(total)}</p> : <p className="py-1"><StatusPill code={status} scope="pricing-evaluation" /></p>}
        {content.issues.map((issue) => {
          const repair = later || total ? null : repairOf(issue.code, content.plan.id, cell.shipmentRequestId, input);
          return (
            <p key={issue.code} className={'type-body ' + (total ? 'text-[color:var(--ds-status-warning-fg)]' : 'text-idpxyz-text')}>
              {zoneTrouble(issue.code, input) || evaluationIssueText(issue)}
              {/* 「看运单」下面就有按钮，不写两遍。 */}
              {repair && repair.label !== '看运单' ? (
                <a className={linkClass + ' ml-2'} href={repair.href}>
                  {repair.label}
                </a>
              ) : null}
            </p>
          );
        })}
        {later ? (
          <p className="type-body text-idpxyz-text">
            后来算成了。
            <button type="button" className={linkClass + ' ml-1'} onClick={() => onOpen(later)}>
              看算成的那一笔
            </button>
          </p>
        ) : !total && content.issues.some((issue) => repairOf(issue.code, content.plan.id, 'x')) ? (
          <p className="type-body text-idpxyz-breadcrumb">
            补好以后，在
            <a className={linkClass + ' mx-1'} href={resumeHash}>
              停着的计费
            </a>
            里续办。
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {cell.shipmentRequestId ? <Go href={shipmentDetailHash(cell.shipmentRequestId)}>看运单</Go> : null}
          {attempt ? (
            <Go href={attempt}>
              <Calculator aria-hidden className="mr-1 h-3.5 w-3.5" />
              改一改再试算
            </Go>
          ) : null}
        </div>
      </div>

      {content.chargeLines.length ? (
        <Part title="收哪些费">
          <table aria-label="收哪些费" className="w-full border-collapse type-body">
            <tbody>
              {content.chargeLines.map((line, i) => (
                <tr key={i}>
                  <th scope="row" className={row + ' text-left font-normal text-idpxyz-text'}>
                    {chargeLineName(line)}
                  </th>
                  <td className={row + ' text-right tabular-nums text-idpxyz-text'}>{evaluationMoney(chargeLineAmount(line))}</td>
                </tr>
              ))}
              {total && content.chargeLines.length > 1 ? (
                <tr>
                  <th scope="row" className="py-1.5 text-left font-semibold text-idpxyz-textBright">
                    合计
                  </th>
                  <td className="py-1.5 text-right font-semibold tabular-nums text-idpxyz-textBright">{evaluationMoney(total)}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Part>
      ) : null}

      <Part title="照什么算的">
        <dl>
          <DetailRow label="价卡">
            <a className={linkClass} href={priceCardHash(content.plan.id)}>
              {content.plan.id} {content.plan.version}
            </a>
          </DetailRow>
          <DetailRow label="业务范围">{names.scope(content.scope)}</DetailRow>
          {content.serviceProduct ? <DetailRow label="服务产品">{names.product(content.serviceProduct)}</DetailRow> : null}
          <DetailRow label="计价时间">{formatInstant(content.basisAt, { precision: 'minute' })}</DetailRow>
          {input.pieces?.length ? <DetailRow label="件数">{input.pieces.length} 件合着算</DetailRow> : null}
          <DetailRow label="重量">
            {weightText(content)}
            {content.pricedWeight ? <span className="block text-idpxyz-breadcrumb">按 {measureText(content.pricedWeight)} 计价</span> : null}
          </DetailRow>
          {input.sides?.length ? <DetailRow label="长 × 宽 × 高">{sidesText(input)}</DetailRow> : null}
          {input.postalRoute ? <DetailRow label="邮编">{routeText(input.postalRoute)}</DetailRow> : null}
          {input.memberRoutes?.length ? (
            <DetailRow label="各件邮编">
              {input.memberRoutes.map((route) => (
                <span key={`${route.origin}/${route.destination}`} className="block">
                  {routeText(route)}
                </span>
              ))}
            </DetailRow>
          ) : null}
          {input.zone ? (
            <DetailRow label="分区">
              {input.zone}
              {input.zoneTable ? <span className="block text-idpxyz-breadcrumb">查自 {input.zoneTable.id} {input.zoneTable.version}</span> : null}
            </DetailRow>
          ) : null}
          {input.remoteTier ? (
            <DetailRow label="偏远档位">
              {input.remoteTier}
              {input.remoteTable ? <span className="block text-idpxyz-breadcrumb">查自 {input.remoteTable.id} {input.remoteTable.version}</span> : null}
            </DetailRow>
          ) : null}
          {input.addressNature ? <DetailRow label="收件地址性质">{labelOf(addressNatureLabels, input.addressNature)}</DetailRow> : null}
          {input.settlementCurrency ? <DetailRow label="结算币种">{input.settlementCurrency}</DetailRow> : null}
        </dl>
      </Part>

      {steps.length ? (
        <Part title="怎么算的">
          <ol className="list-decimal space-y-1 pl-5 type-body text-idpxyz-text">
            {steps.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ol>
        </Part>
      ) : null}

      {kin && kin.evaluations.length > 1 ? <Others rows={kin.evaluations} more={!!kin.page.next} id={content.evaluationId} names={names} onOpen={onOpen} /> : null}

      {content.replayOf ? (
        <p className="type-body text-idpxyz-text">
          这一笔是复核时重算的，照的是
          <button type="button" className={linkClass + ' ml-1'} onClick={() => onOpen(content.replayOf!)}>
            原来那一笔
          </button>
        </p>
      ) : null}
      <Codes record={record} content={content} />
    </div>
  );
}

function Go({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button type="button" size="sm" variant="outline" onClick={() => void (window.location.hash = href)}>
      {children}
    </Button>
  );
}

/** 同一件货算过的各笔，新的在上：先按申报算、量过再算，或者几段各有一家供应商。 */
function Others({ rows, more, id, names, onOpen }: { rows: readonly PricingEvaluationRecord[]; more: boolean; id: string; names: EvaluationNames; onOpen: (id: string) => void }) {
  const cell = 'border-b border-idpxyz-border py-1.5 pr-3 text-left align-top';
  return (
    <Part title={`这件货算过 ${rows.length} 笔${more ? '以上' : ''}`}>
      <table aria-label="这件货算过的各笔" className="w-full border-collapse type-body">
        <tbody>
          {rows.map((row) => {
            const { facts } = row;
            const here = row.evaluationId === id;
            const who = facts?.direction === 'BUY' ? names.suppliers(facts.plan.id) : '';
            return (
              <tr key={row.evaluationId} aria-current={here || undefined} className={here ? 'bg-idpxyz-activeItem' : 'cursor-pointer hover:bg-idpxyz-hover'} onClick={here ? undefined : () => onOpen(row.evaluationId)}>
                <td className={cell + ' whitespace-nowrap pl-2 text-idpxyz-breadcrumb'}>{formatInstant(row.recordedAt, { precision: 'minute' })}</td>
                <td className={cell + ' text-idpxyz-text'}>
                  {here || !facts ? (
                    <span className={here ? 'font-semibold text-idpxyz-textBright' : ''}>{facts ? evaluationSideWord(facts.direction) : '内容读不出'}</span>
                  ) : (
                    <button type="button" className="text-left text-idpxyz-text hover:underline">
                      {evaluationSideWord(facts.direction)}
                    </button>
                  )}
                  {facts ? <span className="block break-all text-idpxyz-breadcrumb">{who || `${facts.plan.id} ${facts.plan.version}`}，{isShipment(facts) ? '整票 ' : ''}{weightText(facts)}</span> : null}
                </td>
                <td className={cell + ' pr-2 text-right tabular-nums text-idpxyz-text'}>{facts?.total ? evaluationMoney(facts.total) : <StatusPill code={row.status} scope="pricing-evaluation" />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Part>
  );
}

function Codes({ record, content }: { record?: PricingEvaluationRecord; content?: PricingEvaluationContent }) {
  return (
    <TechnicalDetails
      rows={technicalRows([
        { label: '计费编号', value: record?.evaluationId ?? content?.evaluationId },
        { label: '结果码', value: record?.status ?? content?.status },
        { label: '对象', value: content?.subject ? `${content.subject.kind} ${content.subject.id}` : undefined },
        { label: '证据层级', value: content ? `${content.evidence}（${labelOf(evidenceLevelLabels, content.evidence)}）` : undefined },
        { label: '计算内容摘要', value: record?.semanticDigest ?? content?.semanticDigest },
        { label: '价卡内容摘要', value: record?.planContentDigest },
        { label: '规范化版本', value: record?.canonicalization },
        ...(content?.chargeLines ?? []).map((line) => ({ label: line.description || line.code, value: line.code })),
        ...(content?.issues ?? []).filter((issue) => !evaluationIssueCodesShownAsWritten.has(issue.code)).map((issue) => ({ label: issue.code, value: issue.message })),
        ...(content?.manifest ?? []).map((entry) => ({ label: entry.kind, value: `${entry.id}@${entry.version}` })),
        ...(content?.explanation ?? []).map((line, i) => ({ label: `原句 ${i + 1}`, value: line })),
      ])}
    />
  );
}
