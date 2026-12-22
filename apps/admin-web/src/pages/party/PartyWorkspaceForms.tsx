// 右栏里的表单：建立、确认、修改合作，登记代送授权，开客户账户。表单本身各在各的文件，这里只给表头与预填。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Handshake, Truck, WalletCards, X, type LucideIcon } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { currentDisplayTimeZone } from '../moment';
import type { PartyRelationshipRecord } from './api';
import type { DeliveryAuthorizationPreset } from './business-parties-address';
import { OpenAccountForm } from './OpenAccountForm';
import { deliveryAuthorizationPrefill, partyRelationshipAmendPrefill, partyRelationshipApprovalPrefill, partyRelationshipFormIntro, type PartyRelationshipDraft } from './party-relationship-form';
import { PartyRelationshipRegistrationForm } from './PartyRelationshipRegistrationForm';
import type { PartiesData } from './use-party-network';
import { companyOf, dayText, deliveringRole, roleName, unitOf, type Book, type Parties } from './party-network';

export type Compose =
  | { kind: 'cooperate'; parties: Parties }
  | { kind: 'approve' | 'amend'; record: PartyRelationshipRecord }
  | { kind: 'delivery'; account: string; holderId?: string }
  | { kind: 'authorize'; preset: DeliveryAuthorizationPreset }
  /** companyId 是从哪家公司那一行点进来的，办完光标还停在那一行。 */
  | { kind: 'account'; unitIds: string[]; companyId: string };

export function Sheet({ icon: Icon, title, intro, onClose, children }: { icon: LucideIcon; title: string; intro: ReactNode; onClose: () => void; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  // 打开就能接着打字：光标落在头一个还空着的格里。
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const fields = [...(body.current?.querySelectorAll<HTMLInputElement>('input,textarea,select,button[aria-expanded]') ?? [])];
      // 选单是一枚按钮，没选时字是「未选」。
      const empty = (f: HTMLElement & { value?: string }) => (f.tagName === 'BUTTON' ? f.textContent === '未选' : !f.value);
      if (!fields.includes(document.activeElement as HTMLInputElement)) fields.find((f) => !f.disabled && !f.readOnly && empty(f) && !['checkbox', 'radio'].includes(f.type))?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <>
      <div className="flex shrink-0 items-start gap-2 border-b border-idpxyz-border px-5 py-3">
        <Icon aria-hidden className="mt-1 h-4 w-4 shrink-0 text-idpxyz-accent" />
        <div className="min-w-0 flex-1">
          <h2 className="type-title font-semibold text-idpxyz-textBright">{title}</h2>
          <p className="type-body text-idpxyz-breadcrumb">{intro}</p>
        </div>
        <Button type="button" size="icon" variant="ghost" className="text-idpxyz-breadcrumb" aria-label="关闭" title="关闭（Esc）" onClick={onClose}>
          <X aria-hidden className="h-4 w-4" />
        </Button>
      </div>
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-5 pt-4">
        {children}
      </div>
    </>
  );
}

