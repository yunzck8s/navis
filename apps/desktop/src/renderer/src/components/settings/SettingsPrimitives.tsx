import type { ReactNode } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";

export function SettingsSection({
  id,
  title,
  description,
  rightSlot,
  highlighted = false,
  children,
}: {
  id?: string;
  title?: string;
  description?: string;
  rightSlot?: ReactNode;
  highlighted?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      id={id ? `settings-anchor-${id}` : undefined}
      className={`mb-8 last:mb-0 rounded-xl transition-colors ${
        highlighted ? "cds-anchor-washed -m-2 p-2" : ""
      }`}
    >
      {(title || rightSlot) && (
        <div className="mb-2 flex items-start justify-between gap-4">
          <div className="min-w-0">
            {title && (
              <h3
                className="text-[15px] font-semibold leading-5"
                style={{ color: "var(--text-primary)" }}
              >
                {title}
              </h3>
            )}
            {description && (
              <p
                className="mt-1 text-[13px] leading-[17px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {description}
              </p>
            )}
          </div>
          {rightSlot && <div className="shrink-0">{rightSlot}</div>}
        </div>
      )}
      <div className="settings-group-dividers">{children}</div>
    </section>
  );
}

export function SettingsRow({
  id,
  title,
  description,
  control,
  below,
  highlighted = false,
  testId,
}: {
  id?: string;
  title: string;
  description?: ReactNode;
  control?: ReactNode;
  below?: ReactNode;
  highlighted?: boolean;
  testId?: string;
}) {
  return (
    <div
      id={id ? `settings-anchor-${id}` : undefined}
      data-settings-row=""
      data-testid={testId}
      className={`py-3 transition-colors ${
        highlighted ? "cds-anchor-washed -mx-2 rounded-lg px-2" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0 flex-1">
          <div
            className="text-[14px] font-normal leading-5"
            style={{ color: "var(--text-primary)" }}
          >
            {title}
          </div>
          {description && (
            <div
              className="mt-0.5 text-[13px] leading-[17px]"
              style={{ color: "var(--text-secondary)" }}
            >
              {description}
            </div>
          )}
        </div>
        {control && <div className="shrink-0">{control}</div>}
      </div>
      {below && <div className="mt-2.5">{below}</div>}
    </div>
  );
}

export function SettingsDrillInRow({
  title,
  description,
  onClick,
  testId,
}: {
  title: string;
  description?: string;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-settings-row=""
      data-testid={testId}
      onClick={onClick}
      className="cds-ghost-btn -mx-2 flex w-[calc(100%+1rem)] items-center justify-between gap-4 rounded-lg px-2 py-3 text-left"
    >
      <div className="min-w-0 flex-1">
        <div
          className="text-[14px] font-normal leading-5"
          style={{ color: "var(--text-primary)" }}
        >
          {title}
        </div>
        {description && (
          <div
            className="mt-0.5 text-[13px] leading-[17px]"
            style={{ color: "var(--text-secondary)" }}
          >
            {description}
          </div>
        )}
      </div>
      <ChevronRight
        className="size-4 shrink-0"
        style={{ color: "var(--text-muted)" }}
      />
    </button>
  );
}

export function SettingsDrillInHeader({
  title,
  onBack,
  rightSlot,
}: {
  title: string;
  onBack: () => void;
  rightSlot?: ReactNode;
}) {
  return (
    <div
      className="mb-4 flex items-center justify-between gap-3 border-b pb-3"
      style={{ borderColor: "var(--border-hairline)" }}
    >
      <button
        type="button"
        onClick={onBack}
        className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px]"
        style={{ color: "var(--text-secondary)" }}
      >
        <ArrowLeft className="size-4" />
        <span>返回</span>
        <span style={{ color: "var(--text-muted)" }}>/</span>
        <span
          className="font-semibold"
          style={{ color: "var(--text-primary)" }}
        >
          {title}
        </span>
      </button>
      {rightSlot && <div className="shrink-0">{rightSlot}</div>}
    </div>
  );
}

export function SettingsSubTabs<T extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: Array<{ id: T; label: string }>;
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <div
      className="mb-5 flex items-center gap-1 border-b pb-2.5"
      style={{ borderColor: "var(--border-hairline)" }}
    >
      {tabs.map((tab) => {
        const isSelected = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            data-testid={`settings-subtab-${tab.id}`}
            className="rounded-lg px-3 py-1.5 text-[13px] transition-colors"
            style={
              isSelected
                ? {
                    backgroundColor: "var(--bg-active)",
                    color: "var(--text-primary)",
                    fontWeight: 500,
                  }
                : {
                    color: "var(--text-secondary)",
                  }
            }
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

export function SettingsSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  testIdPrefix,
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (val: T) => void;
  testIdPrefix?: string;
}) {
  return (
    <div
      className="inline-flex items-center rounded-lg border p-0.5"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-hairline)",
      }}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            data-testid={
              testIdPrefix ? `${testIdPrefix}-${opt.value}` : undefined
            }
            className="rounded-md px-2.5 py-1 text-[12.5px] transition-colors whitespace-nowrap"
            style={
              selected
                ? {
                    backgroundColor: "var(--bg-active)",
                    color: "var(--text-primary)",
                    fontWeight: 500,
                  }
                : {
                    color: "var(--text-secondary)",
                  }
            }
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function SettingsSelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  testId,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (val: T) => void;
  ariaLabel: string;
  testId?: string;
}) {
  return (
    <select
      aria-label={ariaLabel}
      data-testid={testId}
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
      className="h-8 min-w-[140px] rounded-lg border px-2.5 text-[13px] outline-none"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-default)",
        color: "var(--text-primary)",
      }}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}
