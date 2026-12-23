import { useState } from 'react';
import { Plus } from 'lucide-react';
import { commercialPolicyLoaders, listGroupLegalEntities, type CommercialPolicyListResponseBody } from './api';
import { actionCodesOf, emptyCancellationRowDraft, partyOptionsOf, type AuthorizationRuleDraft } from './authorization-rule-form';
import { legalEntityPickerOptions } from './party-registration-fields';
import { linkClass } from './party-workspace-parts';
import { authorityLevelLabels, authorizedActionLabels, cancellationPartyLabels, commercialDirectionLabels, labelOf } from './presentation';
import { fetchPublicationVocabulary } from './publication-draft-api';
import { Field, Problems, ReferencePicker, RowFrame, selectClass, useLoaded, VocabularySelect, type PickerOption } from './PublicationFormFields';
import { Hint } from './PublicationRun';
import { SuggestedInput } from './reference-inputs';
import { levelFor } from './rule-books';
import type { RuleFieldsProps } from './RuleSheet';
import { ScopePicker } from './ScopePicker';
import { inputClass } from './party-workspace-parts';

const root = 'authorizationRule';
const grantAt = `${root}.authorityGrant`;
const rowsAt = `${root}.cancellationAuthority`;
const loadVocabulary = () => fetchPublicationVocabulary('AUTHORIZATION_RULE');
const levels = Object.entries(authorityLevelLabels).map(([value, label]) => ({ value, label }));

/** 一条价格政策一项，新版在前的册里取头一次出现的那一版说方向。 */
function pricePolicyOptions(body: CommercialPolicyListResponseBody): PickerOption[] {
  if (body.kind !== 'PRICE_POLICY') return [];
  const seen = new Map<string, PickerOption>();
  for (const p of body.policies) if (!seen.has(p.objectId)) seen.set(p.objectId, { value: p.objectId, label: `${p.objectId} · ${labelOf(commercialDirectionLabels, p.direction)}` });
  return [...seen.values()];
}

export function AuthorizationFields({ draft, patch, problems, locked }: RuleFieldsProps<AuthorizationRuleDraft>) {
  const vocabulary = useLoaded(loadVocabulary);
  const parties = partyOptionsOf(vocabulary, cancellationPartyLabels);
  const known = parties.kind === 'options' ? parties.options : [];
  const { grant, rows } = draft;
  const granting = draft.body === 'grant';
  const patchGrant = (change: Partial<typeof grant>) => patch((now) => ({ grant: { ...now.grant, ...change } }));
  const putRow = (at: number, change: Partial<(typeof rows)[number]>) => patch((now) => ({ rows: now.rows.map((row, i) => (i === at ? { ...row, ...change } : row)) }));
  const [apart] = useState(grant.scope !== '' && grant.scope !== draft.scope);
  return (
    <>
      <div role="group" aria-label="这一版管什么">
        <span className="mb-1 block type-body text-idpxyz-text">这一版管什么</span>
        <div className="bp-seg w-fit type-body">
          <button type="button" disabled={locked} aria-pressed={granting} onClick={() => patch({ body: 'grant' })}>
            谁能办一件事
          </button>
          <button type="button" disabled={locked} aria-pressed={!granting} onClick={() => patch({ body: 'cancellation' })}>
            谁能取消运单
          </button>
        </div>
        <Problems lines={problems[root]} />
      </div>
      {granting ? (
        <section className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <VocabularySelect
              label="授权办哪件事 *"
              path={`${grantAt}.action`}
              setName="action"
              kind="AUTHORIZATION_RULE"
              codes={vocabulary?.kind === 'outcome' ? actionCodesOf(vocabulary.body.sets) : null}
              vocabulary={vocabulary}
              labels={authorizedActionLabels}
              problems={problems}
              value={grant.action}
              locked={locked}
              // 人自己写过的等级不动，替他填的跟着动作换。
              onChange={(action) => patchGrant({ action, level: grant.level === '' || grant.level === levelFor(grant.action) ? levelFor(action) : grant.level })}
            />
            <SuggestedInput label="由哪一级办 *" path={`${grantAt}.level`} problems={problems} value={grant.level} locked={locked} options={levels} hint="选了要办的事会自动带出" onChange={(level) => patchGrant({ level })} />
          </div>
          <ReferencePicker
            label="哪家公司的单 *"
            path={`${grantAt}.legalEntity`}
            problems={problems}
            value={grant.legalEntity}
            locked={locked}
            onChange={(legalEntity) => patchGrant({ legalEntity })}
            load={listGroupLegalEntities}
            optionsOf={legalEntityPickerOptions}
            emptyNote="还没有登记公司主体，先去「公司主体」登记。"
            readFace="公司主体"
          />
          {apart ? <ScopePicker label="管哪个范围的单" must path={`${grantAt}.scope`} problems={problems} value={grant.scope} locked={locked} note="上一版在这里记的范围和业务范围不同，照原样带过来。" onChange={(scope) => patchGrant({ scope })} /> : null}
          <Problems lines={problems[grantAt]} />
          <Hint>一版只授权一件事，有几件就出几条。具体哪个人能办，在「操作者与授予」里定。</Hint>
        </section>
      ) : (
        <section className="space-y-2">
          <h3 className="type-value font-medium text-idpxyz-text">谁能取消，依据哪条规则</h3>
          {rows.map((row, i) => (
            <RowFrame key={i} path={`${rowsAt}[${i}]`} problems={problems} locked={locked} onRemove={() => patch({ rows: rows.filter((_, at) => at !== i) })}>
              <Field label="谁能取消 *" path={`${rowsAt}[${i}].party`} problems={problems}>
                <select className={selectClass} value={row.party} disabled={locked || parties.kind !== 'options'} onChange={(e) => putRow(i, { party: e.target.value })}>
                  <option value="">{parties.kind === 'options' ? '未选' : parties.kind === 'loading' ? '正在读取…' : '暂时读不到可选项'}</option>
                  {row.party && !known.some((o) => o.value === row.party) ? <option value={row.party}>{labelOf(cancellationPartyLabels, row.party)}</option> : null}
                  {known.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="依据哪条规则 *" path={`${rowsAt}[${i}].rule`} problems={problems}>
                <input className={inputClass} value={row.rule} disabled={locked} placeholder="例如 收件前可取消" onChange={(e) => putRow(i, { rule: e.target.value })} />
              </Field>
            </RowFrame>
          ))}
          <Problems lines={problems[rowsAt]} />
          <button type="button" className={linkClass} disabled={locked} onClick={() => patch({ rows: [...rows, emptyCancellationRowDraft()] })}>
            <Plus aria-hidden className="h-3.5 w-3.5" />
            {rows.length ? '再加一方' : '写明谁能取消'}
          </button>
          <Hint>没写到的一方不能取消。</Hint>
        </section>
      )}
      <div>
        <ReferencePicker
          label="给哪条价格政策授权"
          path="references.PRICE_RULE"
          problems={problems}
          value={draft.pricePolicy}
          locked={locked}
          onChange={(pricePolicy) => patch({ pricePolicy })}
          load={commercialPolicyLoaders.PRICE_POLICY}
          optionsOf={pricePolicyOptions}
          emptyNote="还没有发布价格政策；不涉及价格表就空着。"
          optionsNote="要登记价格表才用选；不涉及价格表就空着。"
          readFace="价格政策"
        />
      </div>
    </>
  );
}
