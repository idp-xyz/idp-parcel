import { useState, type ReactNode } from 'react';
import { AlertTriangle, Ban, Copy, ExternalLink, MoreHorizontal, Pencil, X } from 'lucide-react';
import { Button, ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DropdownMenu, MenuItem, MenuSeparator } from '@idpxyz/ui-primitives';
import { statusToneBanner, statusToneText } from '../../components/status-tone';
import type { GroupLegalEntityRecord } from './api';
import { LegalEntityDeactivationDialog } from './LegalEntityDeactivationDialog';
import { LegalEntityRegistrationForm } from './LegalEntityRegistrationForm';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { identityMayBeDeactivated, identityTakesRevisions } from './identity-write-entries';
import { legalEntityNeedsAttention } from './legal-entity-list';
import { identityLayerAbsentNote, partyNameUnknownNote, profileRevisionLabel } from './presentation';
import { Instant, useCopyToClipboard } from './detail-primitives';
import { useMayWriteRegistry } from '../use-operator-grants';
import { StatusPill } from '../../components/StatusPill';
import { referencedCountNote, referencedCountText, type ProfileStatusCell } from './legal-entity-references';

// 责任法人头区的几件：停用与待补横幅、「更多」菜单，以及头区下那一行关键事实。工作台详情栏与对象页各摆一份同样的头区
// （票 group-legal-entities-uiux/09：同一法人两处结构一致），件只在这里写一遍，两处各自排版。不摆生命周期步进：状态药丸
// 已经说了在哪一格，停用另有横幅带时点，步进是第二遍（用户 2026-11-03 裁定，往来单位两页同）。

/** 首屏「开票资料」格：答到了用状态胶囊，还没读到显占位，读不到显「—」——判读在 profileStatusCellOf。 */
export function ProfileStatusValue({ cell }: { cell: ProfileStatusCell }) {
  if (cell.kind === 'pending') return <span className="text-idpxyz-breadcrumb">…</span>;
  if (cell.kind === 'unavailable') return <span className="text-idpxyz-breadcrumb">无法判断</span>;
  return <span title={cell.status.description}><StatusPill label={cell.status.label} tone={cell.status.tone} className="font-sans" /></span>;
}

/** 首屏「资料版本」格：这一刻生效的那一版的短写「第 N 版」（轴名由标签承担）；没有生效版本显「—」。 */
function ProfileVersionValue({ cell }: { cell: ProfileStatusCell }) {
  if (cell.kind === 'pending') return <span className="text-idpxyz-breadcrumb">…</span>;
  if (cell.kind === 'unavailable' || cell.effectiveRevision === undefined) return <span className="text-idpxyz-breadcrumb">—</span>;
  return <span className="tabular-nums">{profileRevisionLabel(cell.effectiveRevision)}</span>;
}

export interface LegalEntityHeaderFact {
  label: string;
  value: ReactNode;
  /** 悬停说明（口径）。 */
  title?: string;
}

/**
 * 头区下那一行关键事实（票 company-subject-ux/08 第 2 条），详情栏与对象页同一份：生效（已停用时多一格停用）、开票资料、
 * 资料版本、被引用。一个事实首屏只出现一处（票 group-legal-entities-uiux/06）：编码、注册地、注册号在 meta 行，名称是标题，
 * 身份版本只在「登记记录」签看。详情栏把它摆成 FactStrip inline，对象页接在模板 meta 行后面——模板在头区与签之间只留了
 * 指标卡那一格，一行小字只能走 meta。
 */
export function legalEntityHeaderFacts(
  row: GroupLegalEntityRecord,
  profileCell: ProfileStatusCell,
  referenced?: number | null,
): LegalEntityHeaderFact[] {
  return [
    { label: '生效', value: <Instant value={row.effectiveFrom} precision="day" /> },
    ...(row.deactivatedAt ? [{ label: '停用', value: <Instant value={row.deactivatedAt} precision="day" /> }] : []),
    { label: '开票资料', value: <ProfileStatusValue cell={profileCell} /> },
    { label: '资料版本', value: <ProfileVersionValue cell={profileCell} /> },
    // 整页详情的关联标签和右侧摘要已显示关联数。
    ...(referenced === undefined ? [] : [{ label: '关联记录', value: referencedCountText(referenced), title: referencedCountNote }]),
  ];
}

/** 这一行要不要摆横幅：停用了，或有待补。 */
export function legalEntityHasBanners(row: GroupLegalEntityRecord): boolean {
  return row.deactivatedAt !== undefined || legalEntityNeedsAttention(row);
}

/**
 * 停用与待补横幅。两件待补各报各的处置：身份层缺格登下一修订能补；参与方悬空是写入门失败留下的，登新修订补不上。
 * 横幅正文用正文色、语气只给描边与图标（理由在 components/status-tone.ts）。
 */
