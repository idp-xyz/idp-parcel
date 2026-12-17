import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { InstantInput } from '../../components/guided-form/InstantInput';
import { primaryActionClass } from '../../components/primary-action';
import { instantNowText } from '../../components/guided-form/instant-input';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { objectNouns } from '../../vocabulary/objects';
import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import {
  claimConclusionDecision,
  claimRecordOnBehalfDecision,
  claimReviewDecision,
  claimRulingDecision,
  claimScreeningDecision,
  hiddenDecisionHint,
  recoveryHandlingDecision,
} from '../operator-grants';
import { listReferenceConfigurations } from '../party/api';
import { useLoaded } from '../party/PublicationFormFields';
import type { PartyNames } from '../settlement/party-names';
import { Field, inputClass } from '../shipment-request/controls';
import { commandNoteOf, type OperatorNote } from '../shipment-request/words';
import { useMayMakeDecision } from '../use-operator-grants';
import {
  concludeClaim,
  describeClaim,
  extendClaimSupplement,
  receiveClaimMaterial,
  reviewClaim,
  revokeClaimMaterial,
  ruleClaim,
  screenClaim,
  withdrawClaim,
  type ClaimCheckRecord,
  type ClaimDecisionAnswer,
  type ClaimHandlingResponseBody,
  type ClaimReceiptRecord,
  type ClaimReceiptResponseBody,
  type ClaimReference,
} from './claim-api';
import {
  claimCheckLabels,
  claimCheckScope,
  claimCheckText,
  claimDecisionText,
  claimMaterialLines,
  claimMoved,
  claimReceiptText,
  claimReferenceOf,
  claimRulingLabels,
  claimTimeline,
  inCheckOrder,
  needsSupplementDeadline,
  recordedOnBehalf,
  rulingDenies,
  screenProposal,
  undecidedReasonText,
  type ClaimWords,
} from './claim-handling';
import { claimMaterialOptions } from './claim-terms';
import type { ClaimItemRecord } from './case-api';
import { claimConclusionCodes } from './case-presentation';
import { ClaimCompensationBlock } from './ClaimCompensationBlock';
import { Block, Blocked, NotYours, card } from './ClaimDetailParts';
import { absenceText, claimNumberName } from './document-number';
import { ExceptionDetailPanel } from './ExceptionDetailPanel';
import { claimStatus } from './exception-list';
import { RecoveryEntry } from './RecoveryEntry';
import { useClaimTerms } from './use-claim-terms';
import { useClaimWords } from './use-claim-words';

// 一项索赔的办理详情：五件事各核出什么、缺什么材料、责任怎么认定、赔多少，以及一路是怎么走到这里的。每一段只在轮到它的那一步摆出动作；
// 动作按授予收起，收起的地方说归谁办。判读与措辞在 claim-handling.ts，这里只摆。
//
// 摆出来的核对结果是读口按此刻现算的，与按下去之后落的是同一段代码算出来的；中间有人改了规则或登了材料，以落下的那一次为准，答复里会说。

type Run = (label: string, send: () => Promise<ClaimDecisionAnswer>) => Promise<boolean>;

// ---- 五件事 ----

/** 系统核不了的那一件，由人裁：写理由，点一种说法。裁成不予受理的先确认一遍，定了不能再改。 */
function RulingForm({ label, rulings, busy, onRule }: { label: string; rulings: readonly string[]; busy: boolean; onRule: (ruling: string, reason: string) => void }) {
  const [reason, setReason] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const choose = (ruling: string) => {
    if (reason.trim() === '') {
      setBlocked('先写理由，再选。');
      return;
    }
    if (rulingDenies(ruling)) setConfirming(ruling);
    else onRule(ruling, reason.trim());
  };
  return (
    <div className="mt-2 space-y-2 border-t border-idpxyz-border pt-2">
      <Field label="理由" required hint="凭什么这么判断。会留在办理记录里，客户来问时答得出。">
        <input
          className={inputClass}
          value={reason}
          disabled={busy}
          aria-label={`${label}：判断的理由`}
          onChange={(event) => {
            setReason(event.target.value);
            setBlocked(null);
          }}
        />
      </Field>
      <Blocked text={blocked} />
      <div className="flex flex-wrap gap-2">
        {rulings.map((ruling) => (
          <Button key={ruling} type="button" variant="outline" size="sm" disabled={busy} onClick={() => choose(ruling)}>
            {claimRulingLabels[ruling] ?? ruling}
          </Button>
        ))}
      </div>
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirming !== null}
        tone="danger"
        title={`判断为「${claimRulingLabels[confirming ?? ''] ?? confirming ?? ''}」`}
        message="这么判断，这项索赔就定为不予受理，定了不能再改。"
        confirmLabel="不予受理"
        cancelLabel="再看看"
        onConfirm={() => {
          if (confirming) onRule(confirming, reason.trim());
          setConfirming(null);
        }}
        onCancel={() => setConfirming(null)}
      />
    </div>
  );
}

