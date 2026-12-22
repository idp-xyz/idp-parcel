import type { ReactNode } from 'react';
import { FileText } from 'lucide-react';
import { RecordDetailHeader } from '../../templates/RecordDetail';
import { useTabViewState } from '../../templates/workspace-view-state';
import { CopyAside, Fact, RefText } from './detail-primitives';
import { keepSupplierAgreementsReturn } from './supplier-agreements-address';
import type { VersionObjectAddress } from './version-object-address';
import { agreementDetailHash, agreementDetailKey, agreementSection, type AgreementSection, type ReviewOrigin } from './agreement-detail-view';

export function useAgreementNavigation(
  record: VersionObjectAddress,
  standalone: boolean,
  section?: string,
  review?: ReviewOrigin,
  compare?: string,
) {
  const key = agreementDetailKey(record) + (review ? '.review' : '');
  const [saved, save] = useTabViewState<AgreementSection>(key + '.section', 'summary');
  const active = agreementSection(section ?? '') ?? agreementSection(saved) ?? 'summary';
  const change = (next: AgreementSection) => {
    save(next);
    if (standalone) window.location.replace(keepSupplierAgreementsReturn(agreementDetailHash(record, next, review, compare)));
  };
  const open = () => {
    window.location.hash = agreementDetailHash(record, active, review, compare);
  };
  return { key, active, change, open };
}

export function AgreementHeader({
  record,
  title,
  contract,
  status,
  actions,
  meta,
  onClose,
  open,
  standalone,
}: {
  record: VersionObjectAddress;
  title: string;
  contract?: string;
  status: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  onClose: () => void;
  open: () => void;
  standalone: boolean;
}) {
  return (
    <RecordDetailHeader
      {...(standalone ? { onBack: onClose } : { onOpen: open, onClose })}
      mark={
        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-idpxyz-border bg-idpxyz-editor text-idpxyz-accent">
          <FileText aria-hidden size={16} />
        </span>
      }
      title={
        <span title={title}>
          <CopyAside value={title} name="协议名称" reserveIcon>
            <span className="inline-block max-w-full truncate align-top">{title}</span>
          </CopyAside>
        </span>
      }
      status={status}
      actions={actions}
      meta={
        <>
          <Fact inline label="编号">
            <RefText value={record.objectId} name="协议编号" />
          </Fact>
          <Fact inline label="版本">
            {record.version}
          </Fact>
          {contract ? (
            <Fact inline label="外部合同号">
              <RefText value={contract} name="外部合同号" />
            </Fact>
          ) : null}
          {meta}
        </>
      }
    />
  );
}
