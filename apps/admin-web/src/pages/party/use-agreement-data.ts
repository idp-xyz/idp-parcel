import { useMemo } from 'react';
import { listBusinessParties, listGroupLegalEntities, listPartyRelationships } from './api';
import { useLoaded } from './PublicationFormFields';
import { readWholeRegister, everyPriceCard } from './whole-register';
import { pricingAnswersDomain } from '../pricing/pricing-writes';

export const everyLegalEntity = () =>
  readWholeRegister(
    (after) => listGroupLegalEntities({ pageSize: 200 }, after),
    (b) => b.entities,
  );
export const everyParty = () =>
  readWholeRegister(
    (after) => listBusinessParties({ pageSize: 200 }, after),
    (b) => b.parties,
  );
export const everyRelationship = () =>
  readWholeRegister(
    (after) => listPartyRelationships({ pageSize: 200 }, after),
    (b) => b.relationships,
  );

export function useAgreementData() {
  const e = useLoaded(everyLegalEntity, { fresh: true });
  const p = useLoaded(everyParty, { fresh: true });
  const r = useLoaded(everyRelationship, { fresh: true });
  const cards = useLoaded(everyPriceCard, { domain: pricingAnswersDomain, fresh: true });
  const directory = useMemo(
    () =>
      e?.kind === 'outcome' && p?.kind === 'outcome' && r?.kind === 'outcome' ? { entities: e.body, parties: p.body, relations: r.body } : null,
    [e, p, r],
  );
  return { directory, loading: !e || !p || !r, cards: cards?.kind === 'outcome' ? cards.body : null };
}
