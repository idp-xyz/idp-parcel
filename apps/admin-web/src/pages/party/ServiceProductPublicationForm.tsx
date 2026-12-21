import { MasterCodeField } from '../document-numbering/MasterCodeField';
import { SystemVersionField } from './SystemVersionField';
import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { currentDisplayTimeZone } from '../moment';
import type { NewVersionStart } from './new-version';
import { listServiceProducts, registerDisplayName } from './api';
import { ExistingVersionsNote } from './ExistingVersionsNote';
import { productKnownVersions } from './known-versions';
import { PublicationDraftFlow, type PublicationFormContext } from './PublicationDraftFlow';
import { DeliveryConditionFields } from './DeliveryConditionFields';
import { Field, Problems, fieldLabel, useLoaded } from './PublicationFormFields';
import { ScopePicker } from './ScopePicker';
import type { DeliveryConditionDraft } from './delivery-condition-section';
import { WallTimeField } from './party-registration-fields';
import { wallMomentOf } from './publication-form-shared';
import {
  predecessorFormOf,
  serviceProductFormAbsentText,
  serviceProductFormHashFor,
  type PredecessorForm,
} from './service-product-succession';
import {
  emptyReferenceRow,
  emptyServiceProductDraft,
  referencePath,
  serviceProductDeliveryConditionsPath,
  serviceProductFieldPaths,
  serviceProductLocalProblems,
  serviceProductPayloadOf,
  type ReferenceRowDraft,
  type ServiceProductDraft,
} from './service-product-form';

const loadKnownVersions = () => listServiceProducts();

/**
 * 服务产品版本的逐字段表单（票 admin-write-faces/09；ADR-0101 决定八）。五步「表单 → 预览摘要 → 存为待批准 →
 * 批准 → 发布」由 PublicationDraftFlow 走，本组件只摆本册的几格并把草稿组成载荷。
 *
 * **本册的表单是壳加一节可缺的正文。** 对象标识、版本号、范围引用、有效起止，加一张引用表——发布的是给合同、接单
 * 规则包、价格政策引用的**版本身份**；产品属性与渠道映射走「登记服务形态」视图与渠道产品目录页那条登记路，
 * 不在这里。壳之外唯一的正文是产品层交付条件一节（票 admin-write-faces/25）：一格都不填即这一版没有交付条件。
 * 摘要与批准照 08 的机制来，表单只呈现服务端答的摘要（伞票 07 硬句）。
 *
 * **引用表是「加一行」不是「从这几个里挑」**（票 09 硬句）：`references` 是开放词汇，键名从哪来、指向什么由发布
 * 用例与领域答；今天服务端没有词表读口，表单不代填键名、不内置词表，集合外的键由预览在对应行上逐格点名。
 *
 * 时刻格按操作者显示时区的本地墙钟填、组载荷时换成 UTC：同叫「生效起点」的格在各张发布表单与登记表单上落在
 * 同一个时刻（票 party-commercial-uiux/10）。
 */
export interface ServiceProductPublicationFormProps {
  /** 载体到达「发布」那一步时回调，页面借它刷同页的目录读面。 */
  onPublished?: () => void;
  /** 基于目录里某一版预填（票 party-commercial-uiux/14）；换一次预填由页面换 key 重建本表单。 */
  start?: NewVersionStart<ServiceProductDraft>;
}

