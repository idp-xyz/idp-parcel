import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { cellsOf, isBlock, pasteOnto, type Pasted, type Units } from './grid-paste';
import { emptyGoodsLine, type GoodsLineForm } from './goods-form';
import { emptyIntake, emptyPiece, freshLine, freshPiece, goodsColumns, pieceColumns, type GoodsKey, type IntakeForm, type PieceForm } from './intake-form';

// 整块粘进来的表：粘错一个数，提交以后就是客户报的数。认得准的落对行、落对列、换对单位，拿不准的停下来说，不悄悄错。
// Covers: UC-PS-001

type Row<Key extends string> = Record<Key, string>;
const piece = (given: Partial<PieceForm>) => ({ ...emptyPiece, ...given });
const line = (given: Partial<GoodsLineForm>) => ({ ...emptyGoodsLine, ...given });

function boxes(text: string, { rows = [emptyPiece], at = { row: 0, key: 'number' }, units = { weight: 'KG', size: 'CM' }, carried = emptyIntake, csv = false }: { rows?: PieceForm[]; at?: { row: number; key: keyof PieceForm } | null; units?: Units; carried?: IntakeForm; csv?: boolean } = {}) {
  return pasteOnto<keyof PieceForm>(
    text,
    {
      columns: pieceColumns.filter(({ key }) => key !== 'boxLabel'),
      rows: rows as unknown as Row<keyof PieceForm>[],
      blank: emptyPiece as unknown as Row<keyof PieceForm>,
      at,
      sides: ['length', 'width', 'height'],
      isFresh: freshPiece({ ...emptyIntake, pieces: rows }, carried) as unknown as (row: Row<keyof PieceForm>) => boolean,
      units,
      what: '件',
      words: { weight: '重量', size: '尺寸', money: '' },
    },
    csv ? ',' : '\t',
  );
}
function goods(text: string, { rows = [emptyGoodsLine], at = { row: 0, key: 'descriptionZh' }, units = { weight: 'KG' }, carried = emptyIntake }: { rows?: GoodsLineForm[]; at?: { row: number; key: GoodsKey } | null; units?: Units; carried?: IntakeForm } = {}) {
  return pasteOnto<GoodsKey>(text, { columns: goodsColumns, rows, blank: emptyGoodsLine, at, isFresh: freshLine(carried) as (row: Row<GoodsKey>) => boolean, units, what: '行', words: { weight: '净重', size: '', money: '价' } });
}
const done = <Key extends string>(pasted: Pasted<Key>) => {
  if ('stop' in pasted) throw new Error(pasted.stop);
  return pasted;
};
const stopped = (pasted: Pasted<string>) => ('stop' in pasted ? pasted.stop : `没有停下：${pasted.said}`);

test('没有表头：从光标那一格起照列的先后往右往下填，空格不盖人填过的', () => {
  const { rows, first } = done(boxes('1.5\t40\t30\t20\n2\t\t30\t20\n', { rows: [piece({ number: 'A' }), piece({ number: 'B', length: '9' })], at: { row: 0, key: 'weight' } }));
  deepEqual(rows, [piece({ number: 'A', weight: '1.5', length: '40', width: '30', height: '20' }), piece({ number: 'B', weight: '2', length: '9', width: '30', height: '20' })]);
  equal(first, 0);
});

test('单独一列：带千分位的不切成两格，中间空着的那一行就是没有', () => {
  const three = [line({ descriptionZh: '甲' }), line({ descriptionZh: '乙' }), line({ descriptionZh: '丙' })];
  deepEqual(done(goods('1,200.00\r\n3,500.00\r\n800.00\r\n', { rows: three, at: { row: 0, key: 'unitValue' } })).rows.map((row) => row.unitValue), ['1200.00', '3500.00', '800.00']);
  deepEqual(done(goods('1111\r\n\r\n3333\r\n', { rows: three, at: { row: 0, key: 'exportCode' } })).rows.map((row) => row.exportCode), ['1111', '', '3333']);
  // 连着表头只粘一列：是补这一列，落在光标处，不另起几行。
  deepEqual(done(goods('净重(KG)\n0.5\n0.6\n', { rows: three.slice(0, 2), at: { row: 0, key: 'netWeight' } })).rows.map((row) => row.netWeight), ['0.5', '0.6']);
});

