"use client";

import { motion } from "motion/react";
import { motionTokens } from "../lib/motion-tokens";
import { useReducedMotion } from "../lib/use-reduced-motion";
import { forwardRef, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  IconAlertCircle, IconArrowUp, IconCircleCheck, IconFile as FileIcon, IconFileText, IconFileZip, IconMovie, IconPhoto,
  IconRotateClockwise, IconX, type TablerIcon,
} from "@tabler/icons-react";
import { Button, IconButton, type ButtonProps } from "../button/button";
import { Progress } from "../progress/progress";
import "../lib/pui-foundation.css";
import s from "./file-dropzone.module.css";

export type FileDropzoneStatus = "uploading" | "uploaded" | "failed";
export type FileDropzoneItem = {
  id: string;
  name: string;
  size: number;
  status?: FileDropzoneStatus;
  progress?: number;
  error?: string;
  retryable?: boolean;
  file?: File;
  preview?: string;
};
export type FileDropzoneUpload = (
  item: FileDropzoneItem,
  options: { signal: AbortSignal; onProgress: (percent: number) => void },
) => Promise<void>;

type ZoneOptions = {
  accept?: string;
  multiple?: boolean;
  label?: string;
  description?: string;
  maxSize?: number;
  note?: string;
  dropLabel?: string;
  className?: string;
};
export type FileDropzoneListProps = ZoneOptions & {
  onFiles?: never;
  children?: never;
  defaultItems?: FileDropzoneItem[];
  maxFiles?: number;
  onFilesChange?: (files: File[]) => void;
  onUpload?: FileDropzoneUpload;
  listPlacement?: "below" | "inside";
  compactAt?: number;
};
export type FileDropzoneSimpleProps = ZoneOptions & {
  onFiles: (files: File[]) => void;
  children?: ReactNode;
  defaultItems?: never;
  maxFiles?: never;
  onFilesChange?: never;
  onUpload?: never;
  listPlacement?: never;
  compactAt?: never;
};
export type FileDropzoneProps = FileDropzoneListProps | FileDropzoneSimpleProps;
export type FileButtonProps = Omit<ButtonProps, "type"> & {
  accept?: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
};

type FileInputProps = Pick<FileButtonProps, "accept" | "multiple" | "onFiles"> & {
  picker: RefObject<HTMLInputElement | null>;
  disabled?: boolean;
};
function FileInput({ picker, onFiles, ...input }: FileInputProps) {
  return (
    <input {...input} hidden type="file" ref={picker} onChange={(event) => {
      const selected = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = "";
      if (selected.length) onFiles(selected);
    }} />
  );
}

export const FileButton = forwardRef<HTMLButtonElement, FileButtonProps>(function FileButton(
  { accept, multiple, onFiles, onClick, ...button }, ref,
) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button {...button} ref={ref} type="button" onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) picker.current?.click();
      }} />
      <FileInput picker={picker} accept={accept} multiple={multiple} onFiles={onFiles}
        disabled={button.disabled || button.loading} />
    </>
  );
});

export function formatFileSize(bytes: number) {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const units = ["B", "KB", "MB", "GB", "TB"];
  const power = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log2(value) / 10)));
  return Number((value / 1024 ** power).toFixed(1)) + " " + units[power];
}

function matches(file: File, accept?: string) {
  const types = accept?.toLowerCase().split(",").map((type) => type.trim()).filter(Boolean);
  if (!types?.length) return true;
  return types.some((type) => {
    if (type === "*" || type === "*/*") return true;
    if (type.startsWith(".")) return file.name.toLowerCase().endsWith(type);
    if (type.endsWith("/*")) return file.type.startsWith(type.slice(0, -1));
    return file.type === type;
  });
}

const typeIcons: [RegExp, TablerIcon][] = [
  [/\.(png|jpe?g|gif|webp|svg|avif|heic)$/i, IconPhoto],
  [/\.(mov|mp4|m4v|webm|mkv|avi)$/i, IconMovie],
  [/\.(zip|rar|7z|gz|tgz|tar)$/i, IconFileZip],
  [/\.(pdf|txt|md|rtf|docx?|csv)$/i, IconFileText],
];

