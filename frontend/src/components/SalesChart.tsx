import { useCallback, useRef, useState } from 'react';
import { Box, Group, Paper, Stack, Text, useComputedColorScheme } from '@mantine/core';
import type { SalesSummary } from '../api/types';
import { money, num, percent } from '../lib/format';

const COLORS = {
  light: { revenue: '#2a78d6', profit: '#eb6834', grid: '#e4e3df', axis: '#52514e' },
  dark: { revenue: '#3987e5', profit: '#d95926', grid: '#373734', axis: '#c3c2b7' },
};

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** "2026-10" → "oct 2026", "2026-10-15" → "15 oct", "2026" → "2026". */
export function periodLabel(period: string, short = false): string {
  const [y, m, d] = period.split('-');
  if (d) return `${Number(d)} ${MONTHS[Number(m) - 1]}`;
  if (m) return short ? `${MONTHS[Number(m) - 1]} ${y.slice(2)}` : `${MONTHS[Number(m) - 1]} ${y}`;
  return y;
}

/** Valor compacto para el eje: $1,2 M, $350 mil. */
function compact(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  if (abs >= 1e6) return `${sign}$${num(abs / 1e6, 1)} M`;
  if (abs >= 1e3) return `${sign}$${num(abs / 1e3, 0)} mil`;
  return `${sign}$${num(abs)}`;
}

function niceStep(range: number, ticks: number): number {
  const raw = range / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pow;
}

/** Barra con el extremo de datos redondeado (4px) y el lado de la base recto. */
function barPath(x: number, w: number, y0: number, y1: number): string {
  const h = Math.abs(y1 - y0);
  const r = Math.min(4, w / 2, h);
  if (y1 <= y0) {
    // hacia arriba
    return `M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 + r} V${y0} Z`;
  }
  return `M${x},${y0} V${y1 - r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 - r} V${y0} Z`;
}

/** Ancho del contenedor: medida inicial al montar y luego ResizeObserver. */
function useWidth() {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!node) return;
    setWidth(node.getBoundingClientRect().width);
    observer.current = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.current.observe(node);
  }, []);
  return { ref, width };
}

const HEIGHT = 240;
const PAD = { top: 12, right: 8, bottom: 28, left: 64 };

export function SalesChart({ periods }: { periods: SalesSummary['periods'] }) {
  const scheme = useComputedColorScheme('light');
  const c = COLORS[scheme];
  const { ref, width } = useWidth();
  const [hover, setHover] = useState<number | null>(null);

  const values = periods.flatMap((p) => [p.revenue, p.profit]);
  const rawMax = Math.max(0, ...values);
  const rawMin = Math.min(0, ...values);
  const step = niceStep(rawMax - rawMin || 1, 4);
  const max = Math.ceil(rawMax / step) * step || step;
  const min = Math.floor(rawMin / step) * step;
  const ticks: number[] = [];
  for (let t = min; t <= max + step / 2; t += step) ticks.push(t);

  const plotW = Math.max(width - PAD.left - PAD.right, 0);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + ((max - v) / (max - min)) * plotH;
  const band = periods.length ? plotW / periods.length : 0;
  const barW = Math.max(Math.min(24, (band - 12) / 2 - 1), 2);
  const groupW = barW * 2 + 2;
  // Mostrar como máximo ~12 etiquetas en el eje x
  const labelEvery = Math.max(1, Math.ceil(periods.length / Math.max(Math.floor(plotW / 70), 1)));
  const active = hover !== null ? periods[hover] : null;

  return (
    <Stack gap="xs">
      <Group gap="md">
        <LegendItem color={c.revenue} label="Ingresos" />
        <LegendItem color={c.profit} label="Ganancia" />
      </Group>
      <Box ref={ref} pos="relative" h={HEIGHT} miw={0} style={{ overflow: 'hidden' }} onMouseLeave={() => setHover(null)}>
        {width > 0 && (
          <svg width={width} height={HEIGHT} style={{ position: 'absolute', inset: 0 }} role="img" aria-label="Ingresos y ganancia por periodo">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={c.grid} strokeWidth={1}
                  strokeDasharray={t === 0 ? undefined : '2 3'} />
                <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={c.axis}>
                  {compact(t)}
                </text>
              </g>
            ))}
            {periods.map((p, i) => {
              const x0 = PAD.left + i * band + (band - groupW) / 2;
              const dim = hover !== null && hover !== i;
              return (
                <g key={p.period} opacity={dim ? 0.45 : 1}>
                  {p.revenue !== 0 && <path d={barPath(x0, barW, y(0), y(p.revenue))} fill={c.revenue} />}
                  {p.profit !== 0 && <path d={barPath(x0 + barW + 2, barW, y(0), y(p.profit))} fill={c.profit} />}
                  {i % labelEvery === 0 && (
                    <text x={PAD.left + i * band + band / 2} y={HEIGHT - 8} textAnchor="middle" fontSize={11} fill={c.axis}>
                      {periodLabel(p.period, true)}
                    </text>
                  )}
                  {/* Zona de hover más grande que las barras */}
                  <rect x={PAD.left + i * band} y={PAD.top} width={band} height={plotH} fill="transparent"
                    onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)} />
                </g>
              );
            })}
          </svg>
        )}
        {active && hover !== null && (
          <Paper
            withBorder
            shadow="sm"
            p="xs"
            pos="absolute"
            top={4}
            style={{
              pointerEvents: 'none',
              zIndex: 2,
              minWidth: 180,
              ...(PAD.left + (hover + 0.5) * band > width / 2
                ? { right: width - (PAD.left + hover * band) + 4 }
                : { left: PAD.left + (hover + 1) * band + 4 }),
            }}
          >
            <Text size="sm" fw={600} mb={4}>
              {periodLabel(active.period)}
            </Text>
            <TooltipRow color={c.revenue} label="Ingresos" value={money(active.revenue)} />
            <TooltipRow label="Costo" value={money(active.cost)} />
            <TooltipRow color={c.profit} label="Ganancia" value={money(active.profit)} />
            <Text size="xs" c="dimmed" mt={4}>
              {active.sales} venta{active.sales === 1 ? '' : 's'} · {num(active.units)} u · margen {percent(active.margin)}
            </Text>
          </Paper>
        )}
      </Box>
    </Stack>
  );
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <Group gap={6}>
      <Box w={10} h={10} style={{ borderRadius: 2, background: color }} />
      <Text size="xs" c="dimmed">
        {label}
      </Text>
    </Group>
  );
}

function TooltipRow({ color, label, value }: { color?: string; label: string; value: string }) {
  return (
    <Group justify="space-between" gap="md" wrap="nowrap">
      <Group gap={6} wrap="nowrap">
        <Box w={8} h={8} style={{ borderRadius: 2, background: color ?? 'transparent' }} />
        <Text size="xs">{label}</Text>
      </Group>
      <Text size="xs" fw={600}>
        {value}
      </Text>
    </Group>
  );
}
