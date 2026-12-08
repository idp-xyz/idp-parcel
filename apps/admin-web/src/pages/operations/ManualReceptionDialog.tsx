import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { RegistrationPanel } from '../../components/registration';
import { manualReceptionProblemNote, manualReceptionTarget } from './manual-reception-entry';

/**
 * 「手工登记收寄」对话框：网点没有作业终端时照收货单据录一次送站（manual-reception-entry.ts）。入口按「手工登记收寄」授予收起，
 * 在页面里判（ADR-0315）；关掉时由页面重读收货记录，录进去的那一笔随之出现在列表里。
 */
export function ManualReceptionDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { id: _id, label: _label, ...panel } = manualReceptionTarget;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>手工登记收寄</DialogTitle>
            <DialogDescription className="mt-1">
              网点没有作业终端时，照收货单据逐格录入。与扫描枪上报同一套判断：认得出是哪件包裹就收寄成立，认不出就进「待识别货物」。录入人按登录身份记下。
            </DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="flex flex-col type-body leading-5 text-idpxyz-text">
          <RegistrationPanel moduleId="node-operations-review" problemNote={manualReceptionProblemNote} {...panel} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
