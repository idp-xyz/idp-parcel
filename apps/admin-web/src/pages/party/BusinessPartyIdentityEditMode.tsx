import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Building2 } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { RegistrationAnswerNote } from '../../components/registration';
import { moduleInfoById } from '../../navigation';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { partyIdentityOutcomeLabels, type BusinessPartyRecord } from './api';
import {
  businessPartyLocalProblems,
  businessPartyPayloadOf,
  emptyBusinessPartyDraft,
  identificationChanged,
  identificationDraftOf,
  identityCorrectionBasisOf,
  identityCorrectionChanges,
  registeredNumbersChanged,
  suggestedBusinessPartyRevision,
  type BusinessPartyDraft,
} from './business-party-form';
import { BusinessPartyIdentificationFields } from './BusinessPartyIdentificationFields';
import { ProfileReadoutCard } from './LegalEntityProfileReadout';
import { AdvancedGroup, FormGroup, RevisionField, WallTimeField, useRegistrationForm } from './party-registration-fields';
import { problemNote, updateOrdinalLabel } from './presentation';
import { Field } from './PublicationFormFields';
import { advancedGroupOpen } from './registration-form';

const info = moduleInfoById['business-parties'];
const kind = 'business-party';
const advancedPaths = ['businessParties[0].revision', 'businessParties[0].effectiveFrom'];
// 「这次更正」的三格不在表单里、在保存前的核对框里：登记册答的问题落在它们身上时要把那个框重新打开。
const commitPaths = ['businessParties[0].basis', 'businessParties[0].effectiveFrom', 'businessParties[0].revision'];

/**
 * 往来单位对象页的「更正名称与注册号」编辑态（叫法见 identityCorrectionActionLabel）：更正就是同一个编码再登记一笔（CONTEXT「参与方身份」：内容更正形成新的登记修订，
 * 不原地改写），所以壳与载荷仍是「新增往来单位」那一套——useRegistrationForm 与 business-party-form.ts——只是编码锁死、名称与
 * 识别信息预填当前值。识别信息必须预填：一笔修订是整份内容，只改名称时不带原有的号，服务端就当成去掉了它（ADR-0367 决定一）。
 *
 * 与「更新资料」同一种编辑态：住在对象页的概要签里，「保存 / 取消」经 `footerSlot` 钉在页脚，保存前的核对是一个对话框——
 * 列出改了的那几格，「这次更正」的来源单据、生效时间与更新序号在这一步填：来源单据按改动自动写，生效时间预填打开表单的时刻。
 * 不算任何门：名称空不空、修订号连不连续都原样送上去让服务端逐格答（与新增表单同一条纪律）。
 */
