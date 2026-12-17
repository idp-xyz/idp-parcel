import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { statusToneBanner } from '../../components/status-tone';
import { checkboxClass } from '../../templates/selection-checkbox';
import { formatInstant } from '../moment';
import { listShipmentRequestViews } from '../shipment-request/api';
import { parcelNoOf, shipmentDisplayNoOf } from '../shipment-request/ref-no';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { goodsCountWords, goodsLinesOf, goodsNumberReaders, goodsWith, resolveGoods, type GoodsResolution } from './handover-goods';
import { consolidationPhaseLabels } from './presentation';
import { listNodeOperationsRecords, nodeOperationsConditions } from './records-api';
import { listSegmentRecords, segmentConditions, segmentServiceActionLabels, wordOf } from './segment-records';
import { usePickerRows } from './use-picker-rows';

/** 挑选窗口里的一行。goods 交回这一行代表的号：运单与集运单元就是它自己，运输段要再读段上的货。 */
interface PickRow {
  key: string;
  title: string;
  /** 说明在画的时候才拼：客户名称比这一行晚读回来。 */
  detail: (customerNameOf: (account: string) => string) => string;
  goods: () => Promise<string[] | null>;
}

interface GoodsSource {
  id: 'orders' | 'units' | 'segments';
  button: string;
  title: string;
  description: string;
  search: string;
  empty: string;
  read: (q: string) => Promise<PickRow[] | null>;
}

const rowsPerRead = 50;

/** 段上此刻的货：一页一页读到头。 */
async function goodsOnSegment(segment: string, after: string | null = null): Promise<string[] | null> {
  const answer = await listSegmentRecords(
    segmentConditions('fulfillment-participation', { filters: { segment: [segment], state: ['IN_CONTROL'] }, pageSize: 200 }),
    after,
  );
  if (answer.kind !== 'outcome') return null;
  const objects = answer.body.participations.map((row) => parcelNoOf(row.object));
  if (answer.body.page.next === null) return objects;
  const rest = await goodsOnSegment(segment, answer.body.page.next);
  return rest === null ? null : [...objects, ...rest];
}

const sources: readonly GoodsSource[] = [
  {
    id: 'orders',
    button: '从客户订单挑',
    title: '从客户订单挑',
    description: '已受理的运单，新提交的在前。勾上的整票货都进这张交接单。',
    search: '按运单号或客户单号找',
    empty: '没有对得上的已受理运单',
    read: async (q) => {
      const answer = await listShipmentRequestViews({ q, filters: { state: ['ACCEPTED'] }, pageSize: rowsPerRead });
      if (answer.kind !== 'outcome') return null;
      return answer.body.requests.map((row) => {
        const number = shipmentDisplayNoOf(row);
        return {
          key: row.shipmentRequestId,
          title: number,
          detail: (customerNameOf) =>
            `${formatInstant(row.submittedAt, { precision: 'minute' })} 提交 · ${row.declaredParcelCount} 件 · ${customerNameOf(row.customerAccountId)}`,
          goods: () => Promise.resolve([number]),
        };
      });
    },
  },
  {
    id: 'units',
    button: '挑集运单元',
    title: '挑集运单元',
    description: '还没关闭的袋、箱与笼车。写了集运单元，装在里面的货就不用再逐件写。',
    search: '按集运单元号或箱袋号找',
    empty: '没有对得上的集运单元',
    read: async (q) => {
      const answer = await listNodeOperationsRecords(
        nodeOperationsConditions('consolidation-unit', { q, filters: { phase: ['OPEN', 'SEALED'] }, pageSize: rowsPerRead }),
      );
      if (answer.kind !== 'outcome') return null;
      return answer.body.units.map((unit) => ({
        key: unit.unitId,
        title: unit.unitId,
        detail: () => `箱袋 ${unit.asset} · ${wordOf(consolidationPhaseLabels, unit.phase)} · 装着 ${unit.memberCount} 件`,
        goods: () => Promise.resolve([unit.unitId]),
      }));
    },
  },
  {
    id: 'segments',
    button: '从运输段带过来',
    title: '从运输段带过来',
    description: '上一段交给下一段时用：勾上的段上此刻还在的货都进这张交接单。',
    search: '按运输段找',
    empty: '没有还载着货的运输段',
    read: async (q) => {
      const answer = await listSegmentRecords(
        segmentConditions('actual-fulfillment-segment', { q, filters: { standing: ['IN_CONTROL'] }, pageSize: rowsPerRead }),
      );
      if (answer.kind !== 'outcome') return null;
      return answer.body.segments.map((segment) => ({
        key: segment.segment,
        title: segment.segment,
        detail: () => `${wordOf(segmentServiceActionLabels, segment.serviceAction)} · 段上 ${segment.inControl} 件`,
        goods: () => goodsOnSegment(segment.segment),
      }));
    },
  },
];

