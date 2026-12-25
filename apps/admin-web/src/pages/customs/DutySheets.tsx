// 「税费与扣货」右栏里只看的三张：一个报关批次、一笔税费、一条扣货。
import type { ReactNode } from 'react';
import { Hand, Package, Receipt } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { labelFor } from '../../vocabulary/status';
import { momentText } from '../network/network-fields';
import type { OperatorNames } from '../operator-access/operator-names';
import { DetailRow } from '../party/detail-primitives';
import { linkClass } from '../party/party-workspace-parts';
import type { ExternalFundsFactRecord } from '../settlement/api';
import { fundsHash } from '../settlement/funds-address';
import { technicalRows } from '../settlement/ops-ui';
import { operatorWords } from '../settlement/supplier-bills';
import type { ExternalResultBody } from './api';
import { casesHash } from './cases-address';
import { stepLabel } from './customs-book';
import { Frame, Part, type SheetProps } from './CustomsSheets';
import { fundsText } from './DutyForms';
import { checkText, stateWords, type BatchEntry, type DutyEntry, type HoldEntry } from './duty-book';
import { batchNote, batchTitle, decisionTitle, dutyKey, dutyTitle, heldFrom, holdKey, holdReason, holdTitle, ruleHash, sourceText } from './duty-tree';
import { dutyLine } from './DutyTree';

const Open = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" className={linkClass + ' min-w-0 !whitespace-normal break-words text-left'} onClick={onClick}>
    {children}
  </button>
);
/** 委托号写在来源资料的前半截。 */
const requestOf = (batch: BatchEntry) => {
  const own = batch.case?.parcels.find((parcel) => batch.parcels.includes(parcel.parcel));
  const id = own?.sourceRef.split('/')[0] ?? '';
  return /^SHR-/.test(id) ? id : '';
};
const stepsText = (batch: BatchEntry, pick: (stop: BatchEntry['stops'][number]) => boolean) => batch.stops.filter(pick).map((stop) => stepLabel(stop.step, batch.direction)).join('、');