function CheckCard({ check, claim, words, mayRule, busy, onRule }: {
  check: ClaimCheckRecord;
  claim: ClaimItemRecord;
  words: ClaimWords;
  mayRule: boolean;
  busy: boolean;
  onRule: (ruling: string, reason: string) => void;
}) {
  const label = claimCheckLabels[check.dimension] ?? check.dimension;
  const rulings = check.rulings ?? [];
  return (
    <li className={card}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="type-body font-medium text-idpxyz-textBright">{label}</h4>
        <StatusPill code={check.outcome} scope={claimCheckScope} />
      </div>
      <p className="mt-1 break-words type-body leading-5 text-idpxyz-text">{claimCheckText(check, claim, words)}</p>
      {rulings.length === 0 ? null : mayRule ? (
        <RulingForm label={label} rulings={rulings} busy={busy} onRule={onRule} />
      ) : (
        <p className="mt-1">{hiddenDecisionHint('判断', `「${labelFor(claimRulingDecision)}」`)}</p>
      )}
    </li>
  );
}

function EligibilityBlock({ claim, handling, words, busy, run }: {
  claim: ClaimItemRecord;
  handling: ClaimHandlingResponseBody;
  words: ClaimWords;
  busy: boolean;
  run: Run;
}) {
  const mayScreen = useMayMakeDecision(claimScreeningDecision);
  const mayRule = useMayMakeDecision(claimRulingDecision);
  const [supplementBy, setSupplementBy] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const reference = claimReferenceOf(claim);
  const checks = inCheckOrder(handling.checks ?? []);
  const proposal = handling.proposal;
  const asksDeadline = needsSupplementDeadline(proposal);
  const proposed = screenProposal(proposal, claim.stage === 'AWAITING_SUPPLEMENT');
  const denies = proposal?.outcome === 'CLAIM_SCREENED' && proposal.screen === 'INELIGIBLE';
  const submit = () => {
    setConfirming(false);
    void run('核资格', () => screenClaim(reference, asksDeadline ? supplementBy : undefined)).then((moved) => {
      if (moved) setSupplementBy('');
    });
  };
  const press = () => {
    if (asksDeadline && supplementBy === '') {
      setBlocked('请给客户一个补齐材料的截止时间。');
      return;
    }
    if (asksDeadline && Date.parse(supplementBy) <= Date.now()) {
      setBlocked('截止时间要晚于现在。');
      return;
    }
    setBlocked(null);
    if (denies) setConfirming(true);
    else submit();
  };
  if (checks.length === 0 && proposed.text === '') return null;
  return (
    <Block title="资格审核">
      {checks.length > 0 ? (
        <ul className="space-y-2">
          {checks.map((check) => (
            <CheckCard
              key={check.dimension}
              check={check}
              claim={claim}
              words={words}
              mayRule={mayRule}
              busy={busy}
              onRule={(ruling, reason) => void run('判断', () => ruleClaim(reference, ruling, reason))}
            />
          ))}
        </ul>
      ) : null}
      {proposed.text ? <p className="text-idpxyz-text">{proposed.text}</p> : null}
      {proposed.action ? (
        mayScreen ? (
          <div className="space-y-2">
            {asksDeadline ? (
              <Field label="客户要在什么时候之前补齐" required>
                <InstantInput
                  future
                  value={supplementBy}
                  onChange={(next) => {
                    setSupplementBy(next);
                    setBlocked(null);
                  }}
                />
              </Field>
            ) : null}
            <Blocked text={blocked} />
            <Button type="button" className={primaryActionClass} disabled={busy} onClick={press}>
              {proposed.action}
            </Button>
          </div>
        ) : (
          <NotYours action="核资格" decision={claimScreeningDecision} />
        )
      ) : null}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirming}
        tone="danger"
        title="定为不予受理"
        message="有一件不通过。定为不予受理之后不能再改；以为还有出入的，先去改名单或合同范围，再回来核。"
        confirmLabel="不予受理"
        cancelLabel="再看看"
        onConfirm={submit}
        onCancel={() => setConfirming(false)}
      />
    </Block>
  );
}

