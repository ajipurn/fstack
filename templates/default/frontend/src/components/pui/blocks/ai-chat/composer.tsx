import { isComposing } from "@ui-sdk/core";
import { IconArrowUp, IconPaperclip, IconSquare } from "@tabler/icons-react";
import { memo, useRef, useState, type DragEvent, type KeyboardEvent, type Ref } from "react";
import { Swap } from "../../lib/swap";
import { AttachmentChip, isImage, useDrafts } from "./attachments";
import { Action, Fold, cx } from "./parts";
import type { ChatAttachment } from "./types";
import s from "./ai-chat.module.css";

interface AutoFieldProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  fieldRef?: Ref<HTMLTextAreaElement>;
  className?: string;
}

/** A textarea that grows with its text: a hidden copy of the text in the same grid cell sets the height. */
export function AutoField({ value, onChange, label, placeholder, onKeyDown, fieldRef, className }: AutoFieldProps) {
  return (
    <div className={cx(s.field, className)} data-value={value}>
      <textarea
        ref={fieldRef}
        rows={1}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        className={s.input}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}

/** Enter sends, Shift+Enter breaks the line, and an input method's Enter picks its candidate. */
export const sendsOnEnter = (event: KeyboardEvent) => event.key === "Enter" && !event.shiftKey && !isComposing(event);

export interface ComposerProps {
  placeholder: string;
  /** A reply is on its way: the send button stops it. */
  busy: boolean;
  onSend: (text: string, attachments: ChatAttachment[]) => void;
  onStop: () => void;
  /** Uploads picked, dropped or pasted files. */
  onAttach?: (files: File[]) => Promise<ChatAttachment[]>;
  /** File types to take, as a file input's `accept`. */
  accept?: string;
  announce: (message: string) => void;
  fieldRef?: Ref<HTMLTextAreaElement>;
}

const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

export const Composer = memo(function Composer({ placeholder, busy, onSend, onStop, onAttach, accept, announce, fieldRef }: ComposerProps) {
  const [text, setText] = useState("");
  const { drafts, add, remove, clear } = useDrafts({ accept, onAttach, announce });
  const [dropping, setDropping] = useState(false);
  const depth = useRef(0);
  const picker = useRef<HTMLInputElement>(null);
  const filled = Boolean(text.trim() || drafts.length);
  // Send waits for uploads, and for failed files to be removed.
  const blocked = drafts.some((d) => d.status === "uploading")
    ? "Wait for the upload to finish"
    : drafts.some((d) => d.status === "failed")
      ? "Remove the file that failed to upload"
      : null;
  const ready = filled && !blocked;

  const submit = () => {
    if (!filled) return;
    if (blocked) return announce(blocked);
    onSend(text.trim(), drafts.map((d) => d.file));
    setText("");
    clear();
  };

  return (
    <form
      className={s.composer}
      data-dropping={dropping || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy && !filled) onStop();
        else submit();
      }}
      onPaste={(event) => {
        const files = [...event.clipboardData.files];
        if (!files.length) return;
        event.preventDefault();
        add(files);
      }}
      onDragEnter={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        depth.current++;
        setDropping(true);
      }}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        if (!carriesFiles(event) || --depth.current > 0) return;
        depth.current = 0;
        setDropping(false);
      }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        depth.current = 0;
        setDropping(false);
        add([...event.dataTransfer.files]);
      }}
    >
      <Fold open={drafts.length > 0}>
        <ul className={s.attachments} aria-label="Attachments">
          {drafts.map((draft) => (
            <li key={draft.key}>
              <AttachmentChip
                file={draft.file}
                thumb={isImage(draft.file) ? (draft.preview ?? draft.file.url) : undefined}
                status={draft.status}
                error={draft.status === "failed" ? draft.error : undefined}
                onRemove={() => remove(draft.key)}
              />
            </li>
          ))}
        </ul>
      </Fold>
      <div className={s.composerRow}>
        <Action label="Attach files" className={s.roundButton} onClick={() => picker.current?.click()}>
          <IconPaperclip size="var(--pui-icon-lg)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
        </Action>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept={accept}
          onChange={(event) => {
            add([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
        <AutoField
          value={text}
          onChange={setText}
          label="Message"
          placeholder={placeholder}
          fieldRef={fieldRef}
          className={s.composerField}
          onKeyDown={(event) => {
            if (event.key === "Escape" && busy) {
              event.preventDefault();
              onStop();
            } else if (sendsOnEnter(event)) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <button
          type={busy ? "button" : "submit"}
          className={s.send}
          data-state={busy ? "stop" : ready ? "ready" : "idle"}
          aria-label={busy ? "Stop reply" : "Send message"}
          title={!busy && filled && blocked ? blocked : undefined}
          disabled={!busy && !ready}
          onClick={busy ? onStop : undefined}
        >
          <Swap swapKey={busy ? "stop" : "send"} className={s.glyph} itemClassName={s.glyphItem}>
            {busy ? <IconSquare size={13} fill="currentColor" strokeWidth={0} aria-hidden /> : <IconArrowUp size="var(--pui-icon-lg)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />}
          </Swap>
        </button>
      </div>
    </form>
  );
});
