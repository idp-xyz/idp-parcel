import { useEffect, useState } from 'react';
import { hashQueryValue } from '../../templates/address-query';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { listGroupLegalEntities } from '../party/api';
import { LEDGER_ENTITY_PARAM } from './ledger-books-address';

export interface LedgerEntity {
  id: string;
  name: string;
}

/** 在用的公司主体，连同此刻看的那一家：地址上点名的优先，只有一家时就是它。entities 为 null 是还在读。 */
export function useLedgerEntities(): { entities: LedgerEntity[] | null; failed: boolean; entity: string; choose: (id: string) => void } {
  const [entities, setEntities] = useState<LedgerEntity[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [asked, setAsked] = useState(() => hashQueryValue(window.location.hash, LEDGER_ENTITY_PARAM) ?? '');
  useOwnAddressChange(() => {
    const named = hashQueryValue(window.location.hash, LEDGER_ENTITY_PARAM);
    if (named) setAsked(named);
  });
  useEffect(() => {
    let cancelled = false;
    void listGroupLegalEntities().then((answer) => {
      if (cancelled) return;
      setFailed(answer.kind !== 'outcome');
      setEntities(
        answer.kind === 'outcome'
          ? answer.body.entities.filter((row) => row.deactivatedAt === undefined).map((row) => ({ id: row.legalEntityId, name: row.partyName ?? row.legalEntityId }))
          : [],
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const known = entities?.some((row) => row.id === asked) ?? false;
  const entity = known ? asked : entities?.length === 1 ? (entities[0]?.id ?? '') : '';
  return { entities, failed, entity, choose: setAsked };
}
