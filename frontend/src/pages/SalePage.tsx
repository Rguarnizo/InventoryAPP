import { useEffect, useState } from 'react';
import {
  ActionIcon,
  Anchor,
  Autocomplete,
  Button,
  Card,
  Divider,
  Grid,
  Group,
  List,
  Loader,
  NumberInput,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Textarea,
  Title,
  Tooltip,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconArrowLeft, IconPlus, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError } from '../api/client';
import type { Page, Product, ProductSaleDefaults, Sale, SaleInput } from '../api/types';
import { PageHeader } from '../components/PageHeader';
import { ProductThumb } from '../components/ProductThumb';
import { money, percent } from '../lib/format';
import { notifyError, notifyOk } from '../lib/notify';

const today = () => new Date().toLocaleDateString('en-CA');

interface Row {
  key: string;
  product_id: number | null;
  quantity: number;
  unit_price: number | null;
  unit_cost: number | null;
  cost_source?: 'lote' | 'receta' | 'venta';
}

let counter = 0;
const newRow = (product_id: number | null = null): Row => ({
  key: `row-${++counter}`,
  product_id,
  quantity: 1,
  unit_price: null,
  unit_cost: null,
});

interface Shortage {
  product: string;
  required: number;
  available: number;
}

const COST_SOURCE = {
  lote: 'Costo real del último lote terminado',
  receta: 'Costo estimado por la receta (aún no hay lotes terminados)',
  venta: 'Costo registrado en esta venta',
};

function MoneyInput({ value, onChange, label }: { value: number | null; onChange: (v: number | null) => void; label: string }) {
  return (
    <NumberInput
      value={value ?? ''}
      onChange={(v) => onChange(v === '' ? null : Number(v))}
      min={0}
      thousandSeparator="."
      decimalSeparator=","
      prefix="$ "
      allowDecimal={false}
      aria-label={label}
    />
  );
}

