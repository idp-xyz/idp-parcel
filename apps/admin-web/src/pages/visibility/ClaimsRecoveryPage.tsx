import { useState } from 'react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import { RegistrationRefreshScope } from '../../components/registration';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePartyNames } from '../settlement/party-names';
import {
  claimNumberedHash,
  claimStageOf,
  compensationProgressOf,
  compensationsHash,
  everyProgress,
  recoveriesHash,
  recoveryStageOf,
  withoutOtherTabs,
} from './claims-address';
import { everyClaimStage } from './claim-stages';
import { ClaimCompensationsWorkbench } from './ClaimCompensationsWorkbench';
import { ClaimsWorkbench } from './ClaimsWorkbench';
import { everyRecoveryStage } from './recovery-stages';
import { RecoveriesWorkbench } from './RecoveriesWorkbench';

// 索赔与追偿（visibility-exception），三签：客户索赔（ClaimsWorkbench）、赔付（ClaimCompensationsWorkbench，接结算的核定册）与追偿
// （RecoveriesWorkbench）。索赔与它赔的钱是同一件事的两头，办的人不必为看钱换一页。
//
// 几个对象各有独立的生命周期，分签而不折进一张表：客户赔付不等追偿完成，追偿也不等客户索赔。

const claimsTab = 'claims';
const compensationsTab = 'compensations';
const recoveriesTab = 'recoveries';

const tabContent = 'flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden';

/** 地址指名的那一签；赔付与追偿两签的地址上总写着自己那个参数。 */
function tabNamedIn(hash: string): string | null {
  if (compensationProgressOf(hash) !== null) return compensationsTab;
  if (recoveryStageOf(hash) !== null) return recoveriesTab;
  return claimStageOf(hash) === everyClaimStage ? null : claimsTab;
}

/**
 * 索赔与追偿。签的顺序按客户方向的发生先后：先有客户索赔这件运营最常处理的事，赔付紧跟着它，追偿独立发起排最后。
 * 客户名与责任方名从往来单位册转写，读不到时显编码。
 */
export function ClaimsRecoveryPage() {
  const names = usePartyNames();
  const [tab, setTabState] = useState(() => tabNamedIn(window.location.hash) ?? claimsTab);
  // 首页的队列、别处的链接指名了哪一签，人停在别的签上时把签翻过来，不然点进来看到的不是那几项。地址上一个都没写、人却停在赔付或
  // 追偿签上，是点了指向某项索赔的链接。
  useOwnAddressChange(() => {
    const named = tabNamedIn(window.location.hash);
    setTabState((current) => named ?? (current === compensationsTab || current === recoveriesTab ? claimsTab : current));
  });
  const place = (next: string, hash: string) => {
    setTabState(next);
    if (hash.startsWith('#/')) window.history.replaceState(window.history.state, '', hash);
  };
  const setTab = (next: string) => {
    const hash = window.location.hash;
    if (next === compensationsTab) place(next, compensationsHash(hash, compensationProgressOf(hash) ?? everyProgress));
    else if (next === recoveriesTab) place(next, recoveriesHash(hash, recoveryStageOf(hash) ?? everyRecoveryStage));
    else place(next, withoutOtherTabs(hash));
  };
  return (
    <RegistrationRefreshScope>
      <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
        <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col overflow-hidden gap-0">
          <TabsList className="px-4 shrink-0">
            <TabsTrigger value={claimsTab}>客户索赔</TabsTrigger>
            <TabsTrigger value={compensationsTab}>赔付</TabsTrigger>
            <TabsTrigger value={recoveriesTab}>追偿</TabsTrigger>
          </TabsList>
          <TabsContent value={claimsTab} className={tabContent}>
            <ClaimsWorkbench names={names} />
          </TabsContent>
          <TabsContent value={compensationsTab} className={tabContent}>
            <ClaimCompensationsWorkbench names={names} onOpenClaim={(reference) => place(claimsTab, claimNumberedHash(reference))} />
          </TabsContent>
          <TabsContent value={recoveriesTab} className={tabContent}>
            <RecoveriesWorkbench names={names} />
          </TabsContent>
        </Tabs>
      </div>
    </RegistrationRefreshScope>
  );
}