export function ServiceProductPublicationForm({ onPublished, start }: ServiceProductPublicationFormProps) {
  const [draft, setDraft] = useState<ServiceProductDraft>(start?.draft ?? emptyServiceProductDraft());
  const patch = (change: Partial<ServiceProductDraft>) => setDraft((current) => ({ ...current, ...change }));
  const patchRow = (index: number, change: Partial<ReferenceRowDraft>) =>
    patch({ references: draft.references.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  const patchDeliveryConditions = (change: Partial<DeliveryConditionDraft>) =>
    setDraft((current) => ({ ...current, deliveryConditions: { ...current.deliveryConditions, ...change } }));
  const timeZone = currentDisplayTimeZone();
  // 这个对象已有哪些版本（票 party-commercial-uiux/15）：读不到就不提示，不报错。
  const knownAnswer = useLoaded(loadKnownVersions);
  const known = knownAnswer?.kind === 'outcome' ? productKnownVersions(knownAnswer.body) : null;
  // 发布落定之后，这一版还没有形态（发布口不登形态）：接着摆去登记的入口，上一版登过的照它预填。
  const [published, setPublished] = useState(false);
  const predecessor: PredecessorForm | null =
    published && knownAnswer?.kind === 'outcome'
      ? predecessorFormOf(
          {
            objectId: draft.objectId.trim(),
            version: draft.version.trim(),
            scope: draft.scope.trim(),
            effectiveStartsAt: wallMomentOf(draft.effectiveStartsAt, timeZone),
          },
          knownAnswer.body.products,
        )
      : null;

  return (
    <>
    <PublicationDraftFlow
      kind="SERVICE_PRODUCT"
      title="新增服务产品版本"
      assemblePayload={() => serviceProductPayloadOf(draft, timeZone)}
      onPublished={() => {
        const name = draft.displayName.trim();
        if (name !== '') {
          void registerDisplayName(draft.objectId.trim(), draft.version.trim(), name);
        }
        setPublished(true);
        onPublished?.();
      }}
      fieldPaths={serviceProductFieldPaths(draft)}
      // 发布落定后登形态、登显示名都要这一版的号：号是系统排的，流程排好就记进草稿。
      onVersionNumbered={(version) => setDraft((current) => (current.version === version ? current : { ...current, version }))}
      localProblems={serviceProductLocalProblems(draft, timeZone)}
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
          <ServiceProductFields
            draft={draft}
            form={form}
            timeZone={timeZone}
            onPatch={patch}
            onPatchRow={patchRow}
            onAddRow={() => patch({ references: [...draft.references, emptyReferenceRow()] })}
            onRemoveRow={(index) => patch({ references: draft.references.filter((_, at) => at !== index) })}
          />
          <DeliveryConditionFields
            root={serviceProductDeliveryConditionsPath}
            layer="product"
            draft={draft.deliveryConditions}
            form={form}
            onPatch={patchDeliveryConditions}
          />
        </div>
      )}
    </PublicationDraftFlow>
    {published ? (
      <PublishedFormFollowOn
        row={{ objectId: draft.objectId.trim(), version: draft.version.trim(), scope: draft.scope.trim() }}
        predecessor={predecessor}
      />
    ) : null}
    </>
  );
}

/** 发布之后接着登形态：说清没登的后果，按钮去登记视图；上一版登过的带去预填。 */
function PublishedFormFollowOn({
  row,
  predecessor,
}: {
  row: { objectId: string; version: string; scope: string };
  predecessor: PredecessorForm | null;
}) {
  return (
    <div className="mx-4 mb-4 flex flex-wrap items-center gap-3 rounded border border-[color:var(--ds-status-warning-border)] bg-[color:var(--ds-status-warning-bg-subtle)] px-3 py-2" role="status">
      <p className="min-w-0 flex-[1_1_240px] type-body text-idpxyz-text">{serviceProductFormAbsentText(predecessor)}</p>
      <Button
        variant="default"
        size="sm"
        className={`${primaryActionClass} type-body`}
        onClick={() => {
          window.location.hash = serviceProductFormHashFor('#/service-products', row, predecessor);
        }}
      >
        给 {row.version} 登记服务形态
      </Button>
    </div>
  );
}