export function LegalEntityBanners({ row }: { row: GroupLegalEntityRecord }) {
  const lacking = legalEntityNeedsAttention(row);
  return (
    <>
      {row.deactivatedAt && (
        <div className={`flex items-center gap-2 rounded border px-2.5 py-1.5 type-body ${statusToneBanner.danger}`}>
          <Ban className={`h-3.5 w-3.5 shrink-0 ${statusToneText.danger}`} aria-hidden="true" />
          <span>
            自 <Instant value={row.deactivatedAt} /> 起停用，不能再用于签约或开票。
          </span>
        </div>
      )}
      {lacking && !row.identityLayerRegistered && (
        <div className={`flex items-center gap-2 rounded border px-2.5 py-1.5 type-body ${statusToneBanner.warning}`}>
          <AlertTriangle className={`h-3.5 w-3.5 shrink-0 ${statusToneText.warning}`} aria-hidden="true" />
          <span>待补：注册地与注册号{identityLayerAbsentNote}。请由配置员在「更多动作」中选择「补登主体信息」补齐。</span>
        </div>
      )}
      {lacking && !row.partyNameKnown && (
        <div className={`flex items-center gap-2 rounded border px-2.5 py-1.5 type-body ${statusToneBanner.warning}`}>
          <AlertTriangle className={`h-3.5 w-3.5 shrink-0 ${statusToneText.warning}`} aria-hidden="true" />
          <span>
            {partyNameUnknownNote}（{row.partyId}）。请核对往来单位档案。
          </span>
        </div>
      )}
    </>
  );
}

/** 更正（没登过的是补登）注册地与注册号。`row` 要是打开那一刻的那一行：填到一半列表重读，表单对着的仍是它。 */
export function LegalEntityCorrectionDialog({ row, onClose, onChanged }: { row: GroupLegalEntityRecord; onClose: () => void; onChanged?: () => void }) {
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const requestClose = () => {
    if (busy) return;
    if (dirty) setLeaving(true);
    else onClose();
  };
  return (
    <Dialog open onOpenChange={open => { if (!open) requestClose(); }}>
      <DialogContent size="xl" className="flex max-h-[92vh] flex-col overflow-hidden">
        <DialogHeader>
          <div><DialogTitle>{row.identityLayerRegistered ? '更正主体信息' : '补登主体信息'}</DialogTitle>
            <DialogDescription>保留公司编码和关联档案，登记新版本。</DialogDescription></div>
          <Button size="icon" variant="ghost" aria-label="关闭更正" disabled={busy} onClick={requestClose}><X className="h-4 w-4" /></Button>
        </DialogHeader>
        <LegalEntityRegistrationForm original={row} onCancel={requestClose} onUnsavedChange={setDirty}
          onBusyChange={setBusy} onRegistered={() => { onClose(); onChanged?.(); }} />
        <ConfirmDialog renderFooter={confirmDialogFooter} open={leaving} tone="warning" title="放弃本次修改？"
          message="本次修改尚未保存。" confirmLabel="放弃修改" cancelLabel="继续填写"
          onCancel={() => setLeaving(false)} onConfirm={() => { setLeaving(false); onClose(); }} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * 「更多」菜单。动作只摆本产品真有的：停用开本页的对话框（LegalEntityDeactivationDialog，票 company-subject-ux/03），
 * 不再把人送去往来单位页——那一页的停用表单照旧是业务参与方与客户账户的停用入口。「在新标签打开对象页」只在详情栏里有
 * ——对象页自己就是那张标签。
 *
 * 对话框的开关由菜单自己记：对象页与详情栏各摆一份菜单，两处都要同一个对话框，记在这里就不用两边各写一遍。
 */
export function LegalEntityMoreMenu({
  row,
  onOpenObjectPage,
  onChanged,
}: {
  row: GroupLegalEntityRecord;
  onOpenObjectPage?: () => void;
  /** 停用落册后回调；页面借它重取法人册让「已停用」立刻可见（对象页是 retry，详情栏经列表页传进来）。 */
  onChanged?: () => void;
}) {
  const copy = useCopyToClipboard();
  // 没有登记册配置写授予的操作者不摆登记与发布入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const mayWrite = useMayWriteRegistry();
  const [deactivating, setDeactivating] = useState(false);
  const [correcting, setCorrecting] = useState<GroupLegalEntityRecord | null>(null);
  // 已经登过停用的不摆这一项（identity-write-entries.ts 的 identityMayBeDeactivated）；分隔线只为它画，一并不摆。
  const canDeactivate = mayWrite && identityMayBeDeactivated(row);
  return (
    <>
      <DropdownMenu
        align="right"
        trigger={
          <Button variant="outline" size="sm" className="px-2 text-idpxyz-breadcrumb" aria-label="更多动作">
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </Button>
        }
      >
        {onOpenObjectPage ? (
          <MenuItem onSelect={onOpenObjectPage}>
            <ExternalLink className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
            在新标签打开对象页
          </MenuItem>
        ) : null}
        <MenuItem onSelect={() => copy('编码', row.legalEntityId)}>
          <Copy className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
          复制编码
        </MenuItem>
        {mayWrite && identityTakesRevisions(row) && (
          <MenuItem onSelect={() => setCorrecting(row)}>
            <Pencil className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
            {row.identityLayerRegistered ? '更正主体信息' : '补登主体信息'}
          </MenuItem>
        )}
        {canDeactivate ? <MenuSeparator /> : null}
        {/* 菜单上点名的是这家公司本身，不是它所钉的业务参与方——后者是另一个身份，停错了收不回；对话框把种类与对象锁死。 */}
        {canDeactivate ? (
          <MenuItem onSelect={() => setDeactivating(true)}>
            <Ban className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
            停用公司主体…
          </MenuItem>
        ) : null}
      </DropdownMenu>
      {mayWrite && correcting && correcting.legalEntityId === row.legalEntityId && (
        <LegalEntityCorrectionDialog row={correcting} onClose={() => setCorrecting(null)} onChanged={onChanged} />
      )}
      {canDeactivate && deactivating ? (
        <LegalEntityDeactivationDialog
          row={row}
          open={deactivating}
          onOpenChange={setDeactivating}
          onDeactivated={() => onChanged?.()}
        />
      ) : null}
    </>
  );
}