interface Shared {
  book: Book;
  data: PartiesData;
  onDirty: (dirty: boolean) => void;
  onClose: () => void;
}
export function RelationSheet({ compose, book, data, onDirty, onClose, onSaved }: Shared & { compose: Exclude<Compose, { kind: 'account' }>; onSaved: (sent: PartyRelationshipDraft | null, all?: readonly PartyRelationshipDraft[]) => void }) {
  const zone = currentDisplayTimeZone();
  // 预填只算一次：填着的时候列表会重读，不能跟着变。
  const [{ prefill, preset }] = useState(() => {
    if (compose.kind === 'approve') return { prefill: partyRelationshipApprovalPrefill(compose.record, zone) };
    if (compose.kind === 'amend') return { prefill: partyRelationshipAmendPrefill(compose.record, zone) };
    if (compose.kind === 'authorize') return { prefill: deliveryAuthorizationPrefill(compose.preset, zone) };
    if (compose.kind === 'delivery') return { prefill: { role: deliveringRole, scopeCustomerAccount: compose.account, ...(compose.holderId ? { holder: compose.holderId } : {}) } };
    const { unitId, companyId, role } = compose.kind === 'cooperate' ? compose.parties : {};
    return { preset: { unit: unitId ? unitOf(book, unitId)?.row : undefined, company: companyId || undefined, role: role && !role.startsWith('~') ? role : undefined } };
  });
  const record = compose.kind === 'approve' || compose.kind === 'amend' ? compose.record : null;
  const delivery = compose.kind === 'delivery' || compose.kind === 'authorize' || record?.role === deliveringRole;
  const short = (id: string | undefined) => (id ? (unitOf(book, id)?.short ?? companyOf(book, id)?.short ?? id) : '');
  const [unit, company] = compose.kind === 'cooperate' ? [short(compose.parties.unitId), short(compose.parties.companyId)] : ['', ''];
  const title = { cooperate: '建立合作关系', approve: delivery ? '确认代送授权' : '确认合作关系', amend: delivery ? '修改代送授权' : '修改合作关系', delivery: '登记代送授权', authorize: '登记代送授权' }[compose.kind];
  const link = record && book.links.find((l) => l.id === record.relationshipId);
  const says = record && (delivery ? `${short(record.holderId)} 替 ${short(record.counterpartyId)} 送货，客户账户 ${link?.accountId}，${link?.node ? '只送 ' + link.node : '不限网点'}` : `${short(record.holderId)} 是 ${short(record.counterpartyId)} 的${roleName(record.role)}`);
  const intro = record
    ? `${says}，${dayText(record.effectiveStartsAt)} 起` + (compose.kind === 'approve' ? '。填好批准依据和时间就生效' : '')
    : compose.kind === 'authorize'
      ? '交接单已预填代送信息，请核对账户、网点和开单时的授权'
      : compose.kind === 'delivery'
        ? '指定客户账户和代送单位，可以限定送到哪个网点'
        : unit && company
          ? `${unit} 与 ${company}`
          : unit
            ? `给 ${unit} 选业务角色和合作公司`
            : company
              ? `给 ${company} 找一家单位，先选往来单位`
              : partyRelationshipFormIntro;
  // 正在批准、修改的那一段以册上最新的为准，接在已知的那些后面。
  const known = data.relationList?.kind === 'outcome' ? data.relationList.body.relationships : null;
  const relationships = known && record ? [...known.filter((r) => r.relationshipId !== record.relationshipId), known.find((r) => r.relationshipId === record.relationshipId) ?? record] : known;
  return (
    <Sheet icon={delivery ? Truck : Handshake} title={title} intro={intro} onClose={onClose}>
      <PartyRelationshipRegistrationForm
        prefill={prefill}
        preset={preset}
        amending={compose.kind === 'amend'}
        knownRelationships={relationships}
        parties={data.partyList}
        onRegistered={onSaved}
        onUnsavedChange={onDirty}
        onCancel={onClose}
        introHidden
      />
    </Sheet>
  );
}

// ── 客户账户 ────────────────────────────────────────────────

export function AccountSheet({
  book,
  data,
  unitIds,
  onDirty,
  onClose,
  onSaved,
  onLeft,
}: Shared & {
  unitIds: readonly string[];
  onSaved: (done: readonly string[]) => void;
  /** 有几家没开成时关掉：开成的那几家照样要看得见。 */
  onLeft: (done: readonly string[]) => void;
}) {
  const [units] = useState(() => unitIds.flatMap((id) => unitOf(book, id) ?? []));
  const made = useRef<readonly string[]>([]);
  const close = () => (made.current.length ? onLeft(made.current) : onClose());
  return (
    <Sheet
      icon={WalletCards}
      title="开客户账户"
      intro={units.length === 1 ? `${units[0].short} 下单、签合同、对账都用它。开好后就能签客户合同` : `一次给 ${units.length} 家开好，来源单据和生效时间共用`}
      onClose={close}
    >
      <OpenAccountForm {...{ book, units, onDirty, onSaved }} onClose={close} onMade={(ids) => (made.current = ids)} refresh={data.refresh} />
    </Sheet>
  );
}