export function BatchSheet({ batch, nameOf, blind, onOpen, usable, onHoldBy, ...rest }: SheetProps & { usable: ReadonlySet<string>; batch: BatchEntry; nameOf: (reference: string) => string; blind: boolean; onOpen: (key: string) => void; onHoldBy: ((decision: ExternalResultBody) => void) | null }) {
  // 只扣着几件的写件数；整批都扣着的不写。
  const held = batch.stops
    .filter((stop) => stop.held)
    .map((stop) => `${stepLabel(stop.step, batch.direction)}${stop.some ? `（${stop.some} 件）` : ''}`)
    .join('、');
  const taxed = stepsText(batch, (stop) => stop.tax);
  const unset = stepsText(batch, (stop) => !!stop.unset);
  const used = new Set(batch.holds.flatMap((hold) => (hold.open.length && hold.regulatory ? [hold.regulatory.decision] : [])));
  const request = requestOf(batch);
  return (
    <Frame icon={Package} title={batchTitle(batch)} intro={batchNote(batch)} {...rest}>
      <ul className="space-y-1.5">
        {held ? (
          <li className="flex items-start gap-2 type-body">
            <StatusPill label="扣着" tone="bad" />
            <span>{held}走不了</span>
          </li>
        ) : null}
        {unset ? (
          <li className="flex items-start gap-2 type-body">
            <StatusPill label="规则没定" tone="warn" />
            <span>
              {unset}要不要等税费付清还没定，货走到那一步会停住；去
              <a className={linkClass} href={ruleHash(batch)}>
                清关设置
              </a>
              定
            </span>
          </li>
        ) : null}
        {taxed ? (
          <li className="flex items-start gap-2 type-body">
            <StatusPill label="等税费" tone="warn" />
            <span>{batch.duties.length ? `税费付清以前，${taxed}走不了` : `${taxed}要看税费付清没有，还没说这一批要不要付`}</span>
          </li>
        ) : null}
        {!held && !taxed && !unset ? <li className="type-body">{blind ? '扣货没有读到，拦没拦着说不准' : '税费和扣货都不拦它。海关放行没有，在清关单里看'}</li> : null}
      </ul>
      {batch.duties.length ? (
        <Part title="税费">
          <ul className="space-y-2">
            {batch.duties.map((duty) => (
              <li key={duty.duty} className="flex items-start justify-between gap-3 type-body">
                <span className="min-w-0">
                  <Open onClick={() => onOpen(dutyKey(batch.key, duty.duty))}>{dutyTitle(duty)}</Open>
                  <span className="block text-idpxyz-breadcrumb">{dutyLine(duty, nameOf)}</span>
                </span>
                <StatusPill {...stateWords[duty.state]} />
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {batch.holds.length ? (
        <Part title="扣货">
          <ul className="space-y-2">
            {batch.holds.map((hold) => (
              <li key={hold.key} className="flex items-start justify-between gap-3 type-body">
                <span className="min-w-0">
                  <Open onClick={() => onOpen(holdKey(batch.key, hold.key))}>{holdReason(hold)}</Open>
                  <span className="block text-idpxyz-breadcrumb">
                    {holdTitle(hold)}，{momentText(hold.since)} 起{heldFrom(batch, hold) ? `，扣的是 ${heldFrom(batch, hold)} 那一批` : ''}
                  </span>
                </span>
                <StatusPill label={hold.open.length ? '扣着' : '放了'} tone={hold.open.length ? 'bad' : 'muted'} />
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {batch.decisions.length ? (
        <Part title="海关的决定">
          <ul className="space-y-2">
            {batch.decisions.map((row) => (
              <li key={row.source} className="flex items-start justify-between gap-3 type-body">
                <span className="min-w-0 break-words">
                  {decisionTitle(row)}
                  <span className="block text-idpxyz-breadcrumb">
                    {labelFor(row.layer ?? '')}，{momentText(row.occurredAt ?? row.recordedAt)}
                  </span>
                </span>
                {used.has(row.source) ? (
                  <span className="shrink-0 text-idpxyz-breadcrumb">照它扣着</span>
                ) : batch.torn.has(row.source) ? (
                  <span className="shrink-0 text-[color:var(--ds-status-warning-fg)]">有另一份对不上</span>
                ) : onHoldBy && usable.has(row.source) ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => onHoldBy(row)}>
                    照它扣货
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {batch.decisions.some((row) => batch.torn.has(row.source)) ? (
            <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
              弄清哪一份作数以前，哪一份都不能照着扣、照着放。哪一份作数，就到清关单里按它的原文再录一份、写明更正另一份
            </p>
          ) : null}
        </Part>
      ) : null}
      <dl className="space-y-2.5">
        {batch.procedure ? <DetailRow label="清关方式">{batch.procedure}</DetailRow> : null}
        {batch.case ? (
          <DetailRow label="清关单">
            <a className={linkClass} href={casesHash({ open: batch.case.case })}>
              {batch.case.documentNumber ?? batch.case.case}
            </a>
          </DetailRow>
        ) : null}
        {batch.waybill ? (
          <DetailRow label="运单">
            {request ? (
              <a className={linkClass} href={`#/shipment-request-inquiry/${encodeURIComponent(request)}`}>
                {batch.waybill}
              </a>
            ) : (
              batch.waybill
            )}
          </DetailRow>
        ) : null}
        <DetailRow label={batch.parcels.length > 1 ? `包裹 ${batch.parcels.length} 件` : '包裹'} mono>
          {batch.parcels.join('、')}
        </DetailRow>
      </dl>
    </Frame>
  );
}

export function DutySheet({ batch, duty, nameOf, facts, onOpen, ...rest }: SheetProps & { batch: BatchEntry; duty: DutyEntry; nameOf: (reference: string) => string; facts: readonly ExternalFundsFactRecord[] | null; onOpen: (key: string) => void }) {
  const { told, waiver, result } = duty;
  const whole = !duty.duty;
  const said = waiver ?? told;
  const several = !whole && duty.state !== 'waived' && batch.duties.some((each) => each.result?.layerConflict) && batch.duties.filter((each) => each.duty && each.state !== 'waived').length > 1;
  return (
    <Frame icon={Receipt} title={dutyTitle(duty)} intro={whole ? '这一批登过不用付税' : `${batchTitle(batch)} 这一批的税费`} {...rest}>
      <div className="flex items-start gap-2">
        <StatusPill {...stateWords[duty.state]} />
        <span className="min-w-0 type-body">{dutyLine(duty, nameOf)}</span>
      </div>
      {several ? (
        <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
          海关对这一批核过几份不一样的税费。都要付的，各自定谁付；有一份作废了，点开那一份登「不用付」，写明照哪份文件
        </p>
      ) : null}
      <dl className="space-y-2.5">
        <DetailRow label="报关批次">
          <button type="button" className={linkClass} onClick={() => onOpen(`batch|${batch.key.replace(/\|/g, '%7C')}`)}>
            {batchTitle(batch)}
          </button>
        </DetailRow>
        {whole ? null : <DetailRow label="税单号">{sourceText(duty.duty)}</DetailRow>}
        {result ? <DetailRow label="何时核的">{momentText(result.occurredAt ?? result.recordedAt)}</DetailRow> : null}
        {result?.correctsSource ? <DetailRow label="更正哪一份">{sourceText(result.correctsSource)}</DetailRow> : null}
        {said ? (
          <>
            {waiver ? <DetailRow label="为什么不用付">{waiver.noPayBasis}</DetailRow> : null}
            <DetailRow label={waiver ? '哪份文件说的' : '照哪份文件付'}>{said.requirement}</DetailRow>
            <DetailRow label={waiver ? '纳税人' : '谁该付'}>{nameOf(said.obligor)}</DetailRow>
            <DetailRow label={waiver ? '告诉谁' : '交给谁去付'}>{nameOf(said.target)}</DetailRow>
            <DetailRow label="何时定的">{momentText(said.formedAt)}</DetailRow>
          </>
        ) : null}
        {waiver && told ? <DetailRow label="原来定的">{`${nameOf(told.obligor)}付，${nameOf(told.target)}办`}</DetailRow> : null}
      </dl>
      {duty.checks.length ? (
        <Part title="付款核对">
          <ul className="space-y-3">
            {duty.checks.map((check, i) => {
              const fact = facts?.find((row) => row.fact === check.funds);
              return (
                <li key={check.version} className={'type-body ' + (i ? 'text-idpxyz-breadcrumb' : '')}>
                  <span className="block break-words">{checkText(check)}</span>
                  <span className="block break-words text-idpxyz-breadcrumb">
                    <a className={linkClass + ' !whitespace-normal'} href={fundsHash(check.funds)}>
                      {fact ? fundsText(fact) : `付款流水 ${check.funds}`}
                    </a>
                    <br />
                    凭：{check.basis}
                    <br />
                    {momentText(check.verifiedAt)} 核对{i ? '' : '，以这一次为准'}
                  </span>
                </li>
              );
            })}
          </ul>
        </Part>
      ) : null}
      {whole ? null : <TechnicalDetails title="系统记录" rows={technicalRows([{ label: '税费标识', value: duty.duty }, { label: '最近一次核对的版本', value: duty.checks[0]?.version }, { label: '付款流水的版本', value: duty.checks[0]?.fundsVersion }])} />}
    </Frame>
  );
}

export function HoldSheet({ batch, hold, names, onOpen, ...rest }: SheetProps & { batch: BatchEntry; hold: HoldEntry; names: OperatorNames; onOpen: (key: string) => void }) {
  const { internal, regulatory, decision } = hold;
  const whole = !hold.elsewhere && hold.items.every((item) => item.scope === batch.key);
  const from = heldFrom(batch, hold);
  /** 哪几件：扣整批的照批次说，同一件货在另一批里扣的说是那一批。 */
  const what = (scope: string) => (batch.parcels.includes(scope) || batch.kind === 'loose' ? scope : scope === batch.key ? '整批' : `${scope} 那一批`);
  const steps = [...new Set(hold.items.map((item) => item.step))];
  return (
    <Frame icon={Hand} title={holdReason(hold)} intro={`${holdTitle(hold)}，${momentText(hold.since)} 起`} {...rest}>
      <Part title="拦在哪几步">
        <ul className="space-y-1.5">
          {steps.map((step) => {
            const open = hold.open.filter((item) => item.step === step);
            const all = hold.items.filter((item) => item.step === step);
            const unsure = open.filter((item) => item.unsure).length;
            return (
              <li key={step} className="flex items-start justify-between gap-3 type-body">
                <span className="min-w-0">
                  {stepLabel(step, batch.direction)}
                  {whole ? null : <span className="block break-words text-idpxyz-breadcrumb">{(open.length ? open : all).map((item) => what(item.scope)).join('、')}</span>}
                </span>
                <StatusPill label={!open.length ? '放了' : unsure === open.length ? '还没说准，先拦着' : open.length < all.length ? '放了一部分' : '拦着'} tone={!open.length ? 'muted' : unsure === open.length ? 'warn' : 'bad'} />
              </li>
            );
          })}
        </ul>
        {from ? <p className="type-body text-idpxyz-breadcrumb">扣的是同一件货所在的 {from} 那一批；货在这一批里走到同一步也会停住</p> : null}
        {hold.elsewhere ? <p className="type-body text-idpxyz-breadcrumb">这一条还扣着别的批次里的 {hold.elsewhere} 项，放货时一起列出来</p> : null}
      </Part>
      <dl className="space-y-2.5">
        <DetailRow label={batch.kind === 'loose' ? '包裹' : '报关批次'}>
          <button type="button" className={linkClass} onClick={() => onOpen(`batch|${batch.key.replace(/\|/g, '%7C')}`)}>
            {batchTitle(batch)}
          </button>
        </DetailRow>
        {internal ? (
          <>
            <DetailRow label="谁扣的">{internal.source}</DetailRow>
            <DetailRow label="怎样才能放">{internal.condition}</DetailRow>
            <DetailRow label="谁登的">{internal.mode === 'RULE' ? '系统按规则扣的' : operatorWords(internal.decidedBy, names)}</DetailRow>
          </>
        ) : null}
        {regulatory ? (
          <>
            <DetailRow label="照海关哪条决定">{[decision?.rawSemantics?.trim(), sourceText(regulatory.decision)].filter(Boolean).join('（') + (decision?.rawSemantics?.trim() ? '）' : '')}</DetailRow>
            {regulatory.releasedAt ? <DetailRow label="何时放的">{momentText(regulatory.releasedAt)}</DetailRow> : null}
            {regulatory.releasedBy ? <DetailRow label="凭哪一条放的">{sourceText(regulatory.releasedBy)}</DetailRow> : null}
          </>
        ) : null}
      </dl>
      {internal?.decisions.length ? (
        <Part title="后来怎么定的">
          <ul className="space-y-3">
            {[...internal.decisions]
              .sort((a, b) => Date.parse(b.decidedAt) - Date.parse(a.decidedAt))
              .map((row) => (
                <li key={row.decision} className="type-body">
                  {row.kind === 'RELEASE' ? '放了' : '确认要扣'}：{[...new Set(row.covers.map((cover) => stepLabel(cover.action, batch.direction)))].join('、')}
                  {whole ? '' : `（${[...new Set(row.covers.map((cover) => cover.scope))].join('、')}）`}
                  <span className="block break-words text-idpxyz-breadcrumb">
                    凭：{row.evidence}
                    <br />
                    {row.authority} 批的，{momentText(row.decidedAt)}，{operatorWords(row.decidedBy, names)} 登
                  </span>
                </li>
              ))}
          </ul>
        </Part>
      ) : null}
      <TechnicalDetails title="系统记录" rows={technicalRows([{ label: '扣货编号', value: hold.id }])} />
    </Frame>
  );
}