/** A photo shows itself; every other file, and a photo that cannot load, shows the glyph for its type. */
function Thumbnail({ item }: { item: FileDropzoneItem }) {
  const [url, setUrl] = useState<string>();
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (item.preview || !item.file?.type.startsWith("image/") || !URL.createObjectURL) return;
    const local = URL.createObjectURL(item.file);
    setUrl(local);
    return () => URL.revokeObjectURL(local);
  }, [item.file, item.preview]);
  const src = item.preview || url;
  if (src && !broken) return <span className={s.thumb}><img alt="" src={src} onError={() => setBroken(true)} /></span>;
  const Icon = typeIcons.find(([pattern]) => pattern.test(item.name))?.[1] ?? FileIcon;
  return <span className={s.fileIcon}><Icon size="var(--pui-icon-xl)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden /></span>;
}

function State({ item }: { item: FileDropzoneItem }) {
  if (item.status === "uploading") {
    return <span className={s.state}>Uploading {Math.round(item.progress ?? 0)}%</span>;
  }
  if (item.status === "uploaded") {
    return <span className={s.state} data-state="uploaded"><IconCircleCheck size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />Uploaded</span>;
  }
  if (item.status === "failed") {
    return (
      <span className={s.state} data-state="failed">
        <IconAlertCircle size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
        <span className={s.reason}><span className={s.srOnly}>Failed: </span>{item.error || "Upload failed"}</span>
      </span>
    );
  }
  return null;
}

