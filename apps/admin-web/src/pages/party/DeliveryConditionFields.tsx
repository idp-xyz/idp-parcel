import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import type { PublicationFormContext } from './PublicationDraftFlow';
import { Field, ProblemText, Problems, SearchableSelect, selectClass, useLoaded, type PickerOption } from './PublicationFormFields';
import { itemProblemText } from './field-problem-text';
import { listReferenceConfigurations, listServiceProducts } from './api';
import { serviceProductVersionChoices } from './picker-options';
import { ObjectVersionPicker } from './reference-inputs';
import {
  deliveryMethodDirectory,
  latestReferenceOptionsIn,
  noReferenceTitles,
  proofOfDeliveryDirectory,
  recipientScopeDirectory,
  referenceTitlesOf,
} from './reference-titles';
import {
  deliveryConditionDeclared,
  methodLinesOf,
  splitMethods,
  tightenableMethodsOf,
  withMethodPicked,
  withOwnMethods,
  type DeliveryConditionDraft,
  type DeliveryConditionLayer,
} from './delivery-condition-section';

const note = 'block type-body text-idpxyz-breadcrumb mt-1';

/**
 * 交付条件一节的字段组（票 admin-write-faces/25；ADR-0133 决定四），产品版本表单与客户合同表单各挂一节、共用本组件：
 * 产品层三格（方式集合 / 收件范围规则引用 / 交付证明规则引用），合同层多 tightens 两格（所收紧的服务产品版本）。纯逻辑与
 * 路径表在 delivery-condition-section.ts；本组件只摆，改这里的 path 要同步改那边的 deliveryConditionRenderedPaths。
 *
 * **一节可缺、不预开、不预选**：一格都没填即这一版不声明交付条件，整节不进载荷。三格的候选是随产品发布的参考配置，存的是
 * 引用串、显的是标题；它们是开放引用，租户可以写自己的说法，所以每一格都留一处自己写。
 * **表单不裁任何门**：零方式、同方式两行、合同层缺 tightens、「只能收紧」一律由服务端答；「只能收紧」在服务端写口核，
 * 预览与批准那两步看不出放宽，发布那一步才拒——所以合同层只摆所收紧那一版产品声明过的方式，让人一开始就选不出放宽的。
 */
export function DeliveryConditionFields({
  root,
  layer,
  draft,
  form,
  onPatch,
}: {
  /** 这一节在载荷里的根（serviceProduct.deliveryConditions / customerContract.deliveryConditions）。 */
  root: string;
  layer: DeliveryConditionLayer;
  draft: DeliveryConditionDraft;
  form: PublicationFormContext;
  onPatch: (change: Partial<DeliveryConditionDraft>) => void;
}) {
  // 整节还空着时不标星号：星号一打开就在，选填会被读成必填。填了一格之后整节都交，这时没填的格才是必填。
  const declared = deliveryConditionDeclared(draft, layer);
  const [opened, setOpened] = useState(false);
  const showFields = opened || declared;
  const star = declared ? ' *' : '';
  const layerName = layer === 'contract' ? ' · 合同层' : ' · 产品层';

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <h3 className="type-value font-medium text-idpxyz-text">交付条件（选填）{layerName}</h3>
        {showFields ? null : (
          <Button variant="outline" size="sm" type="button" disabled={form.locked} onClick={() => setOpened(true)}>
            未声明
          </Button>
        )}
      </div>
      {showFields ? (
        <p className="type-caption text-idpxyz-textMuted">
          填了一格，整节都要交。
          {layer === 'contract' ? '合同只能在所选产品版本允许的交付方式里收紧，先选产品版本。' : ''}
        </p>
      ) : null}
      {showFields && !declared && !form.locked ? (
        <Button variant="ghost" size="sm" type="button" className="self-start" onClick={() => setOpened(false)}>
          收起
        </Button>
      ) : null}
      {showFields ? <Problems lines={form.problems[root]} /> : null}
      {showFields && layer === 'contract' ? (
        <div className="grid grid-cols-2 gap-3">
          {/* 对象与版本一起选，两格同时落，不让人手拼版本号（票 party-commercial-uiux/13）。 */}
          <ObjectVersionPicker
            label={`所收紧的服务产品版本${star}`}
            objectPath={`${root}.tightens.objectId`}
            versionPath={`${root}.tightens.version`}
            alsoPaths={[`${root}.tightens`]}
            problems={form.problems}
            objectId={draft.tightensObjectId}
            version={draft.tightensVersion}
            locked={form.locked}
            onChange={(choice) => onPatch({ tightensObjectId: choice.objectId, tightensVersion: choice.version })}
            load={listServiceProducts}
            choicesOf={serviceProductVersionChoices}
            emptyNote="还没有发布任何服务产品；先发布服务产品，合同层才有可收紧的产品版本。"
            readFace="服务产品册"
          />
        </div>
      ) : null}
      {showFields ? <ConditionTerms root={root} layer={layer} draft={draft} form={form} star={star} onPatch={onPatch} /> : null}
    </section>
  );
}

