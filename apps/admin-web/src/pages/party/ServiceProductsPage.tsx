import { useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { useAnswer } from '../../query/answers';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { catalogueViewState } from '../catalogue-view';
import { useMayWriteRegistry } from '../use-operator-grants';
import { listServiceProducts, type ServiceProductRecord } from './api';
import { versionKey } from './channel-cover';
import { channelAskHash, channelViewHash } from './channel-workspace-address';
import { productColumns, ScopeCell } from './ChannelPanels';
import { ChannelWorkspace } from './ChannelWorkspace';
import { commercialVersionReadbackEndpointNote, readCommercialVersion, readVersionOf } from './commercial-version-api';
import { productKnownVersions } from './known-versions';
import { partyAnswersDomain } from './party-writes';
import { useRegisterList } from './register-list';
import { predecessorNameOf } from './service-product-succession';
import { closableKeys, closureKeyOf, closureTargetOf, type ClosureTarget } from './version-closure';
import { VersionClosureDialog } from './VersionClosureDialog';
import { versionHistoryOf } from './version-history';
import { versionInUse } from './version-in-use';
import { versionObjectHash, versionObjectOf, type VersionObjectAddress } from './version-object-address';
import { VersionObjectPage } from './VersionObjectPage';
import { versionStanding } from './version-period';

/**
 * 一版服务产品的整页：内容按身份读回（新鲜），历史与能不能收尾从目录来。目录有页大小上限，读回的这一版不在目录里时把它补进历史，
 * 至少列出自己。
 */
function ServiceProductObjectPage({ objectId, version }: VersionObjectAddress) {
  const mayWrite = useMayWriteRegistry();
  const readback = useAnswer([partyAnswersDomain, 'commercial-version', 'SERVICE_PRODUCT', objectId, version], () => readCommercialVersion<ServiceProductRecord>('SERVICE_PRODUCT', objectId, version), { fresh: true });
  const row = readVersionOf(readback.answer);
  const list = useRegisterList(listServiceProducts);
  const products = list.answer?.kind === 'outcome' ? list.answer.body.products : [];
  const closable = closableKeys(list.answer?.kind === 'outcome' ? productKnownVersions(list.answer.body) : []);
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  const pool = row && !products.some((candidate) => versionKey(candidate) === versionKey(row)) ? [...products, row] : products;
  const called = row && (row.displayName || predecessorNameOf(row, pool)?.name);
  const go = (hash: string) => {
    window.location.hash = hash;
  };
  return (
    <>
      <VersionObjectPage<ServiceProductRecord>
        kindLabel="服务产品"
        name={called || undefined}
        objectId={objectId}
        version={version}
        row={row}
        columns={
          row
            ? productColumns({
                pool,
                record: row,
                called: called || row.objectId,
                scope: <ScopeCell cover={{ scopes: new Map(row.scopeName ? [[row.scope, row.scopeName]] : []) }} scope={row.scope} />,
                fix: mayWrite && versionInUse(row, new Date()) ? () => go(channelAskHash({ open: 'fix', key: versionKey(row) })) : undefined,
              })
            : []
        }
        status={versionStanding}
        technical={(record) => [
          { label: '产品编号', value: record.objectId },
          { label: '版本号', value: record.version },
          { label: '服务形态码', value: record.form ?? '' },
        ]}
        history={row ? versionHistoryOf(pool, row) : []}
        onSelectVersion={(next) => go(versionObjectHash('service-products', objectId, next))}
        actions={
          row && mayWrite && closable.has(closureKeyOf(row)) ? (
            <Button variant="outline" size="sm" className="type-body" onClick={() => setClosing(closureTargetOf('SERVICE_PRODUCT', '服务产品', row))}>
              收尾…
            </Button>
          ) : undefined
        }
        viewState={catalogueViewState(readback.answer, row ? 1 : 0, readback.retry, {
          module: moduleInfoById['service-products'],
          endpoint: commercialVersionReadbackEndpointNote,
          emptyTitle: '没有这一版',
          emptyDescription: '这个产品编号与版本号在本公司的册上不存在；地址可能抄错，或这一版尚未发布。',
        })}
        onBack={() => go(channelViewHash('products', { keyword: objectId }))}
      />
      <VersionClosureDialog
        target={closing}
        onClose={() => setClosing(null)}
        onClosed={() => {
          readback.retry();
          list.retry();
        }}
      />
    </>
  );
}

/** 产品与渠道的工作台；`#/service-products/<产品编号>/<版本>` 是其中一版产品的整页，在壳层是自己的一张标签。 */
export function ServiceProductsPage() {
  const [hash, setHash] = useState(() => window.location.hash);
  useOwnAddressChange(() => setHash(window.location.hash));
  const object = versionObjectOf(hash, 'service-products');
  return object ? <ServiceProductObjectPage key={versionKey(object)} {...object} /> : <ChannelWorkspace />;
}
