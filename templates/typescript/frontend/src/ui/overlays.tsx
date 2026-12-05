import { Xmark } from "@gravity-ui/icons";
import { useId, type CSSProperties, type ReactElement, type ReactNode } from "react";
import {
  Dialog as AriaDialog,
  Focusable,
  Heading,
  Menu as AriaMenu,
  MenuItem,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover,
  Separator,
  Tooltip as AriaTooltip,
  TooltipTrigger,
} from "react-aria-components";
import { cues } from "../lib/sound";
import { Button } from "./Button";
import { cn } from "./cn";
import { ScrollArea } from "./ScrollArea";

// ── Dialog ──────────────────────────────────────────────────────────────────

function Head({ title, description, descriptionId, children }: { title: ReactNode; description?: ReactNode; descriptionId: string; children?: ReactNode }) {
  return (
    <>
      <div className="min-w-0 flex-1">
        <Heading slot="title" className="dialog-title">
          {title}
        </Heading>
        {description && (
          <p id={descriptionId} className="dialog-desc">
            {description}
          </p>
        )}
      </div>
      {children}
    </>
  );
}

function CloseButton() {
  return (
    <Button slot="close" variant="ghost" size="sm" icon aria-label="Close">
      <Xmark />
    </Button>
  );
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  footer,
  width = "32rem",
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  width?: string;
  children: ReactNode;
}) {
  const descriptionId = useId();
  return (
    <ModalOverlay isOpen={open} onOpenChange={onOpenChange} isDismissable className="dialog-backdrop">
      <Modal className="dialog-popup" style={{ "--dialog-w": width } as CSSProperties}>
        <AriaDialog className="dialog" aria-describedby={description ? descriptionId : undefined}>
          <div className="dialog-head">
            <Head title={title} description={description} descriptionId={descriptionId}>
              <CloseButton />
            </Head>
          </div>
          <ScrollArea className="dialog-body">{children}</ScrollArea>
          {footer && <div className="dialog-foot">{footer}</div>}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}

/** Asks before something irreversible. Escape cancels; a click outside doesn't. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  destructive,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
  pending?: boolean;
  onConfirm: () => void;
}) {
  const descriptionId = useId();
  return (
    <ModalOverlay isOpen={open} onOpenChange={onOpenChange} className="dialog-backdrop">
      <Modal className="dialog-popup" style={{ "--dialog-w": "25rem" } as CSSProperties}>
        <AriaDialog role="alertdialog" className="dialog" aria-describedby={description ? descriptionId : undefined}>
          <div className="dialog-head pb-5">
            <Head title={title} description={description} descriptionId={descriptionId} />
          </div>
          <div className="dialog-foot">
            <Button slot="close">Cancel</Button>
            <Button variant={destructive ? "danger" : "primary"} pending={pending} onPress={onConfirm}>
              {confirmLabel}
            </Button>
          </div>
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}

// ── Drawer ──────────────────────────────────────────────────────────────────

/** A sheet from the right edge for details. */
export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  actions,
  width = "30rem",
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  width?: string;
  children: ReactNode;
}) {
  const descriptionId = useId();
  return (
    <ModalOverlay isOpen={open} onOpenChange={onOpenChange} isDismissable className="drawer-overlay">
      <Modal className="drawer-content" style={{ "--drawer-w": width } as CSSProperties}>
        <AriaDialog className="dialog" aria-describedby={description ? descriptionId : undefined}>
          <div className="dialog-head drawer-head">
            <Head title={title} description={description} descriptionId={descriptionId}>
              {actions}
              <CloseButton />
            </Head>
          </div>
          <ScrollArea className="dialog-body">{children}</ScrollArea>
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}

// ── Menu ────────────────────────────────────────────────────────────────────

export type MenuEntry =
  | { label: ReactNode; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean; hint?: ReactNode }
  | { separator: true };

/** `trigger` must be a react-aria pressable: `Button` or `PlainButton` from ui. */
export function Menu({
  trigger,
  items,
  align = "end",
  side = "bottom",
  header,
}: {
  trigger: ReactElement;
  items: MenuEntry[];
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
  header?: ReactNode;
}) {
  return (
    <MenuTrigger>
      {trigger}
      <Popover placement={align === "center" ? side : `${side} ${align}`} offset={6} className="popup min-w-[13rem]">
        {header}
        <AriaMenu className="outline-none">
          {items.map((item, index) =>
            "separator" in item ? (
              <Separator key={index} className="menu-sep" />
            ) : (
              <MenuItem
                key={index}
                className={cn("menu-item", item.danger && "menu-item-danger")}
                isDisabled={item.disabled}
                onAction={item.onSelect}
                textValue={typeof item.label === "string" ? item.label : undefined}
                {...cues.hover}
              >
                {item.icon}
                <span className="flex-1">{item.label}</span>
                {item.hint}
              </MenuItem>
            ),
          )}
        </AriaMenu>
      </Popover>
    </MenuTrigger>
  );
}

// ── Tooltip ─────────────────────────────────────────────────────────────────

/** `children` must be focusable: a ui `Button`, or any element (wrapped in react-aria's
 *  Focusable, so give it a tabIndex and a role or label). */
export function Tooltip({
  content,
  side = "top",
  children,
}: {
  content: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactElement;
}) {
  return (
    <TooltipTrigger delay={350} closeDelay={60}>
      {children}
      <AriaTooltip placement={side} offset={6} className="tooltip">
        {content}
      </AriaTooltip>
    </TooltipTrigger>
  );
}

/** For a plain element (a status pill) that should show a tooltip. */
export { Focusable };
