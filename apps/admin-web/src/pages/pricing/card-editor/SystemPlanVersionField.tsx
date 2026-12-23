import { Button } from '@idpxyz/ui-primitives';
import { field } from '../card-form/fields';
import { planVersionCaution, planVersionNote } from '../card-form/version-numbering';
import { FieldBox } from './controls';
import { useEditor } from './EditorContext';

/**
 * 价卡的版本一格：只显不填。号由系统接着这个方案已有的版本往下排（规则在服务端），人起的号各家写法不一，目录、报价与对账上
 * 认不成一回事。没排好的那一句在格里说过了；预览被它拦住时，问题照别的格一样由 FieldBox 标在下面。
 */
export function SystemPlanVersionField() {
  const { numbering, versionNote, renumber } = useEditor();
  const id = field.basics('planVersion');
  const caution = planVersionCaution(numbering);
  return (
    <FieldBox id={id} label="版本" labelsControl={false}>
      <div id={id} data-field={id} tabIndex={-1} className="flex min-h-[30px] flex-wrap items-center gap-x-2 gap-y-1 outline-none">
        {numbering.status === 'ready' ? <span className="font-mono type-value font-medium text-idpxyz-text">{numbering.version}</span> : null}
        <span className="type-body text-idpxyz-breadcrumb">{versionNote || planVersionNote(numbering)}</span>
        {numbering.status === 'failed' ? (
          <Button variant="outline" size="sm" className="type-body" onClick={renumber}>
            重试
          </Button>
        ) : null}
      </div>
      {caution ? <p className="mt-1 type-body font-medium text-idpxyz-danger">{caution}</p> : null}
    </FieldBox>
  );
}
