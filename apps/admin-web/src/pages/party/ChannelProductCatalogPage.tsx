import { useEffect, useState } from 'react';
import { ConfirmDialog, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { useTabReturn } from '../../templates/tab-return-context';
import type { ChannelProductRecord } from './api';
import { ChannelAccountUseForm } from './ChannelAccountUseForm';
import { ChannelAccountUsesWorkbench } from './ChannelAccountUsesWorkbench';
import { ChannelProductForm } from './ChannelProductForm';
import { ChannelProductsWorkbench } from './ChannelProductsWorkbench';
import { ProductChannelMappingForm, type MappingFormStart } from './ProductChannelMappingForm';
import { ProductChannelMappingWorkbench } from './ProductChannelMappingWorkbench';
import { RegisterView } from './RegisterView';
import { useCarriedAddress } from './use-carried-address';
import { KeepAliveTabs, KeepAliveTabsContent } from './keep-alive-tabs';
import { registrationTitles } from './presentation';
import { registrationGroup, useUnsavedGuard } from './unsaved-guard';
import { useRegistryWriteGrant } from '../use-operator-grants';
import {
  channelAccountUseStartOf,
  channelProductCatalogListOf,
  channelProductCatalogViewHash,
  channelProductCatalogViewOf,
  isChannelProductCatalogRegisterView,
  type ChannelProductCatalogRegister,
  type ChannelProductCatalogView,
} from './channel-product-catalog-address';

const registerHeadings: Record<ChannelProductCatalogRegister, { title: string; subtitle: string }> = {
  'register-product': {
    title: registrationTitles['channel-product'],
    subtitle: '我们在哪家服务方那里买的哪一项寄递服务',
  },
  register: { title: '设置产品渠道', subtitle: '哪个服务产品版本能走哪些渠道；下单比价只在这些渠道里选' },
  'register-account-use': {
    title: registrationTitles['channel-account-use'],
    subtitle: '我们哪家公司能用谁给的账号，在哪个渠道、管哪片业务',
  },
};

/** 进登记视图时带着的那一样，各视图只认自己的。 */
interface RegisterStart {
  product?: ChannelProductRecord;
  mapping?: MappingFormStart;
  channel?: string;
}

/**
 * 渠道产品（party-commercial）：渠道产品册、产品渠道设置、账号使用授权三本册分签，外加各自的整页登记视图（RegisterView）。
 *
 * 三本册同页分签而不并表：渠道产品是本公司买的服务本身，映射说哪个服务产品能走它，授权说用谁的账号走它——三者各自按修订
 * 推进、各有各的生命周期，并进一张表会让一个「停用」在三种含义间相互冒充。
 *
 * 视图由地址决定（channel-product-catalog-address.ts）：列表之间换签只替换地址；进登记视图压一条历史、出来后退或替换；
 * 表单里有没提交的输入时「返回列表」先问。
 */
export function ChannelProductCatalogPage() {
  // 没有登记册配置写授予的操作者不摆登记入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const grant = useRegistryWriteGrant();
  const mayWrite = grant.mayWrite;
  // 地址是位置的唯一权威：视图从 hash 判，只读本标签名下的地址变化。
  const carriedOver = useCarriedAddress(
    (next) => channelAccountUseStartOf(next) !== null,
    () => unsaved,
  );
  const { hash, setHash } = carriedOver;
  const requested = channelProductCatalogViewOf(hash);
  // 答案到达之前入口照摆，到达后才知道没有登记写授予：停在登记视图上的话落回对应的列表，不留一块空白。
  const view: ChannelProductCatalogView =
    !mayWrite && isChannelProductCatalogRegisterView(requested) ? channelProductCatalogListOf(requested) : requested;
  // 从往来单位带着账号持有方过来登授权的：登完、不登了都回那边去。
  const from = mayWrite ? channelAccountUseStartOf(hash) : null;
  const tabReturn = useTabReturn();
  // 查看者拿着登记视图的地址进来：授予已答出、明确没有写授予时把键清掉（替换地址）。加载期不动。
  useEffect(() => {
    if (isChannelProductCatalogRegisterView(requested) && grant.settled && !grant.mayWrite) {
      const next = channelProductCatalogViewHash(window.location.hash, channelProductCatalogListOf(requested));
      window.location.replace(next);
      setHash(next);
    }
  }, [requested, grant.settled, grant.mayWrite]);
  const replaceView = (next: ChannelProductCatalogView) => {
    const target = channelProductCatalogViewHash(window.location.hash, next);
    window.history.replaceState(window.history.state, '', target);
    setHash(target);
  };
  // 从列表压进登记视图的用后退回列表；刷新、深链、或压完之后地址被别处动过的（切过标签）用替换——判法在 usePushedAddress。
  const pushed = usePushedAddress();
  const openView = (next: ChannelProductCatalogRegister) => pushed.push(channelProductCatalogViewHash(window.location.hash, next));
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const leaveView = () => {
    setConfirmingLeave(false);
    if (from) {
      // 这张标签自己先退回列表，下回点开它不再是这张表。
      replaceView(channelProductCatalogListOf(view));
      tabReturn.returnTo('business-parties');
      return;
    }
    if (pushed.back()) return;
    replaceView(channelProductCatalogListOf(view));
  };
  // 表单报上来的「有没提交的输入」：记进登记簿（刷新、关页也会被拦），「返回列表」前照它问。
  const [unsaved, setUnsaved] = useState(false);
  useUnsavedGuard(registrationGroup('product-channel-mapping'), view === 'register' && unsaved);
  useUnsavedGuard(registrationGroup('channel-product'), view === 'register-product' && unsaved);
  useUnsavedGuard(registrationGroup('channel-account-use'), view === 'register-account-use' && unsaved);
  const requestLeave = () => (unsaved ? setConfirmingLeave(true) : leaveView());

  // 登记视图带着什么打开：改哪一条、给哪个产品版本设、给哪个渠道登授权。token 变了表单整个重建，不留上一次的输入；深链与刷新进来
  // 的什么都不带，是一张空表单。
  const [start, setStart] = useState<RegisterStart & { token: number }>({ token: 0 });
  const openRegister = (next: ChannelProductCatalogRegister, carried: RegisterStart = {}) => {
    setStart((previous) => ({ ...carried, token: previous.token + 1 }));
    openView(next);
  };
  // 回到列表就把带着的放下：浏览器「前进」会再进登记视图，那时不该还摆着上一条的旧内容。
  const registering = isChannelProductCatalogRegisterView(view);
  useEffect(() => {
    if (!registering) setStart((previous) => ({ token: previous.token + 1 }));
  }, [registering]);
  const { addToast } = useToast();
  // 落册后回到列表，行上就是刚存的内容；不留在一张已经提交过的表单上。
  const saved = (title: string) => {
    addToast({ type: 'success', title });
    setUnsaved(false);
    leaveView();
  };

  if (isChannelProductCatalogRegisterView(view)) {
    const heading = registerHeadings[view];
    const editing = view === 'register-product' ? start.product : undefined;
    return (
      <RegisterView title={editing ? `修改「${editing.name}」` : heading.title} subtitle={heading.subtitle} onBack={requestLeave} backLabel={from ? '返回往来单位' : undefined}>
        {carriedOver.dialog}
        {view === 'register-product' ? (
          <ChannelProductForm key={start.token} editing={start.product} onSaved={(name) => saved(`已保存渠道产品：${name}`)} onUnsavedChange={setUnsaved} />
        ) : view === 'register' ? (
          <ProductChannelMappingForm key={start.token} start={start.mapping} onSaved={(product) => saved(`已保存 ${product} 的渠道设置`)} onUnsavedChange={setUnsaved} />
        ) : (
          <ChannelAccountUseForm key={from ? from.holder + '|' + from.company : start.token} channel={start.channel} from={from ?? undefined} onSaved={(account) => saved(`已登记账号 ${account} 的授权`)} onUnsavedChange={setUnsaved} />
        )}
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirmingLeave}
          tone="warning"
          title="离开这一页？"
          message="有内容还没有提交，离开后填写的内容不会保留。"
          confirmLabel="离开"
          cancelLabel="继续填写"
          onConfirm={leaveView}
          onCancel={() => setConfirmingLeave(false)}
        />
      </RegisterView>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      {/* 三本册分签：换签只替换地址（不压历史）；访问过的签保活，切回来筛选与右栏还在。 */}
      <KeepAliveTabs value={view} onValueChange={(next) => replaceView(next as ChannelProductCatalogView)} className="flex-1 flex flex-col overflow-hidden gap-0">
        <TabsList className="px-4 shrink-0">
          <TabsTrigger value="products">渠道产品</TabsTrigger>
          <TabsTrigger value="mappings">产品渠道设置</TabsTrigger>
          <TabsTrigger value="account-uses">账号使用授权</TabsTrigger>
        </TabsList>
        <KeepAliveTabsContent value="products" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <ChannelProductsWorkbench
            mayWrite={mayWrite}
            onOpenRegister={() => openRegister('register-product')}
            onEdit={(product) => openRegister('register-product', { product })}
            onSetProducts={(channel) => openRegister('register', { mapping: { channel } })}
            onGrant={(channel) => openRegister('register-account-use', { channel })}
          />
        </KeepAliveTabsContent>
        <KeepAliveTabsContent value="mappings" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <ProductChannelMappingWorkbench
            mayWrite={mayWrite}
            onOpenRegister={() => openRegister('register')}
            onSetVersion={(product) => openRegister('register', { mapping: { product } })}
            onEdit={(mapping) => openRegister('register', { mapping: { mapping } })}
          />
        </KeepAliveTabsContent>
        <KeepAliveTabsContent value="account-uses" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <ChannelAccountUsesWorkbench mayWrite={mayWrite} onOpenRegister={() => openRegister('register-account-use')} />
        </KeepAliveTabsContent>
      </KeepAliveTabs>
    </div>
  );
}
