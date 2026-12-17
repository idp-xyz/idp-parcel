import { SystemVersionField } from './SystemVersionField';
import { useMemo, useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { statusToneText } from '../../components/status-tone';
import { currentDisplayTimeZone } from '../moment';
import { listPriceCards } from '../pricing/api';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { listBusinessParties, listGroupLegalEntities, listSupplierAgreements } from './api';
import { ExistingVersionsNote } from './ExistingVersionsNote';
import { agreementKnownVersions } from './known-versions';
import type { NewVersionStart } from './new-version';
import { PublicationDraftFlow, type PublicationFormContext } from './PublicationDraftFlow';
import { Field, ReferencePicker, ReferencePickerFor, selectClass, useLoaded } from './PublicationFormFields';
import {
  chargeConditionOptions,
  chargeConditionPaths,
  chargeReasonLabels,
  customsChargeReason,
  customsSharesSeveralPlans,
  transportChargeReasons,
} from './charge-conditions';
import { ScopePicker } from './ScopePicker';
import { WallTimeField, legalEntityPickerOptions, supplierPickerOptions } from './party-registration-fields';
import { SupplierLiabilityFields } from './SupplierLiabilityFields';
import { supplierLiabilityPaths } from './supplier-liability-form';
import { useRefdataNames } from '../use-refdata-names';
import { planUsersOf, purchasePlanNote, purchasePlanOptionsOf, type PlanUsers } from './purchase-plan-pin';
import { useCommercialNameDirectory } from './RefLink';
import {
  additionalPurchasePlanPaths,
  emptySupplierAgreementDraft,
  purchasePlanPath,
  purchasePlansOf,
  supplierAgreementFieldPaths,
  supplierAgreementLocalProblems,
  supplierAgreementPayloadOf,
  withPurchasePlans,
  type SupplierAgreementDraft,
} from './supplier-agreement-form';

const loadKnownVersions = () => listSupplierAgreements();
const noPlanUsers: PlanUsers = new Map();
const loadPriceCards = () => listPriceCards({ pageSize: 200 });

/**
 * 供应商协议版本的逐字段表单（票 admin-write-faces/11；ADR-0101 决定八逐册裁形）。
 *
 * **为什么是逐字段表单**：低频、运营配置员操作、正文几格加几张短表——决定一判据（登记频次 × 操作者角色 × 载荷结构）
 * 的直接读数；本册正文不是矩阵，模板导入（决定二）只针对上百格的价卡。五步（预览摘要 → 存为待批准 → 批准 → 发布）由公共半边 PublicationDraftFlow 走，
 * 本组件只摆格，草稿 → 载荷在 supplier-agreement-form.ts。
 *
 * **三样从读面选而不是手抄**：供应商与责任法人从主数据读面（业务参与方册、集团法人册）选，采购方案从价卡目录选
 * ——跨上下文只传引用，选出来的仍是引用串（`planId`，锁价合同是 `planId@planVersion`），表单不读方案内容。价卡只列成本价卡、只列与协议同一个
 * 适用范围的：算成本按协议的范围找价卡，别的选上也找不到（purchase-plan-pin.ts）。读面在接入渠道未配置那堵墙前
 * （403）或读不到时退回手填，表单不因此变死（判据同 pricing 的 QuoteBasisField）。
 *
 * **表单不算摘要、不收也不送批准人、不裁任何门**（伞票 07 硬句）：连「必填」都不在本地拦——空字段、区间先后、
 * 引用在不在册一律送上去，预览口逐格 problems 回来挂到对应格旁；本地只拦换不成时刻的时刻格
 * （supplierAgreementLocalProblems），那是组不出载荷，不是校验。
 */
export interface SupplierAgreementPublicationFormProps {
  /** 载体到达「发布」那一步时回调，供应商协议页借它刷同页目录读面。 */
  onPublished?: () => void;
  /** 基于目录里某一版预填（票 party-commercial-uiux/14）；换一次预填由页面换 key 重建本表单。 */
  start?: NewVersionStart<SupplierAgreementDraft>;
  /** 地址上带进来的供应商（supplierAgreementForSupplierHash）：没有 `start` 时把供应商一格照它填好，其余照旧是空的。 */
  initialSupplier?: string;
}

export function SupplierAgreementPublicationForm({ onPublished, start, initialSupplier = '' }: SupplierAgreementPublicationFormProps) {
  const [draft, setDraft] = useState<SupplierAgreementDraft>(start?.draft ?? { ...emptySupplierAgreementDraft(), supplier: initialSupplier });
  const patch = (change: Partial<SupplierAgreementDraft>) => setDraft((current) => ({ ...current, ...change }));
  // 责任条款的金额照币种的小数位换算；目录读回来时重画一次。
  useRefdataNames();
  // 时刻按操作者的显示时区填、送出 UTC（票 party-commercial-uiux/10），与登记表单同一条换算。
  const timeZone = currentDisplayTimeZone();
  // 这个对象已有哪些版本（票 party-commercial-uiux/15）：读不到就不提示，不报错。
  const knownAnswer = useLoaded(loadKnownVersions);
  const known = knownAnswer?.kind === 'outcome' ? agreementKnownVersions(knownAnswer.body) : null;
  const planUsers = useMemo(() => (knownAnswer?.kind === 'outcome' ? planUsersOf(knownAnswer.body.agreements) : noPlanUsers), [knownAnswer]);

  return (
    <PublicationDraftFlow
      kind="SUPPLIER_AGREEMENT"
      title="发布供应商协议版本"
      assemblePayload={() => supplierAgreementPayloadOf(draft, timeZone)}
      localProblems={supplierAgreementLocalProblems(draft, timeZone)}
      fieldPaths={[...supplierAgreementFieldPaths, ...additionalPurchasePlanPaths(draft), ...chargeConditionPaths(draft.chargeConditions), ...supplierLiabilityPaths(draft.liability)]}
      onPublished={onPublished}
      prefilledFrom={start?.from}
      prefilledCaution={start?.caution}
      versionNote={
        <ExistingVersionsNote
          known={known}
          objectId={draft.objectId}
          version={draft.version}
          startsAt={draft.effectiveStartsAt}
          endsAt={draft.effectiveEndsAt}
          timeZone={timeZone}
        />
      }
    >
      {({ problems, locked, versionNote }: PublicationFormContext) => (
        <div className="flex flex-col gap-5">
          <section className="flex flex-col gap-3">
            <h3 className="type-value font-medium text-idpxyz-text">和谁签、什么时候有效</h3>
            <div className="grid grid-cols-2 gap-3">
              <Field label="协议编号 *" path="objectId" problems={problems}>
                <Input
                  value={draft.objectId}
                  disabled={locked}
                  className="font-mono type-value"
                  onChange={(event) => patch({ objectId: event.target.value })}
                />
              </Field>
              <SystemVersionField />
              <ReferencePicker
                label="供应商 *"
                path="supplierAgreement.supplier"
                problems={problems}
                value={draft.supplier}
                locked={locked}
                onChange={(supplier) => patch({ supplier })}
                load={listBusinessParties}
                optionsOf={supplierPickerOptions}
                emptyNote="还没有登记任何往来单位；先在「往来单位」页登记供应商。"
                readFace="往来单位名册"
              />
              <ReferencePicker
                label="公司主体 *"
                path="supplierAgreement.legalEntity"
                problems={problems}
                value={draft.legalEntity}
                locked={locked}
                onChange={(legalEntity) => patch({ legalEntity })}
                load={listGroupLegalEntities}
                // 选项文字与全区选单同一种写法：名称 · 标识 · 中文状态（票 party-commercial-uiux/13）。
                optionsOf={legalEntityPickerOptions}
                emptyNote="还没有登记任何公司主体；先在「公司主体」页登记。"
                readFace="公司主体册"
                optionsNote="我方哪一家签、哪一家付款。"
              />
              {/* 范围独占一行：格里除了选单还有就地登记的两只输入框。 */}
              <div className="col-span-2">
                <ScopePicker
                  label="适用范围 *"
                  path="scope"
                  alsoPaths={['supplierAgreement.scope']}
                  problems={problems}
                  value={draft.scope}
                  locked={locked}
                  onChange={(scope) => patch({ scope })}
                  note="要和采购价格表在同一个范围，系统按它找价格表算成本。"
                />
              </div>
              <WallTimeField
                label="开始时间 *"
                path="effectiveStartsAt"
                alsoPaths={['supplierAgreement.effectiveStartsAt']}
                problems={problems}
                value={draft.effectiveStartsAt}
                locked={locked}
                timeZone={timeZone}
                plain
                onChange={(effectiveStartsAt) => patch({ effectiveStartsAt })}
              />
              <WallTimeField
                label="结束时间"
                path="effectiveEndsAt"
                alsoPaths={['supplierAgreement.effectiveEndsAt']}
                problems={problems}
                value={draft.effectiveEndsAt}
                locked={locked}
                timeZone={timeZone}
                plain
                note="留空即长期有效。"
                onChange={(effectiveEndsAt) => patch({ effectiveEndsAt })}
              />
            </div>
            {versionNote}
          </section>

          <PurchasePlanFields draft={draft} patch={patch} problems={problems} locked={locked} users={planUsers} />
          <ChargeConditionFields draft={draft} patch={patch} problems={problems} locked={locked} />
          <SupplierLiabilityFields liability={draft.liability} problems={problems} locked={locked} onChange={(liability) => patch({ liability })} />
        </div>
      )}
    </PublicationDraftFlow>
  );
}

interface SectionProps {
  draft: SupplierAgreementDraft;
  patch: (change: Partial<SupplierAgreementDraft>) => void;
  problems: Record<string, string[]>;
  locked: boolean;
}

/**
 * 按哪张价格表付钱。渠道商一份协议卖几家承运商、每家一张价卡：择优按哪张卡出价，那张就得是这份协议约定的，所以可以有几张；
 * 各张不分主次。每张下面说清这样写成本怎么算，或者为什么算不出来。
 */
function PurchasePlanFields({ draft, patch, problems, locked, users }: SectionProps & { users: PlanUsers }) {
  const answer = useLoaded(loadPriceCards, { domain: pricingAnswersDomain });
  const names = useCommercialNameDirectory();
  // 表单开着的这段时间里「在用」按打开那一刻算，不随每次输入重算。
  const now = useMemo(() => new Date(), []);
  const listed = answer?.kind === 'outcome' ? answer.body : null;
  const plans = purchasePlansOf(draft);
  const context = {
    scope: draft.scope,
    now,
    supplier: draft.supplier,
    users,
    supplierName: (supplier: string) => names.parties.get(supplier) ?? supplier,
  };
  const setPlans = (next: string[]) => patch(withPurchasePlans(next));
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className="type-value font-medium text-idpxyz-text">按哪张价格表付钱</h3>
        <p className="mt-1 type-caption text-idpxyz-textMuted">
          一家供应商卖几家承运商的服务、每家一张价格表的，就加几张；比价时只会用到这里写上的。
        </p>
      </div>
      {plans.map((plan, index) => {
        const note = listed
          ? purchasePlanNote(plan, listed.cards, {
              ...context,
              complete: listed.page.next === null,
              scopeName: (scope) => names.scopes.get(scope) ?? scope,
            })
          : null;
        return (
          <div key={index} className="grid grid-cols-[1fr_auto] items-start gap-2">
            <div>
              <ReferencePickerFor
                answer={answer}
                label={plans.length === 1 ? '采购价格表 *' : `采购价格表 ${index + 1} *`}
                path={purchasePlanPath(index)}
                problems={problems}
                value={plan}
                locked={locked}
                onChange={(value) => setPlans(plans.map((current, at) => (at === index ? value : current)))}
                optionsOf={(body) => purchasePlanOptionsOf(body.cards, context)}
                // 上线顺序里协议可以先签、成本价卡后导：一张都没有时先写下标识，价卡以后按它登记。
                emptyNote={
                  draft.scope === ''
                    ? '还没有成本价卡。可以先写下价格表标识，价卡以后按这个标识发布。'
                    : '这个适用范围下还没有成本价卡。可以先写下价格表标识，价卡以后按这个标识发布。'
                }
                unknownNote="不在可选的价格表里"
                manualWhenEmpty
                manualPlaceholder="价格表标识（锁价合同写成 标识@版本）"
                readFace="价格表"
              />
              {note ? (
                <p className={`mt-1 type-body ${note.warn ? 'text-idpxyz-danger' : 'text-idpxyz-breadcrumb'}`}>{note.text}</p>
              ) : null}
            </div>
            {plans.length > 1 ? (
              <Button variant="outline" className="mt-5" disabled={locked} onClick={() => setPlans(plans.filter((_, at) => at !== index))}>
                删除
              </Button>
            ) : null}
          </div>
        );
      })}
      <div>
        <Button variant="outline" disabled={locked} onClick={() => setPlans([...plans, ''])}>
          再加一张价格表
        </Button>
      </div>
    </section>
  );
}