// ---- 材料 ----

function MaterialsBlock({ claim, handling, words, open, busy, onReceipt }: {
  claim: ClaimItemRecord;
  handling: ClaimHandlingResponseBody;
  words: ClaimWords;
  /** 还在办、材料还有用：有了结论或不再往下办的只摆经过。 */
  open: boolean;
  busy: boolean;
  onReceipt: (label: string, send: () => Promise<ApiResult<ClaimReceiptResponseBody>>) => Promise<boolean>;
}) {
  const mayReceive = useMayMakeDecision(claimScreeningDecision);
  const references = useLoaded(listReferenceConfigurations);
  const { terms } = useClaimTerms();
  // 正在登哪一件：规则要的那几件直接点，别的从选单里挑（`''` 即还没挑）。
  const [receiving, setReceiving] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  const [receivedAt, setReceivedAt] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ClaimReceiptRecord | null>(null);
  const reference = claimReferenceOf(claim);
  const lines = claimMaterialLines(handling.checks ?? [], handling.receipts ?? []);
  if (lines.length === 0 && !open) return null;
  const others = claimMaterialOptions(references?.kind === 'outcome' ? references.body : null, terms).filter(
    (option) => !lines.some((line) => line.material === option.value && line.inHand),
  );

  const start = (material: string, fromMenu: boolean) => {
    setReceiving(material);
    setOther(fromMenu);
    setReceivedAt(instantNowText());
    setBlocked(null);
  };
  const stop = () => {
    setReceiving(null);
    setOther(false);
    setBlocked(null);
  };
  const submit = () => {
    if (!receiving) return setBlocked('请选收到的是哪种材料。');
    if (receivedAt === '') return setBlocked('请填收到的时间。');
    if (Date.parse(receivedAt) > Date.now()) return setBlocked('收到的时间晚于现在，请核对。');
    void onReceipt('登记收到', () => receiveClaimMaterial(reference, receiving, receivedAt)).then((done) => {
      if (done) stop();
    });
  };
  const form = (
    <div className="mt-2 space-y-2 border-t border-idpxyz-border pt-2">
      {other ? (
        <Field label="收到的是什么" required hint="选单里没有的，到「索赔资格与授权」的「索赔类型与材料」加上。">
          <select className={inputClass} value={receiving ?? ''} disabled={busy} onChange={(event) => setReceiving(event.target.value)}>
            <option value="">请选择</option>
            {others.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field label="什么时候收到的" required>
        <InstantInput
          value={receivedAt}
          onChange={(next) => {
            setReceivedAt(next);
            setBlocked(null);
          }}
        />
      </Field>
      <Blocked text={blocked} />
      <div className="flex gap-2">
        <Button type="button" className={primaryActionClass} size="sm" disabled={busy} onClick={submit}>
          登记收到
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={stop}>
          取消
        </Button>
      </div>
    </div>
  );

  return (
    <Block title="材料">
      {lines.length > 0 ? (
        <ul className="space-y-2">
          {lines.map((line) => (
            <li key={line.material} className={card}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate type-body font-medium text-idpxyz-textBright">{words.material(line.material)}</div>
                  <div className="type-caption leading-4 text-idpxyz-breadcrumb">
                    {line.inHand
                      ? `${formatInstant(line.inHand.receivedAt)} 收到，${words.operator(line.inHand.receivedBy)} 登记`
                      : line.required
                        ? '还没收到'
                        : '没有在手的'}
                    {line.required ? '' : '，规则没有要求'}
                  </div>
                  {line.revoked.map((receipt) => (
                    <div key={`${receipt.receivedAt}-${receipt.revokedAt}`} className="type-caption leading-4 text-idpxyz-breadcrumb">
                      {formatInstant(receipt.receivedAt)} 收到的那一份已撤销（{words.operator(receipt.revokedBy ?? '')}，{formatInstant(receipt.revokedAt ?? '')}）
                    </div>
                  ))}
                </div>
                {!open || !mayReceive ? null : line.inHand ? (
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setRevoking(line.inHand ?? null)}>
                    撤销收讫
                  </Button>
                ) : receiving === line.material && !other ? null : (
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => start(line.material, false)}>
                    收到了
                  </Button>
                )}
              </div>
              {open && mayReceive && receiving === line.material && !other && !line.inHand ? form : null}
            </li>
          ))}
        </ul>
      ) : (
        <p>还没有登记收到任何材料。</p>
      )}
      {!open ? null : !mayReceive ? (
        <NotYours action="登记材料" decision={claimScreeningDecision} />
      ) : other ? (
        <div className={card}>
          <div className="type-body font-medium text-idpxyz-textBright">收到别的材料</div>
          {form}
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => start('', true)}>
          收到别的材料…
        </Button>
      )}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={revoking !== null}
        tone="danger"
        title={`撤销「${revoking ? words.material(revoking.material) : ''}」的收讫`}
        message="登错了、或这份材料不能采信时撤销。原来的记录留着，只是不再算收到。"
        confirmLabel="撤销收讫"
        cancelLabel="先不撤"
        onConfirm={() => {
          const receipt = revoking;
          setRevoking(null);
          if (receipt) void onReceipt('撤销收讫', () => revokeClaimMaterial(reference, receipt.material, receipt.receivedAt, instantNowText()));
        }}
        onCancel={() => setRevoking(null)}
      />
    </Block>
  );
}