function GoodsPickerDialog({ source, onAdd, onClose }: { source: GoodsSource; onAdd: (numbers: string[]) => void; onClose: () => void }) {
  const customerNames = useCustomerNames();
  const [keyword, setKeyword] = useState('');
  // 勾上的跨检索留着：先找这家的、再找那家的，勾完一起加。
  const [picked, setPicked] = useState<ReadonlyMap<string, PickRow>>(new Map());
  const [adding, setAdding] = useState(false);
  const [unread, setUnread] = useState(false);
  const customerNameOf = (account: string) => customerNames.get(account) ?? account;
  const state = usePickerRows(source.read, keyword);
  const rows = state.kind === 'rows' ? state.rows : [];
  const allPicked = rows.length > 0 && rows.every((row) => picked.has(row.key));

  const toggle = (changed: readonly PickRow[], on: boolean) =>
    setPicked((current) => {
      const next = new Map(current);
      for (const row of changed) {
        if (on) next.set(row.key, row);
        else next.delete(row.key);
      }
      return next;
    });

  const add = () => {
    setAdding(true);
    setUnread(false);
    void Promise.all([...picked.values()].map((row) => row.goods())).then((answers) => {
      setAdding(false);
      if (answers.some((answer) => answer === null)) {
        setUnread(true);
        return;
      }
      onAdd(answers.flatMap((answer) => answer ?? []));
      onClose();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto">
        <DialogHeader className="min-w-0 items-start">
          <div>
            <DialogTitle>{source.title}</DialogTitle>
            <DialogDescription className="mt-1">{source.description}</DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="min-w-0 space-y-3 type-body text-idpxyz-text">
          <Input aria-label={source.search} value={keyword} placeholder={source.search} onChange={(event) => setKeyword(event.target.value)} />
          {state.kind === 'loading' ? <p className="text-idpxyz-textMuted">读取中…</p> : null}
          {state.kind === 'unavailable' ? (
            <p className={`rounded border px-3 py-2 ${statusToneBanner.warning}`}>没读到。关掉这个窗口再打开试一次，或照单据手填。</p>
          ) : null}
          {state.kind === 'rows' && rows.length === 0 ? <p className="text-idpxyz-textMuted">{source.empty}</p> : null}
          {rows.length > 0 ? (
            <div className="rounded border border-idpxyz-border">
              <label className="flex cursor-pointer items-center gap-2 border-b border-idpxyz-border px-3 py-2 text-idpxyz-textMuted">
                <input type="checkbox" className={checkboxClass} checked={allPicked} onChange={(event) => toggle(rows, event.target.checked)} />
                <span>全选列出的 {rows.length} 行{rows.length === rowsPerRead ? '；没列全的按号找' : ''}</span>
              </label>
              <ul className="max-h-[45vh] overflow-y-auto">
                {rows.map((row) => (
                  <li key={row.key}>
                    <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-idpxyz-hover">
                      <input type="checkbox" className={checkboxClass} checked={picked.has(row.key)} onChange={(event) => toggle([row], event.target.checked)} />
                      <span className="font-mono text-idpxyz-textBright">{row.title}</span>
                      <span className="min-w-0 truncate text-idpxyz-breadcrumb">{row.detail(customerNameOf)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {unread ? <p className={`rounded border px-3 py-2 ${statusToneBanner.warning}`}>没读到段上的货，什么都没有加进去；再点一次试试。</p> : null}
          <div className="flex items-center gap-3">
            <Button type="button" disabled={picked.size === 0 || adding} onClick={add}>
              {adding ? '读取中…' : '加进货物'}
            </Button>
            <span className="text-idpxyz-textMuted">已勾 {picked.size} 行</span>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function GoodsCheckNote({ resolution }: { resolution: GoodsResolution }) {
  if (resolution.kind === 'unavailable') {
    return <p className={`rounded border px-3 py-2 ${statusToneBanner.warning}`}>没读到货号，稍后再核对一次。</p>;
  }
  const { goods } = resolution;
  return (
    <div role="status" className={`rounded border px-3 py-2 ${statusToneBanner[goods.problems.length > 0 ? 'warning' : 'success']}`}>
      <p className="font-semibold">{goodsCountWords(goods)}{goods.problems.length > 0 ? '，下面这些要先改' : ''}</p>
      {[...goods.problems, ...goods.warnings, ...goods.notes].map((line) => (
        <p key={line} className="mt-1 break-all">{line}</p>
      ))}
    </div>
  );
}

/** 交接表单「货物」格下面的一排：核对写着的号，与从订单、集运单元、运输段里挑货。挑中的加到格子后面，不动已经写着的。 */
export function HandoverGoodsTools({ value, onChange }: { value: unknown; onChange: (next: string) => void }) {
  const [openSource, setOpenSource] = useState<GoodsSource | null>(null);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<GoodsResolution | null>(null);
  const text = goodsLinesOf(value).join('\n');
  // 核对的是当时写着的那一串；改过一个字，那句「认出几件」说的就不是现在这一串了，在途的那一问回来也不摆。
  const writing = useRef(text);
  useEffect(() => {
    writing.current = text;
    setChecked(null);
  }, [text]);

  const check = () => {
    const asked = text;
    setChecking(true);
    void resolveGoods(goodsLinesOf(asked), goodsNumberReaders).then((resolution) => {
      setChecking(false);
      if (writing.current === asked) setChecked(resolution);
    });
  };

  return (
    <div className="mt-2 flex flex-col gap-2 type-body">
      <div className="flex flex-wrap items-center gap-2">
        {sources.map((source) => (
          <Button key={source.id} type="button" variant="outline" size="sm" onClick={() => setOpenSource(source)}>
            {source.button}
          </Button>
        ))}
        <Button type="button" variant="outline" size="sm" disabled={text === '' || checking} onClick={check}>
          {checking ? '核对中…' : '核对号码'}
        </Button>
      </div>
      {checked ? <GoodsCheckNote resolution={checked} /> : null}
      {openSource ? (
        <GoodsPickerDialog source={openSource} onAdd={(numbers) => onChange(goodsWith(value, numbers))} onClose={() => setOpenSource(null)} />
      ) : null}
    </div>
  );
}