/**
 * 怎么收费：协议对运输的四种情况与报关逐一写明收不收、按什么数。没写与写明不收费是两回事，见 charge-conditions.ts。几格共用一个
 * 载荷路径，服务端点名的问题挂在这一整节上。
 */
function ChargeConditionFields({ draft, patch, problems, locked }: SectionProps) {
  const customsChoice = draft.chargeConditions[customsChargeReason] ?? '';
  const nothingWritten = customsChoice === '' && (draft.chargeConditions.ACTUAL_FULFILLMENT ?? '') === '';
  const choiceOf = (reason: string) => (
    <label key={reason} className="flex flex-col gap-1">
      <span className="type-body text-idpxyz-text">{chargeReasonLabels[reason]}</span>
      <select
        className={selectClass}
        value={draft.chargeConditions[reason] ?? ''}
        disabled={locked}
        onChange={(event) => patch({ chargeConditions: { ...draft.chargeConditions, [reason]: event.target.value } })}
      >
        {chargeConditionOptions(reason).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className="type-value font-medium text-idpxyz-text">怎么收费</h3>
        <p className="mt-1 type-caption text-idpxyz-textMuted">
          货运完、海关放行时，系统照这里给这家供应商计一笔成本，再拿去核对它的账单。仓租、查验这类没有固定时点的费用不在这里写，账单来了在「供应商账单与应付」里凭原件登记。
        </p>
      </div>
      <Field
        label="下面几种情况，协议怎么写的"
        path="supplierAgreement.chargeConditions"
        alsoPaths={chargeConditionPaths(draft.chargeConditions).slice(1)}
        problems={problems}
        as="div"
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <p className="type-caption text-idpxyz-textMuted">运输</p>
            <div className="grid grid-cols-2 gap-3">{transportChargeReasons.map(choiceOf)}</div>
          </div>
          <div className="flex flex-col gap-2">
            <p className="type-caption text-idpxyz-textMuted">报关</p>
            <div className="grid grid-cols-2 gap-3">
              {choiceOf(customsChargeReason)}
              {customsChoice === 'PER_DECLARATION' ? (
                <p className="self-end type-body text-idpxyz-breadcrumb">价格表也要按票定价：一批几件的，按件定价的表算不出来。</p>
              ) : null}
            </div>
            {customsSharesSeveralPlans(draft.chargeConditions, purchasePlansOf(draft).length) ? (
              <p className={`type-body ${statusToneText.warning}`}>
                上面写了几张价格表，报关那一笔定不了用哪一张。请给报关单独签一份协议，只放报关的那张价格表。
              </p>
            ) : null}
          </div>
          {nothingWritten ? (
            <p className={`type-body ${statusToneText.warning}`}>
              运输和报关都没写：这家管运输或报关的话要写，不写就不会自动计成本，账单没法核对。
            </p>
          ) : null}
        </div>
      </Field>
    </section>
  );
}
