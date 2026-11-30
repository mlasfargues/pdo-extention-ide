// The test double of the core's shared module `@pdo/extension-ui` (Vitest
// substitutes it for the bare specifier, vite.config.ts): what the IDE lite
// uses of it, drawn with plain elements that keep the roles and names of the
// real primitives. A test reads what was copied in `copied` and the toasts
// shown in `toasts`.
import { forwardRef, type ButtonHTMLAttributes, type ComponentType, type InputHTMLAttributes, type ReactElement, type ReactNode } from "react";

export const version = "0.38.0";
export const major = 0;

type Icon = ComponentType<{ size?: number | string; className?: string; "aria-hidden"?: boolean | "true" }>;

/** What `copyToClipboard` received, in order. */
export const copied: string[] = [];

export function copyToClipboard(text: string): Promise<boolean> {
  copied.push(text);
  return Promise.resolve(true);
}

/** The toasts shown, in order. */
export const toasts: { text: string; kind?: string }[] = [];

export function toast(text: string, kind?: string): void {
  toasts.push({ text, kind });
}

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: Icon;
  label: string;
  kbd?: string;
  pressed?: boolean;
  size?: "md" | "sm";
  description?: string;
  disabledReason?: string;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Glyph, label, kbd, pressed, size: _size, description, disabledReason, onClick, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      aria-disabled={disabledReason ? true : undefined}
      title={[label, kbd, description, disabledReason].filter(Boolean).join(" · ")}
      onClick={disabledReason ? undefined : onClick}
      {...rest}
    >
      <Glyph aria-hidden="true" />
    </button>
  );
});

export function Tooltip({ children }: { label: string; children: ReactElement }) {
  return children;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd>{children}</kbd>;
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label}>
      {items.map((item) => (
        <button key={item.value} type="button" role="tab" aria-selected={item.value === value} onClick={() => onChange(item.value)}>
          {item.label}
          {item.count != null && <span>{item.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Chip({ children, title, mono }: { children: ReactNode; title?: string; mono?: boolean; tone?: string; icon?: Icon }) {
  return (
    <span data-testid="chip" data-mono={mono ? "true" : undefined} title={title}>
      {children}
    </span>
  );
}

export function EmptyState({ children, action }: { icon: Icon; children: ReactNode; action?: ReactNode }) {
  return (
    <div data-testid="empty-state">
      {children}
      {action}
    </div>
  );
}

export function Banner({ title, text, actions, tone }: { tone: string; title: string; text?: string; actions?: ReactNode }) {
  return (
    <div role="status" data-tone={tone}>
      <strong>{title}</strong>
      {text && <span>{text}</span>}
      {actions}
    </div>
  );
}

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { mono?: boolean; invalid?: boolean; small?: boolean }>(
  function TextInput({ mono: _mono, invalid, small: _small, ...rest }, ref) {
    return <input ref={ref} aria-invalid={invalid ? true : undefined} {...rest} />;
  },
);
