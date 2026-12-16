import { useEffect, useMemo, useState } from 'react';
import { listSupplierAgreements, type SupplierAgreementRecord } from '../party/api';
import { useCommercialNameDirectory } from '../party/RefLink';
import { partyNameOf } from '../party/ref-links';
import { brokerAgreementChoices, type BrokerAgreementChoice } from './declaration-handling';
import { everyPage } from './every-page';

/**
 * 「由谁报关」可选的那几份供应商协议，读到末页。null 是还没读回或读不到（只做关务的人可能没有查看商业资料的授予）：那时只能选
 * 本公司自己报，已经写过的照显协议标识。
 */
export function useBrokerAgreements(): readonly BrokerAgreementChoice[] | null {
  const [agreements, setAgreements] = useState<readonly SupplierAgreementRecord[] | null>(null);
  const names = useCommercialNameDirectory();
  useEffect(() => {
    let cancelled = false;
    void everyPage((after) => listSupplierAgreements({ pageSize: 200 }, after), (body) => body.agreements).then((answer) => {
      if (!cancelled && answer.kind === 'outcome') setAgreements(answer.body);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return useMemo(() => (agreements === null ? null : brokerAgreementChoices(agreements, (id) => partyNameOf(names, id))), [agreements, names]);
}
