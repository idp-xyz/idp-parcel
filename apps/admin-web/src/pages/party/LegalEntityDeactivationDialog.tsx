import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { useState } from 'react';
import { commercialPolicyConditions, listCommercialPolicyPage, listSupplierAgreements, type GroupLegalEntityRecord } from './api';
import { collectPages } from './legal-entity-intake';
import { useIntakeRead } from './legal-entity-intake-reads';
import { policyPeriods, inUseCount, supplierAgreementsOfLegalEntity } from './legal-entity-references';
import { focusDeactivationBasis, IdentityDeactivationForm } from './IdentityDeactivationForm';
import { nounOf } from '../../vocabulary/objects';

/**
 * 公司主体页的停用对话框（票 company-subject-ux/03）：停用留在这家公司自己的页上，不再把人送去往来单位页的停用表单。
 * 表单还是 IdentityDeactivationForm 那一份（写口不变，仍是 `/commercial-party-identity-deactivations` 一个命令带种类），
 * 只是把种类与对象锁死——开在谁的页上就停谁，停错一个收不回。标题带公司名，让人在按下之前再认一眼。
 *
 * 内容随对话框关闭卸载（Radix 默认），下次打开草稿从头起：停用不是会反复填的表单，留着上一次填了一半的时间只会误导。
 */
export function LegalEntityDeactivationDialog({
  row,
  open,
  onOpenChange,
  onDeactivated,
}: {
  row: GroupLegalEntityRecord;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 登记册答 `DEACTIVATED` 后回调；对话框已先关掉，页面借它重取列表让「已停用」立刻可见。 */
  onDeactivated: () => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const counts = useIntakeRead(readImpact, row.legalEntityId, refresh, 0, open);
  const name = row.partyNameKnown && row.partyName ? row.partyName : row.legalEntityId;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="max-h-[85vh] overflow-y-auto" onOpenAutoFocus={focusDeactivationBasis}>
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>
              停用{nounOf('companyEntity')} {name}
            </DialogTitle>
            <DialogDescription className="mt-1">
              停用后不可撤回。该主体将无法用于新签约和开票，历史单据保留。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody>
          <DeactivationImpact id={row.legalEntityId} counts={counts} retry={() => setRefresh((value) => value + 1)} />
          <IdentityDeactivationForm
            company={row}
            checkingImpact={counts === undefined}
            key={row.legalEntityId}
            parties={null}
            locked={{ kind: 'LEGAL_ENTITY', id: row.legalEntityId }}
            // 确认框里只说「公司主体」：词表的「责任法人」只在解释概念时出现（spec 统一用语）。
            subjectLabel={nounOf('companyEntity')}
            onDeactivated={() => {
              onOpenChange(false);
              onDeactivated();
            }}
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

async function readImpact(id: string) {
  const counts = await Promise.all(
    (['SETTLEMENT_POLICY', 'CREDIT_POLICY', 'ACCEPTANCE_RULE_PACKAGE'] as const).map(async (kind) => {
      const conditions = commercialPolicyConditions(kind, { pageSize: 200 });
      const rows = await collectPages(
        (after) => listCommercialPolicyPage(conditions, after),
        (body) =>
          body.kind === kind
            ? body.policies.map(({ legalEntity, effectiveStartsAt, effectiveEndsAt }) => ({
                legalEntity,
                effectiveStartsAt,
                effectiveEndsAt,
              }))
            : null,
      );
      return rows === null
        ? null
        : policyPeriods(
            rows.filter((row) => row.legalEntity === id),
            Date.now(),
          );
    }),
  );
  const agreements = await collectPages(
    (after) => listSupplierAgreements({ pageSize: 200 }, after),
    (body) => body.agreements,
  );
  const related = agreements && supplierAgreementsOfLegalEntity(id, agreements);
  return [related ? related.length + ' 版，当前生效 ' + inUseCount(related) + ' 版' : null, ...counts];
}

function DeactivationImpact({
  id,
  counts,
  retry,
}: {
  id: string;
  counts: Awaited<ReturnType<typeof readImpact>> | null | undefined;
  retry: () => void;
}) {
  return (
    <section className="mb-4 rounded border border-idpxyz-border bg-idpxyz-editor p-3 type-body">
      <h3 className="font-semibold">停用前核对关联业务 · {id}</h3>
      <div className="my-2 grid gap-2 sm:grid-cols-2">
        {['供应商协议', '结算政策', '信用政策', '接单规则包'].map((name, index) => (
          <p key={name}>
            {name}　{counts === undefined ? '核对中…' : (counts?.[index] ?? '未能读取')}
          </p>
        ))}
      </div>
      <p className="text-idpxyz-breadcrumb">请确认在用业务已安排接替主体。</p>
      {(counts === null || counts?.includes(null)) && (
        <p role="alert">
          部分关联未能核实，请先核对相关业务。　
          <button className="text-idpxyz-accent" onClick={retry}>
            重新核对
          </button>
        </p>
      )}
    </section>
  );
}
