import { primaryActionClass } from '../components/primary-action';
import { useState } from 'react';
import { Button, Dialog, DialogContent, DialogTitle } from '@idpxyz/ui-primitives';
import { RotateCcw } from 'lucide-react';
import { tabHasUnsavedInput } from '../templates/unsaved-input';

export function ResetView({ tab, reset }: { tab: string; reset: () => void }) {
  const [open, setOpen] = useState(false);
  const blocked = tabHasUnsavedInput(tab);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="重置当前标签的筛选、排序、分页和布局"
        className="inline-flex h-[18px] items-center gap-1 rounded-sm px-1.5 hover:bg-idpxyz-statusHover">
        <RotateCcw size={13} aria-hidden />重置视图
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm" className="space-y-3 p-5 type-body text-idpxyz-text">
          <DialogTitle className="type-title font-semibold">重置当前视图</DialogTitle>
          <p>{blocked ? '当前标签有未保存的内容，请先保存或取消编辑。'
            : '将恢复当前标签的默认页签、筛选、排序、分页和布局。未保存的输入会丢失，其他标签和已保存的视图不受影响。'}</p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setOpen(false)}>{blocked ? '返回' : '取消'}</Button>
            {!blocked && <Button size="sm" className={primaryActionClass} onClick={() => { setOpen(false); reset(); }}>确认重置</Button>}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