test('有表头：照名字对列，不看光标；单位只听对上了的那一列，表里还没有数就把表单改过去', () => {
  const lb = done(boxes('箱号\t净重(G)\t毛重LB\t尺寸 (in)\t库位\nA-1\t800\t3.3\t12x10x8\tR01', { at: { row: 0, key: 'notes' } }));
  deepEqual(lb.rows, [piece({ number: 'A-1', weight: '3.3', length: '12', width: '10', height: '8' })]);
  deepEqual(lb.units, { weight: 'LB', size: 'IN' });
  equal(lb.said, '粘进来 1 件；这几列没带进来：净重(G)、库位；重量改按 LB；尺寸改按 IN');
  deepEqual(done(boxes('箱号\t毛重(LB/箱)\t长IN\t宽IN\t高IN\nA-1\t24\t1\t2\t3')).units, { weight: 'LB', size: 'IN' });
  equal(done(goods('品名\t毛重(KG)\t净重(G)\n杯\t2\t150')).units.weight, 'G');
});

test('斤、毫米这类选不到的单位，换得精确的换过去；数后面自己带着单位的照它的来', () => {
  const mm = done(boxes('箱号\t毛重(斤)\t尺寸(mm)\nB-1\t24\t600x400x505'));
  deepEqual(mm.rows, [piece({ number: 'B-1', weight: '12', length: '60', width: '40', height: '50.5' })]);
  match(mm.said, /重量从 斤 换成了 KG；尺寸从 MM 换成了 CM$/);
  deepEqual(mm.units, {});
  deepEqual(done(boxes('箱号\t毛重\nB-1\t12.5kg\nB-2\t800g')).rows.map((row) => row.weight), ['12.5', '0.8']);
  match(done(boxes('箱号\t毛重(担)\nB-1\t1')).said, /「毛重\(担\)」的单位没认出来/);
});

test('表上已经有按千克填的，再粘按磅的：停下，不把原来的变成磅；同一制里的直接换', () => {
  const rows = [piece({ number: 'K-1', weight: '10' })];
  match(stopped(boxes('箱号\t毛重(LB)\nL-1\t30', { rows })), /已经有按 KG 填的重量，这一块写的是 LB/);
  deepEqual(done(boxes('箱号\t毛重(G)\nL-1\t3500', { rows })).rows.map((row) => row.weight), ['10', '3.5']);
  match(stopped(boxes('箱号\t毛重\nL-1\t30KG\nL-2\t30LB')), /只能按一种记/);
});

test('一格里的尺寸：几种写法都拆；没有表头时后面那一列接在高后面；看不懂的原样放着点名', () => {
  const { rows } = done(boxes('B-1\t12\t60*40*50CM/箱\t轻放\nB-2\t12\t60cm*40cm*50cm\t\nB-3\t12\t600x400x500mm\t'));
  deepEqual(rows.map((row) => [row.length, row.width, row.height].join('x')), ['60x40x50', '60x40x50', '60x40x50']);
  equal(rows[0].notes, '轻放');
  const odd = done(boxes('箱号\t尺寸\nB-1\t60*40*50\nB-2\t大箱'));
  equal(odd.rows[1].length, '大箱');
  match(odd.said, /第 2 件有数没看懂/);
  match(done(boxes('B-1\t12\t40x30x20\t轻放\t0.024')).said, /多出来的 1 列没带进来/);
});

test('标题行、两行表头、合计行', () => {
  const list = done(boxes('装箱单\n发票号\tSYN-INV-1\n箱号\t毛重(KG)\t尺寸(CM)\t\t\n\t\t长\t宽\t高\nB-1\t12\t60\t40\t50\n\nB-2\t13\t60\t40\t50\n合计\t25\t\t\t\n'));
  deepEqual(list.rows.map((row) => [row.number, row.weight, row.length, row.width, row.height].join()), ['B-1,12,60,40,50', 'B-2,13,60,40,50']);
  match(list.said, /^粘进来 2 件；表头上面的 2 行没带进来；合计那一行没带进来$/);
  match(stopped(boxes('Nr.\tGewicht\nB-1\t12')), /头一行像是表头，可是一列都没认出来：Nr\.、Gewicht/);
  deepEqual(done(boxes('名称\t重量\nB-1\t12')).rows, [piece({ weight: '12' })]);
  equal(stopped(boxes('箱号\t毛重\n')), '只有表头，底下没有内容');
});

test('一格恰好和列同名的不当表头：品名就叫「数量」的那一行照样是货', () => {
  deepEqual(done(goods('数量\tQty label\t12')).rows, [line({ descriptionZh: '数量', descriptionEn: 'Qty label', quantity: '12' })]);
});

test('两列都像同一格：停下来问；写着不同单位的挑表单在用的，值全一样的不用问', () => {
  match(stopped(boxes('箱号\t单箱毛重\t箱数\t毛重\nB-1\t10\t5\t50')), /「单箱毛重」和「毛重」都像毛重/);
  match(stopped(goods('品名\t申报单价\t单价\n杯\t2\t15')), /「申报单价」和「单价」都像单价/);
  const both = done(boxes('箱号\t毛重(LB)\t毛重(KG)\nB-1\t22\t10'));
  equal(both.rows[0].weight, '10');
  equal(both.said, '粘进来 1 件；毛重用的是「毛重(KG)」那一列');
  equal(done(boxes('箱号\t毛重\t重量\nB-1\t10\t10')).rows[0].weight, '10');
});

