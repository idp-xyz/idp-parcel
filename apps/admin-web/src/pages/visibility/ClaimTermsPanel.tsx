import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { listReferenceConfigurations } from '../party/api';
import { claimKindWord, claimMaterialDirectory, standardClaimKinds } from '../party/claim-deadline-terms';
import { useLoaded } from '../party/PublicationFormFields';
import { latestReferenceOptionsIn } from '../party/reference-titles';
import { commandNoteOf } from '../shipment-request/words';
import { useMayWriteRegistry } from '../use-operator-grants';
import { RefreshAction } from '../refresh-action';
import { registerClaimTerm, type ClaimTermKind, type ClaimTermRecord } from './claim-api';
import { ClaimTermAdder } from './ClaimTermAdder';
import { claimTermKindWords, claimTermNameProblem, claimTermSaveText } from './claim-terms';
import { useClaimTerms } from './use-claim-terms';

// 「索赔类型与材料」签：随产品就有的几种，加上本公司自己登的。类型在可索赔范围、客户服务规则与登记索赔时选用，材料在客户服务规则的
// 最低材料与登记收到时选用。改名只换叫法，已经引用它的规则与索赔跟着换名；没有删除——删掉一个还被引用的词，旧索赔就念不出来了。

/** 一项本公司登的：名字，外加改名。 */
function OwnTerm({
  term,
  siblings,
  shipped,
  mayWrite,
}: {
  term: ClaimTermRecord;
  siblings: readonly ClaimTermRecord[];
  shipped: readonly string[];
  mayWrite: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const submit = () => {
    if (draft === null) return;
    if (draft.trim() === term.name) {
      setDraft(null);
      return;
    }
    const problem = claimTermNameProblem(draft, shipped, siblings, term.ref);
    if (problem) {
      setMessage(problem);
      return;
    }
    setPending(true);
    setMessage(null);
    void registerClaimTerm(term.kind, draft.trim(), term.ref).then((answer) => {
      setPending(false);
      setMessage(commandNoteOf('改名', answer, (body) => claimTermSaveText(body).text, (body) => body.outcome).text);
      if (answer.kind === 'outcome' && claimTermSaveText(answer.body).saved) setDraft(null);
    });
  };

  return (
    <li className="px-4 py-2">
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        {draft === null ? (
          <>
            <span className="min-w-0 flex-1 truncate type-value text-idpxyz-textBright">{term.name}</span>
            {mayWrite ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`给「${term.name}」改名`}
                onClick={() => {
                  setDraft(term.name);
                  setMessage(null);
                }}
              >
                改名
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <Input
              aria-label={`「${term.name}」改成什么`}
              className="type-value min-w-[10rem] flex-1"
              value={draft}
              disabled={pending}
              onChange={(event) => {
                setDraft(event.target.value);
                setMessage(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') submit();
              }}
            />
            <Button type="button" variant="outline" size="sm" disabled={pending} onClick={submit}>
              {pending ? '正在改…' : '改名'}
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setDraft(null)}>
              取消
            </Button>
          </>
        )}
      </div>
      {message ? (
        <p role="status" className="type-caption leading-4 text-idpxyz-text">
          {message}
        </p>
      ) : null}
    </li>
  );
}

function TermSection({
  kind,
  description,
  shipped,
  terms,
  mayWrite,
  empty,
}: {
  kind: ClaimTermKind;
  description: string;
  shipped: readonly string[];
  terms: readonly ClaimTermRecord[];
  mayWrite: boolean;
  /** 本公司一项都没登、或没读到时那一句。 */
  empty: string;
}) {
  const own = terms.filter((term) => term.kind === kind);
  return (
    <section className="min-w-0 rounded border border-idpxyz-border bg-idpxyz-panelBg" aria-label={claimTermKindWords[kind]}>
      <header className="border-b border-idpxyz-border px-4 py-3">
        <h2 className="type-section font-semibold text-idpxyz-textBright">{claimTermKindWords[kind]}</h2>
        <p className="mt-1 type-body leading-5 text-idpxyz-breadcrumb">{description}</p>
      </header>
      <div className="border-b border-idpxyz-border px-4 py-3">
        <h3 className="type-body font-medium text-idpxyz-text">系统自带</h3>
        <p className="mt-1 type-value leading-6 text-idpxyz-textBright">{shipped.length > 0 ? shipped.join('、') : '正在读取…'}</p>
      </div>
      <h3 className="px-4 pt-3 type-body font-medium text-idpxyz-text">本公司登记的</h3>
      {own.length === 0 ? (
        <p className="px-4 py-2 type-body leading-5 text-idpxyz-breadcrumb">{empty}</p>
      ) : (
        <ul className="divide-y divide-idpxyz-border">
          {own.map((term) => (
            <OwnTerm key={term.ref} term={term} siblings={own} shipped={shipped} mayWrite={mayWrite} />
          ))}
        </ul>
      )}
      {mayWrite ? (
        <div className="border-t border-idpxyz-border px-4 py-2">
          <ClaimTermAdder kind={kind} terms={terms} shipped={shipped} />
        </div>
      ) : null}
    </section>
  );
}

export function ClaimTermsPanel() {
  const { terms, loading, unread, retry } = useClaimTerms();
  const references = useLoaded(listReferenceConfigurations);
  const mayWrite = useMayWriteRegistry();
  const materials = references?.kind === 'outcome' ? latestReferenceOptionsIn(references.body, claimMaterialDirectory).map((option) => option.label) : [];
  const empty = loading ? '正在读取…' : unread ? '暂时读不到，刷新后再看。' : '还没有。系统自带的够用就不必登。';
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="flex flex-wrap items-start justify-between gap-3 px-6 py-4">
        <div className="min-w-0">
          <h1 className="type-title font-semibold text-idpxyz-textBright">索赔类型与材料</h1>
          <p className="mt-1 max-w-3xl type-body leading-5 text-idpxyz-breadcrumb">
            系统自带常见的几种；你们合同里有别的说法时在这里加上，写可索赔范围、客户服务规则与登记索赔时就选得到。改名后，用到它的地方随之换名。
          </p>
        </div>
        <RefreshAction onRefresh={retry} />
      </div>
      <div className="grid items-start gap-4 px-6 pb-6 lg:grid-cols-2">
        <TermSection
          kind="CLAIM_KIND"
          description="客户因为什么索赔。每份合同可以索赔哪几种，在「可索赔范围」里设定。"
          shipped={standardClaimKinds.map((code) => claimKindWord(code))}
          terms={terms}
          mayWrite={mayWrite}
          empty={empty}
        />
        <TermSection
          kind="CLAIM_MATERIAL"
          description="索赔要交的材料。每种索赔至少要交哪几件，在客户服务规则的「最低材料」里设定。"
          shipped={materials}
          terms={terms}
          mayWrite={mayWrite}
          empty={empty}
        />
      </div>
    </div>
  );
}
