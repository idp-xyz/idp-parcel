import { useMemo } from 'react';
import { statusToneText } from '../../components/status-tone';
import { formatInstant } from '../moment';
import type { ApiResult } from '../catalogue-api';
import type { LegalEntityProfileContent as ProfileContent, RegistrationNumberTypeListResponseBody } from './api';
import { registrationNumberTypeNamesOf, type RegistrationNumberTypeNameOf } from './legal-entity-identity';
import type { ProfileChangeKind, ProfileComparison, ProfileFieldChange } from './legal-entity-profile-history';
import { profileRevisionLabel } from './presentation';

// 公司资料两种表单共用的零件（票 company-subject-section-edit/02）：整张表单住在抽屉里（LegalEntityProfileSection.tsx），分区
// 表单就地住在读出卡里（LegalEntityProfileSectionEditor.tsx），保存前的差异预览、把缺项滚进视野、目录译名三件两边一样，各留一份
// 就是同一条规则定两处。本文件只摆，不裁任何门。

/** 目录答案折成查法；没答（还在读、读不到）就是查不到任何码的空表，调用方按码显。 */
export function useTypeNameOf(typeCatalogue: ApiResult<RegistrationNumberTypeListResponseBody> | null): RegistrationNumberTypeNameOf {
  return useMemo(
    () => registrationNumberTypeNamesOf(typeCatalogue?.kind === 'outcome' ? typeCatalogue.body.registrationNumberTypes : []),
    [typeCatalogue],
  );
}

/** 把第一个缺项滚进视野并聚焦它的控件：锚是 FieldAnchor 按路径挂的 data-field-path。 */
export function scrollToField(root: HTMLElement | null, path: string): void {
  // 联系人那一组在编辑态下经 portal 落在联系人分区里、不在表单容器内（票 company-subject-section-edit/04）：容器里找不到就整页找。
  const selector = `[data-field-path="${path}"]`;
  const anchor = root?.querySelector<HTMLElement>(selector) ?? document.querySelector<HTMLElement>(selector);
  if (!anchor) return;
  anchor.scrollIntoView({ block: 'center' });
  anchor.querySelector<HTMLElement>('input, textarea, select')?.focus({ preventScroll: true });
}

/** 前头还排着一版没到生效时间：这次保存的版本号更大，到时候有效的是这一版，排着的那版整个用不上，得在动手之前说。 */
export function WaitingVersionNote({ waiting }: { waiting: { revision: number; effectiveFrom: string } | null }) {
  if (!waiting) return null;
  return (
    <p role="note" className={'type-body leading-6 ' + statusToneText.warning}>
      第 {waiting.revision} 版定在 {formatInstant(waiting.effectiveFrom, { precision: 'day' })} 起生效。这次保存的版本更新，会取代它；第 {waiting.revision} 版改过的内容还要用，就在这里一起改上。
    </p>
  );
}

const changeKindLabels: Record<ProfileChangeKind, string> = { added: '新增', modified: '修改', removed: '移除', unchanged: '未变化' };
const changeKindClasses: Record<ProfileChangeKind, string> = {
  added: 'text-emerald-700 dark:text-emerald-300',
  modified: 'text-idpxyz-accent',
  removed: 'text-idpxyz-danger',
  unchanged: 'text-idpxyz-breadcrumb',
};

/**
 * 保存前的「这次改了什么」（票面第 2 项）：与当前生效版比，只列有变化的项；空白项移除旧值就是一行「移除」，不靠说明文字。
 * 比较的是将要送上去的内容（profileComparisonContentOf），来源单据与生效时间不在比较里、另起一句说。
 */
