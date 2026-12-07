import { useEffect, useState, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { Button, Dialog, DialogContent, Input } from '@idpxyz/ui-primitives';
import { WorkbenchPageTemplate, type WorkbenchChip, type WorkbenchColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { statusToneBanner } from '../../components/status-tone';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import type { ApiResult } from '../catalogue-api';
import { catalogueConditionsNarrow, type CatalogueConditions } from '../catalogue-query';
import { catalogueViewState, formatInstant } from '../catalogue-view';
import { currentDisplayTimeZone, wallTimeOf, wallTimeToRfc3339 } from '../moment';
import { RegisterView } from '../party/RegisterView';
import { selectClass } from '../party/PublicationFormFields';
import {
  deactivateRegistrationNumberType,
  listRegistrationNumberTypeReferences,
  listRegistrationNumberTypes,
  registerRegistrationNumberType,
  type RegistrationNumberTypeListResponseBody,
  type RegistrationNumberTypeRecord,
  type RegistrationNumberTypeReferenceListResponseBody,
} from '../party/api';
import { countryLabel } from '../refdata-names';
import { useLoaded } from '../party/PublicationFormFields';
import { listCountryEnablements } from './api';
import { enableCountriesHint, enabledCodesFromAnswer } from './enabled-codes';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor } from '../use-catalogue-cursor';
import { useMayWriteRegistry } from '../use-operator-grants';
import { useRefdataNames } from '../use-refdata-names';
import {
  adoptionCandidatesOf,
  adoptionPayloads,
  customTypePayload,
  customTypeProblem,
  deactivationPayload,
  effectiveFromNote,
  effectiveTimePayload,
  layerShortWords,
  layerWords,
  referenceCountriesOf,
  trialMatch,
  typeKeyOf,
  typeKeyParts,
  typeSourceOf,
  typeWriteAnswerOf,
  yearStartWallTime,
  type CustomTypeDraft,
  type TypeWriteAnswer,
} from './registration-number-types';

// 基础数据 › 注册号类型（ADR-0145 决定一；用户 2026-12-03 定上线全流程里缺页面的都补）。各国家 / 地区的公司有哪几类号、各长什么样；
// 登记公司主体和往来单位时，注册号只能从这里登过的类型里选。产品不带任何目录条目——随产品发布的是参考表，本公司采用了才进目录
// （ADR-0147）；参考表里没有的，自己登记。
//
// 与另外三签不同：那三本是产品内置、整表取回的只读目录，这一本是本公司自己的登记册，按游标一页一页读、有写入口。写入口按登记册
// 配置写授予收起（ADR-0315）；摆不摆只是呈现，两个写口照旧在服务端判授予。

const info = moduleInfoById['reference-data'];

const fieldLabel = 'text-idpxyz-textMuted';

// 工具条里的下拉：表单里那一份（selectClass）撑满整行，放进工具条会把旁边的格挤到下一行。
const compactSelectClass =
  'h-8 w-28 shrink-0 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body text-idpxyz-text focus:outline-none focus:border-idpxyz-accent';

function Field({ label, note, children }: { label: string; note?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 type-body">
      <span className={fieldLabel}>{label}</span>
      {children}
      {note ? <span className="type-caption text-idpxyz-breadcrumb">{note}</span> : null}
    </label>
  );
}

function AnswerLine({ answer }: { answer: TypeWriteAnswer | null }) {
  if (answer === null) return null;
  return (
    <p role="status" className={`rounded border px-3 py-2 type-body leading-5 ${statusToneBanner[answer.tone]}`}>
      {answer.words}
    </p>
  );
}

interface WallTime {
  value: string;
  set: (next: string) => void;
  /** 折成 RFC 3339 的时刻；空着或折不动是 null。 */
  instant: string | null;
  zone: string;
}

/**
 * 一格本地时刻。`initial` 是一个已有的时刻（更正时册上原来的生效时间）；不给就空着等人填——生效时间不给缺省值
 * （理由在 effectiveFromNote）。停用时刻这种「缺省就是现在」的格由调用方传 `new Date()`。
 */
function useWallTime(initial?: Date): WallTime {
  const zone = currentDisplayTimeZone();
  const [value, set] = useState(() => (initial ? wallTimeOf(initial, zone).slice(0, 16) : ''));
  return { value, set, instant: value.trim() === '' ? null : wallTimeToRfc3339(value, zone), zone };
}

/** 生效时间一格连同两个快捷键。快捷键是人点的，不是代填。 */
function EffectiveFromField({ time, label = '从什么时候起可以用' }: { time: WallTime; label?: string }) {
  const now = () => wallTimeOf(new Date(), time.zone).slice(0, 16);
  return (
    <div className="flex flex-col gap-1 type-body">
      <span className={fieldLabel}>{label}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          type="datetime-local"
          aria-label={label}
          className="w-60 font-mono type-body"
          value={time.value}
          onChange={(event) => time.set(event.target.value)}
        />
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 type-body text-idpxyz-link" onClick={() => time.set(yearStartWallTime(now()))}>
          今年 1 月 1 日
        </Button>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 type-body text-idpxyz-link" onClick={() => time.set(now())}>
          现在
        </Button>
      </div>
      <span className="type-caption text-idpxyz-breadcrumb">
        {effectiveFromNote}按本地时刻（{time.zone}）填。
      </span>
    </div>
  );
}

// —— 从产品参考表采用 ——

function AdoptForm({
  references,
  onLanded,
}: {
  references: ApiResult<RegistrationNumberTypeReferenceListResponseBody> | null;
  onLanded: () => void;
}) {
  useRefdataNames();
  // 只给启用着的国家 / 地区加类型（启用范围管住新登记）。null 是还在读或读不到：那时照参考表全列，由服务端去答。
  const enabled = enabledCodesFromAnswer(useLoaded(listCountryEnablements, { fresh: true }));
  const [country, setCountry] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [existing, setExisting] = useState<ApiResult<RegistrationNumberTypeListResponseBody> | null>(null);
  const [existingToken, setExistingToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<{ name: string; answer: TypeWriteAnswer }[]>([]);
  const time = useWallTime();

  // 换了国家：上一个国家勾的与采用的结果都不再相干。
  useEffect(() => {
    setChosen(new Set());
    setResults([]);
  }, [country]);

  // 选了国家、或刚采用过，就读一遍本公司目录里这个国家已有的类型：已有的在候选里勾不动。一国的类型是个位数，一页读得完。
  // 采用之后重读不清结果——那几行「已登记」要留在眼前。
  useEffect(() => {
    setExisting(null);
    if (country === '') return;
    let cancelled = false;
    void listRegistrationNumberTypes({ filters: { countryCode: [country] }, pageSize: 200 }).then((answer) => {
      if (!cancelled) setExisting(answer);
    });
    return () => {
      cancelled = true;
    };
  }, [country, existingToken]);

  if (references === null) return <p className="type-body text-idpxyz-breadcrumb">正在读产品参考表…</p>;
  if (references.kind !== 'outcome') {
    return <p className="type-body text-idpxyz-breadcrumb">产品参考表这会儿读不到。可以稍后再来，或者先在下面自己登记一类。</p>;
  }
  const referenceCountries = referenceCountriesOf(references.body.references);
  const countries = enabled === null ? referenceCountries : referenceCountries.filter((code) => enabled.includes(code));
  const candidates = country === '' ? [] : adoptionCandidatesOf(references.body.references, country);
  const existingKeys = new Set(
    existing?.kind === 'outcome' ? existing.body.registrationNumberTypes.map((row) => typeKeyOf(row.countryCode, row.typeCode)) : [],
  );
  const existingKnown = existing?.kind === 'outcome';
  const payloads = time.instant === null ? [] : adoptionPayloads(candidates, chosen, existingKeys, time.instant);
  const toggle = (typeCode: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(typeCode)) next.delete(typeCode);
      else next.add(typeCode);
      return next;
    });

  const submit = () => {
    if (payloads.length === 0 || busy) return;
    setBusy(true);
    setResults([]);
    void (async () => {
      const rows: { name: string; answer: TypeWriteAnswer }[] = [];
      let landed = false;
      for (const payload of payloads) {
        const candidate = candidates.find((item) => item.typeCode === payload.typeCode);
        const answer = typeWriteAnswerOf(await registerRegistrationNumberType(payload), '采用');
        landed = landed || answer.landed;
        rows.push({ name: candidate?.name ?? payload.typeCode, answer });
        setResults([...rows]);
      }
      setBusy(false);
      setChosen(new Set());
      setExistingToken((token) => token + 1);
      if (landed) onLanded();
    })();
  };

  return (
    <div className="flex flex-col gap-3">
      <Field
        label="国家 / 地区"
        note={
          enabled === null
            ? `参考表目前收了 ${referenceCountries.length} 个国家 / 地区。没有的，在下面自己登记。`
            : enabled.length === 0
              ? `本公司还没有启用任何国家 / 地区：${enableCountriesHint}，再回来加类型。`
              : `只列本公司已启用、参考表里也有的国家 / 地区（参考表共 ${referenceCountries.length} 个）。要用别的国家，${enableCountriesHint}；参考表里没有的，在下面自己登记。`
        }
      >
        <select className={selectClass} value={country} onChange={(event) => setCountry(event.target.value)}>
          <option value="">选一个国家 / 地区</option>
          {countries.map((code) => (
            <option key={code} value={code}>
              {countryLabel(code)}
            </option>
          ))}
        </select>
      </Field>
      {country !== '' ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className={`mb-1 type-body ${fieldLabel}`}>这个国家 / 地区的各类号</legend>
          {!existingKnown ? <p className="type-caption text-idpxyz-breadcrumb">正在核对目录里已经有哪几类…</p> : null}
          {candidates.map((candidate) => {
            const has = existingKeys.has(typeKeyOf(candidate.countryCode, candidate.typeCode));
            return (
              <label
                key={candidate.typeCode}
                className={`flex items-start gap-2 rounded border border-idpxyz-border px-3 py-2 type-body ${has ? 'opacity-60' : ''}`}
              >
                <input
                  type="checkbox"
                  className="mt-1"
                  aria-label={candidate.name}
                  checked={has || chosen.has(candidate.typeCode)}
                  disabled={has || !existingKnown || busy}
                  onChange={() => toggle(candidate.typeCode)}
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-idpxyz-textBright">{candidate.name}</span>
                    <span className="type-caption text-idpxyz-breadcrumb">{layerShortWords(candidate.layer)}</span>
                    {has ? <StatusPill label="已在目录里" tone="muted" /> : null}
                  </span>
                  {candidate.sample ? (
                    <span className="type-caption text-idpxyz-breadcrumb">
                      样子如 <span className="font-mono">{candidate.sample}</span>（合成样例）
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </fieldset>
      ) : null}
      {country !== '' ? <EffectiveFromField time={time} /> : null}
      {results.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {results.map((row) => (
            <li key={row.name} className="type-body text-idpxyz-text">
              <span className="font-medium">{row.name}</span>：{row.answer.words}
            </li>
          ))}
        </ul>
      ) : null}
      {country !== '' ? (
        <div className="flex items-center justify-end">
          <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} disabled={payloads.length === 0 || busy} onClick={submit}>
            {busy ? '采用中…' : payloads.length > 0 ? `采用选中的 ${payloads.length} 类` : chosen.size > 0 ? '先填从什么时候起可以用' : '采用'}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// —— 自己登记，或更正 ——

function CustomForm({ correcting, onLanded }: { correcting: RegistrationNumberTypeRecord | null; onLanded: () => void }) {
  const names = useRefdataNames();
  // 新登一类只给启用着的国家 / 地区（启用范围管住新登记）；更正在册的类型不受这一条管，国家那一格本来就锁着。
  const enabled = enabledCodesFromAnswer(useLoaded(listCountryEnablements, { fresh: true }));
  const [draft, setDraft] = useState<CustomTypeDraft>(() =>
    correcting
      ? {
          countryCode: correcting.countryCode,
          typeCode: correcting.typeCode,
          name: correcting.typeName,
          layer: correcting.layer,
          format: correcting.formatPattern,
          basis: '',
        }
      : { countryCode: '', typeCode: '', name: '', layer: '', format: '', basis: '' },
  );
  const [sample, setSample] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<TypeWriteAnswer | null>(null);
  const [touched, setTouched] = useState(false);
  // 更正时预填册上原来的生效时间：不动它就照旧。预填成「现在」的话，一次只想改名的更正会把生效时间也挪到现在。
  const time = useWallTime(correcting ? new Date(correcting.effectiveFrom) : undefined);
  const set = (patch: Partial<CustomTypeDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setAnswer(null);
  };
  const problem = customTypeProblem(draft) ?? (time.instant === null ? '填从什么时候起可以用。' : null);
  const trial = trialMatch(draft.format, sample);
  const countries = enabled === null ? [...names.countries.keys()].sort() : [...enabled];

  const submit = () => {
    setTouched(true);
    if (problem !== null || time.instant === null || busy) return;
    setBusy(true);
    const revision = correcting ? correcting.revision + 1 : 1;
    void registerRegistrationNumberType(customTypePayload(draft, revision, time.instant)).then((result) => {
      const next = typeWriteAnswerOf(result, correcting ? '更正' : '登记');
      setBusy(false);
      setAnswer(next);
      if (next.landed) onLanded();
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        <Field
          label="国家 / 地区"
          note={
            correcting !== null || enabled === null
              ? undefined
              : enabled.length === 0
                ? `本公司还没有启用任何国家 / 地区：${enableCountriesHint}。`
                : `只列本公司已启用的；要用别的国家，${enableCountriesHint}。`
          }
        >
          <select className={selectClass} value={draft.countryCode} disabled={correcting !== null} onChange={(event) => set({ countryCode: event.target.value })}>
            <option value="">选一个国家 / 地区</option>
            {correcting && !countries.includes(correcting.countryCode) ? <option value={correcting.countryCode}>{correcting.countryCode}</option> : null}
            {countries.map((code) => (
              <option key={code} value={code}>
                {countryLabel(code, names)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="类型代码" note={correcting ? '登记后不变。' : '本公司自己起，登记后不变。如 BIZ_REG。'}>
          <Input className="font-mono type-body" value={draft.typeCode} disabled={correcting !== null} onChange={(event) => set({ typeCode: event.target.value })} />
        </Field>
        <Field label="名称" note="表单和详情里显示的叫法。">
          <Input className="type-body" value={draft.name} onChange={(event) => set({ name: event.target.value })} placeholder="如 商业登记号" />
        </Field>
        <Field label="用在哪" note={draft.layer in layerWords ? layerWords[draft.layer].sentence : '登记后不能改。'}>
          <select className={selectClass} value={draft.layer} disabled={correcting !== null} onChange={(event) => set({ layer: event.target.value })}>
            <option value="">选一个</option>
            {Object.entries(layerWords).map(([code, words]) => (
              <option key={code} value={code}>
                {words.short}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="号的格式" note="一条正则表达式，整个号都要对得上。如 8 位数字写成 [0-9]{8}。">
        <Input className="font-mono type-body" value={draft.format} onChange={(event) => set({ format: event.target.value })} placeholder="[0-9]{8}" />
      </Field>
      <Field
        label="试一个号（可不填）"
        note={
          trial === 'matches'
            ? '这个号合这条格式。'
            : trial === 'differs'
              ? '这个号不合这条格式。'
              : '填一个真实会遇到的号看合不合；只是帮你核对，登记时以系统判断为准。'
        }
      >
        <Input className="w-72 font-mono type-body" value={sample} onChange={(event) => setSample(event.target.value)} aria-invalid={trial === 'differs'} />
      </Field>
      <Field label="来源单据" note={correcting ? '这次更正依据哪份单据。' : '依据哪份文件定的这一类，如官方编码规则的文号。'}>
        <Input className="type-body" value={draft.basis} onChange={(event) => set({ basis: event.target.value })} />
      </Field>
      <EffectiveFromField time={time} />
      {touched && problem ? <p className="type-body text-idpxyz-danger">{problem}</p> : null}
      <AnswerLine answer={answer} />
      <div className="flex items-center justify-end">
        <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} disabled={busy} onClick={submit}>
          {busy ? '登记中…' : correcting ? '登记更正' : '登记这一类'}
        </Button>
      </div>
    </div>
  );
}

function AddView({ correcting, onBack, onLanded }: { correcting: RegistrationNumberTypeRecord | null; onBack: () => void; onLanded: () => void }) {
  const [references, setReferences] = useState<ApiResult<RegistrationNumberTypeReferenceListResponseBody> | null>(null);
  useEffect(() => {
    if (correcting) return;
    let cancelled = false;
    void listRegistrationNumberTypeReferences().then((answer) => {
      if (!cancelled) setReferences(answer);
    });
    return () => {
      cancelled = true;
    };
  }, [correcting]);
  const card = 'mx-auto flex w-full max-w-3xl flex-col gap-3 rounded border border-idpxyz-border bg-idpxyz-bg p-4';
  if (correcting) {
    return (
      <RegisterView title={`更正 ${correcting.typeName}`} subtitle="改名称或格式；国家、类型代码和用在哪不能改" onBack={onBack}>
        <div className="flex-1 overflow-auto p-4">
          <section className={card}>
            <p className="type-body text-idpxyz-textMuted">
              更正是在这一类上再登一笔，原来那一笔留着。已经登记在公司主体、往来单位上的号不重新核对；之后新登记的号按更正后的格式判。
            </p>
            <CustomForm correcting={correcting} onLanded={onLanded} />
          </section>
        </div>
      </RegisterView>
    );
  }
  return (
    <RegisterView title="添加注册号类型" subtitle="从产品参考表里采用，或者自己登记一类" onBack={onBack}>
      <div className="flex flex-1 flex-col gap-4 overflow-auto p-4">
        <section className={card}>
          <h2 className="type-value font-semibold text-idpxyz-textBright">从产品参考表采用</h2>
          <p className="type-body text-idpxyz-textMuted">
            产品随附了各国家 / 地区常见的注册号、税号格式，都取自公开的编码规则。选国家、勾上要用的几类即可，名称和格式不用自己填。
          </p>
          <AdoptForm references={references} onLanded={onLanded} />
        </section>
        <section className={card}>
          <details>
            <summary className="cursor-pointer select-none type-value font-semibold text-idpxyz-textBright">参考表里没有？自己登记一类</summary>
            <div className="mt-3">
              <CustomForm correcting={null} onLanded={onLanded} />
            </div>
          </details>
        </section>
      </div>
    </RegisterView>
  );
}

// —— 只改生效时间 ——

/**
 * 采用的类型名称与格式随参考配置定、不在这里更正，但「从什么时候起可以用」是本公司自己填的，填晚了要能改早——不然生效时间
 * 更早的公司一家也登不进来。改法是在这一类上再登一笔，照原来那一版参考配置再采用一次，只换生效时间。
 */
function EffectiveTimeDialog({ record, onClose, onLanded }: { record: RegistrationNumberTypeRecord; onClose: () => void; onLanded: () => void }) {
  const time = useWallTime(new Date(record.effectiveFrom));
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<TypeWriteAnswer | null>(null);
  const unchanged = time.instant !== null && new Date(time.instant).getTime() === new Date(record.effectiveFrom).getTime();
  const submit = () => {
    if (time.instant === null || unchanged || busy) return;
    setBusy(true);
    void registerRegistrationNumberType(effectiveTimePayload(record, time.instant, '')).then((result) => {
      const next = typeWriteAnswerOf(result, '改生效时间');
      setBusy(false);
      setAnswer(next);
      if (next.landed) onLanded();
    });
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="md" className="p-0" aria-label="改生效时间">
        <div className="flex flex-col gap-3 p-5">
          <h2 className="type-title font-semibold text-idpxyz-textBright">改「{record.typeName}」从什么时候起可以用</h2>
          <p className="type-body leading-5 text-idpxyz-textMuted">
            现在是 {formatInstant(record.effectiveFrom)}。改了之后，新登记的公司主体、往来单位按新的时间判；已经登记上的不受影响。
          </p>
          <EffectiveFromField time={time} label="改成" />
          <AnswerLine answer={answer} />
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" className="type-body" onClick={onClose}>
              {answer?.landed ? '关闭' : '取消'}
            </Button>
            {answer?.landed ? null : (
              <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} disabled={time.instant === null || unchanged || busy} onClick={submit}>
                {busy ? '保存中…' : '保存'}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// —— 停用 ——

function DeactivateDialog({ record, onClose, onLanded }: { record: RegistrationNumberTypeRecord | null; onClose: () => void; onLanded: () => void }) {
  const [basis, setBasis] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<TypeWriteAnswer | null>(null);
  const time = useWallTime(new Date());
  // 换一类、或关掉再开：依据、答复与在途标记回到初态。
  useEffect(() => {
    setBasis('');
    setAnswer(null);
    setBusy(false);
  }, [record?.countryCode, record?.typeCode]);
  const complete = record !== null && basis.trim() !== '' && time.instant !== null;
  const submit = () => {
    if (!complete || record === null || time.instant === null || busy) return;
    setBusy(true);
    void deactivateRegistrationNumberType(deactivationPayload(record, basis, time.instant)).then((result) => {
      const next = typeWriteAnswerOf(result, '停用');
      setBusy(false);
      setAnswer(next);
      if (next.landed) onLanded();
    });
  };
  return (
    <Dialog open={record !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="md" className="p-0" aria-label="停用注册号类型">
        {record ? (
          <div className="flex flex-col gap-3 p-5">
            <h2 className="type-title font-semibold text-idpxyz-textBright">停用「{record.typeName}」？</h2>
            <p className="type-body leading-5 text-idpxyz-textMuted">
              停用之后，新登记公司主体、往来单位或公司资料时选不到这一类；已经登记上的号不受影响。停用不能撤回，这一类也不能再启用——还要用，只能换一个类型代码重新登记。
            </p>
            <Field label="来源单据">
              <Input className="type-body" value={basis} onChange={(event) => setBasis(event.target.value)} placeholder="停用依据哪份单据" />
            </Field>
            <Field label="从什么时候起停用" note={`按本地时刻（${time.zone}）填；打开时填的是现在。`}>
              <Input type="datetime-local" className="w-60 font-mono type-body" value={time.value} onChange={(event) => time.set(event.target.value)} />
            </Field>
            <AnswerLine answer={answer} />
            <div className="flex items-center justify-end gap-2">
              <Button variant="outline" size="sm" className="type-body" onClick={onClose}>
                {answer?.landed ? '关闭' : '再想想'}
              </Button>
              {answer?.landed ? null : (
                <Button variant="default" size="sm" className={`${primaryActionClass} type-body`} disabled={!complete || busy} onClick={submit}>
                  {busy ? '停用中…' : '确认停用'}
                </Button>
              )}
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// —— 目录 ——

const columns: WorkbenchColumn<RegistrationNumberTypeRecord>[] = [
  { key: 'country', header: '国家 / 地区', width: '168px', render: (row) => <span className="text-idpxyz-text">{countryLabel(row.countryCode)}</span> },
  { key: 'name', header: '名称', render: (row) => <span className="font-medium text-idpxyz-textBright">{row.typeName}</span> },
  { key: 'layer', header: '用在哪', width: '128px', render: (row) => <span className="text-idpxyz-text">{layerShortWords(row.layer)}</span> },
  { key: 'status', header: '状态', width: '104px', render: (row) => <StatusPill code={row.status} /> },
  {
    key: 'source',
    header: '来源',
    hideWhenDetailOpen: true,
    render: (row) => <span className="text-idpxyz-breadcrumb">{typeSourceOf(row.basis).words}</span>,
  },
  {
    key: 'format',
    header: '格式',
    hideWhenDetailOpen: true,
    minListWidth: 980,
    render: (row) => (
      <span className="block max-w-[22rem] truncate font-mono type-caption text-idpxyz-breadcrumb" title={row.formatPattern}>
        {row.formatPattern}
      </span>
    ),
  },
];

function DetailPanel({
  record,
  mayWrite,
  onClose,
  onCorrect,
  onRetime,
  onDeactivate,
}: {
  record: RegistrationNumberTypeRecord;
  mayWrite: boolean;
  onClose: () => void;
  onCorrect: () => void;
  onRetime: () => void;
  onDeactivate: () => void;
}) {
  const source = typeSourceOf(record.basis);
  const live = record.status !== 'DEACTIVATED';
  const facts: { label: string; value: ReactNode }[] = [
    { label: '国家 / 地区', value: countryLabel(record.countryCode) },
    { label: '用在哪', value: layerShortWords(record.layer) },
    { label: '来源', value: source.words },
    { label: '从什么时候起可以用', value: formatInstant(record.effectiveFrom) },
    ...(record.deactivatedAt ? [{ label: '停用时间', value: formatInstant(record.deactivatedAt) }] : []),
  ];
  return (
    <div className="flex h-full w-full flex-col bg-idpxyz-bg" aria-label={`注册号类型 ${record.typeName}`}>
      <div className="flex items-start justify-between gap-3 border-b border-idpxyz-border px-5 pb-3 pt-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate type-title font-semibold text-idpxyz-textBright">{record.typeName}</h2>
            <StatusPill code={record.status} />
          </div>
          <p className="mt-0.5 type-body text-idpxyz-breadcrumb">{layerWords[record.layer]?.sentence ?? ''}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {mayWrite && live && !source.adopted ? (
            <Button variant="outline" size="sm" className="type-body" onClick={onCorrect}>
              更正…
            </Button>
          ) : null}
          {mayWrite && live && source.adopted ? (
            <Button variant="outline" size="sm" className="type-body" onClick={onRetime}>
              改生效时间…
            </Button>
          ) : null}
          {mayWrite && live ? (
            <Button variant="outline" size="sm" className="type-body" onClick={onDeactivate}>
              停用…
            </Button>
          ) : null}
          <Button className="text-idpxyz-breadcrumb" variant="ghost" size="icon" onClick={onClose} aria-label="关闭详情" title="关闭（Esc）">
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <dl className="grid grid-cols-2 gap-2.5">
          {facts.map((fact) => (
            <div key={fact.label} className="min-w-0 rounded-md border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2">
              <dt className="type-body text-idpxyz-breadcrumb">{fact.label}</dt>
              <dd className="mt-0.5 break-words type-body font-semibold leading-snug text-idpxyz-textBright">{fact.value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-3 rounded-md border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2">
          <p className="type-body text-idpxyz-breadcrumb">号的格式</p>
          <p className="mt-0.5 break-all font-mono type-body text-idpxyz-textBright">{record.formatPattern}</p>
          <p className="mt-1 type-caption text-idpxyz-breadcrumb">一条正则表达式，整个号都要对得上；登记注册号时系统按它判。</p>
        </div>
        {source.adopted ? (
          <p className="mt-3 type-body leading-5 text-idpxyz-breadcrumb">
            这一类采用自产品参考表，名称和格式随那一版定，不在这里更正；从什么时候起可以用是本公司填的，可以改。
          </p>
        ) : null}
        <TechnicalDetails
          className="mt-4"
          rows={[
            { label: '类型代码', value: record.typeCode },
            { label: '国家 / 地区码', value: record.countryCode },
            { label: '修订号', value: String(record.revision) },
            { label: source.adopted ? '参考配置' : '来源单据', value: source.detail },
            { label: '登记时间', value: record.registeredAt },
            ...(record.deactivationBasis ? [{ label: '停用依据', value: record.deactivationBasis }] : []),
          ]}
        />
      </div>
    </div>
  );
}

export function RegistrationNumberTypesTab() {
  useRefdataNames();
  const mayWrite = useMayWriteRegistry();
  const [layer, setLayer] = useState('ALL');
  const [status, setStatus] = useState('ALL');
  const [country, setCountry] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // 添加视图与更正视图住在这一签里、不上地址：它们是这一签的子视图，离开这一签就该收起。
  const [adding, setAdding] = useState<{ correcting: RegistrationNumberTypeRecord | null } | null>(null);
  const [deactivating, setDeactivating] = useState<RegistrationNumberTypeRecord | null>(null);
  const [retiming, setRetiming] = useState<RegistrationNumberTypeRecord | null>(null);
  const [landedAway, setLandedAway] = useState(false);

  const conditions: CatalogueConditions = {
    filters: {
      ...(layer === 'ALL' ? {} : { layer: [layer] }),
      ...(status === 'ALL' ? {} : { status: [status] }),
      ...(country.trim() === '' ? {} : { countryCode: [country.trim().toUpperCase()] }),
    },
  };
  const { answer, pagination, retry } = useCatalogueCursor(conditions, listRegistrationNumberTypes);
  const rows = answer?.kind === 'outcome' ? answer.body.registrationNumberTypes : [];
  const keyOf = (row: RegistrationNumberTypeRecord) => typeKeyOf(row.countryCode, row.typeCode);

  // 在添加视图里落了册，回到目录时才重取：当场重取的话，目录在看不见的地方白读一遍。
  useEffect(() => {
    if (adding !== null || !landedAway) return;
    setLandedAway(false);
    retry();
    // retry 每次渲染是新函数，只认视图与落册标记。
  }, [adding, landedAway]);

  if (adding !== null) {
    return <AddView correcting={adding.correcting} onBack={() => setAdding(null)} onLanded={() => setLandedAway(true)} />;
  }

  const chip = (id: string, label: string, active: string, select: (value: string) => void): WorkbenchChip => ({
    id,
    label,
    active: active === id,
    onClick: () => select(active === id && id !== 'ALL' ? 'ALL' : id),
  });

  return (
    <>
      <WorkbenchPageTemplate<RegistrationNumberTypeRecord>
        title="注册号类型"
        subtitle="各国家 / 地区的公司注册号、税号有哪几类、长什么样。登记公司主体和往来单位时，注册号只能从这里有的类型里选。"
        onRefresh={retry}
        refreshing={answer === null}
        primaryAction={
          mayWrite ? (
            <Button variant="default" className={primaryActionClass} onClick={() => setAdding({ correcting: null })}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              添加注册号类型
            </Button>
          ) : undefined
        }
        statusChips={[
          chip('ALL', '全部', layer, setLayer),
          ...Object.entries(layerWords).map(([code, words]) => chip(code, words.short, layer, setLayer)),
        ]}
        extraFilters={
          <div className="flex items-center gap-2 border-l border-idpxyz-border pl-3">
            <select className={compactSelectClass} aria-label="状态" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="ALL">全部状态</option>
              <option value="EFFECTIVE">已生效</option>
              <option value="REGISTERED">待生效</option>
              <option value="DEACTIVATED">已停用</option>
            </select>
            <Input
              className="h-8 w-32 shrink-0 font-mono type-body"
              aria-label="国家 / 地区码"
              placeholder="国家码，如 CN"
              maxLength={2}
              value={country}
              onChange={(event) => setCountry(event.target.value)}
            />
          </div>
        }
        pagination={pagination}
        columns={columns}
        rows={rows}
        rowKey={keyOf}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        noMatchText="这组条件下没有注册号类型。换个条件，或清除筛选。"
        onClearFilters={() => {
          setLayer('ALL');
          setStatus('ALL');
          setCountry('');
        }}
        renderDetail={(key) => {
          const parts = typeKeyParts(key);
          const record = rows.find((row) => row.countryCode === parts.countryCode && row.typeCode === parts.typeCode);
          if (!record) return null;
          return (
            <DetailPanel
              key={key}
              record={record}
              mayWrite={mayWrite}
              onClose={() => setSelectedKey(null)}
              onCorrect={() => setAdding({ correcting: record })}
              onRetime={() => setRetiming(record)}
              onDeactivate={() => setDeactivating(record)}
            />
          );
        }}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module: info,
          endpoint: 'GET /commercial-registration-number-types',
          emptyTitle: '还没有任何注册号类型',
          emptyDescription: mayWrite
            ? '目录空着时，登记公司主体和往来单位选不到注册号类型。点右上的「添加注册号类型」，从产品参考表里采用本公司要用的国家。'
            : '目录空着时，登记公司主体和往来单位选不到注册号类型。添加要登记册配置写授予，请联系管理员。',
          narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
        })}
      />
      {retiming ? (
        <EffectiveTimeDialog
          key={typeKeyOf(retiming.countryCode, retiming.typeCode)}
          record={retiming}
          onClose={() => setRetiming(null)}
          onLanded={() => {
            retry();
          }}
        />
      ) : null}
      <DeactivateDialog
        record={deactivating}
        onClose={() => setDeactivating(null)}
        onLanded={() => {
          retry();
        }}
      />
    </>
  );
}
