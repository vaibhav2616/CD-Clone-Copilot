import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface DropdownOption {
  id: string;
  label: string;
  shortLabel?: string;
  description?: string;
  group?: string;
}

export interface DropdownMenuProps {
  value: string;
  options: readonly DropdownOption[];
  onSelect: (id: string) => void;
  onOpenChange?: (open: boolean) => void;
  collapseSignal?: number;
  align?: 'left' | 'right';
  maxHeightClass?: string;
  compact?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  testId?: string;
  buttonClassName?: string;
  placeholder?: string;
}

export function DropdownMenu({
  value,
  options,
  onSelect,
  onOpenChange,
  collapseSignal = 0,
  align = 'left',
  maxHeightClass = 'max-h-[220px]',
  compact = true,
  disabled = false,
  ariaLabel,
  testId,
  buttonClassName = '',
  placeholder = 'Select...',
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();
  const lastCollapseRef = useRef(collapseSignal);

  const selected = useMemo(
    () => options.find((o) => o.id === value) ?? null,
    [options, value],
  );

  const setMenuOpen = (next: boolean) => {
    if (openRef.current === next) return;
    openRef.current = next;
    setOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (collapseSignal !== lastCollapseRef.current) {
      lastCollapseRef.current = collapseSignal;
      setMenuOpen(false);
    }
  }, [collapseSignal]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setMenuOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const groupedOptions = useMemo(() => {
    const groups: Array<{ group: string | null; items: DropdownOption[] }> = [];
    for (const opt of options) {
      const groupName = opt.group ?? null;
      const last = groups[groups.length - 1];
      if (!last || last.group !== groupName) {
        groups.push({ group: groupName, items: [opt] });
      } else {
        last.items.push(opt);
      }
    }
    return groups;
  }, [options]);

  const displayLabel = compact
    ? selected?.shortLabel ?? selected?.label ?? placeholder
    : selected?.label ?? placeholder;

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={ariaLabel}
        data-testid={testId}
        onClick={(e) => {
          e.stopPropagation();
          if (!disabled) setMenuOpen(!open);
        }}
        className={`inline-flex items-center justify-between gap-1 rounded-lg border border-white/10 bg-white/[0.05] hover:bg-white/10 px-2 py-1 text-[11px] font-medium text-slate-200 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${buttonClassName}`}
      >
        <span className="truncate">{displayLabel}</span>
        <ChevronDown
          className={`w-3 h-3 text-slate-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          id={menuId}
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute z-50 mt-1.5 min-w-[210px] rounded-xl border border-white/15 bg-[#0d1118]/98 backdrop-blur-xl shadow-2xl p-1 overflow-y-auto hud-scroll ${maxHeightClass} ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {groupedOptions.map((grp, gIdx) => (
            <div key={grp.group ?? `g-${gIdx}`} className={gIdx > 0 ? 'mt-1 pt-1 border-t border-white/10' : ''}>
              {grp.group && (
                <div className="px-2 py-1 text-[9px] font-mono uppercase tracking-wider text-slate-500">
                  {grp.group}
                </div>
              )}
              {grp.items.map((opt) => {
                const isSelected = opt.id === value;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelect(opt.id);
                      setMenuOpen(false);
                    }}
                    className={`w-full flex items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-500/20 text-emerald-200'
                        : 'text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-medium truncate">{opt.label}</div>
                      {opt.description && (
                        <div className="text-[10px] text-slate-400 line-clamp-2 leading-snug mt-0.5">
                          {opt.description}
                        </div>
                      )}
                    </div>
                    {isSelected && <Check className="w-3.5 h-3.5 text-emerald-300 shrink-0 mt-0.5" />}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
