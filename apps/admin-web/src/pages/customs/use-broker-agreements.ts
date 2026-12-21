import { useAnswer } from '../../query/answers';
import { useMemo } from 'react';
import { listSupplierAgreements } from '../party/api';
import { useCommercialNameDirectory } from '../party/RefLink';
import { partyNameOf } from '../party/ref-links';
import { brokerAgreementChoices, type BrokerAgreementChoice } from './declaration-handling';
import { everyPage } from './every-page';

/**
 * 「由谁报关」可选的那几份供应商协议，读到末页。null 是还没读回或读不到（只做关务的人可能没有查看商业资料的授予）：那时只能选
 * 本公司自己报，已经写过的照显协议标识。
 */
export function useBrokerAgreements(): readonly BrokerAgreementChoice[] | null {
  const names = useCommercialNameDirectory();
  const { answer } = useAnswer(['party', 'broker-agreements'], () =>
    everyPage(after => listSupplierAgreements({ pageSize: 200 }, after), body => body.agreements));
  const agreements = answer?.kind === 'outcome' ? answer.body : null;
  return useMemo(() => (agreements === null ? null : brokerAgreementChoices(agreements, (id) => partyNameOf(names, id))), [agreements, names]);
}
