export function formatIdr(value: number, opts?: { withPrefix?: boolean; compact?: boolean }): string {
  const withPrefix = opts?.withPrefix ?? true;
  const prefix = withPrefix ? 'Rp ' : '';
  if (!Number.isFinite(value)) return `${prefix}0`;

  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';

  if (opts?.compact) {
    if (abs >= 1_000_000_000_000) {
      return `${sign}${prefix}${(abs / 1_000_000_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} T`;
    }
    if (abs >= 1_000_000_000) {
      return `${sign}${prefix}${(abs / 1_000_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} M`;
    }
    if (abs >= 1_000_000) {
      return `${sign}${prefix}${(abs / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} Jt`;
    }
  }

  let maxFrac = 0;
  let minFrac = 0;
  if (abs > 0 && abs < 1) {
    maxFrac = 4;
    minFrac = 4;
  } else if (abs >= 1 && abs < 100) {
    maxFrac = 2;
    minFrac = abs % 1 !== 0 ? 2 : 0;
  }

  return `${sign}${prefix}${abs.toLocaleString('id-ID', {
    minimumFractionDigits: minFrac,
    maximumFractionDigits: maxFrac,
  })}`;
}

export function formatQuotePrice(value: number, quoteAsset: 'IDR' | 'USDT', withPrefix = false): string {
  if (quoteAsset === 'IDR') {
    return formatIdr(value, { withPrefix });
  }
  const abs = Math.abs(value);
  let decimals = 2;
  if (abs < 0.001) decimals = 7;
  else if (abs < 1) decimals = 4;
  else if (abs < 100) decimals = 3;
  return `${withPrefix ? '$' : ''}${value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function formatCrypto(value: number, maxDecimals = 6): string {
  if (!Number.isFinite(value) || value === 0) return '0';
  const abs = Math.abs(value);
  let dec = maxDecimals;
  if (abs >= 10000) dec = 0;
  else if (abs >= 100) dec = 2;
  else if (abs >= 1) dec = Math.min(4, maxDecimals);
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: dec,
  });
}

export function formatTimeHms(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleTimeString('id-ID', { hour12: false });
}

export function formatDateTime(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
