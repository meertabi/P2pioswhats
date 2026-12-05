export interface ParsedPriceExpression {
  items: number[];
  originalTotal: number;
  hasInput: boolean;
  hasTrailingOperator: boolean;
  error: string | null;
}

export interface ParsedDiscount {
  percentage: number;
  hasInput: boolean;
  error: string | null;
}

export interface SaleCalculationResult {
  hasPriceInput: boolean;
  hasDiscountInput: boolean;
  items: number[];
  itemCount: number;
  originalTotal: number;
  discountPercent: number;
  discountAmount: number;
  finalPrice: number;
  hasTrailingOperator: boolean;
  priceError: string | null;
  discountError: string | null;
  isValid: boolean;
}

function roundToPrecision(value: number, decimals = 6): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function parsePriceExpression(rawInput: string): ParsedPriceExpression {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      items: [],
      originalTotal: 0,
      hasInput: false,
      hasTrailingOperator: false,
      error: null,
    };
  }

  // Strip whitespace inside expression cleanly (e.g. "700 + 600 + 560" -> "700+600+560")
  const compact = trimmed.replace(/\s+/g, '');

  // Strictly allow digits, decimal points, '+', and '-' (no eval/Function)
  if (!/^[0-9.+\-]+$/.test(compact)) {
    return {
      items: [],
      originalTotal: 0,
      hasInput: true,
      hasTrailingOperator: false,
      error: 'Use numbers and + only (example: 700+600+560).',
    };
  }

  if (compact.startsWith('+') || compact.startsWith('-')) {
    return {
      items: [],
      originalTotal: 0,
      hasInput: true,
      hasTrailingOperator: false,
      error: 'Start with a price number before + or -.',
    };
  }

  if (/[+\-]{2,}/.test(compact)) {
    return {
      items: [],
      originalTotal: 0,
      hasInput: true,
      hasTrailingOperator: false,
      error: 'Remove consecutive + or - operators.',
    };
  }

  const hasTrailingOperator = compact.endsWith('+') || compact.endsWith('-');
  const effectiveExpr = hasTrailingOperator ? compact.slice(0, -1) : compact;

  if (!effectiveExpr) {
    return {
      items: [],
      originalTotal: 0,
      hasInput: true,
      hasTrailingOperator,
      error: 'Enter a price before +.',
    };
  }

  // Tokenize alternating number tokens and '+'/'-' operators
  const tokens = effectiveExpr.split(/([+\-])/).filter((t) => t.length > 0);
  const items: number[] = [];
  let runningTotal = 0;
  let pendingOp: '+' | '-' = '+';

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '+' || token === '-') {
      pendingOp = token;
      continue;
    }

    // Valid unsigned decimal token (allows live partial trailing dot like "100." or leading dot like ".5")
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(token)) {
      return {
        items: [],
        originalTotal: 0,
        hasInput: true,
        hasTrailingOperator: false,
        error: 'Check decimal format in your price list.',
      };
    }

    const num = Number(token);
    if (!Number.isFinite(num)) {
      return {
        items: [],
        originalTotal: 0,
        hasInput: true,
        hasTrailingOperator: false,
        error: 'Price value is too large.',
      };
    }

    if (pendingOp === '+') {
      items.push(roundToPrecision(num, 6));
      runningTotal = roundToPrecision(runningTotal + num, 6);
    } else {
      items.push(roundToPrecision(-num, 6));
      runningTotal = roundToPrecision(runningTotal - num, 6);
    }
  }

  if (runningTotal < 0) {
    return {
      items,
      originalTotal: 0,
      hasInput: true,
      hasTrailingOperator,
      error: 'Original total cannot be negative.',
    };
  }

  return {
    items,
    originalTotal: runningTotal,
    hasInput: true,
    hasTrailingOperator,
    error: null,
  };
}

export function parseDiscountPercentage(rawInput: string): ParsedDiscount {
  const cleaned = rawInput.trim().replace(/%+$/, '').trim();
  if (!cleaned) {
    return { percentage: 0, hasInput: false, error: null };
  }

  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) {
    return {
      percentage: 0,
      hasInput: true,
      error: 'Enter a valid percentage from 0 to 100.',
    };
  }

  const value = Number(cleaned);
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    return {
      percentage: 0,
      hasInput: true,
      error: 'Discount must be between 0% and 100%.',
    };
  }

  return {
    percentage: roundToPrecision(value, 6),
    hasInput: true,
    error: null,
  };
}

export function calculateSale(priceInput: string, discountInput: string): SaleCalculationResult {
  const parsedPrice = parsePriceExpression(priceInput);
  const parsedDiscount = parseDiscountPercentage(discountInput);

  const isValid = !parsedPrice.error && !parsedDiscount.error;
  const originalTotal = parsedPrice.error ? 0 : parsedPrice.originalTotal;
  const discountPercent = parsedDiscount.error ? 0 : parsedDiscount.percentage;

  const discountAmount = isValid
    ? roundToPrecision(originalTotal * (discountPercent / 100), 4)
    : 0;
  const finalPrice = isValid
    ? roundToPrecision(Math.max(0, originalTotal - discountAmount), 4)
    : 0;

  return {
    hasPriceInput: parsedPrice.hasInput,
    hasDiscountInput: parsedDiscount.hasInput,
    items: parsedPrice.items,
    itemCount: parsedPrice.items.length,
    originalTotal,
    discountPercent,
    discountAmount,
    finalPrice,
    hasTrailingOperator: parsedPrice.hasTrailingOperator,
    priceError: parsedPrice.error,
    discountError: parsedDiscount.error,
    isValid,
  };
}

export function formatCalculatorNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const normalized = Math.abs(value) < 1e-9 ? 0 : value;
  const rounded2 = Math.round((normalized + Number.EPSILON) * 100) / 100;
  const maxDigits = Math.abs(normalized - rounded2) < 1e-4 ? 2 : 4;
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDigits,
  }).format(roundToPrecision(normalized, maxDigits));
}
