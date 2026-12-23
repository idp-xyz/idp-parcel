import { useEffect, useState } from 'react';
import { field } from '../card-form/fields';
import { zoneTablesHash } from '../price-card-address';
import { catalogueChoices, listReferenceCatalogues, type CatalogueChoice, type ReferenceCatalogueRecord } from '../reference-catalogues';
import { SectionTitle, TextField, hintClass } from './controls';
import { useEditor } from './EditorContext';

const zoneListId = 'price-card-zone-catalogues';
const exchangeListId = 'price-card-exchange-rate-series';
const remoteListId = 'price-card-remote-tier-catalogues';

/** 已登记的分区表与偏远档位表。null 是还在读；读不到不挡填写，退回手填目录标识。 */
function useRegisteredCatalogues(): ReferenceCatalogueRecord[] | 'unavailable' | null {
  const [catalogues, setCatalogues] = useState<ReferenceCatalogueRecord[] | 'unavailable' | null>(null);
  useEffect(() => {
    let live = true;
    void listReferenceCatalogues().then((answer) => {
      if (!live) return;
      setCatalogues(answer.kind === 'outcome' ? answer.body.catalogues : 'unavailable');
    });
    return () => {
      live = false;
    };
  }, []);
  return catalogues;
}

function catalogueHint(catalogues: ReferenceCatalogueRecord[] | 'unavailable' | null): string {
  if (catalogues === null) return '正在读已登记的分区表与偏远档位表…';
  if (catalogues === 'unavailable') return '已登记的目录读不到，请直接填目录标识。';
  if (catalogues.length === 0) return '还没有登记任何分区表或偏远档位表：要按收件邮编查分区或档位，先回价格表，在「分区与偏远表」里登记并复核，再回来接着填。';
  return '目录决定收件地址属于哪个分区、哪个偏远档位。从输入提示里选已登记的目录，也可以直接填目录标识；复核通过的那一版才参与计价。';
}

// 汇率序列绑在卡上：计价要把这张卡的金额换成结算币种，或换成路线策略登的比较币种去比，都按卡上绑的这一条换。
// 不绑，结算答汇率未解出，选路那一段停在待判断——成本算不出，路线就定不下来。
function exchangeHint(series: string[] | null, currency: string): string {
  const card = currency.trim() === '' ? '这张卡的币种' : `这张卡按 ${currency.trim()} 计价`;
  if (series === null) return `${card}。汇率序列清单读不到，请直接填序列标识。`;
  if (series.length === 0) return `${card}。还没有登记汇率序列：卡的币种与结算币种或选路比较币种不同时，先到「汇率与燃油费率」登记并复核一条，再回来填。`;
  return `${card}。与结算币种或选路比较币种不同时，从输入提示里选一条汇率序列；复核通过的那一期才参与换算。`;
}

function ChoiceList({ id, choices }: { id: string; choices: readonly CatalogueChoice[] }) {
  return (
    <datalist id={id}>
      {choices.map((choice) => (
        <option key={choice.catalogueId} value={choice.catalogueId} label={choice.note} />
      ))}
    </datalist>
  );
}

export function StepRefs() {
  const { state, update, env } = useEditor();
  const { refs } = state;
  const set = (change: Partial<typeof refs>) => update((draft) => ({ ...draft, refs: { ...draft.refs, ...change } }));
  const fuel = [...new Set(state.fees.filter((fee) => fee.kind === 'PERCENT' && fee.percentMode === 'SERIES' && fee.seriesId.trim() !== '').map((fee) => fee.seriesId.trim()))];
  const needRemote = state.fees.some((fee) => fee.kind === 'TABLE_REMOTE');
  const catalogues = useRegisteredCatalogues();
  const registered = Array.isArray(catalogues) ? catalogues : [];

  return (
    <div className="space-y-6">
      <section>
        <SectionTitle hint="这些是价卡引用的外部清单，不在这里维护，只在这里说明用哪一份。">引用的燃油费率序列</SectionTitle>
        {fuel.length === 0 ? (
          <p className={hintClass}>这张价卡没有按燃油费率序列计算的费用项。</p>
        ) : (
          <ul className="list-disc pl-5 type-value text-idpxyz-text">
            {fuel.map((id) => (
              <li key={id} className="font-mono">
                {id}
              </li>
            ))}
          </ul>
        )}
        <p className={`${hintClass} mt-1`}>来自第四步里的费用项；要换序列回到第四步改。</p>
      </section>

      <section>
        <SectionTitle hint={exchangeHint(env.exchangeRateSeries, state.basics.currency)}>换算用的汇率</SectionTitle>
        <datalist id={exchangeListId}>
          {(env.exchangeRateSeries ?? []).map((id) => (
            <option key={id} value={id} />
          ))}
        </datalist>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <TextField
            id={field.refs('exchangeRateSeries')}
            label="汇率序列"
            list={exchangeListId}
            mono
            value={refs.exchangeRateSeries}
            onChange={(exchangeRateSeries) => set({ exchangeRateSeries })}
            hint="价卡币种与结算币种或选路比较币种不同时要填；同币种可不填"
          />
        </div>
      </section>

      <section>
        <SectionTitle hint={catalogueHint(catalogues)}>地址目录</SectionTitle>
        <p className={`${hintClass} mb-2`}>
          <a className="text-idpxyz-link hover:underline" href={zoneTablesHash}>
            去看分区与偏远表
          </a>
          ，填了的留着，回来接着录。
        </p>
        <ChoiceList id={zoneListId} choices={catalogueChoices(registered, 'ZONE')} />
        <ChoiceList id={remoteListId} choices={catalogueChoices(registered, 'REMOTE_TIER')} />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <TextField
            id={field.refs('zoneCatalogue')}
            label="分区目录"
            list={zoneListId}
            mono
            value={refs.zoneCatalogue}
            onChange={(zoneCatalogue) => set({ zoneCatalogue })}
            hint="按收件邮编查分区用；价表里的分区名要在这份目录里。没有可不填"
          />
          <TextField
            id={field.refs('remoteTierCatalogue')}
            label="偏远档位目录"
            required={needRemote}
            list={remoteListId}
            mono
            value={refs.remoteTierCatalogue}
            onChange={(remoteTierCatalogue) => set({ remoteTierCatalogue })}
            hint={needRemote ? '第四步有按偏远档位查价表的费用项，必须填' : '按收件邮编查偏远档位用；没有按偏远档位收费的费用项可不填'}
          />
        </div>
      </section>
    </div>
  );
}
