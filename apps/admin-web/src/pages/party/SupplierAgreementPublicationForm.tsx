import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { currentDisplayTimeZone } from '../moment';
import { listPriceCards, type PriceCardListResponseBody } from '../pricing/api';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { listBusinessParties, listGroupLegalEntities, listSupplierAgreements } from './api';
import { ExistingVersionsNote } from './ExistingVersionsNote';
import { agreementKnownVersions } from './known-versions';
import type { NewVersionStart } from './new-version';
import { PublicationDraftFlow, type PublicationFormContext } from './PublicationDraftFlow';
import { Field, ReferencePicker, selectClass, useLoaded } from './PublicationFormFields';
import { chargeConditionOptions, chargeConditionPaths, chargeReasonLabels, chargeReasons } from './charge-conditions';
import { ScopePicker } from './ScopePicker';
import { WallTimeField, businessPartyPickerOptions, legalEntityPickerOptions } from './party-registration-fields';
import { purchasePlanOptionsOf } from './purchase-plan-pin';
import {
  additionalPurchasePlanPath,
  additionalPurchasePlanPaths,
  emptySupplierAgreementDraft,
  supplierAgreementFieldPaths,
  supplierAgreementLocalProblems,
  supplierAgreementPayloadOf,
  withShellCopiedIntoAgreement,
  type SupplierAgreementDraft,
} from './supplier-agreement-form';

const loadKnownVersions = () => listSupplierAgreements();

// 上线顺序里协议先签、成本卡后导：目录空着时照价格政策那一格的办法先写下引用，价卡以后按它登记。
const purchasePlanEmptyNote = '目录里还没有价卡。写下方案标识，采购价卡以后按这个标识登记；锁价合同才写成方案标识@版本。';

// 默认随价卡调价（只写方案标识），锁定某一版是锁价合同才选的；写法与计价怎么认见 purchase-plan-pin.ts。
const priceCardOptionsOf = (body: PriceCardListResponseBody) => purchasePlanOptionsOf(body.cards);

