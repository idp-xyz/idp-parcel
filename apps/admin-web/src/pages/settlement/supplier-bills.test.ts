import { test } from 'node:test';
import { equal, match } from 'node:assert/strict';
import { billNumberOf, legacyBillNumberOf, operatorWords, payableLabel, payableNumberAbsenceNote, receptionRefusalText } from './supplier-bills';

test('账单号：先取服务端账单号册上的；旧行（主张标识形如「供应商/账单号」）从主张标识取回，取不到答没有', () => {
  equal(billNumberOf({ claim: 'BILL-20261102-1', supplier: 'S', supplierBillNumber: 'INV-9' }), 'INV-9');
  equal(billNumberOf({ claim: 'SYN-PARTY-CARRIER-TRUNK-01/INV/2610-001', supplier: 'SYN-PARTY-CARRIER-TRUNK-01' }), 'INV/2610-001');
  equal(legacyBillNumberOf('SYN-BILL-DEMO-1', 'SYN-PARTY-CARRIER-TRUNK-01'), undefined);
  equal(legacyBillNumberOf('SYN-PARTY-CARRIER-TRUNK-01/', 'SYN-PARTY-CARRIER-TRUNK-01'), undefined);
  equal(billNumberOf({ claim: 'SYN-BILL-DEMO-1', supplier: 'SYN-PARTY-CARRIER-TRUNK-01' }), undefined);
});

test('应付以应付单号为主标识；没号照旧显应付标识，按记下的原因说', () => {
  equal(payableLabel({ payable: 'PAYABLE-1', documentNumber: 'AP-202611-00001' }), 'AP-202611-00001');
  equal(payableLabel({ payable: 'PAYABLE-1' }), 'PAYABLE-1');
  equal(payableNumberAbsenceNote({ documentNumber: 'AP-202611-00001' }), undefined);
  equal(payableNumberAbsenceNote({ documentNumberAbsence: 'NUMBERING_TIME_ZONE_NOT_CONFIGURED' }), '开立时单据编号时区未配置，无单据号');
  equal(payableNumberAbsenceNote({ documentNumberAbsence: 'ISSUED_BEFORE_NUMBERING' }), '上线前开立，无单据号');
});

test('操作证据：登了姓名说姓名，没登说短名；缺席说不记提交方；审核人不带前缀同样认', () => {
  equal(operatorWords('OPERATOR/http://127.0.0.1:5556/dex#syn-operator-config-01'), 'syn-operator-con…');
  equal(operatorWords(undefined), '不记提交方');
  const names = new Map([['http://127.0.0.1:5556/dex#ChZTWU4tT1BFUkFUT1ItQ09ORklHLTAxEgVsb2NhbA', '配置员甲']]);
  equal(operatorWords('OPERATOR/http://127.0.0.1:5556/dex#ChZTWU4tT1BFUkFUT1ItQ09ORklHLTAxEgVsb2NhbA', names), '配置员甲');
  equal(operatorWords('http://127.0.0.1:5556/dex#ChZTWU4tT1BFUkFUT1ItQ09ORklHLTAxEgVsb2NhbA', names), '配置员甲');
  equal(operatorWords('OPERATOR/http://127.0.0.1:5556/dex#syn-operator-config-01', names), 'syn-operator-con…');
});

test('账单没登上的各说各的，点到的成本与供应商说名称', () => {
  const said = (body: Parameters<typeof receptionRefusalText>[0]) => receptionRefusalText(body, ' INV-1 ', (id) => (id === 'SUP-A' ? '甲公司' : id), (version) => (version === 'V1' ? 'SYN-WB-1，运费' : version));
  match(said({ outcome: 'VERSION_CONFLICT' }), /账单 INV-1 的同一版有人登了.*登成下一版/);
  match(said({ outcome: 'SOURCE_NOT_ACCEPTED' }), /没有登上/);
  match(said({ outcome: 'SOURCE_NOT_ACCEPTED', cause: '册上没有这一版成本：SYN-COST-9', field: 'directives' }), /原因：册上没有这一版成本：SYN-COST-9/);
  match(said({ outcome: 'BILL_UNDECIDED', undecidedReason: 'CONVERSION_UNCONFIGURED' }), /币种不一样，公司还没登怎么换算/);
  match(said({ outcome: 'BILL_UNDECIDED' }), /过一会儿再按一次/);
  equal(said({ outcome: 'EXPECTED_COST_NOT_CURRENT', notCurrent: { line: '2', version: 'V1', withdrawn: false, successor: 'V2' } }), '没有登上：SYN-WB-1，运费刚改过。关掉再打开，照现在的成本对。');
  match(said({ outcome: 'EXPECTED_COST_NOT_CURRENT', notCurrent: { line: '2', version: 'V1', withdrawn: true } }), /刚被撤下/);
  match(said({ outcome: 'SUPPLIER_BILL_NUMBER_CONFLICT', registeredClaim: 'BILL-OLD' }), /账单号 INV-1 登过了.*登更正版/);
  match(said({ outcome: 'SUPPLIER_BILL_NUMBER_CONFLICT', registeredSupplierBillNumber: 'INV-0' }), /账单号是 INV-0.*不能换账单号/);
  match(said({ outcome: 'CLAIM_SUPPLIER_CONFLICT', registeredSupplier: 'SUP-A' }), /是甲公司的，更正版不能换供应商/);
  equal(said({ outcome: 'EXPECTED_COST_SUPPLIER_MISMATCH', expectedCostSupplier: { line: '1', version: 'V1', supplier: 'SUP-A' } }), '没有登上：SYN-WB-1，运费是甲公司的成本，不是这家的。先去掉这一行。');
  match(said({ outcome: 'EXPECTED_COST_SUPPLIER_MISMATCH' }), /别家供应商/);
  match(said({ outcome: 'EXPECTED_COST_SUPPLIER_UNRECORDED', expectedCostSupplier: { line: '2', version: 'V1' } }), /SYN-WB-1，运费早先没记是哪家供应商/);
});
