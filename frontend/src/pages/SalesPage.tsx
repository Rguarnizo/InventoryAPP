import { useState } from 'react';
import {
  Button,
  Card,
  Grid,
  Group,
  SegmentedControl,
  Select,
  SimpleGrid,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { api } from '../api/client';
import type { Page, Product, Sale, SalesSummary } from '../api/types';
import { BatchProducts } from '../components/BatchProducts';
import { Column, DataTable } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import { ProductThumb } from '../components/ProductThumb';
import { periodLabel, SalesChart } from '../components/SalesChart';
import { date, money, num, percent } from '../lib/format';
import { useListState } from '../lib/useListState';

const iso = (d: Date) => d.toLocaleDateString('en-CA');

const PRESETS: Record<string, { label: string; range: () => [string, string] | null }> = {
  month: {
    label: 'Este mes',
    range: () => {
      const now = new Date();
      return [iso(new Date(now.getFullYear(), now.getMonth(), 1)), iso(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
    },
  },
  last_month: {
    label: 'Mes pasado',
    range: () => {
      const now = new Date();
      return [iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), iso(new Date(now.getFullYear(), now.getMonth(), 0))];
    },
  },
  last_90: {
    label: 'Últimos 90 días',
    range: () => {
      const now = new Date();
      return [iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 89)), iso(now)];
    },
  },
  year: {
    label: 'Este año',
    range: () => {
      const y = new Date().getFullYear();
      return [`${y}-01-01`, `${y}-12-31`];
    },
  },
  all: { label: 'Todo', range: () => null },
};

const columns: Column<Sale>[] = [
  { key: 'code', header: 'Venta', sortable: true, render: (s) => <Text size="sm" fw={600} ff="monospace" style={{ whiteSpace: 'nowrap' }}>{s.code}</Text> },
  { key: 'sale_date', header: 'Fecha', sortable: true, render: (s) => <Text size="sm" style={{ whiteSpace: 'nowrap' }}>{date(s.sale_date)}</Text> },
  { key: 'items', header: 'Productos', sortable: true, render: (s) => <BatchProducts items={s.items} /> },
  { key: 'customer', header: 'Cliente', sortable: true, render: (s) => s.customer ?? '—' },
  { key: 'channel', header: 'Canal', sortable: true, render: (s) => s.channel ?? '—' },
  { key: 'units', header: 'Unidades', sortable: true, align: 'right', render: (s) => s.units },
  { key: 'total', header: 'Total', sortable: true, align: 'right', render: (s) => <Text size="sm" style={{ whiteSpace: 'nowrap' }}>{money(s.total)}</Text> },
  { key: 'total_cost', header: 'Costo', sortable: true, align: 'right', hidden: true, render: (s) => money(s.total_cost) },
  {
    key: 'profit',
    header: 'Ganancia',
    sortable: true,
    align: 'right',
    render: (s) => (
      <Text size="sm" fw={600} c={s.profit >= 0 ? 'teal' : 'red'} style={{ whiteSpace: 'nowrap' }}>
        {money(s.profit)}
      </Text>
    ),
  },
  { key: 'margin', header: 'Margen', sortable: true, align: 'right', hidden: true, render: (s) => percent(s.margin) },
];

