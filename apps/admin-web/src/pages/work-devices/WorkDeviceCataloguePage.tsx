import '../party/supplier-workspace.css';
import '../party/party-workspace.css';
import '../party/rule-books.css';
import type { ReactNode } from 'react';
import { Building2, Eye, MapPin, Plus, PowerOff, ScanBarcode, Warehouse } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { labelFor } from '../../vocabulary/status';
import { Frame, Part, type SheetAction } from '../customs/CustomsSheets';
import { momentText } from '../network/network-fields';
import { DetailRow } from '../party/detail-primitives';
import { linkClass } from '../party/party-workspace-parts';
import type { SupplyMenuEntry } from '../party/SupplyMenu';
import type { WorkspaceView } from '../party/WorkspaceFrame';
import { technicalRows } from '../settlement/ops-ui';
import { useOperatorAccessGrant } from '../use-operator-grants';
import { RuleStage, useStage, type StageTree } from '../visibility/RuleStage';
import { DeactivateForm, RegisterForm } from './DeviceForms';
import { deviceRows, misplaced, misplacedWhy, placeTitle, type DeviceEntry, type DeviceRow, type Place } from './device-list';
import { DeviceJsonPanel } from './DeviceJsonPanel';
import { useDeviceBook } from './use-device-book';

type DeviceView = 'places';
const views: readonly WorkspaceView<DeviceView>[] = [{ id: 'places', label: '按地点', icon: MapPin, title: '每个网点、仓库、场外地点登着哪几台' }];
const quiet = 'text-idpxyz-breadcrumb';
const warn = 'text-[color:var(--ds-status-warning-fg)]';
const kindIcons = { NODE: Building2, WAREHOUSE: Warehouse, OFFSITE: MapPin } as const;
const iconOf = (kind: string) => kindIcons[kind as keyof typeof kindIcons] ?? MapPin;
const useful = (place: Place) => place.standing === 'open' || place.standing === 'early' || place.standing === 'unknown';
const stateOf = (device: DeviceEntry) => (device.off ? (device.inUse ? `在用，${momentText(device.off)} 停用` : `${momentText(device.off)} 停用`) : '在用');

