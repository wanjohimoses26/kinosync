import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

interface ModalDialogProps {
  open: boolean;
  title: string;
  maxWidth?: number;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * Accessible Native `<dialog>` Modal (Modern Web Guidance compliant):
 * - Uses `showModal()` for native top-layer, inert background, Esc/back dismiss, and focus return.
 * - Sets `closedby="any"` with a pointer-outside fallback for Safari/browsers lacking `closedBy`.
 * - Zero manual `role="dialog"`, `aria-modal`, or fragile focus-trap JS.
 */
export const ModalDialog: React.FC<ModalDialogProps> = ({
  open,
  title,
  maxWidth = 560,
  onClose,
  children,
}) => {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      try {
        dlg.showModal();
      } catch {
        // already open
      }
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  if (!open) return null;

  const isOutside = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dlg = ref.current;
    if (!dlg) return false;
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  return (
    <dialog
      ref={ref}
      className="ks-dialog"
      style={{ maxWidth: `min(${maxWidth}px, calc(100vw - 24px))` }}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={onClose}
      onPointerDown={(e) => {
        if (!('closedBy' in HTMLDialogElement.prototype)) {
          pressedOutsideRef.current = isOutside(e);
        }
      }}
      onPointerUp={(e) => {
        if (!('closedBy' in HTMLDialogElement.prototype) && pressedOutsideRef.current && isOutside(e)) {
          pressedOutsideRef.current = false;
          ref.current?.close();
        }
      }}
    >
      <div className="modal-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <h1 id={titleId} style={{ margin: 0, fontSize: 16.5, fontWeight: 700, letterSpacing: '-0.02em' }}>
            {title}
          </h1>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={() => ref.current?.close()}
            aria-label={`Close ${title}`}
          >
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
};