test('小数逗号不当千分位：看不出的原样放着，提交前标出来', () => {
  const { rows, said } = done(boxes('箱号\t毛重(KG)\nB-1\t0,500\nB-2\t12,500'));
  deepEqual(rows.map((row) => row.weight), ['0,500', '12,500']);
  match(said, /「毛重\(KG\)」里的逗号看不出是小数点还是千分位/);
  deepEqual(done(goods('品名\t单价\n杯\t1.200,00\n碗\t3,500')).rows.map((row) => row.unitValue), ['1.200,00', '3,500']);
});

test('币种：表头里写的、单开一列的、写在数前面的都认；和表单不同就改过去，两种币不收', () => {
  equal(done(goods('品名\t单价(USD)\n杯\t2.5', { units: { money: 'CNY' } })).units.money, 'USD');
  equal(done(goods('品名\t单价\t币种\n杯\t2.5\t美元')).units.money, 'USD');
  const signed = done(goods('品名\t单价\t总价\n杯\t$2.50\t1,250.00 RMB'));
  deepEqual([signed.rows[0].unitValue, signed.rows[0].lineValue, signed.units.money], ['2.50', '1250.00', 'CNY']);
  match(stopped(goods('品名\t单价\t币种\n杯\t2.5\tUSD\n碗\t2.5\tCNY')), /有 USD、CNY 2 种币种/);
  match(stopped(goods('品名\t单价(USD)\n杯\t2.5', { rows: [line({ descriptionZh: '碗', unitValue: '3' })], units: { money: 'CNY' } })), /已经有按 CNY 填的价/);
});

test('整张单子只占没填过的行，不够往下加；收着的列也带进来', () => {
  const rows = [piece({ number: 'A-1', weight: '1' }), piece({ weight: '2' }), emptyPiece, piece({ number: 'A-3', weight: '3' })];
  const pasted = done(boxes('箱号\t毛重(KG)\nN-1\t5\nN-2\t6', { rows, at: { row: 1, key: 'weight' } }));
  deepEqual(pasted.rows.map((row) => `${row.number}/${row.weight}`), ['A-1/1', '/2', 'N-1/5', 'A-3/3', 'N-2/6']);
  match(pasted.said, /原来填着的 3 件没动/);
  deepEqual(done(goods('SKU\t数量\nSYN-A\t5')).rows, [line({ sku: 'SYN-A', quantity: '5' })]);
});

test('照旧票带出来还没动过的，整张单子粘进来就让开；占不完的去掉，装箱表照着去', () => {
  const old = { ...emptyIntake, pieces: [1, 2, 3].map((n) => piece({ weight: String(n), length: '9', width: '9', height: '9' })), goods: [line({ descriptionZh: '旧货' })] };
  const pasted = done(boxes('箱号\t毛重(KG)\t长\t宽\t高\nN-1\t5\t60\t40\t50\nN-2\t5\t\t\t', { rows: old.pieces, carried: old }));
  deepEqual(pasted.rows, [piece({ number: 'N-1', weight: '5', length: '60', width: '40', height: '50' }), piece({ number: 'N-2', weight: '5' })]);
  deepEqual(pasted.dropped, [2]);
  deepEqual(done(goods('品名\t数量\n新货\t1', { rows: old.goods, carried: old })).rows, [line({ descriptionZh: '新货', quantity: '1' })]);
  // 只补几列的也不留旧尺寸。
  deepEqual(done(boxes('毛重\t长\t宽\t高\n5\t\t\t', { rows: old.pieces, carried: old, at: { row: 0, key: 'weight' } })).rows[0], piece({ weight: '5' }));
});

test('CSV：引号里的逗号不切；没有光标，也只占没填过的行', () => {
  deepEqual(cellsOf('品名,单价\n"杯子, 双层","1,200.50"\n', ','), [
    ['品名', '单价'],
    ['杯子, 双层', '1,200.50'],
  ]);
  deepEqual(done(boxes('B-2,2\n', { rows: [piece({ number: 'B-1', weight: '1' }), emptyPiece], at: null, csv: true })).rows, [piece({ number: 'B-1', weight: '1' }), piece({ number: 'B-2', weight: '2' })]);
});

test('格里的换行并成一格的空格；引号没成对的照原样；一格的字不算整块', () => {
  deepEqual(cellsOf('"B-1\n(大)"\t12\n"半截\t3', '\t'), [
    ['B-1 (大)', '12'],
    ['"半截', '3'],
  ]);
  equal(isBlock('一格\r\n'), false);
  ok(isBlock('a\tb') && isBlock('\n5'));
});