function Stat({ label, value, hint, color }: { label: string; value: string; hint?: string; color?: string }) {
  return (
    <Card withBorder padding="md">
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
        {label}
      </Text>
      <Text size="xl" fw={700} mt={4} c={color}>
        {value}
      </Text>
      {hint && (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
    </Card>
  );
}

function daysBetween(from: string, to: string) {
  return (new Date(to).getTime() - new Date(from).getTime()) / 86_400_000;
}

export function SalesPage() {
  const navigate = useNavigate();
  const list = useListState({ sort: 'sale_date', order: 'desc' });
  const [chartView, setChartView] = useState<'chart' | 'table'>('chart');
  const [showAllProducts, setShowAllProducts] = useState(false);

  const filters = {
    q: list.filter('q'),
    product_id: list.filter('product_id'),
    channel: list.filter('channel'),
    date_from: list.filter('date_from'),
    date_to: list.filter('date_to'),
  };
  // Rangos cortos se agrupan por día; el resto por mes
  const group =
    filters.date_from && filters.date_to && daysBetween(filters.date_from, filters.date_to) <= 62 ? 'day' : 'month';

  const { data, isFetching } = useQuery({
    queryKey: ['sales', list.query],
    queryFn: () => api.get<Page<Sale>>('/sales', list.query),
    placeholderData: keepPreviousData,
  });
  const summary = useQuery({
    queryKey: ['sales', 'summary', filters, group],
    queryFn: () => api.get<SalesSummary>('/sales/summary', { ...filters, group }),
    placeholderData: keepPreviousData,
  });
  const products = useQuery({
    queryKey: ['products', 'options'],
    queryFn: () => api.get<Page<Product>>('/products', { size: 500, sort: 'name' }),
  });
  const channels = useQuery({ queryKey: ['sales', 'channels'], queryFn: () => api.get<string[]>('/sales/channels') });

  const preset =
    Object.entries(PRESETS).find(([, p]) => {
      const r = p.range();
      return r ? r[0] === filters.date_from && r[1] === filters.date_to : !filters.date_from && !filters.date_to;
    })?.[0] ?? null;
  const applyPreset = (key: string | null) => {
    const r = key ? PRESETS[key].range() : null;
    list.setFilters({ date_from: r?.[0] ?? null, date_to: r?.[1] ?? null });
  };

  const s = summary.data;
  const t = s?.totals;
  const topProducts = s ? (showAllProducts ? s.products : s.products.slice(0, 8)) : [];

  return (
    <>
      <PageHeader
        title="Ventas"
        subtitle="Cada venta descuenta las unidades del stock. La ganancia usa el costo real del último lote del producto (o el de su receta)."
        actions={
          <>
            <Button variant="default" onClick={() => api.download('/export/sales', 'ventas.csv')}>
              Exportar CSV
            </Button>
            <Button component={Link} to="/ventas/nueva" leftSection={<IconPlus size={16} />}>
              Nueva venta
            </Button>
          </>
        }
      />

      <Card withBorder mb="md">
        <Group gap="sm" wrap="wrap">
          <TextInput
            placeholder="Buscar por código, cliente, producto o notas…"
            defaultValue={filters.q}
            onChange={(e) => list.setFilter('q', e.currentTarget.value)}
            style={{ flex: '1 1 200px' }}
          />
          <Select
            placeholder="Producto"
            data={(products.data?.items ?? []).map((p) => ({ value: String(p.id), label: `${p.code} · ${p.name}` }))}
            value={filters.product_id || null}
            onChange={(v) => list.setFilter('product_id', v)}
            searchable
            clearable
            w={200}
          />
          <Select
            placeholder="Canal"
            data={channels.data ?? []}
            value={filters.channel || null}
            onChange={(v) => list.setFilter('channel', v)}
            clearable
            w={140}
          />
          <Select
            placeholder="Periodo"
            data={Object.entries(PRESETS).map(([value, p]) => ({ value, label: p.label }))}
            value={preset}
            onChange={applyPreset}
            allowDeselect={false}
            w={150}
          />
          <TextInput type="date" aria-label="Desde" value={filters.date_from} onChange={(e) => list.setFilter('date_from', e.currentTarget.value)} w={140} />
          <TextInput type="date" aria-label="Hasta" value={filters.date_to} onChange={(e) => list.setFilter('date_to', e.currentTarget.value)} w={140} />
        </Group>
      </Card>

      <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }} mb="md">
        <Stat label="Ingresos" value={money(t?.revenue)} hint={t ? `${num(t.sales)} venta${t.sales === 1 ? '' : 's'}${t.discount ? ` · ${money(t.discount)} en descuentos` : ''}` : undefined} />
        <Stat label="Costo de lo vendido" value={money(t?.cost)} />
        <Stat
          label="Ganancia"
          value={money(t?.profit)}
          hint={t?.margin != null ? `Margen ${percent(t.margin)}` : undefined}
          color={t && t.profit < 0 ? 'red' : 'teal'}
        />
        <Stat label="Unidades vendidas" value={num(t?.units)} hint={t?.sales ? `${num(t.units / t.sales, 1)} por venta` : undefined} />
      </SimpleGrid>

      <Card withBorder mb="md">
        <Group justify="space-between" mb="sm">
          <Title order={5}>Ingresos y ganancia por {group === 'day' ? 'día' : 'mes'}</Title>
          <SegmentedControl
            size="xs"
            value={chartView}
            onChange={(v) => setChartView(v as 'chart' | 'table')}
            data={[
              { value: 'chart', label: 'Gráfico' },
              { value: 'table', label: 'Tabla' },
            ]}
          />
        </Group>
        {!s || s.periods.length === 0 ? (
          <Text c="dimmed" size="sm">
            No hay ventas en este periodo.
          </Text>
        ) : chartView === 'chart' ? (
          <SalesChart periods={s.periods} />
        ) : (
          <Table.ScrollContainer minWidth={520}>
            <Table striped>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Periodo</Table.Th>
                  <Table.Th ta="right">Ventas</Table.Th>
                  <Table.Th ta="right">Unidades</Table.Th>
                  <Table.Th ta="right">Ingresos</Table.Th>
                  <Table.Th ta="right">Costo</Table.Th>
                  <Table.Th ta="right">Ganancia</Table.Th>
                  <Table.Th ta="right">Margen</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {s.periods.map((p) => (
                  <Table.Tr key={p.period}>
                    <Table.Td>{periodLabel(p.period)}</Table.Td>
                    <Table.Td ta="right">{p.sales}</Table.Td>
                    <Table.Td ta="right">{num(p.units)}</Table.Td>
                    <Table.Td ta="right">{money(p.revenue)}</Table.Td>
                    <Table.Td ta="right">{money(p.cost)}</Table.Td>
                    <Table.Td ta="right" c={p.profit < 0 ? 'red' : undefined} fw={600}>{money(p.profit)}</Table.Td>
                    <Table.Td ta="right">{percent(p.margin)}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Card>

      {s && s.products.length > 0 && (
        <Grid mb="md">
          <Grid.Col span={{ base: 12, md: 8 }}>
            <Card withBorder h="100%">
              <Title order={5} mb="sm">
                Qué se ha vendido
              </Title>
              <Table.ScrollContainer minWidth={480}>
                <Table highlightOnHover>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Producto</Table.Th>
                      <Table.Th ta="right">Unidades</Table.Th>
                      <Table.Th ta="right">Ingresos</Table.Th>
                      <Table.Th ta="right">Ganancia</Table.Th>
                      <Table.Th ta="right">Margen</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {topProducts.map((p) => (
                      <Table.Tr key={p.product.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/productos/${p.product.id}`)}>
                        <Table.Td>
                          <Group gap="xs" wrap="nowrap">
                            <ProductThumb url={p.product.thumb_url} type={p.product.type} size={28} />
                            <div>
                              <Text size="sm">{p.product.name}</Text>
                              <Text size="xs" c="dimmed">
                                {p.product.code} · en {p.sales} venta{p.sales === 1 ? '' : 's'}
                              </Text>
                            </div>
                          </Group>
                        </Table.Td>
                        <Table.Td ta="right">{num(p.units)}</Table.Td>
                        <Table.Td ta="right">{money(p.revenue)}</Table.Td>
                        <Table.Td ta="right" fw={600} c={p.profit < 0 ? 'red' : undefined}>{money(p.profit)}</Table.Td>
                        <Table.Td ta="right">{percent(p.margin)}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
              {s.products.length > 8 && (
                <Button variant="subtle" size="xs" mt="xs" onClick={() => setShowAllProducts((v) => !v)}>
                  {showAllProducts ? 'Ver menos' : `Ver los ${s.products.length} productos`}
                </Button>
              )}
            </Card>
          </Grid.Col>
          <Grid.Col span={{ base: 12, md: 4 }}>
            <Card withBorder h="100%">
              <Title order={5} mb="sm">
                Por canal
              </Title>
              <Table>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Canal</Table.Th>
                    <Table.Th ta="right">Ingresos</Table.Th>
                    <Table.Th ta="right">Ganancia</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {s.channels.map((c) => (
                    <Table.Tr key={c.channel ?? ''}>
                      <Table.Td>
                        <Text size="sm">{c.channel ?? 'Sin canal'}</Text>
                        <Text size="xs" c="dimmed">
                          {c.sales} venta{c.sales === 1 ? '' : 's'} · {percent(t?.revenue ? c.revenue / t.revenue : null)}
                        </Text>
                      </Table.Td>
                      <Table.Td ta="right">{money(c.revenue)}</Table.Td>
                      <Table.Td ta="right" fw={600} c={c.profit < 0 ? 'red' : undefined}>{money(c.profit)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Card>
          </Grid.Col>
        </Grid>
      )}

      <Card withBorder>
        <Title order={5} mb="sm">
          Registro de ventas
        </Title>
        <DataTable
          storageKey="sales"
          columns={columns}
          rows={data?.items}
          rowKey={(s) => s.id}
          loading={isFetching}
          sort={list.sort}
          order={list.order}
          onSort={list.setSort}
          page={list.page}
          size={list.size}
          total={data?.total}
          onPage={list.setPage}
          onSize={list.setSize}
          onRowClick={(s) => navigate(`/ventas/${s.id}`)}
          empty="Aún no hay ventas registradas"
        />
      </Card>
    </>
  );
}
