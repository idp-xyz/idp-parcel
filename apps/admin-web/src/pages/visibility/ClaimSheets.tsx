// 「索赔范围与申请人」的右栏：一份合同能索赔哪几种；一家客户谁能替他提。
import { useState } from 'react';
import { FileText, UserRoundCheck, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { Frame, Part, type SheetProps } from '../customs/CustomsSheets';
import { momentText } from '../network/network-fields';
import { untilText } from '../party/party-network';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { SearchableSelect, type PickerOption } from '../party/PublicationFormFields';
import { Hint } from '../party/PublicationRun';
import { refHash } from '../party/ref-links';
import { technicalRows } from '../settlement/ops-ui';
import type { ClaimAuthorizationRecord, ClaimEligibilityRecord } from './catalogue-api';
import type { ContractEntry } from './claim-rules';
import type { CustomerEntry } from './disclosure-rules';
import { Was } from './RuleForm';

const listClass = 'm-0 list-none space-y-1 p-0';

export function ContractSheet({
  entry,
  customer,
  kinds,
  covered,
  before,
  record,
  usual,
  others,
  nameOf,
  onToggle,
  onSet,
  ...rest
}: SheetProps & {
  entry: ContractEntry;
  customer: string;
  /** 可以选的几种，写过的旧码也在里面。 */
  kinds: readonly string[];
  covered: readonly string[] | undefined;
  /** 改过才有：登着的是什么。 */
  before: string | null;
  record?: ClaimEligibilityRecord;
  usual: readonly string[];
  others: readonly PickerOption[];
  nameOf: (kind: string) => string;
  onToggle: ((kind: string) => void) | null;
  onSet: (from: string | readonly string[]) => void;
}) {
  const [times, setTimes] = useState(0);
  return (
    <Frame icon={FileText} title={entry.contract} intro={`${customer}${entry.over ? '，合同已结束' : entry.early ? '，合同还没到日子' : ''}`} {...rest}>
      <Part title="能索赔哪几种">
        {covered ? null : <p className={entry.live ? 'text-[color:var(--ds-status-warning-fg)]' : 'text-idpxyz-breadcrumb'}>还没定。客户来索赔时登不了，也审不了。</p>}
        {onToggle ? (
          <>
            {!covered && usual.length ? (
              <button type="button" className={linkClass} onClick={() => onSet(usual)}>
                照常用的：{usual.map(nameOf).join('、')}
              </button>
            ) : null}
            <ul className={listClass}>
              {kinds.map((kind) => (
                <li key={kind}>
                  <label className="inline-flex cursor-pointer items-center gap-2 type-body text-idpxyz-text">
                    <input type="checkbox" checked={covered?.includes(kind) ?? false} onChange={() => onToggle(kind)} />
                    {nameOf(kind)}
                  </label>
                </li>
              ))}
            </ul>
            {others.length ? (
              <span className="block" data-shortcut>
                <SearchableSelect
                  key={times}
                  ariaLabel="照另一份合同的来"
                  emptyLabel="照另一份合同的来"
                  options={[...others]}
                  value=""
                  onChange={(contract) => {
                    if (!contract) return;
                    onSet(contract);
                    setTimes((n) => n + 1);
                  }}
                />
              </span>
            ) : null}
          </>
        ) : covered ? (
          <p>{covered.map(nameOf).join('、')}</p>
        ) : null}
        {covered ? <Hint>没选的那几种，客户来索赔不予受理。已经审过的不受影响</Hint> : null}
        {before === null ? null : <Was>原来：{before}，登记以后才算数</Was>}
      </Part>
      {record?.earlier?.length ? (
        <Part title="以前定的">
          <ul className={listClass}>
            {record.earlier.map((each) => (
              <li key={each.version}>
                {each.coveredKinds.map(nameOf).join('、')}
                <span className="ml-2 text-idpxyz-breadcrumb">
                  {each.version}，用到 {momentText(each.replacedAt)}
                </span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      <p>
        <a className={linkClass} href={refHash('contract', entry.contract)}>
          看合同
        </a>
        {entry.endsAt ? <span className="ml-3 text-idpxyz-breadcrumb">{untilText(entry.endsAt)}</span> : null}
      </p>
      <TechnicalDetails
        rows={technicalRows([
          { label: '客户账户', value: entry.account },
          { label: '版本号', value: record?.version },
          { label: '何时登的', value: record?.registeredAt && momentText(record.registeredAt) },
          { label: '谁定的', value: record?.approvedBy },
          { label: '类型码', value: covered?.join('、') },
        ])}
      />
    </Frame>
  );
}

export function PeopleSheet({ customer, people, before, record, onChange, ...rest }: SheetProps & { customer: CustomerEntry; people: readonly string[] | undefined; before: string | null; record?: ClaimAuthorizationRecord; onChange: ((people: readonly string[]) => void) | null }) {
  const [text, setText] = useState('');
  const name = text.trim();
  const known = !!name && !!people?.includes(name);
  const add = () => {
    if (!name || known) return;
    onChange?.([...(people ?? []), name]);
    setText('');
  };
  return (
    <Frame icon={UserRoundCheck} title={customer.title} intro="谁能替这家客户提索赔" {...rest}>
      <Part title="名单上的人">
        {people?.length ? (
          <ul className={listClass}>
            {people.map((person) => (
              <li key={person} className="flex items-center gap-2">
                <span className="min-w-0 truncate">{person}</span>
                {onChange ? (
                  <button type="button" className="sw-icon shrink-0" aria-label={`把${person}从名单上去掉`} title="从名单上去掉" onClick={() => onChange(people.filter((each) => each !== person))}>
                    <X aria-hidden className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p>{people ? '一个人都没有：谁来提都不受理。' : '还没登名单。谁来提都先登进来，审核时由人核实他有没有权提。'}</p>
        )}
        {people?.length ? <Hint>不在名单上的人来提，不受理</Hint> : null}
        {onChange ? (
          <span className="flex items-center gap-2" data-shortcut>
            <input
              className={inputClass}
              aria-label="加一个人"
              placeholder="姓名或对方的工号"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                add();
              }}
            />
            <Button type="button" size="sm" variant="outline" className="shrink-0 whitespace-nowrap" disabled={!name || known} title={known ? '已经在名单上' : undefined} onClick={add}>
              加上
            </Button>
          </span>
        ) : null}
        {onChange && people === undefined ? (
          <button type="button" className={linkClass} onClick={() => onChange([])}>
            谁来提都不受理
          </button>
        ) : null}
        {before === null ? null : <Was>原来：{before}，登记以后才算数</Was>}
      </Part>
      {record?.earlier?.length ? (
        <Part title="以前的名单">
          <ul className={listClass}>
            {record.earlier.map((each) => (
              <li key={each.version}>
                {each.applicants.join('、') || '谁来提都不受理'}
                <span className="ml-2 text-idpxyz-breadcrumb">
                  {each.version}，用到 {momentText(each.replacedAt)}
                </span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      <TechnicalDetails
        rows={technicalRows([
          { label: '客户账户', value: customer.account },
          { label: '版本号', value: record?.version },
          { label: '何时登的', value: record?.registeredAt && momentText(record.registeredAt) },
          { label: '谁定的', value: record?.approvedBy },
        ])}
      />
    </Frame>
  );
}
