import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calculator, Percent, Plus, RotateCcw, X } from 'lucide-react';
import { calculateSale, formatCalculatorNumber } from '../lib/saleCalculator.ts';

interface SaleCalculatorProps {
  onClose?: () => void;
  variant?: 'modal' | 'page';
}

const QUICK_DISCOUNTS = ['10', '15', '20', '25', '30', '50'] as const;

export function SaleCalculator({ onClose, variant = 'modal' }: SaleCalculatorProps) {
  const [priceInput, setPriceInput] = useState('');
  const [discountInput, setDiscountInput] = useState('');
  const priceInputRef = useRef<HTMLInputElement | null>(null);

  const result = useMemo(
    () => calculateSale(priceInput, discountInput),
    [priceInput, discountInput]
  );

  useEffect(() => {
    if (variant === 'modal') {
      const timer = window.setTimeout(() => {
        priceInputRef.current?.focus();
      }, 40);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [variant]);

  useEffect(() => {
    if (variant !== 'modal' || !onClose) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, variant]);

  const handleAppendPlus = () => {
    const trimmed = priceInput.trim();
    if (!trimmed) {
      priceInputRef.current?.focus();
      return;
    }
    if (!trimmed.endsWith('+') && !trimmed.endsWith('-')) {
      setPriceInput(`${trimmed}+`);
    }
    priceInputRef.current?.focus();
  };

  const handleClear = () => {
    setPriceInput('');
    setDiscountInput('');
    priceInputRef.current?.focus();
  };

  const handlePriceChange = (value: string) => {
    // Allow fast mobile/desktop entry of numbers, decimals, spaces, +, -
    const sanitized = value.replace(/[^0-9.+\-\s]/g, '');
    setPriceInput(sanitized);
  };

  const handleDiscountChange = (value: string) => {
    const sanitized = value.replace(/[^0-9.%]/g, '');
    setDiscountInput(sanitized);
  };

  const hasAnyInput = Boolean(priceInput.trim() || discountInput.trim());

  const cardBody = (
    <div
      className={
        variant === 'modal'
          ? 'w-full sm:max-w-md bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]'
          : 'w-full bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden flex flex-col'
      }
    >
      {variant === 'modal' && (
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>
      )}

      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#00A884]/12 text-[#008069] dark:text-[#00A884] flex items-center justify-center shrink-0">
            <Calculator className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-display font-bold text-slate-900 dark:text-white truncate">
              Sale Percentage Calculator
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Instant offline discount &amp; multi-item totals
            </p>
          </div>
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close calculator"
            className="p-2 rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#202C33] min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Body */}
      <div className="p-5 space-y-5 overflow-y-auto p2p-scroll">
        {/* Live Results Card (Focal Anchor) */}
        <div className="rounded-2xl bg-[#F0F2F5] dark:bg-[#0B141A] border border-slate-200/80 dark:border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="space-y-1">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Final Sale Price
            </span>
            <div
              data-testid="sale-final-price"
              className="text-3xl sm:text-4xl font-display font-bold font-mono tabular-nums tracking-tight text-[#008069] dark:text-[#00A884] break-all"
            >
              {result.isValid ? formatCalculatorNumber(result.finalPrice) : '0'}
            </div>
          </div>

          <div className="pt-3.5 border-t border-slate-200/90 dark:border-slate-800 grid grid-cols-2 gap-4">
            <div className="space-y-0.5 min-w-0">
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                Original Total
              </span>
              <span
                data-testid="sale-original-total"
                className="block text-base sm:text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-white truncate"
              >
                {result.priceError ? '—' : formatCalculatorNumber(result.originalTotal)}
              </span>
            </div>

            <div className="space-y-0.5 min-w-0 text-right">
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                Discount Amount
                {result.isValid && result.discountPercent > 0
                  ? ` (${formatCalculatorNumber(result.discountPercent)}%)`
                  : ''}
              </span>
              <span
                data-testid="sale-discount-amount"
                className="block text-base sm:text-lg font-semibold font-mono tabular-nums text-rose-600 dark:text-rose-400 truncate"
              >
                {result.isValid
                  ? result.discountAmount > 0
                    ? `-${formatCalculatorNumber(result.discountAmount)}`
                    : '0'
                  : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Original Price(s) Input */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="sale-price-input"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Original Price or Multi-Item Sum
            </label>
            {result.itemCount > 1 && !result.priceError && (
              <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {result.itemCount} items
              </span>
            )}
          </div>

          <div className="relative flex items-center gap-2">
            <input
              ref={priceInputRef}
              id="sale-price-input"
              type="text"
              inputMode="text"
              autoComplete="off"
              spellCheck={false}
              value={priceInput}
              onChange={(e) => handlePriceChange(e.target.value)}
              placeholder="100 or 700+600+560"
              aria-invalid={Boolean(result.priceError)}
              className="w-full px-3.5 py-2.5 min-h-[46px] rounded-xl bg-[#F0F2F5] dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-base font-mono tabular-nums text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#00A884]"
            />
            <button
              type="button"
              onClick={handleAppendPlus}
              title="Add next item (+)"
              aria-label="Add plus operator for next item"
              className="min-h-[46px] min-w-[46px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#202C33] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#2A3942] flex items-center justify-center shrink-0 transition-colors"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          {result.priceError ? (
            <p className="text-xs text-red-600 dark:text-red-400">{result.priceError}</p>
          ) : result.itemCount > 1 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
              {result.items
                .map((n, idx) =>
                  idx === 0
                    ? formatCalculatorNumber(n)
                    : n < 0
                      ? ` - ${formatCalculatorNumber(Math.abs(n))}`
                      : ` + ${formatCalculatorNumber(n)}`
                )
                .join('')}{' '}
              = {formatCalculatorNumber(result.originalTotal)}
            </p>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Separate multiple prices with + and include decimals if needed.
            </p>
          )}
        </div>

        {/* Discount Percentage Input */}
        <div className="space-y-2.5">
          <label
            htmlFor="sale-discount-input"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            Discount Percentage
          </label>

          <div className="relative">
            <input
              id="sale-discount-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              value={discountInput}
              onChange={(e) => handleDiscountChange(e.target.value)}
              placeholder="30"
              aria-invalid={Boolean(result.discountError)}
              className="w-full pl-3.5 pr-10 py-2.5 min-h-[46px] rounded-xl bg-[#F0F2F5] dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-base font-mono tabular-nums text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#00A884]"
            />
            <span
              aria-hidden="true"
              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
            >
              <Percent className="w-4 h-4" />
            </span>
          </div>

          {result.discountError && (
            <p className="text-xs text-red-600 dark:text-red-400">{result.discountError}</p>
          )}

          {/* Quick percentage selectors */}
          <div className="grid grid-cols-6 gap-1.5 pt-0.5">
            {QUICK_DISCOUNTS.map((pct) => {
              const active = discountInput.trim().replace(/%+$/, '') === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setDiscountInput(pct)}
                  className={`min-h-[40px] rounded-xl text-xs font-mono font-semibold tabular-nums transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#00A884] text-white'
                      : 'bg-[#F0F2F5] dark:bg-[#202C33] text-slate-700 dark:text-slate-200 hover:bg-slate-200/80 dark:hover:bg-[#2A3942]'
                  }`}
                >
                  {pct}%
                </button>
              );
            })}
          </div>
        </div>

        {/* Actions */}
        <div className="pt-1 flex items-center gap-2.5">
          <button
            type="button"
            onClick={handleClear}
            disabled={!hasAnyInput}
            className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#202C33] disabled:opacity-45 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <RotateCcw className="w-4 h-4 shrink-0" />
            Clear
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#00A884] hover:bg-[#008f70] text-white text-sm font-semibold transition-colors whitespace-nowrap"
            >
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );

  if (variant === 'page') {
    return cardBody;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Sale Percentage Calculator"
      onClick={(e) => {
        if (e.target === e.currentTarget && onClose) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center sm:p-4 pb-safe"
    >
      {cardBody}
    </div>
  );
}
