import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { useMarkUnsavedInput } from '../../templates/unsaved-input';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import type { ApiResult } from '../catalogue-api';
import type { BusinessPartyListResponseBody } from './api';
import { deactivationPresetOf, withoutDeactivationPreset, type DeactivationPreset, type RegisterPageBook } from './business-parties-address';
import { BusinessPartyRegistrationForm } from './BusinessPartyRegistrationForm';
import { listOurCompanies } from './company-parties';
import { IdentityDeactivationForm } from './IdentityDeactivationForm';
import { useVisited } from './keep-alive-tabs';
import { useRegisterList } from './register-list';
import { RegisterView } from './RegisterView';

const headings: Record<RegisterPageBook, { title: string; subtitle: string }> = {
  'business-party': {
    title: '新增往来单位',
    subtitle: '登记单位基本信息，并按需建立合作关系。',
  },
  'identity-deactivation': {
    title: '停用',
    subtitle: '停用后不再按它办新业务，已有记录保留；公司主体与客户账户也在这里停用',
  },
};

/**
 * 占整页的两张登记表单：新增往来单位、身份停用。盖在工作台上面，工作台藏着不卸，退出后还是原来那个样子。
 *
 * 停用一个命令带种类，公司主体与客户账户的停用也走这里：三个身份读口里只有往来单位这一册把停用时间与来源单据都读得回来，
 * 登在哪里看得见结果就摆哪里。两张表单各有各的入口，页上不摆互相切换的签；带着地址从一张换到另一张时，先前那张仍挂着，
 * 填了一半的不丢。
 */
export function BusinessPartyRegisterPage({
  register,
  parties,
  onChanged,
  onRegistered,
  onLeave,
}: {
  register: RegisterPageBook;
  parties: ApiResult<BusinessPartyListResponseBody> | null;
  /** 登了一家或停了一个，页面那几册要重读。 */
  onChanged: () => void;
  /** 登好一家：退出这一页，回列表去看它。读不出登的是谁时是 null。 */
  onRegistered: (partyId: string | null) => void;
  onLeave: () => void;
}) {
  const { addToast } = useToast();
  const ourCompanies = useRegisterList(listOurCompanies);
  const seen = useVisited(register);

  // 公司主体、客户账户那边带着「停用谁」过来：读到就交给表单并从地址里去掉，换标签回来重新挂上时不会再填一遍。
  const ownHash = useOwnHash();
  const [preset, setPreset] = useState<DeactivationPreset | null>(null);
  const readPreset = () => {
    const now = ownHash();
    const next = deactivationPresetOf(now);
    if (next === null) return;
    setPreset(next);
    window.history.replaceState(window.history.state, '', withoutDeactivationPreset(now));
  };
  useEffect(readPreset, []);
  useOwnAddressChange(readPreset);

  const [unsaved, setUnsaved] = useState<Record<RegisterPageBook, boolean>>({ 'business-party': false, 'identity-deactivation': false });
  // 各表单一个稳定的回调：表单在卸载时报 false，回调换了引用会在每次渲染多报一轮。
  const report = useMemo(() => {
    const of = (book: RegisterPageBook) => (next: boolean) => setUnsaved((before) => (before[book] === next ? before : { ...before, [book]: next }));
    return { 'business-party': of('business-party'), 'identity-deactivation': of('identity-deactivation') };
  }, []);
  const anyUnsaved = Object.values(unsaved).some(Boolean);
  // 表单自己也挂了一份（useUnsavedGuard）；停用表单把它关了，因为带过来的那两格不算人填的，这里照它对着预填报上来的再兜一次。
  useMarkUnsavedInput(anyUnsaved);
  useEffect(() => {
    if (!anyUnsaved) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [anyUnsaved]);

  const [confirming, setConfirming] = useState(false);
  // 新增往来单位那张表单自己问（存草稿还是不要了），它把那一问挂在这里。
  const leaveCreation = useRef<(() => void) | null>(null);
  const requestLeave = () => {
    if (register === 'business-party' && leaveCreation.current) leaveCreation.current();
    else if (anyUnsaved) setConfirming(true);
    else onLeave();
  };

  const heading = headings[register];
  return (
    <RegisterView title={heading.title} subtitle={heading.subtitle} backLabel="返回往来单位" onBack={requestLeave}>
      {seen('business-party') ? (
        <div className={register === 'business-party' ? 'contents' : 'hidden'}>
          <BusinessPartyRegistrationForm
            leaveCreation={leaveCreation}
            ourCompanies={ourCompanies.answer?.kind === 'outcome' ? ourCompanies.answer.body.parties : null}
            companyReadFailed={ourCompanies.answer !== null && ourCompanies.answer.kind !== 'outcome'}
            retryCompanies={ourCompanies.retry}
            onRegistered={(sent) => {
              onChanged();
              addToast({ type: 'success', title: '往来单位已登记' });
              // 停用那张还填着没提交时不自动离开：离开会把它连表单一起卸掉。
              if (!unsaved['identity-deactivation']) onRegistered(sent?.partyId ?? null);
            }}
            onUnsavedChange={report['business-party']}
            onCancel={onLeave}
          />
        </div>
      ) : null}
      {seen('identity-deactivation') ? (
        <div className={register === 'identity-deactivation' ? 'contents' : 'hidden'}>
          <IdentityDeactivationForm parties={parties} onDeactivated={onChanged} preset={preset} onUnsavedChange={report['identity-deactivation']} />
        </div>
      ) : null}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirming}
        tone="warning"
        title="离开这一页？"
        message="有内容还没有保存，离开后填写的内容不会保留。"
        confirmLabel="离开"
        cancelLabel="继续填写"
        onConfirm={() => {
          setConfirming(false);
          onLeave();
        }}
        onCancel={() => setConfirming(false)}
      />
    </RegisterView>
  );
}
