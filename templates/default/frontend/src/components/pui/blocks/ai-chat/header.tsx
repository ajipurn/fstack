import { IconChevronDown, IconEdit } from "@tabler/icons-react";
import { memo, type ReactNode } from "react";
import { DropdownMenu, type DropdownEntry } from "../../dropdown-menu/dropdown-menu";
import { Action, Label } from "./parts";
import type { ChatModel } from "./types";
import s from "./ai-chat.module.css";

export interface ChatListing {
  id: string;
  title: string;
  group?: string;
}

interface HeaderProps {
  title: string;
  /** Chats with messages, newest group first. Null shows the title as plain text, with no chat menu. */
  chats: ChatListing[] | null;
  openId: string;
  /** Takes the model chip's place. */
  modelPicker?: ReactNode;
  model?: ChatModel;
  models?: ChatModel[];
  onOpenChat: (id: string) => void;
  onNewChat: () => void;
  onModel: (id: string) => void;
}

const newChatIcon = <IconEdit size="var(--pui-icon-md)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />;

/** The chat menu: New chat, then the chats under their group labels, the open one checked. */
function chatEntries(chats: ChatListing[], openId: string, onOpenChat: (id: string) => void, onNewChat: () => void): DropdownEntry[] {
  const entries: DropdownEntry[] = [{ label: "New chat", icon: newChatIcon, onSelect: onNewChat }];
  const groups = new Map<string, ChatListing[]>();
  for (const chat of chats) groups.set(chat.group ?? "", [...(groups.get(chat.group ?? "") ?? []), chat]);
  for (const [group, list] of groups) {
    if (group) entries.push({ type: "label", label: group, separatorBefore: true });
    list.forEach((chat, i) =>
      entries.push({ label: chat.title, current: chat.id === openId, onSelect: () => onOpenChat(chat.id), separatorBefore: !group && i === 0 }),
    );
  }
  return entries;
}

export const Header = memo(function Header({ title, chats, openId, modelPicker, model, models, onOpenChat, onNewChat, onModel }: HeaderProps) {
  const label = (
    <Label swapKey={title} className={s.titleSlot}>
      <span className={s.titleText}>{title}</span>
    </Label>
  );
  return (
    <header className={s.header}>
      {chats ? (
        <DropdownMenu
          align="start"
          contentClassName={s.menu}
          items={chatEntries(chats, openId, onOpenChat, onNewChat)}
          trigger={
            <button type="button" className={s.chip} data-kind="title" aria-label={`Chats, current: ${title}`}>
              {label}
              <IconChevronDown size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden className={s.chipChevron} />
            </button>
          }
        />
      ) : (
        <span className={s.title}>{label}</span>
      )}
      <span className={s.spacer} />
      {modelPicker ?? (model && models?.length ? <ModelChip model={model} models={models} onModel={onModel} /> : null)}
      <Action label="New chat" className={s.headerButton} onClick={onNewChat}>
        <IconEdit size="var(--pui-icon-lg)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
      </Action>
    </header>
  );
});

function ModelChip({ model, models, onModel }: { model: ChatModel; models: ChatModel[]; onModel: (id: string) => void }) {
  return (
    <DropdownMenu
      align="end"
      contentClassName={s.menu}
      items={[
        {
          type: "radio",
          value: model.id,
          onValueChange: onModel,
          options: models.map((m) => ({ value: m.id, label: m.name, icon: m.mark, accessory: m.note })),
        },
      ]}
      trigger={
        <button type="button" className={s.chip} data-kind="model" aria-label={`Model: ${model.name}`}>
          <Label swapKey={model.id} className={s.modelSlot}>
            {model.mark != null && <span className={s.chipMark}>{model.mark}</span>}
            <span className={s.modelName}>{model.name}</span>
          </Label>
          <IconChevronDown size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden className={s.chipChevron} />
        </button>
      }
    />
  );
}
