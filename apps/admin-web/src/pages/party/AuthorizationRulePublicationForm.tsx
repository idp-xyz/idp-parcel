import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { accessRefusalTitle } from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone } from '../moment';
import { authorizedActionLabels, cancellationPartyLabels } from './presentation';
import {
  commercialPolicyLoaders,
  listGroupLegalEntities,
  type CommercialPolicyListResponseBody,
  type PricePolicyRecord,
} from './api';
import { ExistingVersionsNote } from './ExistingVersionsNote';
import { policyKnownVersions } from './known-versions';
import { PublicationDraftFlow, type PublicationFormContext } from './PublicationDraftFlow';
import type { NewVersionStart } from './new-version';
import { fetchPublicationVocabulary, type PublicationVocabularyResponseBody } from './publication-draft-api';
import {
  Field,
  Problems,
  ReferencePicker,
  RowFrame,
  VocabularySelect,
  selectClass,
  useLoaded,
} from './PublicationFormFields';
import { ScopePicker } from './ScopePicker';
import { WallTimeField, legalEntityPickerOptions } from './party-registration-fields';
import {
  actionCodesOf,
  authorizationRuleFieldPaths,
  authorizationRuleLocalProblems,
  emptyAuthorizationRuleDraft,
  emptyCancellationRowDraft,
  grantWithShellRange,
  partyOptionsOf,
  payloadOf,
  type AuthorityGrantDraft,
  type AuthorizationRuleDraft,
  type CancellationRowDraft,
  type PartyOptionsState,
} from './authorization-rule-form';

const loadKnownVersions = commercialPolicyLoaders.AUTHORIZATION_RULE;

/**
 * 授权规则版本的逐字段发布表单（票 admin-write-faces/17；ADR-0101 决定八自裁为逐字段表单 + 取消授权按请求方可加行）。
 * 五步「表单 → 预览摘要 → 存为待批准 → 批准 → 发布」由 PublicationDraftFlow 走，本组件只摆本册的几格并把草稿组成
 * 载荷（纯函数在 authorization-rule-form.ts）。
 *
 * 版本壳可以指名一份价格政策，给价卡做方向授权；指名不进内容摘要。正文二选一：取消授权目录（整节留空即未声明），
 * 或一条授予（这一版授给哪个法人名下的哪个等级、在哪个范围与区间内做哪个动作）。授予进内容摘要，批准的人批的就是它。
 *
 * **表单不算摘要、不裁任何门、不代判**（伞票 07 硬句）：写过字的行照样送上去，
 * 答回来的是构造门的拒绝（逐格问题落在行上，跨行的判在预览上答`未受理`带成因）。两格都空的行不算声明。**请求方下拉不内置枚举**：
 * 码从服务端词表读口取（票 20），中文用本页词表；读口在未配置那堵墙前时下拉显占位，不拿任何内置码顶替，
 * 也不预选任何一项。
 */
export interface AuthorizationRulePublicationFormProps {
  /** 载体到达「发布」那一步时回调，页面借它刷同页目录读面（取消授权按请求方逐格上列）。 */
  onPublished?: () => void;
  /** 基于目录里某一版预填（票 party-commercial-uiux/14）；换一次预填由页面换 key 重建本表单。 */
  start?: NewVersionStart<AuthorizationRuleDraft>;
}

const sectionTitle = 'type-value font-medium text-idpxyz-text';

