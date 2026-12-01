// The test double of the core's shared module `@pdo/extension-ui` (Vitest
// substitutes it for the bare specifier, vite.config.ts): what the IDE lite
// uses of it, drawn with plain elements that keep the roles and names of the
// real primitives. A test reads what was copied in `copied` and the toasts
// shown in `toasts`.
import {
  forwardRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentType,
  type InputHTMLAttributes,
  type TextareaHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";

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
export const toasts: { text: string; kind?: string; title?: string }[] = [];

export function toast(text: string, kind?: string, options?: { title?: string }): void {
  toasts.push({ text, kind, title: options?.title });
}

export function Checkbox({
  checked,
  onChange,
  label,
  children,
  disabled,
  mixed,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  children?: ReactNode;
  disabled?: boolean;
  mixed?: boolean;
}) {
  return (
    <label>
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        data-mixed={mixed ? "true" : undefined}
        aria-checked={mixed ? "mixed" : checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {children}
    </label>
  );
}

interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
  invalid?: boolean;
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea({ mono: _mono, invalid, ...rest }, ref) {
  return <textarea ref={ref} aria-invalid={invalid || undefined} {...rest} />;
});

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

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: Icon;
  tone?: string;
  size?: string;
  disabledReason?: string;
  pending?: boolean | string;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { icon: _icon, tone, size: _size, disabledReason, pending, onClick, children, ...rest },
  ref,
) {
  const inert = Boolean(disabledReason) || Boolean(pending);
  return (
    <button
      ref={ref}
      type="button"
      data-tone={tone}
      aria-disabled={inert ? true : undefined}
      title={disabledReason}
      onClick={inert ? undefined : onClick}
      {...rest}
    >
      {typeof pending === "string" ? pending : children}
    </button>
  );
});

interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  mono?: boolean;
  invalid?: boolean;
  small?: boolean;
}

export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { mono: _mono, invalid, small: _small, ...rest },
  ref,
) {
  return <input ref={ref} aria-invalid={invalid ? true : undefined} {...rest} />;
});

interface MenuItem {
  kind?: "item";
  label: string;
  kbd?: string;
  danger?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onSelect?: () => void;
}
type MenuEntry = MenuItem | { kind: "separator" } | { kind: "label"; label: string };

/** The menu: its entries as `menuitem`s once the trigger toggled it; a refused
 *  one `aria-disabled`, its reason at the foot, as the real one does. */
export function Menu({
  trigger,
  entries,
  label,
}: {
  trigger: (p: { open: boolean; toggle: () => void }) => ReactNode;
  entries: MenuEntry[];
  label: string;
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const items = entries.filter((entry): entry is MenuItem => entry.kind === undefined || entry.kind === "item");
  const reasons = [...new Set(items.map((item) => item.disabledReason).filter(Boolean))];
  return (
    <>
      {trigger({ open, toggle: () => setOpen((shown) => !shown) })}
      {open && (
        <div role="menu" aria-label={label}>
          {items.map((item) => {
            const inert = item.disabled || Boolean(item.disabledReason);
            return (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                data-danger={item.danger ? "true" : undefined}
                aria-disabled={inert ? true : undefined}
                onClick={() => {
                  if (inert) return;
                  setOpen(false);
                  item.onSelect?.();
                }}
              >
                {item.label}
              </button>
            );
          })}
          {reasons.map((reason) => (
            <p key={reason} data-testid="menu-reason">
              {reason}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

export function Modal({
  title,
  children,
  footerNote,
  actions,
  onClose,
  size,
  "data-testid": testId,
}: {
  title: ReactNode;
  children?: ReactNode;
  footerNote?: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  icon?: ReactNode;
  size?: string;
  "data-testid"?: string;
}) {
  return (
    <div role="dialog" aria-label={typeof title === "string" ? title : undefined} data-size={size} data-testid={testId}>
      <h2>{title}</h2>
      <button type="button" aria-label="Fermer" onClick={onClose} />
      {children}
      <footer>
        {footerNote}
        {actions}
      </footer>
    </div>
  );
}

/** The confirmation: a promise handed back is waited for; a failure stays on screen. */
export function ConfirmDialog({
  title,
  consequence,
  target,
  actionLabel,
  cancelLabel = "Cancel", // the kit's default: the page names it « Annuler »
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  consequence?: string;
  target?: string;
  actionLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  pendingLabel?: string;
  failedTitle?: string;
  onConfirm: () => void | Promise<unknown>;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const confirm = () => {
    const work = onConfirm();
    if (work instanceof Promise) {
      work.then(onClose, (error: unknown) => setFailure(error instanceof Error ? error.message : String(error)));
    }
  };
  return (
    <div role="alertdialog" aria-label={title}>
      <h2>{title}</h2>
      {consequence && <p>{consequence}</p>}
      {target && <code>{target}</code>}
      {children}
      {failure && <div role="alert">{failure}</div>}
      <button type="button" onClick={onClose}>
        {cancelLabel}
      </button>
      <button type="button" onClick={confirm}>
        {actionLabel}
      </button>
    </div>
  );
}

export function Avatar({ name, kind, title }: { name: string; kind?: string; size?: number; title?: string; actor?: unknown }) {
  return <span data-testid="avatar" data-avatar={name} data-kind={kind} title={title ?? name} />;
}

/** The sockets the page opened, by path; never connected under Vitest. */
export const sockets: { path: string; sent: string[]; closed: boolean }[] = [];

export function openProbedSocket(path: string) {
  const socket = { path, sent: [] as string[], closed: false };
  sockets.push(socket);
  return {
    state: "connexion",
    send: (data: string) => {
      socket.sent.push(data);
      return false;
    },
    onMessage: () => () => undefined,
    onState: () => () => undefined,
    close: () => {
      socket.closed = true;
    },
  };
}
