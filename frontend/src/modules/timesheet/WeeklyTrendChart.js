import { useState, useMemo } from 'react';
import { fmtShort } from './utils/week';

// Validated categorical order (dataviz skill reference palette) — fixed hue
// order, never cycled/re-sorted per filter, so a department keeps its color
// across re-renders as long as its position in `series` doesn't change.
const CATEGORICAL = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const SINGLE_HUE = '#334456'; // Specula navy — single-series default

const W = 720;
const H = 230;
const PAD = { top: 16, right: 16, bottom: 28, left: 40 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

function niceMax(max) {
  if (max <= 0) return 10;
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const n = max / step;
  const niceN = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return niceN * step;
}

// weeks: string[] ISO week-start dates, ascending. series: [{ name, values: number[] }]
// aligned 1:1 with `weeks`. A single series (no `name`, or length 1) renders
// as a filled line with no legend; 2+ series get a legend + line-key tooltip.
export default function WeeklyTrendChart({ theme, weeks, series }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const [showTable, setShowTable] = useState(false);

  const colored = useMemo(() => series.map((s, i) => ({
    ...s,
    color: series.length > 1 ? CATEGORICAL[i % CATEGORICAL.length] : SINGLE_HUE,
  })), [series]);

  const maxVal = useMemo(() => {
    let m = 0;
    for (const s of colored) for (const v of s.values) if (v > m) m = v;
    return niceMax(m * 1.15 || 10);
  }, [colored]);

  const n = weeks.length;
  const x = (i) => (n <= 1 ? PAD.left + PLOT_W / 2 : PAD.left + (i / (n - 1)) * PLOT_W);
  const y = (v) => PAD.top + PLOT_H - (v / maxVal) * PLOT_H;

  const linePath = (values) => values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const areaPath = (values) => `${linePath(values)} L ${x(values.length - 1).toFixed(1)} ${(PAD.top + PLOT_H).toFixed(1)} L ${x(0).toFixed(1)} ${(PAD.top + PLOT_H).toFixed(1)} Z`;

  // Y gridlines — 4 steps, clean numbers.
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => Math.round(maxVal * f));

  // X labels — thin them out past ~8 weeks so they don't collide.
  const labelEvery = n <= 8 ? 1 : Math.ceil(n / 8);

  const handleMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const rel = (px - PAD.left) / PLOT_W;
    const idx = Math.max(0, Math.min(n - 1, Math.round(rel * (n - 1))));
    setHoverIdx(idx);
  };

  if (n === 0) {
    return <div style={{ color: theme.colors.ash, fontSize: 12.5, padding: '20px 0' }}>No weeks to chart for these filters.</div>;
  }

  return (
    <div>
      <div style={{ position: 'relative' }}>
        <svg
          viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img"
          aria-label="Weekly total hours trend"
          onMouseMove={handleMove}
          onMouseLeave={() => setHoverIdx(null)}
          style={{ display: 'block', touchAction: 'none' }}
        >
          {/* Gridlines */}
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke={theme.colors.border} strokeWidth={1} />
              <text x={PAD.left - 8} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize={9.5} fill={theme.colors.ash}>{t}h</text>
            </g>
          ))}
          {/* Baseline */}
          <line x1={PAD.left} x2={W - PAD.right} y1={PAD.top + PLOT_H} y2={PAD.top + PLOT_H} stroke={theme.colors.ash} strokeWidth={1} />

          {/* X labels */}
          {weeks.map((w, i) => (i % labelEvery === 0 || i === n - 1) && (
            <text key={w} x={x(i)} y={H - 8} textAnchor="middle" fontSize={9.5} fill={theme.colors.ash}>{fmtShort(w)}</text>
          ))}

          {/* Series: area (single-series only) then line, then end-dot */}
          {colored.length === 1 && (
            <path d={areaPath(colored[0].values)} fill={colored[0].color} opacity={0.1} stroke="none" />
          )}
          {colored.map((s, si) => (
            <path key={si} d={linePath(s.values)} fill="none" stroke={s.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          ))}
          {colored.map((s, si) => {
            const last = s.values.length - 1;
            return (
              <circle key={si} cx={x(last)} cy={y(s.values[last])} r={4} fill={s.color} stroke={theme.colors.white} strokeWidth={2} />
            );
          })}
          {/* Single-series end value label */}
          {colored.length === 1 && (
            <text x={x(colored[0].values.length - 1) - 8} y={y(colored[0].values[colored[0].values.length - 1]) - 10} textAnchor="end" fontSize={11} fontWeight={700} fill={theme.colors.onyx}>
              {colored[0].values[colored[0].values.length - 1]}h
            </text>
          )}

          {/* Hover crosshair + hit targets */}
          {hoverIdx !== null && (
            <line x1={x(hoverIdx)} x2={x(hoverIdx)} y1={PAD.top} y2={PAD.top + PLOT_H} stroke={theme.colors.ash} strokeWidth={1} strokeDasharray="3 3" />
          )}
          <rect x={PAD.left} y={PAD.top} width={PLOT_W} height={PLOT_H} fill="transparent" />
        </svg>

        {hoverIdx !== null && (
          <div style={{
            position: 'absolute', top: 4, left: `${Math.min(78, Math.max(2, (hoverIdx / Math.max(1, n - 1)) * 100 - 10))}%`,
            background: theme.colors.onyx, color: theme.colors.white, borderRadius: theme.radius.sm,
            padding: '8px 10px', fontSize: 11.5, pointerEvents: 'none', minWidth: 140, boxShadow: '0 4px 14px rgba(0,0,0,0.18)', zIndex: 2,
          }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>{fmtShort(weeks[hoverIdx])}</div>
            {colored.map((s, si) => (
              <div key={si} style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                <span style={{ width: 10, height: 2, background: s.color, display: 'inline-block', borderRadius: 1 }} />
                <strong>{s.values[hoverIdx]}h</strong>
                {s.name && <span style={{ color: '#CFCFCF' }}>{s.name}</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      {colored.length > 1 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 14px', marginTop: 8 }}>
          {colored.map((s, si) => (
            <div key={si} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: theme.colors.ash }}>
              <span style={{ width: 10, height: 2, background: s.color, display: 'inline-block', borderRadius: 1 }} />
              {s.name}
            </div>
          ))}
        </div>
      )}

      <button type="button" onClick={() => setShowTable(v => !v)}
        style={{ background: 'none', border: 'none', color: theme.colors.ash, fontSize: 11, textDecoration: 'underline', cursor: 'pointer', padding: '6px 0 0', marginLeft: -2 }}>
        {showTable ? 'Hide table view' : 'View as table'}
      </button>

      {showTable && (
        <div style={{ overflowX: 'auto', marginTop: 8 }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 11.5, width: '100%' }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '4px 8px', borderBottom: `1px solid ${theme.colors.border}`, color: theme.colors.ash }}>Week</th>
                {colored.map((s, si) => (
                  <th key={si} style={{ textAlign: 'right', padding: '4px 8px', borderBottom: `1px solid ${theme.colors.border}`, color: theme.colors.ash }}>{s.name || 'Total Hours'}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((w, i) => (
                <tr key={w}>
                  <td style={{ padding: '4px 8px', borderBottom: `1px solid ${theme.colors.border}`, color: theme.colors.onyx }}>{fmtShort(w)}</td>
                  {colored.map((s, si) => (
                    <td key={si} style={{ textAlign: 'right', padding: '4px 8px', borderBottom: `1px solid ${theme.colors.border}`, color: theme.colors.onyx, fontVariantNumeric: 'tabular-nums' }}>{s.values[i]}h</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
