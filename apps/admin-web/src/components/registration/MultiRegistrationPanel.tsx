import { useEffect, useState, type ReactNode } from 'react';
import type { GuidedFormValues } from '../guided-form/guided-forms';
import { RegistrationPanel, type RegistrationPanelProps, type RegistrationResponseBody } from './RegistrationPanel';
import { chipClass } from './chip';
import { registeredFor } from './registration-landed';
import { EntryHiddenNote, entryHiddenGrantFor } from './EntryGuard';
import { groupedHiddenHints } from '../../pages/operator-grants';
import { useHeldGrants } from '../../pages/use-operator-grants';

/**
 * 一页装多本登记册时的「登记」签（ADR-0085，票 admin-write-faces/02 切片 02a/02d）。
 *
 * 计价那两页各只有一本册，直接摆 `RegistrationPanel` 即可；网络目录与 VE 目录的一页
 * 装着好几本册，各册的登记快照形状、端点与答案代数都不同，于是要先选册。选册这件事
 * 单独抽出来而不是每页各写一遍，是为了让**换册即换草稿**那条纪律只有一处：各册的快照
 * 形状互不相容，把上一册的草稿留在框里，下一次提交就会把一种册子的内容送进另一个
 * 端点，而服务端只会答一句说不清缘由的拒绝。
 *
 * 选册按钮不是「新建哪种对象」的菜单：登记册不可覆盖，更正翻旧插新、停用走状态推进，
 * 本签因此只有登记一个动作，没有行级编辑或删除面（判据同计价两页的登记签）。
 */

/** 一本册的登记面配置。除选册用的 `id`/`label` 外逐项透传给 `RegistrationPanel`。 */
export interface RegistrationTarget
  extends Omit<RegistrationPanelProps, 'moduleId' | 'problemNote'> {
  /** 选册键，取该上下文读面已有的族/种类原词——同一本册在读签与登记签同一个词。 */
  id: string;
  /** 选册按钮的中文，取该页读面已有的词表，不为登记签另造一套说法。 */
  label: string;
}

export interface MultiRegistrationPanelProps {
  moduleId: string;
  targets: RegistrationTarget[];
  /** problem+json 错误码的中文说明：一个上下文一份，各册共用。 */
  problemNote: (code: string, reason?: string) => string;
  /**
   * 列表行带出的标识，按选册键分好：同名的格在不同口上指的不是同一样东西（舱单的版本与申报的版本），
   * 所以由页面说清这一行给哪一口带哪几格，这里只取选中那一口的那一份。
   */
  prefillByTarget?: Readonly<Record<string, GuidedFormValues | undefined>>;
  /** 每次点中列表行加一。 */
  pickNonce?: number;
  /**
   * 带进来的那一份是给哪一口的：别的页送来的表单链接或页上的挑选指名了一口时给，首帧与 pickNonce 每变一次都切到这一口。
   * 那一口过不了授予时照旧落在能办的第一口，带进来的格也就不写进去。
   */
  seedTargetId?: string;
  /** 摆在选中那一口表单上面的东西（从册里挑一行带进表单的挑选框）；按口给，没有就不摆。 */
  aboveForm?: (targetId: string) => ReactNode;
  /** 选中那一口的一笔登记落了时调（判法同 RegistrationPanel 的 onRegistered），第一个入参是那一口的选册键。 */
  onRegistered?: (targetId: string, body: RegistrationResponseBody) => void;
  /** 选中那一口有没有没提交的输入（同 RegistrationPanel 的那一格）。 */
  onUnsavedChange?: (unsaved: boolean) => void;
}

export function MultiRegistrationPanel({
  moduleId,
  targets,
  problemNote,
  prefillByTarget,
  pickNonce = 0,
  seedTargetId,
  aboveForm,
  onRegistered,
  onUnsavedChange,
}: MultiRegistrationPanelProps) {
  const [selectedId, setSelectedId] = useState(seedTargetId ?? targets[0].id);
  useEffect(() => {
    if (seedTargetId !== undefined && pickNonce > 0) setSelectedId(seedTargetId);
  }, [pickNonce]);
  const held = useHeldGrants();
  // 过不了授予的口不摆选册键：摆着点进去也只有一句「只对谁显示」。一口都过不了时整签只留各口那一句。
  const grants = targets.map((target) => entryHiddenGrantFor(held, target.endpoint));
  const shown = targets.filter((_, index) => grants[index] === null);
  if (shown.length === 0) {
    const hidden = targets.map((target, index) => ({ action: target.label, grant: grants[index] ?? '' }));
    return <EntryHiddenNote title="这一签没有你能办的事" hints={groupedHiddenHints(hidden)} />;
  }
  const selected = shown.find((target) => target.id === selectedId) ?? shown[0];
  const hiddenLabels = targets.filter((_, index) => grants[index] !== null).map((target) => target.label);

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-4">
        {shown.map((target) => (
          <button
            key={target.id}
            type="button"
            className={chipClass(target.id === selected.id)}
            onClick={() => setSelectedId(target.id)}
          >
            {target.label}
          </button>
        ))}
        {hiddenLabels.length > 0 ? (
          <span className="type-caption text-idpxyz-breadcrumb">{hiddenLabels.join('、')}只对持相应授予的操作者显示。</span>
        ) : null}
      </div>
      {aboveForm ? aboveForm(selected.id) : null}
      <RegistrationPanel
        // key 按册取值以强制重挂：草稿是 RegistrationPanel 的内部状态，不换 key 就会
        // 跨册留存，而各册的快照形状互不相容。宁可换册清草稿，也不让一册的内容送进
        // 另一册的端点。
        key={selected.id}
        moduleId={moduleId}
        title={selected.title}
        endpoint={selected.endpoint}
        snapshotHint={selected.snapshotHint}
        form={selected.form}
        snapshotFallback={selected.snapshotFallback}
        prefill={prefillByTarget?.[selected.id]}
        pickNonce={pickNonce}
        formCompanion={selected.formCompanion}
        fieldCompanion={selected.fieldCompanion}
        submit={selected.submit}
        outcomeLabels={selected.outcomeLabels}
        refusalReasonLabels={selected.refusalReasonLabels}
        undecidedReasonLabels={selected.undecidedReasonLabels}
        detailLabels={selected.detailLabels}
        declarationLandingLabels={selected.declarationLandingLabels}
        problemNote={problemNote}
        onRegistered={registeredFor(selected.id, selected.onRegistered, onRegistered)}
        onUnsavedChange={onUnsavedChange}
      />
    </div>
  );
}