/**
 * 供应商协议版本的逐字段表单（票 admin-write-faces/11；ADR-0101 决定八逐册裁形）。
 *
 * **为什么是逐字段表单**：低频、运营配置员操作、正文六格无子表——决定一判据（登记频次 × 操作者角色 × 载荷结构）
 * 的直接读数；本册正文不是矩阵，模板导入（决定二）只针对上百格的价卡。五步（预览摘要 → 存为待批准 → 批准 → 发布）由公共半边 PublicationDraftFlow 走，
 * 本组件只摆版本壳五格与协议正文六格，草稿 → 载荷在 supplier-agreement-form.ts。
 *
 * **三样从读面选而不是手抄**：供应商与责任法人从主数据读面（业务参与方册、集团法人册）选，采购方案从价卡目录选
 * ——跨上下文只传引用，选出来的仍是引用串（`planId`，锁价合同是 `planId@planVersion`），表单不读方案内容；方案的方向与绑定换算是
 * PRICE_RULE 那册的事，这里不出现、不按方向过滤，目录行上的方向只是显给人看。读面在接入渠道未配置那堵墙前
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
  // 时刻按操作者的显示时区填、送出 UTC（票 party-commercial-uiux/10），与登记表单同一条换算。
  const timeZone = currentDisplayTimeZone();
  // 这个对象已有哪些版本（票 party-commercial-uiux/15）：读不到就不提示，不报错。
  const knownAnswer = useLoaded(loadKnownVersions);
  const known = knownAnswer?.kind === 'outcome' ? agreementKnownVersions(knownAnswer.body) : null;

  return (
    <PublicationDraftFlow
      kind="SUPPLIER_AGREEMENT"
      title="发布供应商协议版本"
      assemblePayload={() => supplierAgreementPayloadOf(draft, timeZone)}
      localProblems={supplierAgreementLocalProblems(draft, timeZone)}
      fieldPaths={[...supplierAgreementFieldPaths, ...additionalPurchasePlanPaths(draft), ...chargeConditionPaths(draft.chargeConditions)]}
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
            <h3 className="type-value font-medium text-idpxyz-text">版本信息</h3>
            {/* 版本上的范围与区间是登记册逐列比对的项，与正文自己的范围与区间是两样；版本上不带指名引用，引用全在正文里。 */}
            <p className="type-caption text-idpxyz-textMuted">
              这里填的是这一版本自己的适用范围与有效期，和下面协议条款里的范围与有效期分开。供应商、公司主体与采购价格表在条款里填。
            </p>
            <div className="grid grid-cols-2 gap-3">
              <Field label="协议编号 *" path="objectId" problems={problems}>
                <Input
                  value={draft.objectId}
                  disabled={locked}
                  className="font-mono type-value"
                  onChange={(event) => patch({ objectId: event.target.value })}
                />
              </Field>
              <Field label="版本号 *" path="version" problems={problems}>
                <Input
                  value={draft.version}
                  disabled={locked}
                  className="font-mono type-value"
                  onChange={(event) => patch({ version: event.target.value })}
                />
              </Field>
              {/* 范围独占一行：格里除了选单还有就地登记的两只输入框。 */}
              <div className="col-span-2">
                <ScopePicker
                  label="版本适用范围 *"
                  path="scope"
                  problems={problems}
                  value={draft.scope}
                  locked={locked}
                  onChange={(scope) => patch({ scope })}
                />
              </div>
              <WallTimeField
                label="版本开始时间 *"
                path="effectiveStartsAt"
                problems={problems}
                value={draft.effectiveStartsAt}
                locked={locked}
                timeZone={timeZone}
                plain
                onChange={(effectiveStartsAt) => patch({ effectiveStartsAt })}
              />
              <WallTimeField
                label="版本结束时间"
                path="effectiveEndsAt"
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

          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="type-value font-medium text-idpxyz-text">协议正文（这一版的条款内容）</h3>
              <Button variant="outline" disabled={locked} onClick={() => setDraft(withShellCopiedIntoAgreement)}>
                范围与区间从版本信息带入
              </Button>
            </div>
            {/* 方向由领域钉死为 BUY，正文没有方向格；采购方案只传方案版本引用串，表单不读方案内容，方向与绑定换算归价格政策那册。 */}
            <p className="type-caption text-idpxyz-textMuted">
              供应商协议约定的是我们向供应商采购，方向固定为买价，不用另填。采购价格表从价格表里选；换算方式在商业价格政策里约定。
            </p>
            <div className="grid grid-cols-2 gap-3">
              <ReferencePicker
                label="供应商 *"
                path="supplierAgreement.supplier"
                problems={problems}
                value={draft.supplier}
                locked={locked}
                onChange={(supplier) => patch({ supplier })}
                load={listBusinessParties}
                optionsOf={businessPartyPickerOptions}
                emptyNote="还没有登记任何业务参与方；先在业务参与方页登记供应商，再发布协议。"
                readFace="业务参与方册"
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
                emptyNote="还没有登记任何责任法人；先在集团与法人页登记。"
                readFace="集团法人册"
              />
              {/* 范围独占一行：格里除了选单还有就地登记的两只输入框。 */}
              <div className="col-span-2">
                <ScopePicker
                  label="协议适用范围 *"
                  path="supplierAgreement.scope"
                  problems={problems}
                  value={draft.agreementScope}
                  locked={locked}
                  onChange={(agreementScope) => patch({ agreementScope })}
                />
              </div>
              <ReferencePicker
                label="采购价格表 *"
                path="supplierAgreement.purchasePlan"
                problems={problems}
                value={draft.purchasePlan}
                locked={locked}
                onChange={(purchasePlan) => patch({ purchasePlan })}
                load={listPriceCards}
                domain={pricingAnswersDomain}
                optionsOf={priceCardOptionsOf}
                emptyNote={purchasePlanEmptyNote}
                unknownNote="手填，不在目录上"
                manualWhenEmpty
                manualPlaceholder="方案标识（锁价合同写成 方案标识@方案版本）"
                readFace="价卡目录"
              />
              {/* 渠道商一份协议卖几家承运商、每家一张价卡：择优按哪张卡出价，那张就得是这份协议约定的。 */}
              <div className="col-span-2 flex flex-col gap-2">
                {draft.additionalPurchasePlans.map((plan, index) => (
                  <div key={index} className="grid grid-cols-[1fr_auto] items-end gap-2">
                    <ReferencePicker
                      label={`另约定的采购价格表 ${index + 1}`}
                      path={additionalPurchasePlanPath(index)}
                      problems={problems}
                      value={plan}
                      locked={locked}
                      onChange={(value) =>
                        patch({ additionalPurchasePlans: draft.additionalPurchasePlans.map((current, at) => (at === index ? value : current)) })
                      }
                      load={listPriceCards}
                      domain={pricingAnswersDomain}
                      optionsOf={priceCardOptionsOf}
                      emptyNote={purchasePlanEmptyNote}
                      unknownNote="手填，不在目录上"
                      manualWhenEmpty
                      manualPlaceholder="方案标识（锁价合同写成 方案标识@方案版本）"
                      readFace="价卡目录"
                    />
                    <Button
                      variant="outline"
                      disabled={locked}
                      onClick={() => patch({ additionalPurchasePlans: draft.additionalPurchasePlans.filter((_, at) => at !== index) })}
                    >
                      删
                    </Button>
                  </div>
                ))}
                <div>
                  <Button
                    variant="outline"
                    disabled={locked}
                    onClick={() => patch({ additionalPurchasePlans: [...draft.additionalPurchasePlans, ''] })}
                  >
                    再约定一张采购价格表
                  </Button>
                  <span className="ml-2 type-body text-idpxyz-breadcrumb">
                    一家渠道商卖几家承运商的服务、每家一张价格表时用；下单择优按哪张出价，那张就得在这份协议里。
                  </span>
                </div>
              </div>
              <WallTimeField
                label="协议开始时间 *"
                path="supplierAgreement.effectiveStartsAt"
                problems={problems}
                value={draft.agreementEffectiveStartsAt}
                locked={locked}
                timeZone={timeZone}
                plain
                onChange={(agreementEffectiveStartsAt) => patch({ agreementEffectiveStartsAt })}
              />
              <WallTimeField
                label="协议结束时间"
                path="supplierAgreement.effectiveEndsAt"
                problems={problems}
                value={draft.agreementEffectiveEndsAt}
                locked={locked}
                timeZone={timeZone}
                plain
                note="留空即长期有效。"
                onChange={(agreementEffectiveEndsAt) => patch({ agreementEffectiveEndsAt })}
              />
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <h3 className="type-value font-medium text-idpxyz-text">收费发生条件</h3>
            <p className="type-caption text-idpxyz-textMuted">
              哪些情况发生时向这家供应商计一笔成本、按什么计数。段运完时系统照这里判：「实际履约」没声明，这家承运的段运完也不形成供应商成本，账单无从核对。
            </p>
            <Field
              label="按原因逐一声明"
              path="supplierAgreement.chargeConditions"
              alsoPaths={chargeConditionPaths(draft.chargeConditions).slice(1)}
              problems={problems}
              as="div"
            >
              <div className="grid grid-cols-2 gap-3">
                {chargeReasons.map((reason) => (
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
                ))}
              </div>
            </Field>
          </section>
        </div>
      )}
    </PublicationDraftFlow>
  );
}
