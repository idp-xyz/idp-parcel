import './rule-books.css';
import { Braces } from 'lucide-react';
import { useRegisterList } from './register-list';
import { commercialPolicyLoaders, type CommercialPolicyKind } from './api';
import { filterSelectClass } from './detail-primitives';
import { policyKindLabels } from './presentation';
import { hasUnsavedDraft, publicationGroup } from './unsaved-guard';

/** 随规则包一起发布的那一本排在规则包下面，缩进一格。 */
const groups: { title: string; books: { kind: CommercialPolicyKind; under?: true }[] }[] = [
  {
    title: '按客户合同定',
    books: [{ kind: 'ACCEPTANCE_RULE_PACKAGE' }, { kind: 'AS_OF_POLICY', under: true }, { kind: 'PRE_ACCEPTANCE_CONTROL' }, { kind: 'SETTLEMENT_POLICY' }],
  },
  {
    title: '多份合同共用',
    books: [{ kind: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY' }, { kind: 'PRICE_POLICY' }, { kind: 'CREDIT_POLICY' }, { kind: 'CUSTOMER_SERVICE_RULE' }],
  },
  { title: '内部授权', books: [{ kind: 'AUTHORIZATION_RULE' }] },
];

/**
 * 商业规则的目录：九本册按管什么分三组，后面是册上有几份。地方窄了收成一枚下拉。`json` 是整页的 JSON 发布，没有写授予的不摆。
 */
export function RuleBookNav({ value, json, onChange, onJson }: { value: CommercialPolicyKind; json: boolean; onChange: (kind: CommercialPolicyKind) => void; onJson?: () => void }) {
  return (
    <>
      <nav aria-label="商业规则目录" className="rb-nav">
        {groups.map(({ title, books }) => (
          <section key={title} aria-label={title}>
            <h2>{title}</h2>
            {books.map(({ kind, under }) => (
              <Book key={kind} kind={kind} under={under} on={!json && kind === value} onPick={() => onChange(kind)} />
            ))}
          </section>
        ))}
        {onJson ? (
          <button type="button" className="rb-book rb-json" aria-current={json || undefined} title="把整份发布内容按 JSON 贴进来，一次发几册" onClick={onJson}>
            <Braces aria-hidden className="h-3.5 w-3.5" />
            JSON 发布（高级）
          </button>
        ) : null}
      </nav>
      <div className="rb-pick">
        <select aria-label="商业规则目录" className={filterSelectClass} value={json ? 'json' : value} onChange={(e) => (e.target.value === 'json' ? onJson?.() : onChange(e.target.value as CommercialPolicyKind))}>
          {groups.map(({ title, books }) => (
            <optgroup key={title} label={title}>
              {books.map(({ kind }) => (
                <option key={kind} value={kind}>
                  {policyKindLabels[kind]}
                </option>
              ))}
            </optgroup>
          ))}
          {onJson ? <option value="json">JSON 发布（高级）</option> : null}
        </select>
      </div>
    </>
  );
}

function Book({ kind, under, on, onPick }: { kind: CommercialPolicyKind; under?: boolean; on: boolean; onPick: () => void }) {
  const { answer } = useRegisterList(commercialPolicyLoaders[kind]);
  const total = answer?.kind === 'outcome' ? answer.body.page.total : null;
  return (
    <button type="button" className="rb-book" data-under={under || undefined} aria-current={on || undefined} onClick={onPick}>
      <span className="min-w-0 flex-1 truncate">{policyKindLabels[kind]}</span>
      {!on && hasUnsavedDraft(publicationGroup(kind)) ? <span className="rb-draft">没发布</span> : null}
      {typeof total === 'number' ? <span className="rb-count">{total}</span> : null}
    </button>
  );
}
