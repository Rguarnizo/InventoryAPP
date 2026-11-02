from collections import defaultdict
from collections.abc import Callable, Iterable
from datetime import date

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Batch, BatchItem, BatchStatus, MovementType, Product, Sale, SaleItem, StockMovement
from app.schemas import SaleItemIn


def next_sale_code(db: Session, on: date | None = None) -> str:
    prefix = f"V-{(on or date.today()).year}-"
    codes = db.scalars(select(Sale.code).where(Sale.code.like(f"{prefix}%"))).all()
    numbers = [int(c[len(prefix):]) for c in codes if c[len(prefix):].isdigit()]
    return f"{prefix}{(max(numbers, default=0) + 1):04d}"


def default_unit_cost(db: Session, product: Product) -> tuple[float, str]:
    """Costo unitario real del último lote terminado del producto; si no hay, el estimado por receta."""
    stmt = (
        select(BatchItem)
        .join(Batch)
        .where(BatchItem.product_id == product.id, Batch.status == BatchStatus.terminado)
        .order_by(Batch.production_date.desc(), Batch.id.desc())
    )
    for item in db.scalars(stmt):
        if item.unit_cost is not None:
            return item.unit_cost, "lote"
    return product.estimated_cost, "receta"


def _move_stock(db: Session, sale: Sale, sign: int, note: str) -> None:
    for item in sale.items:
        item.product.stock += sign * item.quantity
        db.add(StockMovement(product=item.product, sale_id=sale.id, type=MovementType.venta,
                             quantity=sign * item.quantity, note=note))


def restore_stock(db: Session, sale: Sale) -> None:
    """Devuelve al inventario las unidades de la venta (al editarla o eliminarla)."""
    _move_stock(db, sale, +1, f"Anulación venta {sale.code}")


def set_sale_items(db: Session, sale: Sale, items: list[SaleItemIn], *, force: bool) -> None:
    """Reemplaza los productos de la venta y descuenta su stock.

    Si la venta ya tenía productos, primero se devuelven al inventario.
    """
    products: dict[int, Product] = {}
    for item in items:
        product = db.get(Product, item.product_id)
        if product is None:
            raise HTTPException(404, f"Producto {item.product_id} no encontrado")
        products[product.id] = product

    if sale.items:
        restore_stock(db, sale)

    wanted: dict[int, int] = defaultdict(int)
    for item in items:
        wanted[item.product_id] += item.quantity
    shortages = [
        {"product": products[pid].name, "required": qty, "available": products[pid].stock}
        for pid, qty in wanted.items()
        if products[pid].stock < qty
    ]
    if shortages and not force:
        db.rollback()
        raise HTTPException(409, {"message": "No hay suficiente stock del producto", "shortages": shortages})

    sale.items.clear()
    db.flush()
    for item in items:
        product = products[item.product_id]
        unit_price = item.unit_price if item.unit_price is not None else product.reference_price
        if unit_price is None:
            db.rollback()
            raise HTTPException(400, f"{product.name} no tiene precio de venta; indícalo en la venta")
        unit_cost = item.unit_cost if item.unit_cost is not None else default_unit_cost(db, product)[0]
        sale.items.append(SaleItem(product=product, quantity=item.quantity,
                                   unit_price=unit_price, unit_cost=unit_cost))
    db.flush()
    _move_stock(db, sale, -1, f"Venta {sale.code}")


# --- Resumen ---
class _Acc:
    def __init__(self) -> None:
        self.sales: set[int] = set()
        self.units = 0
        self.revenue = 0.0
        self.cost = 0.0
        self.discount = 0.0

    def add(self, sale: Sale, item: SaleItem) -> None:
        self.sales.add(sale.id)
        self.units += item.quantity
        self.revenue += item.revenue
        self.cost += item.total_cost
        self.discount += sale.discount_share(item)

    def as_dict(self) -> dict:
        profit = self.revenue - self.cost
        return {
            "sales": len(self.sales),
            "units": self.units,
            "revenue": self.revenue,
            "cost": self.cost,
            "profit": profit,
            "discount": self.discount,
            "margin": profit / self.revenue if self.revenue else None,
        }


PERIOD_KEYS: dict[str, Callable[[date], str]] = {
    "day": lambda d: d.isoformat(),
    "month": lambda d: d.strftime("%Y-%m"),
    "year": lambda d: str(d.year),
}


def summarize(sales: Iterable[Sale], group: str) -> dict:
    totals = _Acc()
    periods: dict[str, _Acc] = defaultdict(_Acc)
    products: dict[int, _Acc] = defaultdict(_Acc)
    product_refs: dict[int, Product] = {}
    channels: dict[str | None, _Acc] = defaultdict(_Acc)
    key = PERIOD_KEYS[group]
    for sale in sales:
        for item in sale.items:
            totals.add(sale, item)
            periods[key(sale.sale_date)].add(sale, item)
            products[item.product_id].add(sale, item)
            product_refs[item.product_id] = item.product
            channels[sale.channel or None].add(sale, item)
    return {
        "totals": totals.as_dict(),
        "periods": [{"period": p, **acc.as_dict()} for p, acc in sorted(periods.items())],
        "products": sorted(
            ({"product": product_refs[pid], **acc.as_dict()} for pid, acc in products.items()),
            key=lambda r: r["revenue"], reverse=True,
        ),
        "channels": sorted(
            ({"channel": ch, **acc.as_dict()} for ch, acc in channels.items()),
            key=lambda r: r["revenue"], reverse=True,
        ),
    }
