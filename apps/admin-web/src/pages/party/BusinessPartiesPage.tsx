import { useState } from 'react';
import { useWorkspaceTabPanel } from '@idpxyz/ui-workspace';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { businessPartiesViewOf } from './business-parties-address';
import { BusinessPartyObjectPage } from './BusinessPartyObjectPage';
import { PartyWorkspace } from './PartyWorkspace';

/**
 * 「往来单位」由地址分两支：`#/business-parties/<编码>` 是一家单位的完整详情，在壳层是自己的一张标签；其余（列表，以及带着登记键的
 * 地址）都在工作台上。
 */
export function BusinessPartiesPage() {
  const ownHash = useOwnHash();
  const tabId = useWorkspaceTabPanel()?.tabId ?? 'business-parties';
  // 页面分块到得晚、人已经切去别的标签时，地址栏里是别人的地址：先按标签自己的标识定。
  const [hash, setHash] = useState(() => ownHash() || '#/' + tabId);
  useOwnAddressChange(() => setHash(window.location.hash));
  const view = businessPartiesViewOf(hash);
  return view.kind === 'object' ? <BusinessPartyObjectPage key={view.partyId} partyId={view.partyId} hash={hash} setHash={setHash} /> : <PartyWorkspace />;
}
