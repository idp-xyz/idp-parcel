import { useId, type ReactNode } from 'react';
import { Input } from '@idpxyz/ui-primitives';
import { inputClass } from '../party/party-workspace-parts';
import { SearchableSelect, useLoaded } from '../party/PublicationFormFields';
import { Slot } from '../party/PublicationRun';
import { listCountryEnablements } from '../reference-data/api';
import { addressReminders } from '../reference-data/country-rules';
import { enabledCodesFromAnswer, notEnabledNote } from '../reference-data/enabled-codes';
import { SubdivisionOptions } from '../refdata-labels';
import { countryLabel } from '../refdata-names';
import { useAddressRules } from '../use-address-rules';
import { useRefdataNames } from '../use-refdata-names';
import type { PartyForm, Problems } from './intake-form';

/** 国家与地区：启用着的排前面，别的也选得到——客户真要寄去那里，先录下来，能不能送由路线去判。名册没读到就手填代码。 */
function CountryField({ value, wrong, label, onChange }: { value: string; wrong: boolean; label: string; onChange: (value: string) => void }) {
  const names = useRefdataNames();
  const enabled = enabledCodesFromAnswer(useLoaded(listCountryEnablements));
  if (!names.countries.size) {
    return <Input aria-label={label} className="font-mono" value={value} placeholder="两位代码，如 SG" data-wrong={wrong ? '' : undefined} onChange={(e) => onChange(e.target.value.toUpperCase())} />;
  }
  const first = new Set(enabled ?? []);
  const others = [...names.countries.keys()].filter((code) => !first.has(code)).sort();
  const options = [...first].sort().concat(others).map((code) => ({ value: code, label: `${countryLabel(code, names)}${enabled && !first.has(code) ? `　${notEnabledNote}` : ''}` }));
  return (
    <div data-wrong={wrong ? '' : undefined}>
      <SearchableSelect ariaLabel={label} options={options} value={value} onChange={onChange} />
    </div>
  );
}

const half = 'col-span-3';
const third = 'col-span-2';

const Said = ({ children }: { children: ReactNode }) => (
  <span role="status" className="mt-1 block type-caption leading-5 text-idpxyz-text">
    {children}
  </span>
);

/** 寄件或收件一栏。送平台仓时收件那一栏问的是仓代码与仓的地址。 */
export function IntakeParty({
  side,
  title,
  aside,
  warehouse = false,
  party,
  problems,
  children,
  onChange,
}: {
  side: 'sender' | 'recipient';
  title: string;
  aside?: ReactNode;
  warehouse?: boolean;
  party: PartyForm;
  problems: Problems;
  children?: ReactNode;
  onChange: (patch: Partial<PartyForm>) => void;
}) {
  const regions = useId();
  const rules = useAddressRules(party.country);
  const said = addressReminders({ countryCode: party.country, postalCode: party.postal, region: party.region }, rules);
  const cell = (field: keyof PartyForm, label: string, { must, placeholder, list, span = half, says }: { must?: boolean; placeholder?: string; list?: string; span?: string; says?: string | null } = {}) => {
    const issue = problems[`${side}.${field}`];
    return (
      <div className={span}>
        <Slot label={label} must={must} issue={issue}>
          <input className={inputClass} aria-label={`${title}${label}`} autoComplete="off" value={party[field]} placeholder={placeholder} list={list} data-wrong={issue ? '' : undefined} onChange={(e) => onChange({ [field]: e.target.value })} />
          {says ? <Said>{says}</Said> : null}
        </Slot>
      </div>
    );
  };
  const people = (
    <>
      {cell('name', '联系人', { must: !warehouse && !party.company.trim() })}
      {cell('phone', '电话', { placeholder: said.phonePlaceholder })}
    </>
  );
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="sr-only">{title}</legend>
      <div className="mb-3 flex min-h-[28px] flex-wrap items-center gap-3">
        <h2 className="type-section font-semibold text-idpxyz-textBright">{title}</h2>
        {aside}
      </div>
      <div className="grid grid-cols-6 gap-x-3 gap-y-3">
        {warehouse ? null : people}
        {warehouse ? cell('company', '仓代码', { must: true, placeholder: '如 ONT8' }) : cell('company', '公司或店铺', { placeholder: '个人就空着' })}
        <div className={half}>
          <Slot as="div" label="国家或地区" must={side === 'recipient'} issue={problems[`${side}.country`]}>
            <CountryField label={`${title}国家或地区`} value={party.country} wrong={!!problems[`${side}.country`]} onChange={(country) => onChange({ country })} />
            {said.country ? <Said>{said.country}</Said> : null}
          </Slot>
        </div>
        {cell('postal', '邮编', { span: third, says: said.postal })}
        <SubdivisionOptions id={regions} rows={rules.subdivisions} />
        {cell('region', said.regionWord ?? '省或州', { span: third, list: regions, says: said.region })}
        {cell('city', '城市', { span: third })}
        {cell('address', '街道地址', { must: true, span: 'col-span-6' })}
        {warehouse ? people : null}
        {children ? <div className="col-span-6 grid grid-cols-2 gap-x-3 gap-y-3">{children}</div> : null}
      </div>
    </fieldset>
  );
}