// ---- 补充期限 ----

function SupplementBlock({ claim, history, busy, run }: { claim: ClaimItemRecord; history: readonly string[]; busy: boolean; run: Run }) {
  const mayExtend = useMayMakeDecision(claimRulingDecision);
  const [open, setOpen] = useState(false);
  const [deadline, setDeadline] = useState('');
  const [reason, setReason] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const current = claim.supplementDeadline;
  const submit = () => {
    if (deadline === '') return setBlocked('请填新的截止时间。');
    const at = Date.parse(deadline);
    if (at <= Date.now() || (current !== undefined && at <= Date.parse(current))) return setBlocked('新的截止时间要晚于原来的，也要晚于现在。');
    if (reason.trim() === '') return setBlocked('请写为什么延期。');
    setBlocked(null);
    void run('延长补充期限', () => extendClaimSupplement(claimReferenceOf(claim), deadline, reason.trim())).then((moved) => {
      if (!moved) return;
      setOpen(false);
      setDeadline('');
      setReason('');
    });
  };
  return (
    <Block title="补充期限">
      <p className="text-idpxyz-text">
        {current ? `客户要在 ${formatInstant(current)} 前补齐材料${claim.stage === 'SUPPLEMENT_OVERDUE' ? '，已经过了' : ''}。` : '还没有给客户截止时间。'}
        {history.length > 1 ? `延过 ${history.length - 1} 次，最早给的是 ${formatInstant(history[0])}。` : ''}
      </p>
      {!mayExtend ? (
        <NotYours action="延长期限" decision={claimRulingDecision} />
      ) : open ? (
        <div className={`${card} space-y-2`}>
          <Field label="延到什么时候" required>
            <InstantInput
              future
              value={deadline}
              onChange={(next) => {
                setDeadline(next);
                setBlocked(null);
              }}
            />
          </Field>
          <Field label="为什么延期" required>
            <input className={inputClass} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} />
          </Field>
          <Blocked text={blocked} />
          <div className="flex gap-2">
            <Button type="button" className={primaryActionClass} size="sm" disabled={busy} onClick={submit}>
              延长期限
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
              取消
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setOpen(true)}>
          延长期限…
        </Button>
      )}
    </Block>
  );
}