/** 方式集合与两条规则。单独成一个组件：候选要读两册，整节没打开时不去读。 */
function ConditionTerms({
  root,
  layer,
  draft,
  form,
  star,
  onPatch,
}: {
  root: string;
  layer: DeliveryConditionLayer;
  draft: DeliveryConditionDraft;
  form: PublicationFormContext;
  star: string;
  onPatch: (change: Partial<DeliveryConditionDraft>) => void;
}) {
  const references = useLoaded(listReferenceConfigurations);
  const released = references?.kind === 'outcome' ? references.body : null;
  const titles = released ? referenceTitlesOf(released) : noReferenceTitles;
  const optionsIn = (directory: string) => (released ? latestReferenceOptionsIn(released, directory) : []);
  const unread = references === null ? '正在读取候选…' : released === null ? '暂时读不到候选，直接写。' : '';

  return (
    <>
      <Field label={`允许的交付方式${star}（可多选）`} path={`${root}.methods[i]`} problems={form.problems} as="div">
        {layer === 'contract' ? (
          <ContractMethodChoices draft={draft} titleOf={(method) => titles.get(method) ?? method} locked={form.locked} onPatch={onPatch} />
        ) : (
          <MethodChoices
            options={optionsIn(deliveryMethodDirectory)}
            methodsText={draft.methodsText}
            locked={form.locked}
            own="always"
            onChange={(methodsText) => onPatch({ methodsText })}
          />
        )}
        {unread && layer === 'product' ? <span className={note}>{unread}</span> : null}
        <MethodProblems root={root} draft={draft} form={form} titleOf={(method) => titles.get(method) ?? method} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <RuleChoice
          label={`谁可以收件${star}`}
          path={`${root}.recipientScopeRule`}
          options={optionsIn(recipientScopeDirectory)}
          titleOf={(rule) => titles.get(rule)}
          loading={references === null}
          unread={unread}
          placeholder="写明谁可以收件"
          value={draft.recipientScopeRule}
          form={form}
          onChange={(recipientScopeRule) => onPatch({ recipientScopeRule })}
        />
        <RuleChoice
          label={`交付证明${star}`}
          path={`${root}.proofOfDeliveryRule`}
          options={optionsIn(proofOfDeliveryDirectory)}
          titleOf={(rule) => titles.get(rule)}
          loading={references === null}
          unread={unread}
          placeholder="写明凭什么算交付完成"
          value={draft.proofOfDeliveryRule}
          form={form}
          onChange={(proofOfDeliveryRule) => onPatch({ proofOfDeliveryRule })}
        />
      </div>
    </>
  );
}

/** 服务端对方式某一项的话落在 methods[i]；勾选框没有「第几项」，所以点名说是哪一种。 */
function MethodProblems({
  root,
  draft,
  form,
  titleOf,
}: {
  root: string;
  draft: DeliveryConditionDraft;
  form: PublicationFormContext;
  titleOf: (method: string) => string;
}) {
  const lines = methodLinesOf(draft.methodsText);
  return (
    <>
      {lines.flatMap((method, index) =>
        (form.problems[`${root}.methods[${index}]`] ?? []).map((line) => (
          <span key={`${index}:${line}`} className="block type-caption text-idpxyz-danger mt-1">
            {titleOf(method)}：<ProblemText problem={itemProblemText('methods', line)} />
          </span>
        )),
      )}
    </>
  );
}

/**
 * 一组勾选框，外加自己写的那几行。`own`：产品层总给自己写的地方；合同层只在已经有不在候选里的内容时才给，好让人看见并
 * 删掉它，不请人去写产品没有的方式。
 */
