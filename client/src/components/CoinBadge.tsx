import React from 'react';

export const CoinBadge: React.FC<{
  symbol: string;
  color?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}> = ({ symbol, color = '#00A8F3', size = 'md' }) => {
  const dims =
    size === 'xs'
      ? 'w-5 h-5 text-[9px]'
      : size === 'sm'
      ? 'w-6 h-6 text-[10px]'
      : size === 'lg'
      ? 'w-10 h-10 text-sm'
      : 'w-8 h-8 text-[11px]';

  const label = symbol.slice(0, 3).toUpperCase();
  return (
    <span
      className={`${dims} inline-flex shrink-0 items-center justify-center rounded-lg font-display font-bold tracking-tight border`}
      style={{
        backgroundColor: `${color}1C`,
        borderColor: `${color}48`,
        color: color === '#FFFFFF' || color === '#E5E7EB' ? '#F8FAFC' : color,
      }}
    >
      {label}
    </span>
  );
};

export const Sparkline: React.FC<{
  data: number[];
  positive: boolean;
  width?: number;
  height?: number;
}> = ({ data, positive, width = 92, height = 28 }) => {
  if (!data || data.length < 2) {
    return (
      <div
        style={{ width, height }}
        className="flex items-center justify-center text-[10px] text-slate-600 font-mono"
      >
        No data
      </div>
    );
  }
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pad = 2;

  const points = data
    .map((v, i) => {
      const x = (i / (data.length - 1)) * width;
      const y = height - pad - ((v - min) / span) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const stroke = positive ? '#0ECB81' : '#F6465D';
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible">
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
};