// ---- 责任 ----

function ConclusionFields({ conclusion, basis, busy, onConclusion, onBasis }: {
  conclusion: string;
  basis: string;
  busy: boolean;
  onConclusion: (next: string) => void;
  onBasis: (next: string) => void;
}) {
  return (
    <>
      <Field label="责任结论" required>
        <select className={inputClass} value={conclusion} disabled={busy} onChange={(event) => onConclusion(event.target.value)}>
          <option value="">请选择</option>
          {claimConclusionCodes.map((code) => (
            <option key={code} value={code}>
              {labelFor(code)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="依据" required hint="凭哪些事实与条款得出这个结论，例如签收记录、轨迹、合同的赔付条款。">
        <textarea className={inputClass} rows={3} value={basis} disabled={busy} onChange={(event) => onBasis(event.target.value)} />
      </Field>
    </>
  );
}

function ConcludeBlock({ claim, handling, busy, run }: { claim: ClaimItemRecord; handling: ClaimHandlingResponseBody; busy: boolean; run: Run }) {
  const mayConclude = useMayMakeDecision(claimConclusionDecision);
  const [conclusion, setConclusion] = useState('');
  const [basis, setBasis] = useState('');
  const [reviewBy, setReviewBy] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const review = handling.review;
  const derived = review?.deadline;
  const submit = () => {
    if (conclusion === '') return setBlocked('请选责任结论。');
    if (basis.trim() === '') return setBlocked('请写依据。');
    if (!derived && reviewBy === '') return setBlocked('请给客户一个申请复核的截止时间。');
    if (!derived && Date.parse(reviewBy) <= Date.now()) return setBlocked('复核的截止时间要晚于现在。');
    setBlocked(null);
    void run('认定责任', () => concludeClaim(claimReferenceOf(claim), conclusion, basis.trim(), derived ? undefined : reviewBy));
  };
  return (
    <Block title="责任认定">
      {!mayConclude ? (
        <NotYours action="认定责任" decision={claimConclusionDecision} />
      ) : (
        <div className={`${card} space-y-2`}>
          <ConclusionFields
            conclusion={conclusion}
            basis={basis}
            busy={busy}
            onConclusion={(next) => {
              setConclusion(next);
              setBlocked(null);
            }}
            onBasis={(next) => {
              setBasis(next);
              setBlocked(null);
            }}
          />
          {derived ? (
            <p>按客户服务规则，客户可在 {formatInstant(derived)} 前申请复核。</p>
          ) : (
            <>
              <p>{undecidedReasonText(review?.reason)}</p>
              <Field label="客户可在什么时候之前申请复核" required>
                <InstantInput
                  future
                  value={reviewBy}
                  onChange={(next) => {
                    setReviewBy(next);
                    setBlocked(null);
                  }}
                />
              </Field>
            </>
          )}
          <Blocked text={blocked} />
          <Button type="button" className={primaryActionClass} disabled={busy} onClick={submit}>
            记下责任结论
          </Button>
          <p className="type-caption leading-4">记下之后要改，只能在复核期内复核。责任成立的，接着核定赔多少。</p>
        </div>
      )}
    </Block>
  );
}

function ReviewBlock({ claim, busy, run }: { claim: ClaimItemRecord; busy: boolean; run: Run }) {
  const mayReview = useMayMakeDecision(claimReviewDecision);
  const [open, setOpen] = useState(false);
  const [conclusion, setConclusion] = useState('');
  const [basis, setBasis] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const reviewable = claim.reviewBy !== undefined && Date.parse(claim.reviewBy) > Date.now();
  const submit = () => {
    if (conclusion === '') return setBlocked('请选复核后的结论；维持原结论的选原来那一个。');
    if (basis.trim() === '') return setBlocked('请写依据。');
    setBlocked(null);
    void run('复核', () => reviewClaim(claimReferenceOf(claim), conclusion, basis.trim())).then((moved) => {
      if (!moved) return;
      setOpen(false);
      setConclusion('');
      setBasis('');
    });
  };
  return (
    <Block title="责任结论">
      <p className="text-idpxyz-text">
        {claim.conclusion ? labelFor(claim.conclusion) : '—'}
        {claim.concludedAt ? `，${formatInstant(claim.concludedAt)} 认定` : ''}
        {claim.priorConclusion ? `；复核前是${labelFor(claim.priorConclusion)}` : ''}。
        {claim.reviewBy ? (reviewable ? `客户可在 ${formatInstant(claim.reviewBy)} 前申请复核。` : `复核期到 ${formatInstant(claim.reviewBy)} 为止，已经过了，结论不能再改。`) : ''}
      </p>
      {!reviewable ? null : !mayReview ? (
        <NotYours action="复核" decision={claimReviewDecision} />
      ) : open ? (
        <div className={`${card} space-y-2`}>
          <ConclusionFields
            conclusion={conclusion}
            basis={basis}
            busy={busy}
            onConclusion={(next) => {
              setConclusion(next);
              setBlocked(null);
            }}
            onBasis={(next) => {
              setBasis(next);
              setBlocked(null);
            }}
          />
          <p>选原来那一个就是维持原结论，也会记下这次复核。</p>
          <Blocked text={blocked} />
          <div className="flex gap-2">
            <Button type="button" className={primaryActionClass} size="sm" disabled={busy} onClick={submit}>
              记下复核结果
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
              取消
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setOpen(true)}>
          客户申请复核…
        </Button>
      )}
    </Block>
  );
}

// ---- 撤回 ----

function WithdrawBlock({ claim, busy, run }: { claim: ClaimItemRecord; busy: boolean; run: Run }) {
  const mayWithdraw = useMayMakeDecision(claimRecordOnBehalfDecision);
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  // 撤回是偶尔才有的事，没有这一种授予的人不必在每项索赔底下读一句说明。
  if (!mayWithdraw) return null;
  return (
    <Block title="客户要撤回">
      {open ? (
        <div className={`${card} space-y-2`}>
          <Field label="客户原件" required hint="客户要求撤回的那一份：邮件主题、工单号或存档编号。">
            <input
              className={inputClass}
              value={original}
              disabled={busy}
              onChange={(event) => {
                setOriginal(event.target.value);
                setBlocked(null);
              }}
            />
          </Field>
          <Blocked text={blocked} />
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => (original.trim() === '' ? setBlocked('请填客户原件的编号。') : setConfirming(true))}
            >
              撤回索赔
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
              取消
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setOpen(true)}>
          替客户撤回…
        </Button>
      )}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirming}
        tone="danger"
        title="撤回这项索赔"
        message="撤回之后不再往下办，也不能恢复；客户又要索赔的，另外登记一项。"
        confirmLabel="确认撤回"
        cancelLabel="先不撤"
        onConfirm={() => {
          setConfirming(false);
          void run('撤回索赔', () => withdrawClaim(claimReferenceOf(claim), original.trim()));
        }}
        onCancel={() => setConfirming(false)}
      />
    </Block>
  );
}

