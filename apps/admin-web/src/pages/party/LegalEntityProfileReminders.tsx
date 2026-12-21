import { CalendarClock, ChevronRight, Contact, Landmark, UserRound, UserRoundCheck } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { FieldLabel } from '../../components/FieldHelp';
import { statusToneText } from '../../components/status-tone';
import type { LegalEntityProfileContent } from './api';
import { companyHelp } from './legal-entity-help';
import type { RegistrationNumberTypeNameOf } from './legal-entity-identity';
import { profileMaintenanceNotes, type ProfileMaintenanceNote } from './legal-entity-profile';
import type { ProfileEditRequest } from './legal-entity-profile-sections';
import { localDateOf } from './license-validity';

const icons = {
  expired: CalendarClock,
  soon: CalendarClock,
  representative: UserRound,
  bank: Landmark,
  contact: Contact,
  primary: UserRoundCheck,
};

type Edit = (request: ProfileEditRequest) => void;

function isValidityNote(note: ProfileMaintenanceNote) {
  return note.kind === 'expired' || note.kind === 'soon';
}

/** 当前资料的提醒在列表详情、窄屏概要和宽屏右栏共用。按日期查询只描述该版本，不提示今天的有效期。 */
export function LegalEntityProfileReminders({
  content,
  typeNameOf,
  historical = false,
  onEdit,
  className,
}: {
  content: LegalEntityProfileContent;
  typeNameOf?: RegistrationNumberTypeNameOf;
  historical?: boolean;
  onEdit?: Edit;
  className?: string;
}) {
  const notes = profileMaintenanceNotes(content, historical ? undefined : {
    today: localDateOf(new Date()),
    typeNameOf: (row) => typeNameOf?.(row.countryCode ?? content.registeredAddress.country ?? '', row.typeCode, 'PROFILE') ?? row.typeCode,
  });
  if (!notes.length) return null;
  const due = notes.filter(isValidityNote);
  const suggestions = notes.filter((note) => !isValidityNote(note));
  const edit = historical ? undefined : onEdit;
  return (
    <div className={`space-y-3 ${className ?? ''}`}>
      {due.length > 0 && <ReminderGroup title="证照有效期" notes={due} onEdit={edit} />}
      {suggestions.length > 0 && (
        <ReminderGroup
          title={historical ? '本版未填写的资料' : '建议补充'}
          help={historical ? undefined : companyHelp.suggestions}
          notes={suggestions}
          onEdit={edit}
        />
      )}
    </div>
  );
}

function ReminderGroup({ title, help, notes, onEdit }: {
  title: string;
  help?: string;
  notes: ProfileMaintenanceNote[];
  onEdit?: Edit;
}) {
  return (
    <section aria-label={title} className="min-w-0 rounded-lg border border-idpxyz-border bg-idpxyz-bg px-3 type-body">
      <div className="flex items-center justify-between gap-2 border-b border-idpxyz-border py-2.5">
        <h3 className="font-semibold text-idpxyz-textBright"><FieldLabel label={title} help={help} /></h3>
        <span className="rounded-full bg-idpxyz-editor px-2 type-caption font-medium leading-5 text-idpxyz-breadcrumb">{notes.length} 项</span>
      </div>
      <ul className="divide-y divide-idpxyz-border">
        {notes.map((note) => {
          const Icon = icons[note.kind];
          const tone = note.kind === 'expired' ? statusToneText.danger : note.kind === 'soon' ? statusToneText.warning : 'text-idpxyz-breadcrumb';
          return (
            <li key={note.edit.focus?.path ?? note.kind} className="flex min-w-0 items-center gap-2 py-2">
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-idpxyz-editor ${tone}`}>
                <Icon aria-hidden="true" className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1 leading-5 [overflow-wrap:anywhere]">
                <p className="font-medium text-idpxyz-textBright">{note.title}</p>
                {note.detail && <p className="whitespace-pre-line type-caption leading-4 text-idpxyz-breadcrumb">{note.detail}</p>}
              </div>
              {onEdit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="-mr-1 h-7 shrink-0 gap-0.5 px-1 type-body text-idpxyz-accent"
                  aria-label={`${note.action}${note.title}（${isValidityNote(note) ? note.detail : title}）`}
                  onClick={() => onEdit(note.edit)}
                >
                  {note.action}<ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