export function AuthorizationRulePublicationForm({ onPublished, start }: AuthorizationRulePublicationFormProps) {
  const [draft, setDraft] = useState<AuthorizationRuleDraft>(start?.draft ?? emptyAuthorizationRuleDraft());
  const vocabulary = useLoaded(loadAuthorizationVocabulary);
  const parties = partyOptionsOf(vocabulary, cancellationPartyLabels);

  const patch = (change: Partial<AuthorizationRuleDraft>) => setDraft((current) => ({ ...current, ...change }));
  const patchRow = (index: number, change: Partial<CancellationRowDraft>) =>
    patch({ rows: draft.rows.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  // 时刻按操作者的显示时区填、送出 UTC（票 party-commercial-uiux/10），与登记表单同一条换算。
  const timeZone = currentDisplayTimeZone();
  // 这个对象已有哪些版本（票 party-commercial-uiux/15）：读不到就不提示，不报错。
  const knownAnswer = useLoaded(loadKnownVersions);
  const known = knownAnswer?.kind === 'outcome' ? policyKnownVersions(knownAnswer.body) : null;

  return (
    <PublicationDraftFlow
      kind="AUTHORIZATION_RULE"
      title="发布授权规则版本"
      assemblePayload={() => payloadOf(draft, timeZone)}
      localProblems={authorizationRuleLocalProblems(draft, timeZone)}
      fieldPaths={authorizationRuleFieldPaths(draft)}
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
      {(form) => (
        <div className="flex flex-col gap-5">
          <ShellFields draft={draft} patch={patch} form={form} timeZone={timeZone} />
          <PricePolicyReferenceField draft={draft} patch={patch} form={form} />
          <BodyChoice draft={draft} patch={patch} form={form} />
          {draft.body === 'grant' ? (
            <AuthorityGrantFields draft={draft} patch={patch} form={form} timeZone={timeZone} vocabulary={vocabulary} />
          ) : (
            <CancellationAuthorityFields draft={draft} patch={patch} patchRow={patchRow} form={form} parties={parties} />
          )}
        </div>
      )}
    </PublicationDraftFlow>
  );
}

// ——版本壳：身份三元（对象标识 / 版本号 / 适用范围）与有效区间。租户不在这里：它从操作者信封来。

function ShellFields({
  draft,
  patch,
  form,
  timeZone,
}: {
  draft: AuthorizationRuleDraft;
  patch: (change: Partial<AuthorizationRuleDraft>) => void;
  form: PublicationFormContext;
  timeZone: string;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className={sectionTitle}>版本信息</h3>
      <div className="grid grid-cols-2 gap-3">
        <Field label="授权规则编号 *" path="objectId" problems={form.problems}>
          <Input
            value={draft.objectId}
            readOnly={form.locked}
            className="font-mono type-value"
            onChange={(event) => patch({ objectId: event.target.value })}
          />
        </Field>
        <Field label="版本号 *" path="version" problems={form.problems}>
          <Input
            value={draft.version}
            readOnly={form.locked}
            className="font-mono type-value"
            onChange={(event) => patch({ version: event.target.value })}
          />
        </Field>
        {/* 范围独占一行：格里除了选单还有就地登记的两只输入框。 */}
        <div className="col-span-2">
          <ScopePicker
            label="适用范围 *"
            path="scope"
            problems={form.problems}
            value={draft.scope}
            locked={form.locked}
            onChange={(scope) => patch({ scope })}
          />
        </div>
        <WallTimeField
          label="生效起点 *"
          path="effectiveStartsAt"
          problems={form.problems}
          value={draft.effectiveStartsAt}
          locked={form.locked}
          timeZone={timeZone}
          plain
          onChange={(value) => patch({ effectiveStartsAt: value })}
        />
        <WallTimeField
          label="生效止点"
          path="effectiveEndsAt"
          problems={form.problems}
          value={draft.effectiveEndsAt}
          locked={form.locked}
          timeZone={timeZone}
          plain
          note="留空即持续有效。"
          onChange={(value) => patch({ effectiveEndsAt: value })}
        />
      </div>
      {form.versionNote}
      <p className="type-caption text-idpxyz-textMuted">
        起点晚于现在时，发布稿照样可以保存和批准；发布时会提示还没到生效起点，到了起点再来发布即可，这不是失败。
      </p>
    </section>
  );
}

// ——壳上指名价格政策。候选是价格政策册的对象；册是空的就手填对象标识。引用不进摘要。

function pricePolicyReferenceOptions(body: CommercialPolicyListResponseBody) {
  if (body.kind !== 'PRICE_POLICY') return [];
  const seen = new Set<string>();
  const options: { value: string; label: string }[] = [];
  for (const policy of body.policies as PricePolicyRecord[]) {
    if (seen.has(policy.objectId)) continue;
    seen.add(policy.objectId);
    options.push({ value: policy.objectId, label: `${policy.objectId} · ${policy.direction} · ${policy.version}` });
  }
  return options;
}

function PricePolicyReferenceField({
  draft,
  patch,
  form,
}: {
  draft: AuthorizationRuleDraft;
  patch: (change: Partial<AuthorizationRuleDraft>) => void;
  form: PublicationFormContext;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className={sectionTitle}>指名的价格政策</h3>
      <p className="type-caption text-idpxyz-textMuted">
        价卡登记时核的方向在这份政策上，不在授权规则自己身上。不指名也可以，那一版就不给价卡做方向授权。取消目录与这里各管各的。
      </p>
      <ReferencePicker
        label="价格政策"
        path="references.PRICE_RULE"
        problems={form.problems}
        value={draft.pricePolicy}
        locked={form.locked}
        onChange={(pricePolicy) => patch({ pricePolicy })}
        load={commercialPolicyLoaders.PRICE_POLICY}
        optionsOf={pricePolicyReferenceOptions}
        emptyNote="价格政策册是空的。写下价格政策的编号；取消目录可以整节留空。"
        manualWhenEmpty
        manualPlaceholder="价格政策编号"
        readFace="价格政策册"
      />
    </section>
  );
}

// ——正文二选一。正文根 authorizationRule 认领了就要有处显（票 22 判据 3；票 17 评审点名）：服务端点到正文整体（如两样
// 同版）而不是某一格时落在这里。

function BodyChoice({
  draft,
  patch,
  form,
}: {
  draft: AuthorizationRuleDraft;
  patch: (change: Partial<AuthorizationRuleDraft>) => void;
  form: PublicationFormContext;
}) {
  const choices = [
    { value: 'cancellation', label: '取消授权目录', note: '哪种请求方可以取消运单、依据哪条规则。只指名价格政策时选这一样并把目录留空。' },
    { value: 'grant', label: '授予一个动作', note: '人工复核、主动拒绝、受控关闭、重开这类决定，要有一条授予才办得成；一版只授一个动作。' },
  ] as const;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className={sectionTitle}>这一版的正文</legend>
      {choices.map((choice) => (
        <label key={choice.value} className="flex items-start gap-1.5 type-value text-idpxyz-text">
          <input
            type="radio"
            name="authorization-rule-body"
            value={choice.value}
            className="mt-1"
            checked={draft.body === choice.value}
            disabled={form.locked}
            onChange={() => patch({ body: choice.value })}
          />
          <span>
            {choice.label}
            <span className="block type-caption text-idpxyz-textMuted">{choice.note}</span>
          </span>
        </label>
      ))}
      <Problems lines={form.problems['authorizationRule']} />
    </fieldset>
  );
}

// ——授予（0013 授予册的一行）：哪个动作，授给哪个法人名下的哪个等级，在哪个范围与区间。办决定时按这五格逐字匹配，
// 等级与范围对不上就答未配置。

const grantBase = 'authorizationRule.authorityGrant';

function AuthorityGrantFields({
  draft,
  patch,
  form,
  timeZone,
  vocabulary,
}: {
  draft: AuthorizationRuleDraft;
  patch: (change: Partial<AuthorizationRuleDraft>) => void;
  form: PublicationFormContext;
  timeZone: string;
  vocabulary: ApiResult<PublicationVocabularyResponseBody> | null;
}) {
  const grant = draft.grant;
  const patchGrant = (change: Partial<AuthorityGrantDraft>) => patch({ grant: { ...grant, ...change } });
  const actionCodes = vocabulary?.kind === 'outcome' ? actionCodesOf(vocabulary.body.sets) : null;
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h3 className={sectionTitle}>授予</h3>
        <Button variant="outline" disabled={form.locked} onClick={() => patch({ grant: grantWithShellRange(draft) })}>
          照版本信息填范围与区间
        </Button>
      </div>
      <p className="type-caption text-idpxyz-textMuted">
        办人工复核、主动拒绝、受控关闭与重开时，系统拿客户账户解析键登记的公司主体与范围、等级 OPERATION_DECISION_HOLDER
        来对这里的五格，对上了才放行。哪个人能办另由「操作者与授予」里的运营决定管。
      </p>
      <Problems lines={form.problems[grantBase]} />
      <div className="grid grid-cols-2 gap-3">
        <VocabularySelect
          label="授权动作 *"
          path={`${grantBase}.action`}
          setName="action"
          kind="AUTHORIZATION_RULE"
          codes={actionCodes}
          vocabulary={vocabulary}
          labels={authorizedActionLabels}
          problems={form.problems}
          value={grant.action}
          locked={form.locked}
          onChange={(action) => patchGrant({ action })}
          unavailableNote="可选的授权动作由服务端提供，还没读到时这一格暂时选不了。"
        />
        <ReferencePicker
          label="责任法人 *"
          path={`${grantBase}.legalEntity`}
          problems={form.problems}
          value={grant.legalEntity}
          locked={form.locked}
          onChange={(legalEntity) => patchGrant({ legalEntity })}
          load={listGroupLegalEntities}
          optionsOf={legalEntityPickerOptions}
          emptyNote="还没有登记任何公司主体；先在「公司主体」页登记，再发布授予。"
          readFace="公司主体册"
        />
        <Field label="等级 *" path={`${grantBase}.level`} problems={form.problems}>
          <Input
            value={grant.level}
            readOnly={form.locked}
            className="font-mono type-value"
            list="authority-level-suggestions"
            placeholder="如 OPERATION_DECISION_HOLDER"
            onChange={(event) => patchGrant({ level: event.target.value })}
          />
          <datalist id="authority-level-suggestions">
            <option value="OPERATION_DECISION_HOLDER">运营决定（人工复核、主动拒绝、受控关闭、重开）</option>
            <option value="WAREHOUSE_FULFILLMENT_AGENT">仓配代办</option>
          </datalist>
        </Field>
        <div />
        <div className="col-span-2">
          <ScopePicker
            label="授予范围 *"
            path={`${grantBase}.scope`}
            problems={form.problems}
            value={grant.scope}
            locked={form.locked}
            onChange={(scope) => patchGrant({ scope })}
          />
        </div>
        <WallTimeField
          label="授予起点 *"
          path={`${grantBase}.effectiveStartsAt`}
          problems={form.problems}
          value={grant.effectiveStartsAt}
          locked={form.locked}
          timeZone={timeZone}
          plain
          onChange={(value) => patchGrant({ effectiveStartsAt: value })}
        />
        <WallTimeField
          label="授予止点"
          path={`${grantBase}.effectiveEndsAt`}
          problems={form.problems}
          value={grant.effectiveEndsAt}
          locked={form.locked}
          timeZone={timeZone}
          plain
          note="留空即持续有效。"
          onChange={(value) => patchGrant({ effectiveEndsAt: value })}
        />
      </div>
    </section>
  );
}

