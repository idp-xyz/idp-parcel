import { useMasterRules } from '../document-numbering/use-master-rules';
import { assignMasterCode } from '../document-numbering/master-api';
import { masterIssue } from '../document-numbering/master-codes';
import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { listScopeNames, registerScopeName } from './api';
import { Field, SearchableSelect, useLoaded } from './PublicationFormFields';
import {
  emptyScopeRegistrationDraft,
  scopeOptionsOf,
  scopeRegistrationNote,
  scopeRegistrationProblem,
  type ScopeRegistrationDraft,
} from './scope-picker';

/**
 * 业务范围格：各张发布表单上的「适用范围」都用它。范围是本公司自己起的编号——哪一片业务——产品、合同、规则、价格按它对到
 * 一起；名册给编号配一个叫法。候选从名册里选，显「叫法 · 编号」，值是编号。
 *
 * 名册里没有要的那一个时就地登记：编号与叫法两格，登上即选中。新公司头一张表单就要它，叫人先去别处登一个再回来，
 * 等于第一步就卡住。同一编号已有另一个叫法时服务端不覆盖，编号照样选上。
 *
 * 名册读不到（没有查阅授予、渠道未配置）时退回手填：编号对不对由服务端在预览与发布时判，读不到不等于没有。
 */
export function ScopePicker({
  label,
  path,
  alsoPaths,
  problems,
  value,
  locked,
  onChange,
  note,
  automatic = false,
}: {
  label: string;
  path: string;
  /** 同一格范围写到载荷的别处时，那几条路径上的问题也显在这一格。 */
  alsoPaths?: readonly string[];
  problems: Record<string, string[]>;
  value: string;
  locked: boolean;
  onChange: (scope: string) => void;
  /** 挂在格下的一句，说这一格的范围管什么；不给就不占位。 */
  note?: string;
  automatic?: boolean;
}) {
  const answer = useLoaded(listScopeNames);
  const [registering, setRegistering] = useState(false);
  const [base, setDraft] = useState<ScopeRegistrationDraft>(emptyScopeRegistrationDraft);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ done: boolean; text: string } | null>(null);

  const rules = useMasterRules(automatic);
  const rule = rules.answer?.kind === 'outcome' ? rules.answer.body.rules.find((r) => r.kind === 'COMMERCIAL_SCOPE') : undefined;
  const [request, reset] = useState(() => crypto.randomUUID());
  const draft = { ...base, scope: automatic ? (rule?.next ?? '') : base.scope };
  const register = async () => {
    const problem = scopeRegistrationProblem(draft);
    if (problem !== null) {
      setMessage({ done: false, text: problem });
      return;
    }
    setBusy(true);
    if (automatic) {
      if (!rule) {
        setBusy(false);
        setMessage({ done: false, text: '请刷新范围编号规则。' });
        return;
      }
      const a = await assignMasterCode(rule, request);
      if (a.kind !== 'outcome' || a.body.outcome !== 'ASSIGNED' || !a.body.code) {
        setBusy(false);
        setMessage({ done: false, text: a.kind === 'outcome' ? masterIssue(a.body) || '请刷新编号规则。' : '未取得范围编号，请重试。' });
        rules.retry();
        return;
      }
      draft.scope = a.body.code;
    }
    void registerScopeName(draft.scope.trim(), draft.name.trim()).then((next) => {
      setBusy(false);
      if (next.kind !== 'outcome') {
        setMessage({
          done: false,
          text: next.kind === 'notGranted' ? '你的账号没有登记册授予，登记不了范围。' : '没有登上，请稍后重试。',
        });
        return;
      }
      const noted = scopeRegistrationNote(next.body.outcome, draft);
      setMessage(noted);
      if (noted.done) {
        onChange(draft.scope.trim());
        setDraft(emptyScopeRegistrationDraft);
        reset(crypto.randomUUID());
        if (automatic) rules.retry();
        setRegistering(false);
      }
    });
  };

  if (answer?.kind !== 'outcome') {
    return (
      <Field label={label} path={path} alsoPaths={alsoPaths} problems={problems}>
        <Input
          value={value}
          disabled={locked}
          className="font-mono type-value"
          placeholder="范围编号，如 SCOPE-PARCEL"
          onChange={(event) => onChange(event.target.value)}
        />
        <span className="mt-1 block type-body text-idpxyz-breadcrumb">
          {answer === null ? '正在读业务范围名册…' : '业务范围名册这会儿读不到，先手填范围编号；对不对由服务端在预览时检查。'}
        </span>
      </Field>
    );
  }

  const options = scopeOptionsOf(answer.body.scopes);
  const showRegistration = !locked && (registering || options.length === 0);
  return (
    // 格里有登记按钮与两只输入框，用 div 不用 label：label 会把点标题读成点第一个控件。
    <Field label={label} path={path} alsoPaths={alsoPaths} problems={problems} as="div">
      {options.length === 0 ? (
        <p className="type-body text-idpxyz-textMuted">
          {automatic ? '暂无业务范围，请填写名称并登记。范围编号由系统生成。' : '请先登记业务范围。'}
        </p>
      ) : (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <SearchableSelect
              options={options}
              value={value}
              disabled={locked}
              onChange={onChange}
              unknownNote="名册里没有这个编号"
              ariaLabel={label}
            />
          </div>
          {locked || registering ? null : (
            <Button variant="ghost" size="sm" className="shrink-0 type-body text-idpxyz-breadcrumb" onClick={() => setRegistering(true)}>
              登记新范围
            </Button>
          )}
        </div>
      )}
      {showRegistration ? (
        <div className="mt-2 grid grid-cols-[1fr_1fr_auto_auto] items-center gap-2" role="group" aria-label="登记新的业务范围">
          <Input
            aria-label="范围编号"
            value={draft.scope}
            disabled={busy || automatic}
            className="font-mono type-value"
            placeholder="范围编号，如 SCOPE-PARCEL"
            onChange={(event) => setDraft({ ...draft, scope: event.target.value })}
          />
          <Input
            aria-label="范围名称"
            value={draft.name}
            disabled={busy}
            className="type-value"
            placeholder="范围名称，如 跨境小包"
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
          <Button variant="outline" disabled={busy || (automatic && !rule)} onClick={register}>
            {busy ? '登记中…' : '登记并选中'}
          </Button>
          {options.length === 0 ? (
            <span />
          ) : (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setRegistering(false);
                setMessage(null);
              }}
            >
              取消
            </Button>
          )}
        </div>
      ) : null}
      {message ? (
        <span className={`mt-1 block type-body ${message.done ? 'text-idpxyz-breadcrumb' : 'text-idpxyz-danger'}`} role="status">
          {message.text}
        </span>
      ) : null}
      {note ? <span className="mt-1 block type-body text-idpxyz-breadcrumb">{note}</span> : null}
    </Field>
  );
}
