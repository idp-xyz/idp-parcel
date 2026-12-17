import { test } from 'node:test';
import { deepEqual, equal, match } from 'node:assert/strict';
import type { ParcelNumberMatch } from '../shipment-request/api';
import { goodsCountWords, goodsWith, numbersInWords, resolveGoods, type GoodsNumberReaders, type ResolvedGoods } from './handover-goods';
import type { ConsolidationUnitRecord } from './records-api';

const hit = (number: string, kind: string, parcel: string, extra: Partial<ParcelNumberMatch> = {}): ParcelNumberMatch => ({
  number,
  kind,
  parcel,
  shipmentRequestId: 'SHR-SYN-1',
  ...extra,
});

const unit = (unitId: string, asset: string, phase = 'SEALED'): ConsolidationUnitRecord => ({
  unitId,
  asset,
  phase,
  memberCount: 3,
  sealCount: 1,
  openedSourceId: 'SYN-OPEN',
  openedBy: 'SYN-CLERK',
});

/** 册上有这些号；读口只答被问到的，检索集运单元按含有这个号答。 */
function readersOver(matches: readonly ParcelNumberMatch[], units: readonly ConsolidationUnitRecord[] = []) {
  const asked: string[][] = [];
  const unitsAsked: string[] = [];
  const readers: GoodsNumberReaders = {
    parcels: (numbers) => {
      asked.push([...numbers]);
      return Promise.resolve(matches.filter((entry) => numbers.includes(entry.number)));
    },
    units: (number) => {
      unitsAsked.push(number);
      return Promise.resolve(units.filter((entry) => entry.unitId.includes(number) || entry.asset.includes(number)));
    },
  };
  return { readers, asked, unitsAsked };
}

async function resolved(written: readonly string[], readers: GoodsNumberReaders): Promise<ResolvedGoods> {
  const resolution = await resolveGoods(written, readers);
  if (resolution.kind !== 'resolved') throw new Error('没认出来：读不到');
  return resolution.goods;
}

// Covers: 交接单上抄来的各种号认成货——屏上的短包裹号、运单号（整票，取消的那件不在里面）、客户包裹号、承运单号、集运单元号与
// 箱袋号；同一件货写了两个号只登一次。
test('各种号都认成系统里的货，同一件只留一次', async () => {
  const { readers, unitsAsked } = readersOver(
    [
      hit('DPCL-A1', 'PARCEL_ID', 'DPCL-A1'),
      hit('P-ORDER', 'DOCUMENT_NUMBER', 'DPCL-B1'),
      hit('P-ORDER', 'DOCUMENT_NUMBER', 'DPCL-B2'),
      hit('P-ORDER', 'DOCUMENT_NUMBER', 'DPCL-B3', { cancelled: true }),
      hit('CUST-1', 'CUSTOMER_PARCEL_NUMBER', 'DPCL-A1'),
      hit('1Z-SYN', 'CHANNEL_PARCEL_NUMBER', 'DPCL-C1'),
    ],
    [unit('CU-1', 'BAG-1'), unit('CU-2', 'BAG-2'), unit('CU-OLD', 'BAG-2', 'CLOSED')],
  );
  const goods = await resolved([' A1 ', 'P-ORDER', 'CUST-1', '1Z-SYN', 'CU-1', 'BAG-2'], readers);
  deepEqual(goods.objects, ['DPCL-A1', 'DPCL-B1', 'DPCL-B2', 'DPCL-C1', 'CU-1', 'CU-2']);
  deepEqual(goods.problems, []);
  deepEqual(goods.notes, ['运单 P-ORDER 整票 2 件']);
  equal(goodsCountWords(goods), '认出包裹 4 件、集运单元 2 个');
  deepEqual(unitsAsked, ['CU-1', 'BAG-2']);
});

// Covers: 认不出与说不准的号都挡着，说得出是哪一个：没有的、两家客户用同一个号的、整票都取消的、箱袋用在几个单元上的。
test('认不出与说不准的号逐个说，不替人挑', async () => {
  const { readers } = readersOver(
    [
      hit('SAME', 'CUSTOMER_PARCEL_NUMBER', 'DPCL-1'),
      hit('SAME', 'CUSTOMER_PARCEL_NUMBER', 'DPCL-2'),
      hit('GONE', 'DOCUMENT_NUMBER', 'DPCL-3', { cancelled: true }),
    ],
    [unit('CU-1', 'BAG'), unit('CU-2', 'BAG'), unit('CU-10', 'SYN-TYPO-9')],
  );
  const goods = await resolved(['SAME', 'GONE', 'BAG', 'SYN-TYPO', 'X'.repeat(101)], readers);
  deepEqual(goods.objects, []);
  equal(goods.problems.length, 4);
  match(goods.problems[0], /^没找到 2 个号：SYN-TYPO、X+/);
  deepEqual(goods.problems.slice(1), [
    'SAME：对上 2 件不同的包裹，改填包裹号',
    'GONE：这张运单的货都已经取消了',
    'BAG：这个箱袋用在 2 个集运单元上，改填集运单元号',
  ]);
});

// Covers: 点名写了一件已经取消的包裹，单据上既然写着就照登，但要说出来。
test('写着已经取消的包裹不挡，只提醒', async () => {
  const { readers } = readersOver([hit('DPCL-A1', 'PARCEL_ID', 'DPCL-A1', { cancelled: true })]);
  const goods = await resolved(['A1'], readers);
  deepEqual([goods.objects, goods.problems, goods.warnings], [['DPCL-A1'], [], ['已经取消的包裹也写在里面：A1']]);
});

// Covers: 一次最多问一百个号，多的分几次；读不到不当成没有。
test('号多了分批问，读不到与没有分开', async () => {
  const many = Array.from({ length: 80 }, (_, index) => `DPCL-N${index}`);
  const { readers, asked } = readersOver(many.map((number) => hit(number, 'PARCEL_ID', number)));
  equal((await resolved(many, readers)).objects.length, 80);
  equal(asked.every((chunk) => chunk.length <= 100), true);
  equal(asked.length, 2);
  deepEqual(await resolveGoods(['A'], { ...readers, parcels: () => Promise.resolve(null) }), { kind: 'unavailable' });
  deepEqual(await resolveGoods(['A'], { ...readers, units: () => Promise.resolve(null) }), { kind: 'unavailable' });
});

// Covers: 挑中的加到后面一行一个，写着的不动、不重复；一句话里列不完的说共几个。
test('挑中的号加到货物格后面', () => {
  equal(goodsWith('A1，A2\nA3', ['A2', 'A4']), 'A1\nA2\nA3\nA4');
  equal(goodsWith(undefined, ['A1']), 'A1');
  equal(numbersInWords(['DPCL-A', 'B', 'C'], 2), 'A、B 等 3 个');
});