/** 作业设备册：收寄、揽收、派送和仓内作业用的扫描枪、电脑工位，登在哪一处就只能在那一处用。 */
export function WorkDeviceCataloguePage() {
  const { addToast } = useToast();
  const { mayAdminister } = useOperatorAccessGrant();
  const stage = useStage<DeviceView>('work-devices', views);
  const { data, book, kinds, unread } = useDeviceBook();
  const rows = book ? deviceRows(book, { phrase: stage.phrase, task: stage.task === 'place', ended: stage.ended }, stage.turned) : [];
  const register = (place?: Place) => stage.start(place ? `register ${place.key}` : 'register');
  const stop = (key?: string) => stage.start(key ? `stop ${key}` : 'stop');
  const stoppable = (device: DeviceEntry) => mayAdminister && device.inUse && !device.off;

  const tree: StageTree<DeviceRow> = {
    label: '各地点的扫描设备',
    heading: '地点与设备',
    rows,
    columns: (width) => [{ key: 'state', header: '现在', width: Math.min(320, Math.max(150, width - 32 - 300 - 88 - 12)) }],
    nameWidth: 300,
    endWidth: 88,
    look: (row) => {
      if (row.kind === 'place') {
        const { place, inUse } = row;
        const Icon = iconOf(place.kind);
        const why = misplacedWhy(place);
        return {
          kind: 'group',
          selectable: true,
          spaced: true,
          folds: row.open !== undefined,
          name: (
            <span className="flex min-w-0 items-center gap-2">
              <Icon aria-hidden className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" />
              <span className="block min-w-0">
                <b className="block truncate font-semibold text-idpxyz-textBright">{place.name}</b>
                <span className={'block truncate type-caption leading-4 ' + quiet}>{place.name === place.reference ? labelFor(place.kind) : `${labelFor(place.kind)}，${place.reference}`}</span>
              </span>
            </span>
          ),
          words: (
            <span className={'block truncate type-body ' + (inUse && why ? warn : inUse ? 'text-idpxyz-text' : quiet)}>
              {inUse ? `${inUse} 台在用` : place.kind === 'WAREHOUSE' && useful(place) ? '还没有设备，仓内作业台用不了' : '还没有设备'}
              {why ? `；${why}` : place.standing === 'early' ? '；还没到启用日' : ''}
            </span>
          ),
          next: mayAdminister && useful(place) ? { label: '登设备', title: `给${place.name}登设备`, run: () => register(place) } : null,
        };
      }
      const { device } = row;
      return {
        kind: 'agreement',
        selectable: true,
        name: (
          <span className={'flex min-w-0 items-center gap-2' + (device.inUse ? '' : ' opacity-70')}>
            <ScanBarcode aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
            <span className="block truncate font-mono text-idpxyz-textBright" title={device.id}>
              {device.id}
            </span>
          </span>
        ),
        cell: () => <span className={'block truncate type-body ' + (misplaced(device) || (device.off && device.inUse) ? warn : device.inUse ? 'text-idpxyz-text' : quiet)}>{misplaced(device) ? misplacedWhy(device.place) : stateOf(device)}</span>,
        next: stoppable(device) ? { label: '停用', title: `停用 ${device.id}`, run: () => stop(device.key) } : null,
      };
    },
    menuOf: (row) => {
      const open: SupplyMenuEntry = { icon: Eye, label: '打开', hint: 'Enter', run: () => stage.open(row.key) };
      const place = row.kind === 'place' ? row.place : row.device.place;
      return [
        open,
        ...(mayAdminister && useful(place) ? [{ icon: Plus, label: `给${place.name}登设备`, run: () => register(place) }] : []),
        ...(row.kind === 'place' ? (book?.devices.some((device) => device.place.key === place.key && stoppable(device)) ? [{ icon: PowerOff, label: '停用这里的设备', run: () => stop(place.key) }] : []) : stoppable(row.device) ? [{ icon: PowerOff, label: '停用', run: () => stop(row.device.key) }] : []),
      ];
    },
  };

  // ── 右栏 ──
  const done = (key: string | null, title: string, note?: string) => {
    stage.settle();
    // 提醒条压在右栏的提交按钮上，不能久留：只出一条，照出错的那一种时长走。
    addToast(note ? { type: 'warning', title, message: note, duration: 6000 } : { type: 'success', title });
    if (key) stage.setCurrent(key);
    data.refresh();
  };
  const form = (): ReactNode => {
    const { id } = stage.form!;
    const common = { book: data.ready ? book : null, onDirty: stage.onDirty, onClose: () => stage.leave(() => undefined), onDone: done };
    if (id.startsWith('register')) return <RegisterForm {...common} {...{ kinds, unread }} from={book?.places.find((place) => `register ${place.key}` === id)} />;
    return <DeactivateForm {...common} place={book?.places.find((place) => `stop ${place.key}` === id)} device={book?.devices.find((device) => `stop ${device.key}` === id)} />;
  };
  const sheet = (): ReactNode => {
    const { selected } = stage;
    const onClose = () => stage.open(null);
    const place = book?.places.find((each) => each.key === selected);
    if (place && book) {
      const mine = book.devices.filter((device) => device.place.key === place.key);
      const inUse = mine.filter((device) => device.inUse);
      const why = misplacedWhy(place);
      const actions: SheetAction[] = [...(inUse.some(stoppable) ? [{ label: '停用', run: () => stop(place.key) }] : []), ...(mayAdminister && useful(place) ? [{ label: '登设备', main: true, run: () => register(place) }] : [])];
      return (
        <Frame icon={iconOf(place.kind)} title={place.name} intro={labelFor(place.kind)} {...{ actions, onClose }}>
          {why && inUse.length ? <p className={warn}>{why}，登在这里的多半用不上：停用它，换个新号登到对的地方。</p> : null}
          <Part title={inUse.length ? `在用的 ${inUse.length} 台` : '在用的'}>
            {inUse.length ? (
              <ul className="space-y-1">
                {inUse.map((device) => (
                  <li key={device.key} className="type-body">
                    <button type="button" className={linkClass + ' font-mono'} onClick={() => stage.open(device.key)}>
                      {device.id}
                    </button>
                    {device.off ? <span className={quiet}>{`　${momentText(device.off)} 停用`}</span> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={quiet}>还没有。</p>
            )}
          </Part>
          {mine.length > inUse.length ? (
            <Part title={`停用的 ${mine.length - inUse.length} 台`}>
              <ul className="space-y-1">
                {mine.filter((device) => !device.inUse).map((device) => (
                  <li key={device.key} className={'type-body ' + quiet}>
                    <span className="font-mono">{device.id}</span>
                    {`　${momentText(device.off!)}`}
                  </li>
                ))}
              </ul>
            </Part>
          ) : null}
          <Part title="谁能在这里扫">
            <p className="type-body text-idpxyz-text">
              还要在
              <a className={linkClass} href="#/operator-access">
                操作者与授予
              </a>
              里给他「作业事实登记」，地点选这里。
            </p>
          </Part>
          <TechnicalDetails title="技术详情" rows={technicalRows([{ label: '地点种类', value: place.kind }, { label: '地点编号', value: place.reference }])} />
        </Frame>
      );
    }
    const device = book?.devices.find((each) => each.key === selected);
    if (!device) return null;
    return (
      <Frame icon={ScanBarcode} title={device.id} intro={placeTitle(device.place)} actions={stoppable(device) ? [{ label: '停用', run: () => stop(device.key) }] : []} onClose={onClose}>
        <StatusPill label={device.inUse ? '在用' : '已停用'} tone={device.inUse ? 'good' : 'muted'} />
        {misplaced(device) ? <p className={warn}>{misplacedWhy(device.place)}，多半用不上：停用它，换个新号登到对的地方。</p> : null}
        <dl className="space-y-2">
          <DetailRow label="用在哪儿">
            <button type="button" className={linkClass} onClick={() => stage.open(device.place.key)}>
              {placeTitle(device.place)}
            </button>
          </DetailRow>
          <DetailRow label={device.off && device.inUse ? '定了停用' : '停用时间'}>{device.off ? momentText(device.off) : '没有停用'}</DetailRow>
        </dl>
        {device.off && !device.inUse ? <p className={quiet}>停用过的号不能再用。</p> : null}
        <TechnicalDetails title="技术详情" rows={technicalRows([{ label: '状态', value: device.off ? 'DEACTIVATED' : 'REGISTERED' }, { label: '地点种类', value: device.place.kind }, { label: '地点编号', value: device.place.reference }])} />
      </Frame>
    );
  };
  const inner = stage.form ? form() : sheet();

  const wrong = book?.devices.filter(misplaced).length ?? 0;
  const inUse = book?.devices.filter((device) => device.inUse).length ?? 0;
  return (
    <RuleStage<DeviceView, DeviceRow>
      stage={stage}
      moduleId="work-devices"
      title="扫描设备"
      hint="收寄、揽收、派送和仓内作业用的扫描枪、电脑工位，各登在哪一处"
      search={{ title: '设备号、地点名称和编号都能搜', placeholder: '设备号或地点' }}
      endpoint="GET /work-devices"
      data={{ ...data, ready: data.ready && !!book }}
      tasks={wrong ? [{ task: 'place', text: `${wrong} 台的地点对不上`, why: '登的地点不在名册里，或者已经停用' }] : []}
      ended={{ count: (book?.devices.length ?? 0) - inUse, title: '把停用的设备也列出来', word: '已停用的' }}
      note={
        book ? (
          <>
            {book.devices.length ? <span className={quiet}>{`共 ${book.devices.length} 台，在用 ${inUse} 台`}</span> : null}
            {unread.length ? <span className={warn}>{`没有读到${unread.map((kind) => labelFor(kind)).join('、')}名册，先写编号`}</span> : null}
          </>
        ) : null
      }
      edits={[]}
      mayWrite={mayAdminister}
      blind="你的账号看不到设备清单，登设备、停用设备照样能办，在右上角。要看清单，请管理员给你加「数据查看」。"
      actions={
        mayAdminister ? (
          <>
            {data.blocked && !book ? (
              <Button size="sm" variant="outline" onClick={() => stop()}>
                停用设备
              </Button>
            ) : null}
            {book || data.blocked ? (
              <Button size="sm" variant="default" className={primaryActionClass} onClick={() => register()}>
                登设备
              </Button>
            ) : null}
          </>
        ) : null
      }
      tree={tree}
      blank={<p className={'px-6 py-8 type-body ' + quiet}>{unread.includes('NODE') ? '还没有扫描设备。网点名册没读到，登的时候网点编号要自己填。' : '还没有扫描设备，也还没有网点。先到「网络与网点」登网点，再回来登设备。'}</p>}
      side={
        inner ? (
          <div key={stage.form ? `form ${stage.form.key}` : stage.selected} className="flex min-h-0 flex-1 flex-col">
            {inner}
          </div>
        ) : null
      }
      sideLabel={stage.form ? '登记' : '详情'}
      json={() => <DeviceJsonPanel onDirty={stage.onDirty} onClose={() => stage.leave(() => (stage.setJson(false), data.refresh()))} />}
      keys={[['登设备、停用', '右键']]}
    />
  );
}
