import { useId, type ReactNode } from "react";
import styles from "./control.module.css";

export type ControlSize = "xs" | "sm" | "md" | "lg";
export interface FieldProps {
  label: ReactNode;
  hideLabel?: boolean;
  description?: string;
  error?: string;
  rootClassName?: string;
  size?: ControlSize;
}

export function useField(id: string | undefined, props: FieldProps, describedBy?: string) {
  const generated = useId();
  const controlId = id ?? generated;
  const { rootClassName, label, hideLabel, description, error } = props;
  const hint = description ? controlId + "-hint" : undefined;
  const alert = error ? controlId + "-error" : undefined;

  return {
    attributes: {
      id: controlId,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": [describedBy, hint, alert].filter(Boolean).join(" ") || undefined,
    },
    wrap: (control: ReactNode) => (
      <div className={[styles.field, rootClassName].filter(Boolean).join(" ")} data-slot="field">
        <label htmlFor={controlId} className={hideLabel ? styles.hidden : styles.label} data-slot="label">{label}</label>
        {control}
        {hint && <span id={hint} className={styles.message} data-slot="description">{description}</span>}
        {alert && <span id={alert} role="alert" className={styles.error} data-slot="error">{error}</span>}
      </div>
    ),
  };
}
