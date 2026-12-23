// 右栏里的两张表单：登设备、停用设备。一次能办好几台，一台一台交上去；读不到设备清单的人（只管接入、不看业务数据）照样能办，地点和号自己填。
import { useRef, useState, type ReactNode } from 'react';
import { CircleAlert, PowerOff, ScanBarcode } from 'lucide-react';
import { invalidateAnswers } from '../../query/answers';
import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import { KnownInput } from '../customs/customs-fields';
import { startNow, type Start } from '../network/network-draft';
import { Choice, FormFrame, momentText, readWall, StartField } from '../network/network-fields';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { deactivateWorkDevice, registerWorkDevice } from './api';
import { idsIn, placeKey, placeTitle, sameStop, sendEach, stationId, stoppedWords, takenIds, withoutIds, type DeviceBook, type DeviceEntry, type Place, type PlaceKind } from './device-list';

interface FormProps {
  /** 没读到设备清单给 null。 */
  book: DeviceBook | null;
  onDirty: (dirty: boolean, running?: boolean) => void;
  onClose: () => void;
  /** `note` 是办成了、但和这一次填的不一样的那一句。 */
  onDone: (key: string | null, said: string, note?: string) => void;
}
const areaClass = inputClass.replace('h-8 ', 'py-1.5 leading-5 ') + ' font-mono';

/** 一台交上去以后的一句话。`known`：看得到清单，或者这一台上一次交过、没等到答复。 */
function told(answer: ApiResult<RegistrationResponseBody>, id: string, doing: '登' | '停', known: boolean): { issue: string; unsure?: boolean } {
  switch (answer.kind) {
    case 'outcome':
      switch (answer.body.outcome) {
        case 'RECORDED':
          return { issue: '' };
        case 'ALREADY_REGISTERED':
          // 看得到清单的，停用过的号在交之前就拦下了；看不到的分不清那台还在不在用。
          return { issue: known || doing === '停' ? '' : `「${id}」早就登过了：在用的不用再登，停用过的换个新号。` };
        case 'CONTENT_CONFLICT':
          return { issue: doing === '登' ? `「${id}」已经在册，没有再登。去掉它，或者换个号。` : `「${id}」已经定过停用，时间和原因照原来的，这一次填的不作数。去掉它再停别的。` };
        case 'DEVICE_NOT_REGISTERED':
          return { issue: `「${id}」不在册，看看号是不是填错了。` };
        default:
          return { issue: `「${id}」没有${doing}成，刷新以后再试。` };
      }
    case 'transport':
    case 'noAnswer':
      return { issue: `没有等到答复，「${id}」${doing}没${doing}上说不准。再按一次接着${doing}，${doing}过的不会重复。`, unsure: true };
    case 'loginRequired':
      return { issue: '登录过期了，重新登录后再试。' };
    case 'notGranted':
      return { issue: '你没有登记、停用设备的权限，请管理员授予。' };
    default:
      return { issue: `「${id}」没有${doing}成，看看号和原因有没有填错。` };
  }
}

function useDeviceWrite({ unsaved, onDirty }: { unsaved: boolean; onDirty: FormProps['onDirty'] }) {
  const [state, setState] = useState({ busy: false, alarm: '', tried: false });
  const { form, live, point, finish } = useSheetForm(registrationGroup('work-device-form'), { unsaved: unsaved || state.busy, running: state.busy, onDirty });
  const running = useRef(false);
  const total = useRef(0);
  /** 一共办成几台；没办完答 null。 */
  const write = async (wrong: boolean, ids: readonly string[], send: Parameters<typeof sendEach>[1], left: (done: readonly string[], unsure?: string) => void): Promise<number | null> => {
    if (running.current) return null;
    if (wrong) {
      setState({ busy: false, alarm: '', tried: true });
      point();
      return null;
    }
    running.current = true;
    setState({ busy: true, alarm: '', tried: true });
    // 收掉表单就停在那一台，后面的不接着办。
    const { done, issue, unsure } = await sendEach(ids, async (id) => (live.current ? send(id) : { issue: '停下了' }));
    running.current = false;
    total.current += done.length;
    if (unsure) invalidateAnswers(['work-devices']);
    if (!live.current) return null;
    left(done, unsure);
    if (issue) {
      setState({ busy: false, alarm: (done.length ? `前 ${done.length} 台办好了。` : '') + issue, tried: false });
      return null;
    }
    finish();
    return total.current;
  };
  return { ...state, form, write, edited: () => setState((now) => (now.alarm ? { ...now, alarm: '' } : now)) };
}