// ——取消授权目录（0013）：哪种请求方被允许取消、依据哪条规则。整节留空是未声明，不是「不许任何人取消」。写了的行里，没写到的请求方不许取消。

function CancellationAuthorityFields({
  draft,
  patch,
  patchRow,
  form,
  parties,
}: {
  draft: AuthorizationRuleDraft;
  patch: (change: Partial<AuthorizationRuleDraft>) => void;
  patchRow: (index: number, change: Partial<CancellationRowDraft>) => void;
  form: PublicationFormContext;
  parties: PartyOptionsState;
}) {
  const rowsBase = 'authorizationRule.cancellationAuthority';
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h3 className={sectionTitle}>取消授权目录：请求方与规则引用</h3>
        <Button variant="outline" disabled={form.locked} onClick={() => patch({ rows: [...draft.rows, emptyCancellationRowDraft()] })}>
          加一行
        </Button>
      </div>
      <p className="type-caption text-idpxyz-textMuted">
        每行写一种可以取消的请求方，以及依据哪条规则；没写到的请求方不能取消。整节留空即未声明。同一请求方只能有一行。
      </p>
      <Problems lines={form.problems[rowsBase]} />
      <div className="flex flex-col gap-2">
        {draft.rows.map((row, index) => {
          const path = `${rowsBase}[${index}]`;
          return (
            <RowFrame
              key={index}
              path={path}
              problems={form.problems}
              locked={form.locked}
              onRemove={() => patch({ rows: draft.rows.filter((_, at) => at !== index) })}
            >
              <Field label="请求方 *" path={`${path}.party`} problems={form.problems}>
                <PartyPicker value={row.party} parties={parties} locked={form.locked} onChange={(party) => patchRow(index, { party })} />
              </Field>
              <Field label="规则引用 *" path={`${path}.rule`} problems={form.problems}>
                <Input
                  value={row.rule}
                  readOnly={form.locked}
                  className="font-mono type-body"
                  placeholder="取消规则引用，如 CANCEL/customer-before-intake"
                  onChange={(event) => patchRow(index, { rule: event.target.value })}
                />
              </Field>
            </RowFrame>
          );
        })}
      </div>
    </section>
  );
}