export function SalePage() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const initialProduct = params.get('product');

  const [rows, setRows] = useState<Row[]>(() => [newRow(initialProduct ? Number(initialProduct) : null)]);
  const [saleDate, setSaleDate] = useState(today());
  const [code, setCode] = useState('');
  const [customer, setCustomer] = useState('');
  const [channel, setChannel] = useState('');
  const [discount, setDiscount] = useState<number>(0);
  const [notes, setNotes] = useState('');

  const sale = useQuery({ queryKey: ['sales', Number(id)], queryFn: () => api.get<Sale>(`/sales/${id}`), enabled: !isNew });
  const products = useQuery({
    queryKey: ['products', 'options'],
    queryFn: () => api.get<Page<Product>>('/products', { size: 500, sort: 'name' }),
  });
  const channels = useQuery({ queryKey: ['sales', 'channels'], queryFn: () => api.get<string[]>('/sales/channels') });
  const nextCode = useQuery({ queryKey: ['sales', 'next-code'], queryFn: () => api.get<string>('/sales/next-code'), enabled: isNew });

  useEffect(() => {
    const s = sale.data;
    if (!s) return;
    setSaleDate(s.sale_date);
    setCode(s.code);
    setCustomer(s.customer ?? '');
    setChannel(s.channel ?? '');
    setDiscount(s.discount);
    setNotes(s.notes ?? '');
    setRows(
      s.items.map((i) => ({
        ...newRow(i.product.id),
        quantity: i.quantity,
        unit_price: i.unit_price,
        unit_cost: i.unit_cost,
        cost_source: 'venta',
      })),
    );
  }, [sale.data]);

  // Precio y costo sugeridos al elegir un producto
  const fillDefaults = async (key: string, productId: number) => {
    try {
      const d = await api.get<ProductSaleDefaults>(`/sales/defaults/${productId}`);
      setRows((current) =>
        current.map((r) =>
          r.key === key && r.product_id === productId
            ? { ...r, unit_price: d.unit_price, unit_cost: d.unit_cost, cost_source: d.cost_source }
            : r,
        ),
      );
    } catch (e) {
      notifyError(e);
    }
  };

  useEffect(() => {
    // Producto que viene en la URL (?product=…)
    const first = rows[0];
    if (isNew && first?.product_id && first.unit_price === null && first.unit_cost === null) fillDefaults(first.key, first.product_id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = (key: string, change: Partial<Row>) => setRows((current) => current.map((r) => (r.key === key ? { ...r, ...change } : r)));

  const productById = new Map((products.data?.items ?? []).map((p) => [p.id, p]));
  // Al editar, lo que ya estaba en esta venta vuelve al stock antes de descontar lo nuevo
  const alreadySold = new Map<number, number>();
  for (const i of sale.data?.items ?? []) alreadySold.set(i.product.id, (alreadySold.get(i.product.id) ?? 0) + i.quantity);
  const wanted = new Map<number, number>();
  for (const r of rows) if (r.product_id) wanted.set(r.product_id, (wanted.get(r.product_id) ?? 0) + r.quantity);
  const available = (pid: number) => (productById.get(pid)?.stock ?? 0) + (alreadySold.get(pid) ?? 0);

  const complete = rows.filter((r) => r.product_id && r.quantity > 0);
  const subtotal = complete.reduce((s, r) => s + r.quantity * (r.unit_price ?? 0), 0);
  const cost = complete.reduce((s, r) => s + r.quantity * (r.unit_cost ?? 0), 0);
  const total = subtotal - (discount || 0);
  const profit = total - cost;
  const missingPrice = complete.some((r) => r.unit_price === null);

  const payload = (force = false): SaleInput => ({
    code: code || null,
    sale_date: saleDate || null,
    customer: customer || null,
    channel: channel || null,
    discount: discount || 0,
    notes: notes || null,
    items: complete.map((r) => ({ product_id: r.product_id!, quantity: r.quantity, unit_price: r.unit_price, unit_cost: r.unit_cost })),
    force,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['sales'] });
    queryClient.invalidateQueries({ queryKey: ['products'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const save = useMutation({
    mutationFn: (force: boolean) =>
      isNew ? api.post<Sale>('/sales', payload(force)) : api.put<Sale>(`/sales/${id}`, payload(force)),
    onSuccess: (s) => {
      invalidate();
      notifyOk(isNew ? `Venta ${s.code} registrada` : `Venta ${s.code} actualizada`);
      navigate(isNew ? '/ventas' : `/ventas/${s.id}`);
    },
    onError: (error) => {
      const detail = error instanceof ApiError ? (error.detail as { shortages?: Shortage[] }) : null;
      if (error instanceof ApiError && error.status === 409 && detail?.shortages) {
        modals.openConfirmModal({
          title: 'No hay suficiente stock',
          children: (
            <>
              <List size="sm" mb="sm">
                {detail.shortages.map((s) => (
                  <List.Item key={s.product}>
                    <b>{s.product}</b>: vendes {s.required}, hay {s.available}
                  </List.Item>
                ))}
              </List>
              <Text size="sm">
                Puedes registrarla de todas formas (el stock quedará negativo) y luego terminar el lote o ajustar el stock.
              </Text>
            </>
          ),
          labels: { confirm: 'Registrar de todas formas', cancel: 'Cancelar' },
          confirmProps: { color: 'orange' },
          onConfirm: () => save.mutate(true),
        });
      } else {
        notifyError(error);
      }
    },
  });

  const remove = useMutation({
    mutationFn: () => api.delete(`/sales/${id}`),
    onSuccess: () => {
      invalidate();
      notifyOk('Venta eliminada; las unidades volvieron al stock');
      navigate('/ventas');
    },
    onError: notifyError,
  });

  const confirmRemove = () =>
    modals.openConfirmModal({
      title: `Eliminar la venta ${sale.data?.code}`,
      children: <Text size="sm">Las unidades vendidas volverán al stock de cada producto.</Text>,
      labels: { confirm: 'Eliminar', cancel: 'Cancelar' },
      confirmProps: { color: 'red' },
      onConfirm: () => remove.mutate(),
    });

  if (!isNew && sale.isLoading) return <Loader />;

  const options = (products.data?.items ?? [])
    .filter((p) => p.active || rows.some((r) => r.product_id === p.id))
    .map((p) => ({ value: String(p.id), label: `${p.code} · ${p.name}` }));

  return (
    <>
      <Anchor component={Link} to="/ventas" size="sm">
        <Group gap={4}>
          <IconArrowLeft size={14} /> Ventas
        </Group>
      </Anchor>
      <PageHeader
        title={isNew ? 'Nueva venta' : `Venta ${sale.data?.code ?? ''}`}
        actions={
          !isNew && (
            <Button variant="subtle" color="red" leftSection={<IconTrash size={16} />} onClick={confirmRemove} loading={remove.isPending}>
              Eliminar
            </Button>
          )
        }
      />
      <Grid>
        <Grid.Col span={{ base: 12, md: 4 }}>
          <Card withBorder>
            <Stack>
              <TextInput label="Fecha" type="date" value={saleDate} onChange={(e) => setSaleDate(e.currentTarget.value)} />
              <TextInput
                label="Código"
                placeholder={nextCode.data ?? 'Automático'}
                description={isNew ? 'Déjalo vacío para usar el consecutivo' : undefined}
                value={code}
                onChange={(e) => setCode(e.currentTarget.value)}
              />
              <TextInput label="Cliente" value={customer} onChange={(e) => setCustomer(e.currentTarget.value)} placeholder="Opcional" />
              <Autocomplete
                label="Canal"
                description="Dónde se vendió: feria, Instagram, tienda…"
                data={channels.data ?? []}
                value={channel}
                onChange={setChannel}
                placeholder="Opcional"
              />
              <Textarea label="Notas" value={notes} onChange={(e) => setNotes(e.currentTarget.value)} autosize minRows={2} />
            </Stack>
          </Card>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 8 }}>
          <Stack>
            <Card withBorder>
              <Title order={5} mb="xs">
                Productos vendidos
              </Title>
              <Table.ScrollContainer minWidth={700}>
                <Table>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Producto</Table.Th>
                      <Table.Th w={80}>Unidades</Table.Th>
                      <Table.Th w={120}>Precio c/u</Table.Th>
                      <Table.Th w={115}>Costo c/u</Table.Th>
                      <Table.Th ta="right" w={95}>
                        Subtotal
                      </Table.Th>
                      <Table.Th w={40} />
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((r) => {
                      const product = r.product_id ? productById.get(r.product_id) : undefined;
                      const stock = r.product_id ? available(r.product_id) : null;
                      const short = r.product_id !== null && stock !== null && (wanted.get(r.product_id) ?? 0) > stock;
                      return (
                        <Table.Tr key={r.key}>
                          <Table.Td>
                            <Group gap="xs" wrap="nowrap" align="flex-start">
                              {product && <ProductThumb url={product.thumb_url} type={product.type} size={36} />}
                              <Stack gap={2} style={{ flex: 1, minWidth: 190 }}>
                                <Select
                                  data={options}
                                  value={r.product_id ? String(r.product_id) : null}
                                  onChange={(v) => {
                                    const pid = v ? Number(v) : null;
                                    update(r.key, { product_id: pid, unit_price: null, unit_cost: null, cost_source: undefined });
                                    if (pid) fillDefaults(r.key, pid);
                                  }}
                                  searchable
                                  comboboxProps={{ width: 340, position: 'bottom-start' }}
                                  placeholder="Elegir producto…"
                                  aria-label="Producto"
                                />
                                {stock !== null && (
                                  <Text size="xs" c={short ? 'orange' : 'dimmed'}>
                                    {stock} en stock{short ? ' · no alcanza' : ''}
                                  </Text>
                                )}
                              </Stack>
                            </Group>
                          </Table.Td>
                          <Table.Td style={{ verticalAlign: 'top' }}>
                            <NumberInput
                              value={r.quantity}
                              onChange={(v) => update(r.key, { quantity: Number(v) || 0 })}
                              min={1}
                              allowDecimal={false}
                              aria-label="Unidades"
                            />
                          </Table.Td>
                          <Table.Td style={{ verticalAlign: 'top' }}>
                            <MoneyInput label="Precio c/u" value={r.unit_price} onChange={(v) => update(r.key, { unit_price: v })} />
                            {product && (product.min_price || product.max_price) ? (
                              <Text size="xs" c="dimmed">
                                {money(product.min_price)} – {money(product.max_price)}
                              </Text>
                            ) : null}
                          </Table.Td>
                          <Table.Td style={{ verticalAlign: 'top' }}>
                            <Tooltip label={r.cost_source ? COST_SOURCE[r.cost_source] : ''} disabled={!r.cost_source} multiline maw={240}>
                              <div>
                                <MoneyInput label="Costo c/u" value={r.unit_cost} onChange={(v) => update(r.key, { unit_cost: v })} />
                              </div>
                            </Tooltip>
                            {r.cost_source && r.cost_source !== 'venta' && (
                              <Text size="xs" c="dimmed">
                                {r.cost_source === 'lote' ? 'del último lote' : 'por receta'}
                              </Text>
                            )}
                          </Table.Td>
                          <Table.Td ta="right" style={{ verticalAlign: 'top', paddingTop: 14 }}>
                            {r.unit_price !== null ? money(r.quantity * r.unit_price) : '—'}
                          </Table.Td>
                          <Table.Td style={{ verticalAlign: 'top' }}>
                            <ActionIcon
                              color="red"
                              variant="subtle"
                              mt={4}
                              disabled={rows.length === 1}
                              onClick={() => setRows(rows.filter((x) => x.key !== r.key))}
                              aria-label="Quitar producto"
                            >
                              <IconTrash size={16} />
                            </ActionIcon>
                          </Table.Td>
                        </Table.Tr>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
              <Button variant="light" size="xs" mt="xs" leftSection={<IconPlus size={14} />} onClick={() => setRows([...rows, newRow()])}>
                Agregar producto
              </Button>
            </Card>

            <Card withBorder>
              <Stack gap={6}>
                <Group justify="space-between">
                  <Text size="sm">Subtotal</Text>
                  <Text size="sm">{money(subtotal)}</Text>
                </Group>
                <Group justify="space-between">
                  <Text size="sm">Descuento</Text>
                  <div style={{ width: 160 }}>
                    <MoneyInput label="Descuento" value={discount} onChange={(v) => setDiscount(v ?? 0)} />
                  </div>
                </Group>
                <Group justify="space-between">
                  <Text fw={600}>Total cobrado</Text>
                  <Text fw={600}>{money(total)}</Text>
                </Group>
                <Divider my={4} />
                <Group justify="space-between">
                  <Text size="sm" c="dimmed">
                    Costo de lo vendido
                  </Text>
                  <Text size="sm" c="dimmed">
                    {money(cost)}
                  </Text>
                </Group>
                <Group justify="space-between" align="baseline">
                  <Text fw={600}>Ganancia</Text>
                  <Text fw={700} size="xl" c={profit >= 0 ? 'teal' : 'red'}>
                    {money(profit)}
                  </Text>
                </Group>
                {total > 0 && (
                  <Group justify="space-between">
                    <Text size="sm" c="dimmed">
                      Margen
                    </Text>
                    <Text size="sm" c="dimmed">
                      {percent(profit / total)}
                    </Text>
                  </Group>
                )}
                {discount > subtotal && (
                  <Text size="xs" c="red">
                    El descuento supera el subtotal.
                  </Text>
                )}
              </Stack>
            </Card>

            <Group justify="flex-end">
              {missingPrice && (
                <Text size="sm" c="orange">
                  Indica el precio de cada producto.
                </Text>
              )}
              <Button
                onClick={() => save.mutate(false)}
                loading={save.isPending}
                disabled={complete.length === 0 || missingPrice || discount > subtotal}
              >
                {isNew ? 'Registrar venta' : 'Guardar cambios'}
              </Button>
            </Group>
          </Stack>
        </Grid.Col>
      </Grid>
    </>
  );
}
