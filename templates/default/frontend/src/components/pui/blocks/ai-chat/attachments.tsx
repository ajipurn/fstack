import { IconAlertCircle, IconFileText, IconLoader2, IconX } from "@tabler/icons-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "./parts";
import type { ChatAttachment } from "./types";
import s from "./ai-chat.module.css";

function formatSize(bytes: number | undefined) {
  if (bytes == null) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const isImage = (file: { type?: string }) => Boolean(file.type?.startsWith("image/"));

/** Whether a file matches an `accept` list of MIME types, `type/*` wildcards and `.extensions`, as a file input reads it. */
function accepts(file: File, accept: string | undefined) {
  if (!accept?.trim()) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return accept.split(",").some((raw) => {
    const rule = raw.trim().toLowerCase();
    if (!rule) return false;
    if (rule.startsWith(".")) return name.endsWith(rule);
    if (rule.endsWith("/*")) return type.startsWith(rule.slice(0, -1));
    return type === rule;
  });
}

const listNames = (files: File[]) => files.map((file) => file.name).join(", ");

/** A file in the composer: uploading through `onAttach`, ready to send, or failed with the reason. */
type Draft = { key: string; file: ChatAttachment; preview?: string } & (
  | { status: "uploading" }
  | { status: "ready" }
  | { status: "failed"; error: string }
);

let serial = 0;
const draftKey = () => `draft-${(serial++).toString(36)}`;

interface DraftOptions {
  accept?: string;
  onAttach?: (files: File[]) => Promise<ChatAttachment[]>;
  announce: (message: string) => void;
}

/**
 * The composer's files. With `onAttach` each batch uploads and its chips become the attachments it resolves to;
 * without it the chips keep the file's name, size and type. Images get a local preview URL either way, revoked when
 * the chip goes and on unmount.
 */
export function useDrafts({ accept, onAttach, announce }: DraftOptions) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const current = useRef(drafts);
  useLayoutEffect(() => {
    current.current = drafts;
  });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const draft of current.current) if (draft.preview) URL.revokeObjectURL(draft.preview);
    };
  }, []);

  const add = useCallback(
    (files: File[]) => {
      const taken = files.filter((file) => accepts(file, accept));
      const refused = files.filter((file) => !accepts(file, accept));
      if (refused.length) announce(`Can't attach ${listNames(refused)}: this chat doesn't accept that file type`);
      if (!taken.length) return;
      const batch: Draft[] = taken.map((file) => ({
        key: draftKey(),
        status: onAttach ? "uploading" : "ready",
        file: { name: file.name, size: file.size, ...(file.type ? { type: file.type } : {}) },
        preview: isImage(file) ? URL.createObjectURL(file) : undefined,
      }));
      setDrafts((list) => [...list, ...batch]);
      if (!onAttach) {
        if (!refused.length) announce(`Attached ${listNames(taken)}`);
        return;
      }
      const keys = new Set(batch.map((draft) => draft.key));
      onAttach(taken).then(
        (attachments) => {
          if (!mounted.current) return;
          // Previews of files the upload did not return go now; the rest stay with their chips.
          for (const draft of batch.slice(attachments.length)) if (draft.preview) URL.revokeObjectURL(draft.preview);
          setDrafts((list) => {
            const left = new Set(list.filter((draft) => keys.has(draft.key)).map((draft) => draft.key));
            const ready: Draft[] = attachments.flatMap((file, i) =>
              batch[i] && !left.has(batch[i].key) ? [] : [{ key: batch[i]?.key ?? draftKey(), status: "ready", file, preview: batch[i]?.preview }],
            );
            const at = list.findIndex((draft) => keys.has(draft.key));
            const rest = list.filter((draft) => !keys.has(draft.key));
            if (at >= 0) rest.splice(at, 0, ...ready);
            return rest;
          });
          announce(`Attached ${attachments.map((file) => file.name).join(", ")}`);
        },
        (reason: unknown) => {
          if (!mounted.current) return;
          const error = reason instanceof Error ? reason.message : String(reason ?? "Upload failed");
          setDrafts((list) => list.map((draft) => (keys.has(draft.key) ? { ...draft, status: "failed", error } : draft)));
          announce(`Couldn't upload ${listNames(taken)}: ${error}`);
        },
      );
    },
    [accept, onAttach, announce],
  );

  const remove = useCallback((key: string) => {
    const draft = current.current.find((d) => d.key === key);
    if (draft?.preview) URL.revokeObjectURL(draft.preview);
    setDrafts((list) => list.filter((d) => d.key !== key));
  }, []);

  /** After a send: the chips go, and so do their previews. */
  const clear = useCallback(() => {
    for (const draft of current.current) if (draft.preview) URL.revokeObjectURL(draft.preview);
    setDrafts([]);
  }, []);

  return { drafts, add, remove, clear };
}

/** A file as a chip: an icon or thumbnail, its name and size, and Remove in the composer. */
export function AttachmentChip({
  file,
  thumb,
  status = "ready",
  error,
  onRemove,
}: {
  file: ChatAttachment;
  thumb?: string;
  status?: Draft["status"];
  error?: string;
  onRemove?: () => void;
}) {
  const size = formatSize(file.size);
  // A thumbnail that can't be decoded falls back to the file icon.
  const [broken, setBroken] = useState(false);
  const image = status !== "failed" && !broken ? thumb : undefined;
  return (
    <span className={s.attachment} data-status={status} title={error}>
      <span className={s.attachmentLead} aria-hidden>
        {image ? (
          <img src={image} alt="" className={s.attachmentThumb} onError={() => setBroken(true)} />
        ) : (
          status === "ready" && <IconFileText aria-hidden="true" size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" className={s.attachmentIcon} />
        )}
        {status === "uploading" && <IconLoader2 aria-hidden="true" size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" className={cx(s.spinner, image && s.attachmentBusy)} />}
        {status === "failed" && <IconAlertCircle aria-hidden="true" size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" className={s.attachmentError} />}
      </span>
      <span className={s.attachmentName}>{file.name}</span>
      {status === "uploading" && <span className={s.srOnly}>, uploading</span>}
      {status === "failed" && <span className={s.srOnly}>, upload failed: {error}</span>}
      {size && status !== "failed" && <span className={s.attachmentSize}>{size}</span>}
      {onRemove && (
        <button type="button" className={s.attachmentRemove} aria-label={`Remove ${file.name}`} onClick={onRemove}>
          <IconX size={13} strokeWidth={2} aria-hidden />
        </button>
      )}
    </span>
  );
}

/** A sent file: an image with a `url` as a thumbnail (a chip again if it fails to load), anything else as a chip. */
export function SentAttachment({ file }: { file: ChatAttachment }) {
  const [broken, setBroken] = useState(false);
  if (isImage(file) && file.url && !broken)
    return <img src={file.url} alt={file.name} className={s.sentImage} onError={() => setBroken(true)} />;
  return <AttachmentChip file={file} />;
}