// ---- 经过 ----

function TimelineBlock({ claim, handling, words }: { claim: ClaimItemRecord; handling: ClaimHandlingResponseBody; words: ClaimWords }) {
  const entries = claimTimeline(claim, handling.records ?? [], words);
  return (
    <Block title="办理记录">
      <ol className="space-y-2.5 border-l border-idpxyz-border pl-3">
        {entries.map((entry, index) => (
          <li key={`${entry.at}-${index}`}>
            <div className="type-body leading-5 text-idpxyz-textBright">{entry.title}</div>
            {entry.note ? <div className="break-words type-body leading-5 text-idpxyz-text">{entry.note}</div> : null}
            <div className="type-caption leading-4 text-idpxyz-breadcrumb">
              <time dateTime={entry.at}>{formatInstant(entry.at)}</time>，{entry.by}
            </div>
          </li>
        ))}
      </ol>
    </Block>
  );
}

/** 还在办、材料与撤回还有用的几步。 */
const openStages: readonly string[] = ['AWAITING_SCREEN', 'AWAITING_SUPPLEMENT', 'SUPPLEMENT_OVERDUE', 'AWAITING_CONCLUSION'];

/** 责任已有结论的两步：还没核定赔付的，与都办完了的。 */
const concludedStages: readonly string[] = ['AWAITING_COMPENSATION', 'CONCLUDED'];