// ——请求方下拉：选项 = 服务端词表的码 × 本页中文词表（partyOptionsOf）。读不到时只显占位、不内置码回退、不可选——
// 那堵墙前四口也答 403，这张表单本来就提交不了；选单第一项是空的「未选」，不预选任何一格。

// 稳定的函数引用：useLoaded 以它为依赖，写成内联箭头会每次渲染重取。
function loadAuthorizationVocabulary(): Promise<ApiResult<PublicationVocabularyResponseBody>> {
  return fetchPublicationVocabulary('AUTHORIZATION_RULE');
}

function PartyPicker({
  value,
  parties,
  locked,
  onChange,
}: {
  value: string;
  parties: PartyOptionsState;
  locked: boolean;
  onChange: (party: string) => void;
}) {
  // 预填来的请求方原词不一定还在词表上：选单里没有它的项，受控值就被浏览器显成「未选」，草稿里却仍带着它。所以草稿
  // 持有的值无论读不读得到词表，都在选单里留一项原样示出，不让显示出来的与要送的内容分叉。
  if (parties.kind === 'options') {
    const known = parties.options.some((option) => option.value === value);
    return (
      <select className={selectClass} value={value} disabled={locked} onChange={(event) => onChange(event.target.value)}>
        <option value="">未选</option>
        {!known && value !== '' ? <option value={value}>{value}（不在可选项里）</option> : null}
        {parties.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }
  return (
    <>
      <select className={selectClass} value={value} disabled>
        {value !== '' ? <option value={value}>{value}</option> : null}
        <option value="">
          {parties.kind === 'loading'
            ? '正在读取可选项…'
            : parties.kind === 'unavailable'
              ? '暂时读不到可选项'
              : `暂时读不到可选项（${accessRefusalTitle(parties.kind)}）`}
        </option>
      </select>
      <span className="block type-caption text-idpxyz-textMuted mt-1">
        {parties.kind === 'loading'
          ? '正在读取可选的请求方。'
          : parties.kind === 'unconfigured'
            ? '暂时读不到可选的请求方：接入渠道还没有配置。配置好之前这张表单也提交不了。'
            : parties.kind === 'unavailable'
              ? '暂时读不到可选的请求方，请稍后重新打开本页签再试。'
              : `暂时读不到可选的请求方（${accessRefusalTitle(parties.kind)}）。`}
      </span>
    </>
  );
}