export function BusinessPartyIdentityEditMode({
  row,
  ours,
  knownParties,
  footerSlot,
  onLanded,
  onUnsavedChange,
  onCancel,
}: {
  row: BusinessPartyRecord;
  /** 我方公司的往来单位不摆注册号：号只登在公司主体上（ADR-0367 决定一），摆出来也只会被服务端拒。 */
  ours: boolean;
  /** 页面持有的参与方册；没取到传 null，修订号建议按 1 算。 */
  knownParties: readonly BusinessPartyRecord[] | null;
  /** 页脚动作条的槽位元素；null 即还没挂上，动作条暂摆在正文末尾。 */
  footerSlot: HTMLElement | null;
  /** 登记册答 `REGISTERED` 时调用，带送出的草稿（更新序号在里面）。 */
  onLanded: (sent: BusinessPartyDraft | null) => void;
  onUnsavedChange: (unsaved: boolean) => void;
  onCancel: () => void;
}) {
  const timeZone = currentDisplayTimeZone();
  // 基线就是预填进去的那份：只有预填、人什么都没动，不算没提交。
  // 依赖按内容取键而不是整行对象：列表重取会交回一个新对象，内容没变时基线不该跟着重算（生效时间会被刷成新的此刻）。
  const identificationKey = JSON.stringify(identificationDraftOf(row));
  const opening = useMemo<BusinessPartyDraft>(
    () => ({
      ...emptyBusinessPartyDraft(),
      ...(JSON.parse(identificationKey) as ReturnType<typeof identificationDraftOf>),
      partyId: row.partyId,
      name: row.partyName,
      effectiveFrom: wallTimeOf(new Date(), timeZone),
    }),
    [row.partyId, row.partyName, identificationKey, timeZone],
  );
  const form = useRegistrationForm<BusinessPartyDraft>({
    kind,
    empty: () => opening,
    suggestion: (draft) => suggestedBusinessPartyRevision(knownParties, draft.partyId),
    localProblems: businessPartyLocalProblems,
    payloadOf: businessPartyPayloadOf,
    landedOutcome: 'REGISTERED',
    onLanded,
  });
  const { draft, patch, problems, locked } = form;
  useEffect(() => {
    onUnsavedChange(form.unsaved);
  }, [onUnsavedChange, form.unsaved]);
  useEffect(() => () => onUnsavedChange(false), [onUnsavedChange]);
  // 「高级」一组默认收着，人可以点开；格上有问题时自己打开（advancedGroupOpen）。
  const [advancedChoice, setAdvancedChoice] = useState<boolean | null>(null);
  const advancedOpen = advancedGroupOpen(advancedChoice, problems, advancedPaths, false);
  const advancedSummary = `生效时间 ${draft.effectiveFrom.trim().replace('T', ' ') || '未填'} · 更新序号 ${
    form.revisionField.value.trim() || '未填'
  }${form.revisionField.edited ? '（手填）' : '（建议值）'}`;
  // 名称与识别信息都没变就不登新的一笔。
  const changed = draft.name !== row.partyName || identificationChanged(row, draft);
  const correcting = registeredNumbersChanged(row, draft);
  const changes = identityCorrectionChanges(row, row.partyName, form.effectiveDraft);
  // 来源单据按这次改动自动写，人一改就按人的、可复位（做法同「更新资料」）。
  const [basisEdited, setBasisEdited] = useState(false);
  const autoBasis = identityCorrectionBasisOf(changes);
  const [confirming, setConfirming] = useState(false);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  // 登记册答的问题落在「这次更正」那几格上（来源单据空着、序号对不上）：那几格只在核对框里，把它重新打开。
  const commitRefused = commitPaths.some((path) => (problems[path]?.length ?? 0) > 0);
  useEffect(() => {
    if (commitRefused) setConfirming(true);
  }, [commitRefused]);
  const confirm = () => {
    setConfirming(false);
    void form.sendVia((sending, submitDraft) =>
      submitDraft(businessPartyPayloadOf(basisEdited ? sending : { ...sending, basis: autoBasis }, timeZone), sending),
    );
  };
  const renderFooter = (node: ReactNode) => (footerSlot ? createPortal(node, footerSlot) : node);

  return (
    <>
      {/* 限宽：名称与编码两格并排，撑满宽屏的话一格有上千像素；「更新资料」里可填的卡也就这么宽。 */}
      <div className="flex max-w-[60rem] flex-col gap-3">
        <p className="type-body leading-6 text-idpxyz-breadcrumb">
          在 <span className="font-medium text-idpxyz-text">{updateOrdinalLabel(row.revision)}</span>{' '}
          的基础上更正：保存后登记为新的一笔，原来那一笔留在登记记录里。编码不能改——编码变了就是另一家单位。
        </p>
        <ProfileReadoutCard icon={Building2} title="单位身份">
          <div className="flex flex-col gap-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="名称 *" path="businessParties[0].name" problems={problems}>
                <Input value={draft.name} readOnly={locked} className="type-value" aria-label="名称" onChange={(event) => patch({ name: event.target.value })} />
              </Field>
              <Field label="编码" path="businessParties[0].partyId" problems={problems}>
                <Input value={draft.partyId} readOnly className="font-mono type-value text-idpxyz-breadcrumb" aria-label="编码" />
              </Field>
            </div>
            <FormGroup title="识别信息" description="注册号用来认出同一家公司有没有被登过两次；外部系统编码用来与财务等系统对上。都可以不填。">
              <BusinessPartyIdentificationFields
                draft={draft}
                patch={patch}
                problems={problems}
                locked={locked}
                ourCompany={ours}
                correction={
                  correcting
                    ? { note: '已登的注册号改了或去掉了：号真的变了就是另一家单位，应停用本单位、另登新单位；是当初录错了，才在这里填更正依据。' }
                    : undefined
                }
              />
            </FormGroup>
          </div>
        </ProfileReadoutCard>
      </div>
      <Dialog open={confirming} onOpenChange={(open) => (locked ? undefined : setConfirming(open))}>
        <DialogContent
          className="flex max-h-[90vh] max-w-3xl flex-col overflow-hidden"
          // 焦点落在「确认保存」上：默认会落进第一格（来源单据）并把自动写好的那句全选，像是在催人改它。
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            confirmButtonRef.current?.focus();
          }}
        >
          <DialogHeader>
            <div>
              <DialogTitle>保存前核对</DialogTitle>
              <DialogDescription className="mt-1">更正也是登记一笔新的，原来那一笔留在登记记录里。</DialogDescription>
            </div>
          </DialogHeader>
          <DialogBody className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-3">
                <div>
                  <h3 className="type-section font-semibold text-idpxyz-textBright">这次改了什么</h3>
                  <p className="mt-1 type-body leading-5 text-idpxyz-breadcrumb">
                    与当前登记的{updateOrdinalLabel(row.revision)}相比；确认后登记为{updateOrdinalLabel(Number(form.effectiveDraft.revision) || row.revision + 1)}。
                  </p>
                </div>
                {changes.length === 0 ? (
                  <p role="status" className="rounded-md border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2 type-body text-idpxyz-text">
                    名称与识别信息去掉首尾空白之后与当前登记的相同；确认后仍会登记一笔新的。
                  </p>
                ) : (
                  <div className="overflow-x-auto rounded-md border border-idpxyz-border">
                    <table className="w-full min-w-[32rem] text-left type-body">
                      <thead className="bg-idpxyz-sidebar text-idpxyz-breadcrumb">
                        <tr>
                          <th className="px-3 py-2 font-medium">项目</th>
                          <th className="px-3 py-2 font-medium">当前（{updateOrdinalLabel(row.revision)}）</th>
                          <th className="px-3 py-2 font-medium">这一次</th>
                        </tr>
                      </thead>
                      <tbody>
                        {changes.map((change) => (
                          <tr key={change.field} className="border-t border-idpxyz-border align-top">
                            <td className="min-w-28 px-3 py-2 text-idpxyz-text">{change.field}</td>
                            <td
                              className={`max-w-64 whitespace-pre-wrap px-3 py-2 [overflow-wrap:anywhere] text-idpxyz-breadcrumb ${change.before ? 'line-through decoration-idpxyz-border' : ''}`}
                            >
                              {change.before || '—'}
                            </td>
                            <td className={`max-w-64 whitespace-pre-wrap px-3 py-2 [overflow-wrap:anywhere] ${change.after ? 'font-medium text-idpxyz-text' : 'text-idpxyz-breadcrumb'}`}>
                              {change.after || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <FormGroup title="这次更正" description="来源单据按这次改动自动写好，也可以改成合同编号、邮件或审批单号，方便以后追溯。">
                <Field label="来源单据 *" path="businessParties[0].basis" problems={problems}>
                  <div className="flex items-center gap-2">
                    <Input
                      value={basisEdited ? draft.basis : autoBasis}
                      readOnly={locked}
                      className="font-mono type-value"
                      placeholder="合同编号、邮件或审批单号"
                      aria-label="来源单据"
                      onChange={(event) => {
                        setBasisEdited(true);
                        patch({ basis: event.target.value });
                      }}
                    />
                    {basisEdited ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className="shrink-0 type-body text-idpxyz-breadcrumb"
                        disabled={locked}
                        onClick={() => {
                          setBasisEdited(false);
                          patch({ basis: '' });
                        }}
                      >
                        用自动写的
                      </Button>
                    ) : null}
                  </div>
                </Field>
              </FormGroup>
              <AdvancedGroup open={advancedOpen} onToggle={() => setAdvancedChoice(!advancedOpen)} summary={advancedSummary}>
                <WallTimeField
                  label="生效时间 *"
                  path="businessParties[0].effectiveFrom"
                  problems={problems}
                  value={draft.effectiveFrom}
                  locked={locked}
                  timeZone={timeZone}
                  note="默认是打开这张表单的时刻；可以改到未来。"
                  onChange={(effectiveFrom) => patch({ effectiveFrom })}
                />
                <RevisionField
                  label="更新序号"
                  path="businessParties[0].revision"
                  problems={problems}
                  {...form.revisionField}
                  note="系统按已登记的记录自动算好，一般不用改。保存时提示序号对不上，说明列表已过时，刷新后再试。"
                />
              </AdvancedGroup>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" disabled={locked} onClick={() => setConfirming(false)}>
              返回修改
            </Button>
            <Button ref={confirmButtonRef} variant="default" className={primaryActionClass} disabled={locked} onClick={confirm}>
              确认保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {renderFooter(
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 type-body">
            <RegistrationAnswerNote state={form.state} owner={info.owner} outcomeLabels={partyIdentityOutcomeLabels} problemNote={problemNote} />
            {!changed && form.state.kind === 'idle' ? <p className="text-idpxyz-breadcrumb">名称与识别信息都没有改动，不用保存。</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="outline" disabled={locked} onClick={onCancel}>
              取消
            </Button>
            <Button variant="default" className={primaryActionClass} onClick={() => setConfirming(true)} disabled={locked || !form.canSend || !changed}>
              {locked ? '保存中…' : '保存'}
            </Button>
          </div>
        </div>,
      )}
    </>
  );
}