/** 索赔这一侧要收到结算的「赔付已核定」才翻到下一步，隔这么久再读一次列表。 */
const standingCatchesUpMs = 4_000;

export function ClaimDetail({ row, names, onClose, onChanged }: { row: ClaimItemRecord; names: PartyNames; onClose: () => void; onChanged: () => void }) {
  const { addToast } = useToast();
  const mayRecover = useMayMakeDecision(recoveryHandlingDecision);
  const [answer, setAnswer] = useState<ApiResult<ClaimHandlingResponseBody> | null>(null);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);
  /** 结论落了、没转给账务：再下一次同样的结论就补交，原结论与记录都不变。 */
  const [unsent, setUnsent] = useState(false);
  const { batch, itemId } = row;
  const asked = useRef(0);

  const load = useCallback(() => {
    const turn = ++asked.current;
    return describeClaim({ batch, item: itemId }).then((next) => {
      // 连着办两步时先发的那一问可能后到，只认最后一问。
      if (turn === asked.current) setAnswer(next);
    });
  }, [batch, itemId]);
  useEffect(() => {
    void load();
    return () => {
      asked.current += 1;
    };
  }, [load]);

  const handling = answer?.kind === 'outcome' && answer.body.outcome === 'CLAIM_DESCRIBED' ? answer.body : null;
  // 列表那一行可能比详情旧一步（刚办完、列表还在重读），以详情为准。
  const claim = handling?.claim ?? row;
  const words = useClaimWords(handling?.related);
  const reference: ClaimReference = claimReferenceOf(claim);

  const settle = async (said: OperatorNote, moved: boolean) => {
    // 往前走了一步的，行可能随即离开当前的筛选、详情跟着收起：结果用浮条说，不留在会消失的地方。没办成的留在原处，人要照着改。
    if (moved) {
      addToast({ type: 'success', title: said.text, message: claim.documentNumber ?? claim.itemId });
      setNote(null);
    } else {
      setNote(said);
    }
    await load();
    setPending(false);
    if (moved) onChanged();
  };

  const run: Run = async (label, send) => {
    setPending(true);
    setNote(null);
    const reply = await send();
    const moved = reply.kind === 'outcome' && claimMoved(reply.body.outcome);
    await settle(commandNoteOf(label, reply, claimDecisionText, (body) => body.outcome), moved);
    return moved;
  };
  /** 认定与复核多一件事：没转给账务的要记着。 */
  const runConclusion: Run = async (label, send) => {
    let held = false;
    const moved = await run(label, async () => {
      const reply = await send();
      held = reply.kind === 'outcome' && reply.body.handoffPending === true;
      return reply;
    });
    setUnsent(held);
    return moved;
  };
  const onReceipt = async (label: string, send: () => Promise<ApiResult<ClaimReceiptResponseBody>>) => {
    setPending(true);
    setNote(null);
    const reply = await send();
    const done = reply.kind === 'outcome' && reply.body.outcome !== 'REFUSED';
    await settle(commandNoteOf(label, reply, claimReceiptText, (body) => body.outcome), done);
    return done;
  };

  // 一份对象给到底：立项窗口按它认「还是同一次打开」。
  const recoverySeed = useMemo(() => ({ parcel: claim.target, kind: claim.kind, claim: { batch, item: itemId } }), [claim.target, claim.kind, batch, itemId]);
  const open = openStages.includes(claim.stage);
  const concluded = concludedStages.includes(claim.stage);
  const supplementing = claim.stage === 'AWAITING_SUPPLEMENT' || claim.stage === 'SUPPLEMENT_OVERDUE';
  return (
    <ExceptionDetailPanel
      ariaLabel={`索赔 ${claim.documentNumber ?? claim.itemId}`}
      title={claim.documentNumber ?? claim.itemId}
      status={claimStatus(claim)}
      subtitle={`${words.kind(claim.kind)} · 客户 ${formatInstant(claim.submittedAt)} 提出`}
      facts={[
        { label: objectNouns.customer, value: names.account(claim.customer) ?? claim.customer },
        { label: objectNouns.parcelNumber, value: claim.target },
        { label: '谁提的', value: claim.applicant ?? '没有写' },
        { label: '客户合同', value: claim.contract },
      ]}
      technical={[
        { label: claimNumberName, value: claim.documentNumber ?? absenceText(claim.documentNumberAbsence) },
        // 客服代登记的没有客户自己的批次与编号，那两格是系统占的位，不摆给人当成客户的号。
        ...(recordedOnBehalf(claim)
          ? [{ label: '登记标识', value: claim.itemId }]
          : [
              { label: '客户的索赔项编号', value: claim.itemId },
              { label: '客户的提交批次', value: claim.batch },
            ]),
        { label: '包裹标识', value: claim.target },
        { label: '客户编码', value: claim.customer },
        { label: '索赔类型码', value: claim.kind },
        { label: '审核依据', value: claim.screenBasis ?? '' },
        { label: '补资料通知', value: claim.supplementNotice ?? '' },
        { label: '第几次更新', value: `第 ${claim.revision} 次` },
      ]}
      onClose={onClose}
    >
      {note ? (
        <div role="status" className={`${card} ${note.tone === 'outcome' ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}`}>
          {note.text}
          <TechnicalDetails rows={note.technical} />
        </div>
      ) : null}
      {unsent && claim.conclusion ? (
        <div className={`${card} space-y-2`}>
          <p className="text-idpxyz-text">责任结论已经记下，还没有转给账务。</p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() => void runConclusion('转给账务', () => concludeClaim(reference, claim.conclusion ?? '', '重新转给账务'))}
          >
            再转一次
          </Button>
        </div>
      ) : null}
      {answer === null ? (
        <p>正在读取办理情况…</p>
      ) : handling === null ? (
        <div className="space-y-2">
          <p>
            {answer.kind === 'outcome'
              ? '没有找到这项索赔的办理情况，刷新列表后再看。'
              : commandNoteOf('读取办理情况', answer, () => '', () => '').text}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
            再读一次
          </Button>
        </div>
      ) : (
        <>
          {claim.stage === 'AWAITING_CONCLUSION' ? <ConcludeBlock claim={claim} handling={handling} busy={pending} run={runConclusion} /> : null}
          {concluded ? <ReviewBlock claim={claim} busy={pending} run={runConclusion} /> : null}
          {concluded ? (
            <ClaimCompensationBlock
              claim={reference}
              conclusionVersion={claim.conclusionVersion}
              partial={claim.conclusion === 'PARTIALLY_ESTABLISHED'}
              words={words}
              onDecided={(text) => {
                addToast({ type: 'success', title: text, message: claim.documentNumber ?? claim.itemId });
                onChanged();
                window.setTimeout(() => {
                  void load();
                  onChanged();
                }, standingCatchesUpMs);
              }}
            />
          ) : null}
          <EligibilityBlock claim={claim} handling={handling} words={words} busy={pending} run={run} />
          {supplementing ? <SupplementBlock claim={claim} history={handling.deadlineHistory ?? []} busy={pending} run={run} /> : null}
          <MaterialsBlock claim={claim} handling={handling} words={words} open={open} busy={pending} onReceipt={onReceipt} />
          <TimelineBlock claim={claim} handling={handling} words={words} />
          {mayRecover ? (
            <Block title="向供应商追偿">
              <RecoveryEntry
                seed={recoverySeed}
                note="责任在承运或报关的供应商时，赔给客户的可以向它追。不用等这项索赔办完：供应商的期限从它经手那天就在走。"
              />
            </Block>
          ) : null}
          {open ? <WithdrawBlock claim={claim} busy={pending} run={run} /> : null}
        </>
      )}
    </ExceptionDetailPanel>
  );
}