function MethodChoices({
  options,
  methodsText,
  locked,
  own,
  onChange,
}: {
  options: readonly PickerOption[];
  methodsText: string;
  locked: boolean;
  own: 'always' | 'leftover';
  onChange: (methodsText: string) => void;
}) {
  const offered = options.map((option) => option.value);
  const { picked, ownText } = splitMethods(methodsText, offered);
  const [writing, setWriting] = useState(false);
  const showOwn = ownText !== '' || (own === 'always' && (writing || options.length === 0));
  return (
    <div className="flex flex-col gap-2">
      {options.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {options.map((option) => (
            <label key={option.value} className="inline-flex items-center gap-1 type-value text-idpxyz-text">
              <input
                type="checkbox"
                checked={picked.includes(option.value)}
                disabled={locked}
                onChange={(event) => onChange(withMethodPicked(methodsText, offered, option.value, event.target.checked))}
              />
              {option.label}
            </label>
          ))}
          {own === 'always' && !showOwn && !locked ? (
            <Button variant="ghost" size="sm" type="button" onClick={() => setWriting(true)}>
              写别的方式
            </Button>
          ) : null}
        </div>
      ) : null}
      {showOwn ? (
        <textarea
          className={`${selectClass} min-h-[56px]`}
          aria-label="别的交付方式，一行一种"
          value={ownText}
          disabled={locked}
          placeholder={own === 'always' ? '别的交付方式，一行一种' : undefined}
          onChange={(event) => onChange(withOwnMethods(methodsText, offered, event.target.value))}
        />
      ) : null}
    </div>
  );
}

/** 合同层的方式：只摆所收紧那一版产品声明的那几种。产品册读不到时退回自己写，由服务端在发布时核。 */
function ContractMethodChoices({
  draft,
  titleOf,
  locked,
  onPatch,
}: {
  draft: DeliveryConditionDraft;
  titleOf: (method: string) => string;
  locked: boolean;
  onPatch: (change: Partial<DeliveryConditionDraft>) => void;
}) {
  const products = useLoaded(listServiceProducts);
  // 册没读回时不画：那一刻分不清哪些在产品允许之内，画出来会把勾过的闪成一段待删的原文。
  if (products === null) return <span className={note}>正在读取产品允许的交付方式…</span>;
  const allowed = products.kind === 'outcome' ? tightenableMethodsOf(products.body.products, draft) : null;
  const chosen = draft.tightensObjectId.trim() !== '' && draft.tightensVersion.trim() !== '';
  const unreadable = products.kind !== 'outcome';
  const offered = (allowed ?? []).map((method) => ({ value: method, label: titleOf(method) }));
  const { ownText } = splitMethods(draft.methodsText, allowed ?? []);
  const said = unreadable
    ? '暂时读不到服务产品册，直接写，一行一种；超出产品允许的方式发布时会被拒。'
    : !chosen
      ? '先选所收紧的服务产品版本，这里列出它允许的交付方式。'
      : allowed === null
        ? '服务产品册里找不到这一版，直接写，一行一种。'
        : allowed.length === 0
          ? '这一版产品没有声明交付条件，没有可以收紧的方式。先给产品发一个带交付条件的新版本。'
          : ownText.trim() !== ''
            ? '下面这几行不在这一版产品允许的方式里，发布时会被拒。'
            : '';
  const mayWrite = unreadable || (chosen && allowed === null);
  return (
    <>
      <MethodChoices
        options={offered}
        methodsText={draft.methodsText}
        locked={locked}
        own={mayWrite ? 'always' : 'leftover'}
        onChange={(methodsText) => onPatch({ methodsText })}
      />
      {said ? <span className={note}>{said}</span> : null}
    </>
  );
}

const ownRule = 'OWN';

/** 一条规则：从候选里选，或选「自己写」再写一句。候选读不到时只剩自己写。 */
function RuleChoice({
  label,
  path,
  options,
  titleOf,
  loading,
  unread,
  placeholder,
  value,
  form,
  onChange,
}: {
  label: string;
  path: string;
  options: readonly PickerOption[];
  titleOf: (rule: string) => string | undefined;
  loading: boolean;
  unread: string;
  placeholder: string;
  value: string;
  form: PublicationFormContext;
  onChange: (value: string) => void;
}) {
  const [writing, setWriting] = useState(false);
  // 引用的是候选里已有更新一版的旧版：名称认得，照原样留着一项，不当成自己写的。
  const known = value === '' || options.some((option) => option.value === value) || titleOf(value) !== undefined;
  const own = !loading && (writing || options.length === 0 || !known);
  return (
    <Field label={label} path={path} problems={form.problems} as="div">
      {loading || options.length > 0 ? (
        <SearchableSelect
          ariaLabel={label}
          options={loading ? [] : [...options, { value: ownRule, label: '别的规则，自己写' }]}
          value={own ? ownRule : value}
          disabled={form.locked || loading}
          unknownLabel={loading ? '正在读取候选…' : `${titleOf(value)}（旧版）`}
          onChange={(next) => {
            setWriting(next === ownRule);
            onChange(next === ownRule ? '' : next);
          }}
        />
      ) : null}
      {own ? (
        <Input
          value={value}
          readOnly={form.locked}
          aria-label={`${label}：自己写`}
          className={`type-value${options.length > 0 ? ' mt-1' : ''}`}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : null}
      {own && options.length === 0 && unread ? <span className={note}>{unread}</span> : null}
    </Field>
  );
}
