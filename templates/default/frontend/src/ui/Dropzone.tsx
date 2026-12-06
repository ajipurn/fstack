import type { ReactNode } from "react";
import { DropZone, FileTrigger, isFileDropItem } from "react-aria-components";
import { Button, type ButtonProps } from "./Button";
import { cn } from "./cn";

/** An area that takes dropped files of the `accept` types (MIME). It draws a ring while a
 * file is held over it; anything else dropped on it is ignored. */
export function Dropzone({
  accept,
  onFiles,
  label,
  className,
  children,
}: {
  accept: string[];
  onFiles: (files: File[]) => void;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <DropZone
      aria-label={label}
      className={cn("dropzone", className)}
      getDropOperation={(types) => (accept.some((type) => types.has(type)) ? "copy" : "cancel")}
      onDrop={async (event) => {
        const items = event.items.filter(isFileDropItem).filter((item) => accept.includes(item.type));
        const files = await Promise.all(items.map((item) => item.getFile()));
        if (files.length) onFiles(files);
      }}
    >
      {children}
    </DropZone>
  );
}

/** A button that opens the file picker for the `accept` types (MIME). */
export function FileButton({
  accept,
  onFiles,
  multiple,
  ...button
}: ButtonProps & { accept: string[]; onFiles: (files: File[]) => void; multiple?: boolean }) {
  return (
    <FileTrigger acceptedFileTypes={accept} allowsMultiple={multiple} onSelect={(list) => list && onFiles(Array.from(list))}>
      <Button {...button} />
    </FileTrigger>
  );
}
