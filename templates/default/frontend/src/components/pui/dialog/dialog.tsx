"use client";

import { createContext, useContext, useRef, useState, type ComponentPropsWithoutRef, type ReactNode, type Ref } from "react";
import * as Modal from "@radix-ui/react-dialog";
import { IconX } from "@tabler/icons-react";
import { Button, IconButton, type ButtonSize } from "../button/button";
import { overlayScrollbars } from "../lib/overlay-scrollbars";
import { useOverlayFocus } from "../lib/use-overlay-focus";
import { useControllable } from "../lib/use-controllable";
import { usePuiPortalProps } from "../theme/theme";
import "../lib/pui-foundation.css";
import styles from "./dialog.module.css";

const IsModal = createContext(true);

export function Dialog({ modal = true, ...props }: ComponentPropsWithoutRef<typeof Modal.Root>) {
  return <IsModal value={modal}><Modal.Root modal={modal} {...props} /></IsModal>;
}

export const DialogClose = Modal.Close;
export const DialogTrigger = Modal.Trigger;

export interface DialogContentProps extends ComponentPropsWithoutRef<typeof Modal.Content> {
  title: string;
  description?: string;
  footer?: ReactNode;
  width?: number | string;
  closeLabel?: string;
  ref?: Ref<HTMLDivElement>;
}

export function DialogContent({
  title, description, footer, children, width, style, className, closeLabel = "Close",
  onOpenAutoFocus, onCloseAutoFocus, ...content
}: DialogContentProps) {
  const modal = useContext(IsModal);
  const portal = usePuiPortalProps();
  const focus = useOverlayFocus(modal, onOpenAutoFocus, onCloseAutoFocus);
  return (
    <Modal.Portal>
      <Modal.Overlay {...portal} className={styles.veil} data-slot="dialog-overlay" />
      <Modal.Content
        {...portal}
        aria-modal={modal || undefined}
        {...(!description && { "aria-describedby": undefined })}
        {...content}
        data-slot="dialog-content"
        className={[styles.panel, className].filter(Boolean).join(" ")}
        style={{ ...portal.style, width, ...style }}
        {...focus}
      >
        <header className={styles.header} data-slot="header">
          <Modal.Title className={styles.title}>{title}</Modal.Title>
          {description && <Modal.Description className={styles.description}>{description}</Modal.Description>}
        </header>
        {children != null && (
          <div className={styles.body} data-slot="body">
            <div ref={overlayScrollbars} className={styles.viewport}>{children}</div>
          </div>
        )}
        {footer != null && <footer className={styles.footer} data-slot="footer">{footer}</footer>}
        <Modal.Close asChild>
          <IconButton size="sm" variant="ghost" aria-label={closeLabel} className={styles.close}
            disabled={content["aria-busy"] === true}>
            <IconX size="var(--_pui-icon)" aria-hidden />
          </IconButton>
        </Modal.Close>
      </Modal.Content>
    </Modal.Portal>
  );
}

export interface ConfirmDialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: ReactNode;
  title: string;
  description?: string;
  cancelLabel?: string;
  confirmLabel?: string;
  closeLabel?: string;
  pending?: boolean;
  tone?: "danger" | "default";
  /** The size of Cancel and Confirm, to match the app's other dialog footers. */
  size?: ButtonSize;
  onConfirm: () => void | PromiseLike<unknown>;
}

export function ConfirmDialog({
  open, defaultOpen = false, onOpenChange, children, title, description, tone, closeLabel,
  cancelLabel = "Cancel", confirmLabel = "Confirm", pending, size = "md", onConfirm,
}: ConfirmDialogProps) {
  const [visible, change] = useControllable(open, defaultOpen, onOpenChange);
  const [waiting, setWaiting] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const busy = waiting || !!pending;

  async function confirm() {
    if (busy) return;
    try {
      const task = onConfirm();
      if (task) {
        setWaiting(true);
        await task;
      }
    } catch {
      // The caller supplies error copy. Leave the decision open for a retry.
      return;
    } finally {
      setWaiting(false);
    }
    change(false);
  }

  return (
    <Dialog open={visible} onOpenChange={(next) => { if (!busy) change(next); }}>
      {children}
      <DialogContent
        title={title}
        description={description}
        closeLabel={closeLabel}
        role="alertdialog"
        aria-busy={busy}
        onOpenAutoFocus={(event) => {
          if (cancel.current && !busy) {
            event.preventDefault();
            cancel.current.focus();
          }
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
        footer={<>
          <DialogClose asChild>
            <Button ref={cancel} variant="secondary" size={size} disabled={busy}>{cancelLabel}</Button>
          </DialogClose>
          <Button loading={busy} variant={tone === "danger" ? "danger" : "primary"} size={size} onClick={confirm}>{confirmLabel}</Button>
        </>}
      />
    </Dialog>
  );
}
