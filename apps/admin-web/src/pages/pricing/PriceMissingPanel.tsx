import { useState } from 'react';
import { FilePlus2 } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { DetailRow } from '../party/detail-primitives';
import { linkClass, Sheet } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { hashWithQueryValue } from '../../templates/address-query';
import type { PriceCardRecord } from './api';
import type { PlanGroup, PlanLine } from './price-book';
import { cardKey } from './price-rows';
import { missingWord, sideNames } from './PriceTree';

/** 协议或合同已经写了、册上还没有的一张：谁在等它，和三种录法。 */
export function PriceMissingPanel({
  line,
  group,
  cards,
  scopeName,
  mayWrite,
  seesDrafts,
  onFill,
  onImport,
  onLike,
  onClose,
}: {
  line: PlanLine;
  group?: PlanGroup;
  cards: readonly PriceCardRecord[];
  scopeName: (scope: string) => string;
  mayWrite: boolean;
  /** 录了没发布的看得到看不到。 */
  seesDrafts: boolean;
  onFill: () => void;
  onImport: () => void;
  onLike: (card: PriceCardRecord) => void;
  onClose: () => void;
}) {
  const [like, setLike] = useState('');
  // 同一方向的多半只差几个数，排前面。
  const choices = [...cards].sort((a, b) => Number(b.direction === line.side) - Number(a.direction === line.side) || a.planId.localeCompare(b.planId, 'zh-CN', { numeric: true }));
  const chosen = choices.find((c) => cardKey(c) === like);
  const scopes = [...new Set(line.users.map((u) => u.agreement.agreementScope ?? u.agreement.scope))];
  return (
    <Sheet
      icon={FilePlus2}
      title={line.planId || '还没有售价卡'}
      intro={
        <span className="flex flex-wrap items-center gap-2">
          {sideNames[line.side]}
          <StatusPill label={missingWord(seesDrafts)} tone="warn" />
        </span>
      }
      onClose={onClose}
    >
      <div className="space-y-5 pb-5">
        <p className="type-body text-idpxyz-text">{line.planId ? `协议里写了按这个编号算成本，可是价卡${missingWord(seesDrafts)}，走这份协议的单算不出成本。` : '合同写明按这个业务范围取价，可是这里还没有售价卡，客户的单算不出价。'}</p>
        <dl className="rounded-lg border border-idpxyz-border px-3" aria-label="谁在等它">
          <DetailRow label="业务范围">{(line.planId ? scopes : [line.scope]).map(scopeName).join('、')}</DetailRow>
          {line.users.map(({ agreement, pin }) => (
            <DetailRow key={agreement.objectId + agreement.version} label="供应商协议">
              <a className={linkClass} href={hashWithQueryValue('#/supplier-workspace', 'q', agreement.objectId)}>
                {agreement.profile?.name || agreement.objectId}
              </a>
              <span className="block type-caption text-idpxyz-breadcrumb">{pin ? `锁定 ${pin}，要登这一版；导入的 Excel 里版本也写 ${pin}` : '跟着价卡调价'}</span>
            </DetailRow>
          ))}
          {group?.contracts.map((c) => (
            <DetailRow key={c.objectId + c.version} label="客户合同">
              <a className={linkClass} href={hashWithQueryValue('#/party-contracts', 'q', c.objectId)}>
                {c.objectId} {c.version}
              </a>
            </DetailRow>
          ))}
        </dl>
        {scopes.length > 1 ? <p className="type-body text-[color:var(--ds-status-warning-fg)]">几份协议的业务范围不一样，而一版价卡只管一个范围：先登一个范围的，另一份协议换一个价卡编号。</p> : null}
        {mayWrite && choices.length ? (
          <section aria-label="照已有的一张录" className="space-y-2">
            <h3 className="type-value font-medium text-idpxyz-textBright">照已有的一张录</h3>
            <p className="type-body text-idpxyz-breadcrumb">把那一张的收费内容带过来，编号和范围换成这里的，只改不一样的地方。</p>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <SearchableSelect ariaLabel="照哪一张录" options={choices.map((c) => ({ value: cardKey(c), label: `${c.planId} ${c.planVersion} · ${scopeName(c.scope)}` }))} value={like} onChange={setLike} />
              </div>
              <Button type="button" variant="outline" size="sm" disabled={!chosen} onClick={() => onLike(chosen!)}>
                带过来改
              </Button>
            </div>
          </section>
        ) : null}
        {mayWrite ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onImport}>
              导入 Excel
            </Button>
            <Button type="button" variant="default" size="sm" className={primaryActionClass} onClick={onFill}>
              逐项录入
            </Button>
          </div>
        ) : (
          <p className="type-body text-idpxyz-breadcrumb">等有价卡维护权限的同事录入。</p>
        )}
      </div>
    </Sheet>
  );
}