export function ChangePreview({
  comparison,
  current,
  nextRevision,
  effectiveFrom,
  timeZone,
  basis,
  baselineQualifier = '当前生效的',
}: {
  comparison: ProfileComparison;
  /** 拿来比的那一版。公司主体的表单比的总是当前生效版；往来单位没有生效版时比的是最新登记、尚未生效的那一版，由 baselineQualifier 说清。 */
  current: ProfileContent;
  nextRevision: string;
  /** datetime-local 原值，按操作者时区读；送出时才换 RFC 3339。 */
  effectiveFrom: string;
  timeZone: string;
  /** 分区保存时把将要送的来源单据也复述一遍——它多半是自动写的，人在确认前该看到。 */
  basis?: string;
  /** 「与……第 N 版相比」里版本前的那个限定词；不给就是「当前生效的」。 */
  baselineQualifier?: string;
}) {
  const changed = comparison.fields.filter((field) => field.kind !== 'unchanged');
  return (
    <div className="flex flex-col gap-3" aria-label="保存前差异预览">
      <div>
        <h3 className="type-section font-semibold text-idpxyz-textBright">这次改了什么</h3>
        <p className="mt-1 type-body leading-5 text-idpxyz-breadcrumb">
          与{baselineQualifier}{profileRevisionLabel(current.revision)}相比。确认后登记为第 {nextRevision.trim() || '?'} 版，{effectiveFrom.replace('T', ' ')}（{timeZone}）起生效。
          {basis !== undefined ? <>来源单据：<span className="font-mono text-idpxyz-text">{basis}</span>。</> : null}
        </p>
        {comparison.contactMatchingLimited ? (
          <p role="note" className="mt-1 type-body leading-5 text-idpxyz-breadcrumb">
            资料里没有联系人的稳定标识：无法唯一对应的联系人按移除和新增列出，不推测为同一人。
          </p>
        ) : null}
      </div>
      {changed.length === 0 ? (
        <p role="status" className="rounded-md border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2 type-body text-idpxyz-text">
          资料内容与{profileRevisionLabel(current.revision)}完全相同。确认后仍会登记为新的一版，只是来源单据与生效时间换成这一次的。
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-idpxyz-border">
          <table className="w-full min-w-[32rem] text-left type-body">
            <thead className="bg-idpxyz-sidebar text-idpxyz-breadcrumb">
              <tr>
                <th className="px-3 py-2 font-medium">项目</th>
                <th className="px-3 py-2 font-medium">{profileRevisionLabel(current.revision)}</th>
                <th className="px-3 py-2 font-medium">这一次</th>
              </tr>
            </thead>
            <tbody>
              {changed.map((field) => (
                <ChangeRow key={field.id} field={field} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** 一处改动的名字：联系人的带上是谁，别的就是那一格的名字。核对表与右栏的「本次修改」同一句。 */
export function changeLabelOf(field: ProfileFieldChange): string {
  return field.contactKey ? `${field.subject}${field.detail ? `（${field.detail}）` : ''} · ${field.field}` : field.field;
}

export function ChangeRow({ field }: { field: ProfileFieldChange }) {
  const label = changeLabelOf(field);
  return (
    <tr className="border-t border-idpxyz-border align-top">
      <td className="min-w-28 px-3 py-2">
        <span className={`mr-1.5 font-medium ${changeKindClasses[field.kind]}`}>{changeKindLabels[field.kind]}</span>
        <span className="text-idpxyz-text">{label}</span>
      </td>
      <td className={`max-w-64 whitespace-pre-wrap px-3 py-2 [overflow-wrap:anywhere] ${field.before ? 'line-through decoration-idpxyz-border text-idpxyz-breadcrumb' : 'text-idpxyz-breadcrumb'}`}>
        {field.before || '—'}
      </td>
      <td className={`max-w-64 whitespace-pre-wrap px-3 py-2 [overflow-wrap:anywhere] ${field.after ? 'font-medium text-idpxyz-text' : 'text-idpxyz-breadcrumb'}`}>
        {field.after || '—'}
      </td>
    </tr>
  );
}

/** 右栏「本次修改」最多列几处：这里是边改边看的提要，全表在保存前的核对那一步。 */
const liveChangeLimit = 12;

/**
 * 编辑态下对象页右栏的「本次修改」（只在宽屏上有）：边改边看已经动了哪几处、还差哪几格必填，不用等点了保存才知道。
 * 与保存前核对表读的是同一份比较，字也同一套（新增 / 修改 / 移除）。第一版没有上一版可比，只说还差什么。
 */
export function LiveChanges({
  comparison,
  missing,
}: {
  comparison: ProfileComparison | null;
  missing: readonly { path: string; label: string }[];
}) {
  const changed = comparison?.fields.filter((field) => field.kind !== 'unchanged') ?? [];
  return (
    <section className="rounded-lg border border-idpxyz-border bg-idpxyz-bg p-3" aria-label="本次修改">
      <h3 className="type-body font-semibold text-idpxyz-textBright">
        本次修改{changed.length ? <span className="ml-1.5 font-normal text-idpxyz-breadcrumb">{changed.length} 处</span> : null}
      </h3>
      <div className="mt-2 type-body leading-5 text-idpxyz-text">
        {comparison === null ? (
          <p className="text-idpxyz-breadcrumb">首次登记</p>
        ) : changed.length === 0 ? (
          <p className="text-idpxyz-breadcrumb">暂无修改</p>
        ) : (
          <ul className="space-y-1">
            {changed.slice(0, liveChangeLimit).map((field) => (
              <li key={field.id} className="break-words">
                <span className={`mr-1.5 font-medium ${changeKindClasses[field.kind]}`}>{changeKindLabels[field.kind]}</span>
                {changeLabelOf(field)}
              </li>
            ))}
            {changed.length > liveChangeLimit ? <li className="text-idpxyz-breadcrumb">另有 {changed.length - liveChangeLimit} 处，保存前的核对表里列全。</li> : null}
          </ul>
        )}
        {missing.length ? (
          <div className="mt-3 border-t border-idpxyz-border pt-2">
            <p className="font-medium text-idpxyz-text">待填写 {missing.length} 项</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-idpxyz-breadcrumb">
              {missing.map((field) => (
                <li key={field.path}>{field.label}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}