const Caution = ({ children }: { children: ReactNode }) => (
  <p className="flex items-start gap-2 rounded-lg border px-3 py-2 type-body text-idpxyz-text" style={{ borderColor: 'var(--ds-status-warning-border)' }}>
    <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ds-status-warning-fg)' }} />
    <span className="min-w-0 flex-1">{children}</span>
  </p>
);

export function RegisterForm({ book, kinds, unread, from, onDirty, onClose, onDone }: FormProps & { kinds: readonly PlaceKind[]; /** 名册没读到的几类地点。 */ unread: readonly string[]; from?: Place }) {
  const openAt = (kind: string) => (book?.places ?? []).filter((place) => place.kind === kind && (place.standing === 'open' || place.standing === 'early'));
  const only = (kind: string) => (kind !== 'OFFSITE' && openAt(kind).length === 1 ? openAt(kind)[0].reference : '');
  const [draft, setDraft] = useState(() => {
    const kind = from?.kind ?? kinds.find((each) => each !== 'OFFSITE' && openAt(each).length) ?? kinds[0];
    return { kind, reference: from?.reference ?? only(kind), text: '', basis: '' };
  });
  const asked = useRef(new Map<string, string>());
  const { kind, text, basis } = draft;
  const reference = draft.reference.trim();
  const at = placeKey(kind, reference);
  const write = useDeviceWrite({ unsaved: !!(text.trim() || basis.trim()), onDirty });
  const patch = (change: Partial<typeof draft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const places = openAt(kind);
  const ids = idsIn(text);
  const askedHere = new Set([...asked.current].filter(([, place]) => place === at).map(([id]) => id));
  const taken = write.busy ? [] : takenIds(ids, at, book?.devices ?? null, askedHere);
  const wrong = { reference: !reference, ids: !ids.length || taken.length > 0, basis: !basis.trim() };
  const see = write.tried ? wrong : { reference: false, ids: false, basis: false };
  const submit = async () => {
    // 上一次没等到答复、其实登上了的，册上已经有了，不再交一遍。
    const there = new Set((book?.devices ?? []).filter((device) => askedHere.has(device.id) && device.place.key === at).map((device) => device.id));
    const landed = await write.write(
      Object.values(wrong).some(Boolean),
      ids,
      async (id) => {
        if (there.has(id)) return { issue: '' };
        const again = askedHere.has(id);
        const said = told(await registerWorkDevice({ deviceId: id, workScope: { kind, reference }, basis: basis.trim() }), id, '登', !!book || again);
        if (said.unsure) asked.current.set(id, at);
        return said;
      },
      (done) => setDraft((now) => ({ ...now, text: withoutIds(now.text, new Set(done)) })),
    );
    if (landed !== null) onDone(at, `登好了 ${landed} 台`);
  };
  const addStation = () => patch({ text: [...ids, stationId(reference, new Set([...ids, ...(book?.devices ?? []).map((device) => device.id)]))].join('\n') });
  const options = places.map((place) => ({ value: place.reference, label: placeTitle(place) + (place.standing === 'early' ? '，还没到启用日' : '') }));
  // 从用不上的地点点过来的，名单里没有它；照样看得见选的是哪儿。
  if (reference && options.length && !options.some((option) => option.value === reference)) options.unshift({ value: reference, label: `${reference}，现在用不上` });
  return (
    <FormFrame icon={ScanBarcode} title="登设备" intro="登好马上能用；设备只能在登的那一处用" write={write} submit={ids.length > 1 ? `登 ${ids.length} 台` : '登记'} onClose={onClose} onSubmit={() => void submit()}>
      <Slot label="用在哪儿" must as="div" issue={see.reference ? (options.length ? '选用在哪儿' : '填地点编号') : undefined}>
        <span className="block space-y-2">
          {kinds.length > 1 ? <Choice label="哪一类地点" options={kinds.map((each) => ({ value: each, label: labelFor(each) }))} value={kind as PlaceKind} onChange={(next) => patch({ kind: next, reference: only(next) })} /> : null}
          <span className="block" data-wrong={see.reference ? '' : undefined}>
            {options.length && kind !== 'OFFSITE' ? (
              <SearchableSelect ariaLabel="用在哪儿" options={options} value={reference} onChange={(next) => patch({ reference: next })} />
            ) : (
              <KnownInput id="work-device-places" label="地点编号" value={draft.reference} known={places.map((place) => place.reference)} nameOf={(code) => places.find((place) => place.reference === code)?.name ?? code} wrong={see.reference} placeholder={kind === 'OFFSITE' ? '如 客户工厂、展会现场的编号' : kind === 'WAREHOUSE' ? '仓库编号' : '网点编号'} onChange={(next) => patch({ reference: next })} />
            )}
          </span>
        </span>
        {options.length && kind !== 'OFFSITE' ? null : <Hint>{kind === 'OFFSITE' ? '要和给人授「作业事实登记」时写的场外编号一字不差' : unread.includes(kind) ? `没读到${labelFor(kind)}名册，照登过的编号填，要一字不差` : `还没有登过${labelFor(kind)}，先登${labelFor(kind)}，再回来登设备`}</Hint>}
      </Slot>
      <Slot label="设备号" must issue={see.ids && !ids.length ? '填设备号' : undefined}>
        <textarea aria-label="设备号" rows={Math.min(12, Math.max(4, ids.length + 2))} className={areaClass} placeholder="一行一个" value={text} data-wrong={see.ids ? '' : undefined} onChange={(e) => patch({ text: e.target.value })} />
        <Hint>{ids.length > 1 ? `共 ${ids.length} 台。` : ''}扫码枪对着设备上的条码扫，扫一台多一行；也能从表格里整列粘进来</Hint>
      </Slot>
      {taken.length ? (
        <Caution>
          {taken.slice(0, 5).map(({ id, why }) => (
            <span key={id} className="block break-all">{`「${id}」${why}`}</span>
          ))}
          {taken.length > 5 ? <span className="block">{`还有 ${taken.length - 5} 台登不了`}</span> : null}
          <button type="button" className={linkClass} onClick={() => patch({ text: withoutIds(text, new Set(taken.map(({ id }) => id))) })}>
            {taken.length > 1 ? `去掉这 ${taken.length} 台` : '去掉它'}
          </button>
        </Caution>
      ) : null}
      {kind === 'WAREHOUSE' && reference ? (
        <p className="type-body text-idpxyz-breadcrumb">
          没有扫描枪、用电脑作业的也要登一台，
          <button type="button" className={linkClass} onClick={addStation}>
            加一个电脑工位
          </button>
        </p>
      ) : null}
      <Slot label="凭什么登" must issue={see.basis ? '写凭什么登' : undefined}>
        <input className={inputClass} placeholder="如 采购单号、领用单号" value={basis} data-wrong={see.basis ? '' : undefined} onChange={(e) => patch({ basis: e.target.value })} />
      </Slot>
    </FormFrame>
  );
}

export function DeactivateForm({ book, place, device, onDirty, onClose, onDone }: FormProps & { place?: Place; device?: DeviceEntry }) {
  const at = place ?? device?.place;
  // 点的是哪一台，哪一台排头一个：一处几百台时，不用往下找它勾没勾上。
  const candidates = (book?.devices ?? []).filter((each) => each.place.key === at?.key && each.inUse && !each.off).sort((a, b) => Number(b.id === device?.id) - Number(a.id === device?.id));
  const [initial] = useState(() => (device ? [device.id] : candidates.length === 1 ? [candidates[0].id] : []));
  const [draft, setDraft] = useState<{ ticked: readonly string[]; text: string; start: Start; basis: string }>({ ticked: initial, text: '', start: startNow, basis: '' });
  /** 交过没等到答复的：交的是哪一刻，是不是「现在」。 */
  const asked = useRef(new Map<string, { at: string; now: boolean }>());
  /** 办成的各台，册上从哪一刻停。 */
  const stopped = useRef(new Map<string, string>());
  const odd = useRef<string[]>([]);
  const { start, basis } = draft;
  const known = !!book && !!at;
  const changed = known ? draft.ticked.join() !== initial.join() : !!draft.text.trim();
  const write = useDeviceWrite({ unsaved: changed || start.mode !== 'now' || !!basis.trim(), onDirty });
  const patch = (change: Partial<typeof draft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const offAt = new Map((book?.devices ?? []).flatMap((each) => (each.off ? [[each.id, each.off] as const] : [])));
  // 办成的已经不在候选里；上一次没等到答复而其实停上了的也算办成。
  const ids = known ? draft.ticked.filter((id) => candidates.some((each) => each.id === id) || (asked.current.has(id) && offAt.has(id))) : idsIn(draft.text);
  const moment = start.mode === 'now' ? '' : readWall(start.at);
  const wrong = { ids: !ids.length, start: moment === null, basis: !basis.trim() };
  const see = write.tried ? wrong : { ids: false, start: false, basis: false };
  const later = moment ? Date.parse(moment) > Date.now() : false;
  const submit = async () => {
    const now = new Date().toISOString();
    const landed = await write.write(
      Object.values(wrong).some(Boolean),
      ids,
      async (id) => {
        const before = asked.current.get(id);
        // 两次都是「现在」才沿用头一次按的那一刻：换一个时刻，服务端会当成另一份停用。换过时间的照新的送。
        const deactivatedAt = moment || (before?.now ? before.at : now);
        const there = before && offAt.get(id);
        if (there) {
          // 停用定了就改不了，上一次填的那一刻已经作数：照册上的说，不照这一次填的说。
          stopped.current.set(id, there);
          if (!sameStop(there, deactivatedAt, Date.now())) odd.current.push(`「${id}」上一次就停上了，从 ${momentText(there)} 起停用`);
          return { issue: '' };
        }
        const said = told(await deactivateWorkDevice({ deviceId: id, deactivatedAt, basis: basis.trim() }), id, '停', true);
        if (said.unsure) asked.current.set(id, { at: deactivatedAt, now: !moment });
        if (!said.issue) stopped.current.set(id, deactivatedAt);
        return said;
      },
      (done) => setDraft((current) => ({ ...current, ticked: current.ticked.filter((id) => !done.includes(id)), text: withoutIds(current.text, new Set(done)) })),
    );
    if (landed !== null) onDone(at?.key ?? null, stoppedWords([...stopped.current.values()], Date.now(), momentText), odd.current.length ? `${odd.current.join('；')}。停用定了就改不了。` : undefined);
  };
  const all = candidates.length > 1 && candidates.every((each) => draft.ticked.includes(each.id));
  return (
    <FormFrame icon={PowerOff} title="停用设备" intro={at ? placeTitle(at) : '丢了、坏了、换了地方的设备'} write={write} submit={known && !candidates.length && !ids.length ? null : ids.length > 1 ? `停用 ${ids.length} 台` : '停用'} onClose={onClose} onSubmit={() => void submit()}>
      <Caution>停用以后这个号不能再用，也恢复不了。修好了、换了地方，要换个新号再登。</Caution>
      {known ? (
        candidates.length ? (
          <Slot label="停用哪几台" must as="div" issue={see.ids ? '勾要停用的' : undefined}>
            <span className="block space-y-1.5" data-wrong={see.ids ? '' : undefined}>
              {candidates.map((each) => (
                <label key={each.id} className={'flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 type-body ' + (draft.ticked.includes(each.id) ? 'border-[color:var(--ds-status-info-border)] bg-[color:var(--ds-status-info-bg-subtle)]' : 'border-idpxyz-border')}>
                  <input type="checkbox" checked={draft.ticked.includes(each.id)} onChange={(e) => patch({ ticked: e.target.checked ? [...draft.ticked, each.id] : draft.ticked.filter((id) => id !== each.id) })} />
                  <span className="min-w-0 break-all font-mono text-idpxyz-text">{each.id}</span>
                </label>
              ))}
            </span>
            {candidates.length > 1 ? (
              <button type="button" className={linkClass} onClick={() => patch({ ticked: all ? [] : candidates.map((each) => each.id) })}>
                {all ? '都不勾' : `这里的 ${candidates.length} 台都停用`}
              </button>
            ) : null}
          </Slot>
        ) : (
          <p className="type-body text-idpxyz-text">这里没有在用的设备。</p>
        )
      ) : (
        <Slot label="设备号" must issue={see.ids ? '填设备号' : undefined}>
          <textarea aria-label="设备号" rows={4} className={areaClass} placeholder="一行一个" value={draft.text} data-wrong={see.ids ? '' : undefined} onChange={(e) => patch({ text: e.target.value })} />
        </Slot>
      )}
      <StartField label="从何时起停用" words={['现在', '定个时间']} value={start} issue={see.start ? '填停用的时间' : undefined} hint={start.mode === 'at' ? (later ? '到那一刻以前照样能用；定了以后不能提前，也不能改' : '丢了、坏了的，可以写当时') : undefined} onChange={(next) => patch({ start: next })} />
      <Slot label="为什么停用" must issue={see.basis ? '写为什么停用' : undefined}>
        <input className={inputClass} placeholder="如 丢失、报废、换到别处" value={basis} data-wrong={see.basis ? '' : undefined} onChange={(e) => patch({ basis: e.target.value })} />
      </Slot>
    </FormFrame>
  );
}
