import type { ApiResult } from '../catalogue-api';
import { assignMasterCode, readMasterRules } from '../document-numbering/master-api';
import { masterIssue, type MasterRule } from '../document-numbering/master-codes';
import { previewNewBusinessParty, registerCommercial } from './api';
import { businessPartyPayloadOf } from './business-party-form';
import {
  onboardingPartyDraftOf,
  onboardingRelationshipDrafts,
  runOnboardingSave,
  type PartyOnboardingDraft,
} from './business-party-onboarding';
import { partyRelationshipPayloadOf } from './party-relationship-form';
import { firstProfileOf } from './party-create';
import type { CreationSession, Progress } from './party-creation-session';
import type { RegistrationResponseBody } from '../../components/registration';

type Result = ApiResult<RegistrationResponseBody>;
export function refusal(result: Result) {
  if (result.kind === 'outcome')
    return (
      result.body.cause ||
      (result.body.outcome === 'CONTENT_CONFLICT' ? '该编码或版本已被占用，请核对已有档案。' : '登记未被接受，请核对填写内容。')
    );
  if (result.kind === 'callerProblem') return result.detail || '请检查输入内容与编号规则。';
  if (result.kind === 'notGranted') return '当前账号缺少登记权限。';
  return '未能确认结果。请检查网络后使用原请求核实，不要重复建档。';
}
function unknown(result: ApiResult<unknown>) {
  return result.kind === 'transport' || result.kind === 'noAnswer';
}

interface Submission {
  session: CreationSession;
  filled: PartyOnboardingDraft;
  rule: MasterRule;
  zone: string;
  checkpoint: (session: CreationSession) => void;
}
export interface SaveResult {
  message?: string;
  completed?: PartyOnboardingDraft;
}

// 预检失败不取号。响应丢失时固定时间、编码、批准凭据及关系组合，只有用户主动重试才重放同一笔。
export async function saveCreation({ session, filled, rule, zone, checkpoint }: Submission): Promise<SaveResult> {
  const previous = session.progress;
  const payload = (d: PartyOnboardingDraft) => businessPartyPayloadOf(onboardingPartyDraftOf(d), zone);
  if (!filled.registeredPartyId && !previous?.uncertain) {
    let answer = await previewNewBusinessParty(payload(filled));
    // 预览没有占号。另一人先登记时，仅自动编号可以换一份新预览重新核对。
    if (!previous && !session.draft.partyId && answer.kind === 'outcome' && answer.body.outcome === 'CONTENT_CONFLICT') {
      const latest = await readMasterRules();
      const current = latest.kind === 'outcome' ? latest.body.rules.find((row) => row.kind === rule.kind) : undefined;
      if (current?.next && current.next !== filled.partyId && current.revision === rule.revision) {
        answer = await previewNewBusinessParty(payload({ ...filled, partyId: current.next }));
      }
    }
    if (answer.kind !== 'outcome' || answer.body.outcome !== 'VALIDATED') {
      return {
        message:
          answer.kind === 'outcome' || answer.kind === 'callerProblem' ? refusal(answer) : '预检未完成，请检查连接和登记权限后重试。',
      };
    }
  }
  const auto = previous?.auto ?? !session.draft.partyId;
  let progress: Progress = previous ?? {
    requestId: crypto.randomUUID(),
    kind: rule.kind,
    revision: rule.revision,
    auto,
    code: auto ? '' : filled.partyId,
    at: filled.effectiveFrom,
    zone,
    step: 'assign',
    uncertain: true,
  };
  const persist = (draft: PartyOnboardingDraft, job: Progress | null) => checkpoint({ ...session, draft, progress: job });
  if (auto && !progress.code) {
    persist({ ...session.draft, ourCompanies: filled.ourCompanies }, progress);
    const answer = await assignMasterCode({ ...rule, kind: progress.kind, revision: progress.revision }, progress.requestId);
    if (answer.kind !== 'outcome' || answer.body.outcome !== 'ASSIGNED' || !answer.body.code) {
      if (answer.kind === 'outcome') persist(session.draft, null);
      return {
        message: answer.kind === 'outcome' ? masterIssue(answer.body) || '取号失败，请刷新编号规则。' : '取号结果待核实，请用原请求重试。',
      };
    }
    progress = { ...progress, code: answer.body.code };
  }
  progress = { ...progress, at: filled.effectiveFrom };
  const issuing = { ...filled, partyId: progress.code };
  const profile = firstProfileOf(session.profile, issuing, zone);
  const relations = onboardingRelationshipDrafts(issuing);
  const result = await runOnboardingSave(issuing, relations, {
    checkpoint: (draft, step) => {
      progress = { ...progress, step, uncertain: true };
      persist(draft, progress);
    },
    party: () => registerCommercial('business-party', payload(issuing)),
    profile: profile ? () => registerCommercial('business-party-profile', { profiles: [profile] }) : undefined,
    relationship: (r) => registerCommercial('party-relationship', partyRelationshipPayloadOf(r, zone)),
  });
  if (result.stopped && result.answer) {
    const uncertain = unknown(result.answer);
    const reset = !uncertain && !result.draft.registeredPartyId && !auto;
    persist(reset ? session.draft : result.draft, reset ? null : { ...progress, uncertain });
    return { message: refusal(result.answer) };
  }
  return { completed: result.draft };
}
