import { useCallback, useMemo } from 'react';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { useAnswer } from '../../query/answers';
import { useTabReturn } from '../../templates';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { listBusinessParties } from './api';
import { identityEditHash, identityEditRequested, profileEditHash, profileEditRequested } from './business-parties-address';
import { partyTileKindOfRow } from './business-parties-workbench';
import { partyRolesOf } from './business-party-list';
import { BusinessPartyDetailPage } from './BusinessPartyDetailPage';
import { validityWindow } from './party-directory';
import { BookContext } from './party-workspace-context';
import { partyAnswersDomain } from './party-writes';
import { useParties } from './use-party-network';

/**
 * 一家单位的完整详情，在壳层是自己的一张标签：读这家单位自己的那一行、管「更新资料」「更正名称」两种编辑态的进出。内容在
 * BusinessPartyDetailPage。编辑态住在地址上，刷新与浏览器后退都按地址走。
 */
export function BusinessPartyObjectPage({ partyId, hash, setHash }: { partyId: string; hash: string; setHash: (next: string) => void }) {
  // 「走到哪一步」「和我们哪家合作」要看好几册才说得出，与工作台读的是同一份缓存；这家单位自己的那一行另按编码问，不等它们。
  const data = useParties();
  const windowDates = validityWindow(new Date());
  const object = useAnswer([partyAnswersDomain, 'directory-object', partyId, windowDates], () =>
    listBusinessParties({ filters: { exactPartyId: [partyId], validityWindow: [windowDates] } }),
  );
  const row = object.answer?.kind === 'outcome' ? (object.answer.body.parties.find((party) => party.partyId === partyId) ?? null) : null;

  const tabReturn = useTabReturn();
  // 退出从列表右栏进来的编辑态时，要把自己这一张标签关掉（票 business-party-redesign/14）。
  const ownTabId = useWorkspaceTabPanel()?.tabId ?? null;
  // 自己压进去的用后退退出，刷新或直接落在编辑态的用替换；退出后还要去别处时替换再走，并同步 setHash——紧接着切标签时
  // hashchange 已不归本标签，useOwnAddressChange 会把它滤掉。
  const pushedIdentity = usePushedAddress();
  const pushedProfile = usePushedAddress();
  const exit = (pushed: ReturnType<typeof usePushedAddress>, without: (hash: string, open: boolean) => string) => (then?: () => void) => {
    if (then === undefined && pushed.back()) return;
    pushed.forget();
    const next = without(window.location.hash, false);
    window.location.replace(next);
    setHash(next);
    then?.();
  };

  // 关系图与关系表里的对方照名录答的类别画图标；认不得的交 null，由图按这段关系里的角色画。
  const parties = data.partyList?.kind === 'outcome' ? data.partyList.body.parties : null;
  const tileKinds = useMemo(() => new Map((parties ?? []).map((party) => [party.partyId, partyTileKindOfRow(party)])), [parties]);
  const tileKindOf = useCallback((id: string) => tileKinds.get(id) ?? null, [tileKinds]);

  return (
    <BookContext.Provider value={data.book}>
      <BusinessPartyDetailPage
        partyId={partyId}
        row={row}
        addRelationship={new URLSearchParams(hash.split('?')[1]).get('addRelationship') === '1'}
        objectAnswer={object.answer}
        listAnswer={data.partyList}
        retry={object.retry}
        relationships={data.relationList}
        retryRelationships={data.refresh}
        onBack={() => tabReturn.returnTo('business-parties')}
        // 壳层没给这张标签的标识（没有多标签的宿主）就只是回去。
        onBackClosingTab={() => (ownTabId === null ? tabReturn.returnTo('business-parties') : tabReturn.closeAndReturnTo(ownTabId, 'business-parties'))}
        identityEditing={identityEditRequested(hash)}
        onEnterIdentityEdit={() => pushedIdentity.push(identityEditHash(window.location.hash, true))}
        onExitIdentityEdit={exit(pushedIdentity, identityEditHash)}
        profileEditing={profileEditRequested(hash)}
        onEnterProfileEdit={() => pushedProfile.push(profileEditHash(window.location.hash, true))}
        onExitProfileEdit={exit(pushedProfile, profileEditHash)}
        ours={row && (row.directory?.companyIds.length ?? 0) > 0}
        roles={row === null ? [] : partyRolesOf(row)}
        tileKindOf={tileKindOf}
      />
    </BookContext.Provider>
  );
}
