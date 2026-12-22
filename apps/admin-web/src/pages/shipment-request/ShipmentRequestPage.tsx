import { useState } from 'react';
import { EntryHiddenNote, entryHiddenGrantFor } from '../../components/registration';
import { groupedHiddenHints } from '../operator-grants';
import { useHeldGrants } from '../use-operator-grants';
import { onBehalfSubmissionPath, onBehalfWithdrawalPath } from './api';
import { SubmitShipmentRequestPage } from './SubmitShipmentRequestPage';
import { WithdrawShipmentRequestPage } from './WithdrawShipmentRequestPage';

const views = [
  { id: 'submit', label: '新建运单', endpoint: onBehalfSubmissionPath },
  { id: 'withdraw', label: '撤回运单', endpoint: onBehalfWithdrawalPath },
] as const;

// 单导航位入口:提交与撤回是同一份委托生命周期上相邻的两个客户动作,共用一个
// 页面位并在页内切换。导航接线归装配侧;若那边更愿意给两个导航位,直接改用
// 本目录分别导出的两个页面组件即可,本组件不是必经之路。
//
// 过不了授予的那一个不摆签头,旁边说谁能用(口径同 MultiRegistrationPanel):摆着点进去也只有一句说明。
export function ShipmentRequestPage() {
  const [view, setView] = useState<'submit' | 'withdraw'>('submit');
  const held = useHeldGrants();
  const entries = views.map((entry) => ({ ...entry, grant: entryHiddenGrantFor(held, entry.endpoint) }));
  const shown = entries.filter((entry) => entry.grant === null);
  const hints = groupedHiddenHints(entries.flatMap((entry) => (entry.grant === null ? [] : [{ action: entry.label, grant: entry.grant }])));
  if (shown.length === 0) return <EntryHiddenNote title="这一页没有你能办的事" hints={hints} />;
  const active = (shown.find((entry) => entry.id === view) ?? shown[0]).id;

  const tabClass = (selected: boolean) =>
    `px-3 py-1.5 type-value rounded border ${
      selected
        ? 'border-idpxyz-accent text-idpxyz-accent'
        : 'border-idpxyz-border text-idpxyz-textMuted hover:bg-idpxyz-hover'
    }`;

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className="shrink-0 flex flex-wrap items-center gap-2 px-6 pt-4">
        {shown.map((entry) => (
          <button key={entry.id} type="button" className={tabClass(entry.id === active)} onClick={() => setView(entry.id)}>
            {entry.label}
          </button>
        ))}
        {hints.map((hint) => (
          <span key={hint} className="type-caption text-idpxyz-breadcrumb">{hint}</span>
        ))}
      </div>
      {active === 'submit' ? <SubmitShipmentRequestPage /> : <WithdrawShipmentRequestPage />}
    </div>
  );
}