export function FileDropzone({
  label = "Add files", description = "Drop files here or choose from your device",
  multiple = true, accept, maxSize, note, dropLabel, children, className, onFiles,
  maxFiles, onFilesChange, onUpload, defaultItems = [], listPlacement = "below", compactAt = 3,
}: FileDropzoneProps) {
  const id = useId();
  const sequence = useRef(0);
  const [rows, setRows] = useState(defaultItems);
  const jobs = useRef(new Map<string, AbortController>());
  const zone = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const region = children != null;

  useEffect(() => {
    const active = jobs.current;
    return () => {
      active.forEach((job) => job.abort());
      active.clear();
    };
  }, []);

  async function upload(item: FileDropzoneItem) {
    if (!onUpload || jobs.current.has(item.id)) return;
    const job = new AbortController();
    jobs.current.set(item.id, job);
    function patch(update: Partial<FileDropzoneItem>) {
      if (job.signal.aborted || jobs.current.get(item.id) !== job) return;
      setRows((current) => current.map((row) => row.id === item.id ? { ...row, ...update } : row));
    }
    patch({ status: "uploading", progress: 0, error: undefined });
    try {
      await onUpload(item, { signal: job.signal, onProgress: (progress) => patch({ progress }) });
      patch({ status: "uploaded", progress: 100 });
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message : "Upload failed";
      patch({ status: "failed", error: reason });
      if (!job.signal.aborted) setNotice(item.name + " failed: " + reason);
    } finally {
      jobs.current.delete(item.id);
    }
  }

  function change(next: FileDropzoneItem[]) {
    setRows(next);
    onFilesChange?.(next.flatMap((entry) => entry.file ? [entry.file] : []));
  }
  function add(files: File[]) {
    const accepted: File[] = [];
    let refusal = "";
    for (const file of files) {
      if (!matches(file, accept)) refusal ||= file.name + " is not an accepted file type.";
      else if (maxSize != null && file.size > maxSize) refusal ||= file.name + " is larger than " + formatFileSize(maxSize) + ".";
      else if (!multiple && accepted.length) refusal ||= "You can add one file at a time.";
      else if (maxFiles != null && rows.length + accepted.length >= maxFiles) refusal ||= "File limit reached.";
      else accepted.push(file);
    }
    setError(refusal);
    setNotice(accepted.length ? accepted.length + (accepted.length === 1 ? " file added." : " files added.") : "");
    if (!accepted.length) return;
    if (onFiles) return onFiles(accepted);
    const additions = accepted.map((file) => ({
      file, name: file.name, size: file.size, id: id + "-" + sequence.current++,
    }));
    change([...rows, ...additions]);
    if (onUpload) additions.forEach(upload);
  }

  useEffect(() => {
    const parent = zone.current;
    if (!parent) return;
    function paste(event: ClipboardEvent) {
      if (!parent || event.defaultPrevented || !event.clipboardData?.files.length) return;
      if (event.target instanceof Element && event.target.closest('input,textarea,[contenteditable="true"]')) return;
      const focused = parent.contains(document.activeElement);
      if (!focused && (!parent.matches(":hover") || document.activeElement?.closest('[data-slot="dropzone"]'))) return;
      event.preventDefault();
      add(Array.from(event.clipboardData.files));
    }
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  });

  const reduced = useReducedMotion();
  const inside = listPlacement === "inside";
  const list = rows.length > 0 && !onFiles && (
    <ul className={s.files} data-slot="files">
      {rows.map((row, index) => (
        <motion.li layout={reduced ? false : "position"} layoutDependency={index}
          transition={motionTokens.spring.morph} key={row.id} className={s.file} data-state={row.status}>
          <Thumbnail item={row} />
          <span className={s.copy}>
            <span className={s.name}>{row.name}</span>
            <span className={s.meta}>
              <span>{formatFileSize(row.size)}</span>
              {row.status && <><span className={s.dot} aria-hidden>·</span><State key={row.status} item={row} /></>}
            </span>
            {row.status === "uploading" && (
              <Progress className={s.bar} aria-label={"Uploading " + row.name} value={row.progress ?? null} />
            )}
          </span>
          <span className={s.actions}>
            {row.status === "failed" && row.retryable !== false && onUpload && (
              <Button variant="secondary" size="sm" className={s.retry} aria-label={"Retry " + row.name}
                onClick={() => upload(row)}>
                <IconRotateClockwise size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden /><span className={s.retryLabel}>Retry</span>
              </Button>
            )}
            <IconButton variant="ghost" size="sm" className={s.remove} aria-label={"Remove " + row.name} onClick={() => {
              jobs.current.get(row.id)?.abort();
              change(rows.filter((other) => other.id !== row.id));
              setError("");
              setNotice("Removed " + row.name);
            }}>
              <IconX size="var(--pui-icon-md)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
            </IconButton>
          </span>
        </motion.li>
      ))}
    </ul>
  );
  const help = note ?? (accept && "Accepted: " + accept);
  const compact = rows.length >= compactAt && !onFiles;
  return (
    <div ref={zone} role="group" aria-label={label} data-slot="dropzone" data-region={region || undefined}
      className={[s.root, className].filter(Boolean).join(" ")} data-dragging={dragging || undefined}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragging(true);
        const box = surface.current?.getBoundingClientRect();
        if (box) {
          surface.current?.style.setProperty("--_px", event.clientX - box.left + "px");
          surface.current?.style.setProperty("--_py", event.clientY - box.top + "px");
        }
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }}
      onDrop={(event) => {
        setDragging(false);
        if (!event.dataTransfer.files.length || event.defaultPrevented) return;
        event.preventDefault();
        add(Array.from(event.dataTransfer.files));
      }}>
      {region ? children : (
        <div ref={surface} className={s.zone} data-compact={compact || undefined} data-inside={inside || undefined}>
          <span className={s.wash} aria-hidden />
          <svg className={s.edge} aria-hidden><rect width="100%" height="100%" /></svg>
          <span className={s.glow} aria-hidden />
          <button type="button" className={s.trigger} onClick={() => picker.current?.click()}>
            <span className={s.fold} data-open={!compact || dragging || undefined}>
              <span>
                <span className={s.sheets} aria-hidden>
                  <span className={s.sheet} data-sheet="back" />
                  <span className={s.sheet} data-sheet="side" />
                  <span className={s.sheet} data-sheet="front"><IconArrowUp aria-hidden="true" size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" /></span>
                </span>
              </span>
            </span>
            <strong className={s.label}>
              {dragging ? dropLabel ?? (multiple ? "Drop to add files" : "Drop to add the file") : label}
            </strong>
            <span className={s.hint}>{description}</span>
            {help && <span className={s.fold} data-open={!compact || undefined}><small className={s.note}>{help}</small></span>}
          </button>
          <FileInput picker={picker} accept={accept} multiple={multiple} onFiles={add} />
          {inside && list}
        </div>
      )}
      {error && <div className={s.error} role="alert"><IconAlertCircle size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />{error}</div>}
      {!inside && list}
      <span className={s.srOnly} role="status">{notice}</span>
    </div>
  );
}
export default FileDropzone;
