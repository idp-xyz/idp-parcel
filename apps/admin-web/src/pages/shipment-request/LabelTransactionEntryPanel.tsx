import { useEffect, useState } from 'react';
import { MultiRegistrationPanel } from '../../components/registration';
import type { GuidedFormSeed } from '../../components/guided-form/guided-forms';
import { entryLinkPrefill } from '../../templates/entry-link';
import type { EntryLinkState } from '../../templates/use-entry-link';
import { listProductChannelMappings, type ProductChannelMappingRecord } from '../party/api';
import { labelTransactionEntryProblemNote, labelTransactionEntryTargets } from './label-transaction-entry';
import {
  LINKED_PRODUCT_KEY,
  SELECTED_ESTABLISHMENT_TARGET_ID,
  mappingNoteOf,
  mappingsInForceFor,
  selectedEstablishmentPrefill,
  targetsWithMappingChoices,
} from './selected-label-link';

interface LinkedSeed extends GuidedFormSeed {
  product: string;
  /** 读回的此刻生效映射；读不到是 null。只对择优那一口有意义。 */
  mappings: ProductChannelMappingRecord[] | null;
}

/**
 * 面单交易页的经办签。运单详情的「出面单」送来表单链接时，切到择优那一口、带上包裹与商业范围，再按服务产品读映射：
 * 映射读回之前不落预填，免得先落一份没有映射的、再落一份有映射的，把人在中间改过的格冲掉。
 */
export function LabelTransactionEntryPanel({ entry }: { entry: EntryLinkState }) {
  const [seed, setSeed] = useState<LinkedSeed | null>(null);
  useEffect(() => {
    const link = entry.link;
    const target = labelTransactionEntryTargets.find((candidate) => candidate.id === link?.targetId);
    if (!link || !target?.form) return;
    const base = entryLinkPrefill(target.form.fields, link.values);
    const linked = link.values[LINKED_PRODUCT_KEY];
    const product = typeof linked === 'string' ? linked : '';
    const apply = (mappings: ProductChannelMappingRecord[] | null) =>
      setSeed((current) => ({
        targetId: target.id,
        values: selectedEstablishmentPrefill(base, mappings ?? []),
        nonce: (current?.nonce ?? 0) + 1,
        product,
        mappings,
      }));
    if (target.id !== SELECTED_ESTABLISHMENT_TARGET_ID || product === '') {
      apply(null);
      return;
    }
    let live = true;
    void listProductChannelMappings({ q: product, pageSize: 100 }).then((answer) => {
      if (live) apply(answer.kind === 'outcome' ? mappingsInForceFor(product, answer.body.mappings, new Date()) : null);
    });
    return () => {
      live = false;
    };
  }, [entry.nonce]);

  return (
    <MultiRegistrationPanel
      moduleId="label-transactions"
      targets={targetsWithMappingChoices(labelTransactionEntryTargets, seed?.mappings ?? [])}
      problemNote={labelTransactionEntryProblemNote}
      seedTargetId={seed?.targetId}
      prefillByTarget={seed ? { [seed.targetId]: seed.values } : undefined}
      pickNonce={seed?.nonce ?? 0}
      aboveForm={(targetId) =>
        seed && targetId === SELECTED_ESTABLISHMENT_TARGET_ID && seed.targetId === targetId ? (
          <p className="px-4 pt-3 type-caption text-idpxyz-textMuted">{mappingNoteOf(seed.product, seed.mappings)}</p>
        ) : null
      }
    />
  );
}
