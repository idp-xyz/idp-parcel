import { useCallback, useEffect, useState } from 'react';
import type { GroupLegalEntityRecord, LegalEntityProfileContent as ProfileContent } from './api';
import { listGroupLegalEntities } from './api';
import { logoDataUrl } from './company-logo';
import { useCurrentLegalEntityProfile } from './CurrentLegalEntityProfile';
import { objectHash } from './group-legal-entities-address';
import { groupedAmount } from './legal-entity-profile';
import { legalEntityReadVersion } from './legal-entity-reads';
import { ProfileReadoutField, ProfileReadoutGrid } from './LegalEntityProfileReadout';
import { useLoaded } from './PublicationFormFields';
import { CurrencyLabel } from '../refdata-labels';

const linkClass = 'text-idpxyz-accent underline-offset-2 hover:underline';

/**
 * 「公司概况」卡的卡体：法律形式、成立日期、注册资本、上级公司，登了标志的在右侧摆标志。给了 legalEntityId（读的是此刻的
 * 当前资料）才列下属公司——下属关系是别家公司此刻的资料说的，按日期查旧版时列出来的会是今天的下属，对不上那一天。
 */
export function LegalEntityCompanyReadout({ content, legalEntityId }: { content?: ProfileContent; legalEntityId?: string }) {
  const entities = useLoaded(listGroupLegalEntities);
  const rows = entities?.kind === 'outcome' ? entities.body.entities : [];
  const facts = content?.companyFacts;
  const capital = facts?.registeredCapital;
  // 一格都没登：说一句话，不摆四行「—」——这张卡排在最前，四个空格会是进详情看到的第一样东西。下属公司照列（别家可以先挂过来）。
  if (!facts && !content?.logo) {
    return (
      <>
        <p className="type-value leading-6 text-idpxyz-breadcrumb">暂无公司概况</p>
        {legalEntityId ? (
          <ProfileReadoutGrid>
            <Subsidiaries parentId={legalEntityId} rows={rows} />
          </ProfileReadoutGrid>
        ) : null}
      </>
    );
  }
  return (
    <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-[18rem]">
        <ProfileReadoutGrid>
          <ProfileReadoutField label="常用名" value={facts?.commonName} />
          <ProfileReadoutField label="英文名称" value={facts?.englishName} />
          <ProfileReadoutField label="法律形式" value={facts?.legalForm} />
          <ProfileReadoutField label="成立日期" value={facts?.incorporationDate} />
          <ProfileReadoutField
            label="注册资本"
            value={
              capital ? (
                <>
                  <span className="font-mono type-body tabular-nums">{groupedAmount(capital.amount)}</span> <CurrencyLabel code={capital.currency} />
                </>
              ) : undefined
            }
          />
          <ProfileReadoutField
            label="上级公司"
            value={facts?.parentLegalEntityId ? <LegalEntityLink legalEntityId={facts.parentLegalEntityId} rows={rows} /> : undefined}
          />
          {legalEntityId ? <Subsidiaries parentId={legalEntityId} rows={rows} /> : null}
        </ProfileReadoutGrid>
      </div>
      {content?.logo ? (
        <div className="flex h-16 w-32 shrink-0 items-center justify-center overflow-hidden rounded-md border border-idpxyz-border bg-white p-1.5">
          <img src={logoDataUrl(content.logo)} alt="公司标志" className="max-h-full max-w-full object-contain" />
        </div>
      ) : null}
    </div>
  );
}

/** 一家公司主体的名字，点了去它的对象页；清单里查不到名字的显编码。 */
function LegalEntityLink({ legalEntityId, rows }: { legalEntityId: string; rows: readonly GroupLegalEntityRecord[] }) {
  const name = rows.find((row) => row.legalEntityId === legalEntityId)?.partyName;
  return (
    <a href={objectHash(legalEntityId)} className={linkClass} title={legalEntityId}>
      {name ?? legalEntityId}
    </a>
  );
}

/**
 * 下属公司：此刻的当前资料里把上级填成这一家的那些公司。没有专门的读口——逐家读它们的当前资料，与列表「资料状态」那一列
 * 是同一把缓存键，从列表点进来时这些答案已经在手。一家都没有就整格不画。
 */
function Subsidiaries({ parentId, rows }: { parentId: string; rows: readonly GroupLegalEntityRecord[] }) {
  const [children, setChildren] = useState<Record<string, boolean>>({});
  const report = useCallback((legalEntityId: string, isChild: boolean) => {
    setChildren((current) => (current[legalEntityId] === isChild ? current : { ...current, [legalEntityId]: isChild }));
  }, []);
  const others = rows.filter((row) => row.legalEntityId !== parentId && row.status !== 'DEACTIVATED');
  const found = others.filter((row) => children[row.legalEntityId]);
  return (
    <>
      {others.map((row) => (
        <SubsidiaryProbe key={row.legalEntityId} row={row} parentId={parentId} report={report} />
      ))}
      {found.length > 0 ? (
        <ProfileReadoutField
          label="下属公司"
          wide
          value={
            <span className="flex flex-wrap gap-x-3 gap-y-0.5">
              {found.map((row) => (
                <LegalEntityLink key={row.legalEntityId} legalEntityId={row.legalEntityId} rows={rows} />
              ))}
            </span>
          }
        />
      ) : null}
    </>
  );
}

function SubsidiaryProbe({
  row,
  parentId,
  report,
}: {
  row: GroupLegalEntityRecord;
  parentId: string;
  report: (legalEntityId: string, isChild: boolean) => void;
}) {
  const { answer } = useCurrentLegalEntityProfile(row.legalEntityId, legalEntityReadVersion(row));
  const isChild = answer?.kind === 'outcome' && answer.body.effectiveRevision?.companyFacts?.parentLegalEntityId === parentId;
  useEffect(() => report(row.legalEntityId, isChild), [report, row.legalEntityId, isChild]);
  return null;
}