function ServiceProductFields({
  draft,
  form,
  timeZone,
  onPatch,
  onPatchRow,
  onAddRow,
  onRemoveRow,
}: {
  draft: ServiceProductDraft;
  form: PublicationFormContext;
  timeZone: string;
  onPatch: (change: Partial<ServiceProductDraft>) => void;
  onPatchRow: (index: number, change: Partial<ReferenceRowDraft>) => void;
  onAddRow: () => void;
  onRemoveRow: (index: number) => void;
}) {
  const field = (
    path: keyof Omit<ServiceProductDraft, 'references' | 'deliveryConditions'>,
    label: string,
    placeholder: string,
  ) => (
    <Field label={label} path={path} problems={form.problems}>
      <Input
        value={draft[path]}
        readOnly={form.locked}
        className="font-mono type-value"
        placeholder={placeholder}
        onChange={(event) => onPatch({ [path]: event.target.value })}
      />
    </Field>
  );
  const moment = (path: 'effectiveStartsAt' | 'effectiveEndsAt', label: string, note?: string) => (
    <WallTimeField
      label={label}
      path={path}
      problems={form.problems}
      value={draft[path]}
      locked={form.locked}
      timeZone={timeZone}
      note={note}
      plain
      onChange={(value) => onPatch({ [path]: value })}
    />
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="产品编号 *" path="objectId" problems={form.problems} as="div">
          <MasterCodeField kind="SERVICE_PRODUCT" label="产品编号" value={draft.objectId}
            disabled={form.locked} onChange={objectId => onPatch({ objectId })} />
        </Field>
        <div>
          {field('displayName', '名称', '给人看的叫法，留空就只显示编号')}
          {/* 名称不在发布稿里：在这张表单上点到发布才由表单登上。换人在「审批与发布」里发布时表单已不在，要到详情里补。 */}
          <span className="mt-1 block type-body text-idpxyz-breadcrumb">
            名称在这张表单上发布成功后登上。发布如果是别的同事在「审批与发布」里点的，发布后到这一版的详情里补登。
          </span>
        </div>
        <SystemVersionField />
        <div />
        {/* 范围独占一行：格里除了选单还有就地登记的两只输入框，挤在半栏里摆不开。 */}
        <div className="col-span-2">
          <ScopePicker
            label="适用范围 *"
            path="scope"
            problems={form.problems}
            value={draft.scope}
            locked={form.locked}
            onChange={(scope) => onPatch({ scope })}
            note="这一版管哪一片业务。合同、接单规则、价格要对上的就是这个范围。"
          />
        </div>
        {moment('effectiveStartsAt', '开始时间 *')}
        {moment('effectiveEndsAt', '结束时间', '留空即长期有效。')}
      </div>
      {form.versionNote}

      <ReferencesEditor
        rows={draft.references}
        problems={form.problems}
        locked={form.locked}
        onChange={onPatchRow}
        onAdd={onAddRow}
        onRemove={onRemoveRow}
      />
    </div>
  );
}

/**
 * 指名引用表：每行一个「被引对象类别 → 对象标识」。键由操作者自填，表单不给候选——今天没有词表读口，给一份
 * 就是替租户拟词汇（票 09 硬句）；集合外的键预览会在这一行上点名。同一键两行由本地报出，因为载荷里放不下。
 */
function ReferencesEditor({
  rows,
  problems,
  locked,
  onChange,
  onAdd,
  onRemove,
}: {
  rows: ReferenceRowDraft[];
  problems: Record<string, string[]>;
  locked: boolean;
  onChange: (index: number, change: Partial<ReferenceRowDraft>) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <span className={fieldLabel}>关联的其他对象（可不填）</span>
        <Button variant="outline" disabled={locked} onClick={onAdd}>
          加一行
        </Button>
      </div>
      {/* 类别是不是集合内的词由预览逐格点名；被引对象发布了没有由发布那一步答（发布未决）。 */}
      <p className="type-caption text-idpxyz-textMuted mb-2">空行不提交。</p>
      {rows.length === 0 ? null : (
        <div className="flex flex-col gap-2">
          {rows.map((row, index) => (
            <div key={index} className="flex flex-col gap-1">
              <div className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
                <Input
                  value={row.kind}
                  readOnly={locked}
                  className="font-mono type-body"
                  placeholder="对象类别"
                  onChange={(event) => onChange(index, { kind: event.target.value })}
                />
                <Input
                  value={row.objectId}
                  readOnly={locked}
                  className="font-mono type-body"
                  placeholder="对象编号"
                  onChange={(event) => onChange(index, { objectId: event.target.value })}
                />
                <Button variant="outline" disabled={locked} onClick={() => onRemove(index)}>
                  删
                </Button>
              </div>
              <Problems lines={problems[referencePath(row)]} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
