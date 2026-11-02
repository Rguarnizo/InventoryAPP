from datetime import date
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import distinct, or_, select
from sqlalchemy.exc import IntegrityError

from app.deps import CurrentUser, DbSession
from app.models import Product, Sale, SaleItem
from app.schemas import Page, ProductSaleDefaults, SaleIn, SaleOut, SalesSummary
from app.services.listing import paginate
from app.services.sales import default_unit_cost, next_sale_code, restore_stock, set_sale_items, summarize

router = APIRouter(prefix="/sales", tags=["sales"])

SORTABLE = {
    "code": Sale.code,
    "sale_date": Sale.sale_date,
    "customer": Sale.customer,
    "channel": Sale.channel,
    "created_at": Sale.created_at,
}
COMPUTED = {
    "units": lambda s: s.units,
    "total": lambda s: s.total,
    "total_cost": lambda s: s.total_cost,
    "profit": lambda s: s.profit,
    "margin": lambda s: s.margin,
    "items": lambda s: len(s.items),
}


def get_or_404(db, sale_id: int) -> Sale:
    sale = db.get(Sale, sale_id)
    if sale is None:
        raise HTTPException(404, "Venta no encontrada")
    return sale


def _filtered(q: str | None, product_id: int | None, channel: str | None,
              date_from: date | None, date_to: date | None):
    stmt = select(Sale)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(Sale.code.ilike(like), Sale.customer.ilike(like), Sale.notes.ilike(like),
                              Sale.items.any(SaleItem.product.has(Product.name.ilike(like)))))
    if product_id:
        stmt = stmt.where(Sale.items.any(SaleItem.product_id == product_id))
    if channel:
        stmt = stmt.where(Sale.channel == channel)
    if date_from:
        stmt = stmt.where(Sale.sale_date >= date_from)
    if date_to:
        stmt = stmt.where(Sale.sale_date <= date_to)
    return stmt


def _apply(db, sale: Sale, data: SaleIn) -> Sale:
    sale.sale_date = data.sale_date or sale.sale_date or date.today()
    sale.customer = data.customer or None
    sale.channel = (data.channel or "").strip() or None
    sale.discount = data.discount
    sale.notes = data.notes or None
    if data.code:
        sale.code = data.code
    elif not sale.code:
        sale.code = next_sale_code(db, sale.sale_date)
    set_sale_items(db, sale, data.items, force=data.force)
    if sale.discount > sale.subtotal:
        db.rollback()
        raise HTTPException(400, "El descuento no puede superar el subtotal de la venta")
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Ya existe una venta con ese código")
    db.refresh(sale)
    return sale


@router.get("", response_model=Page[SaleOut])
def list_sales(
    db: DbSession,
    _: CurrentUser,
    q: str | None = None,
    product_id: int | None = None,
    channel: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    page: int = Query(1, ge=1),
    size: int = Query(25, ge=1, le=500),
    sort: str | None = "sale_date",
    order: Literal["asc", "desc"] = "desc",
):
    stmt = _filtered(q, product_id, channel, date_from, date_to)
    return paginate(db, stmt, page=page, size=size, sort=sort, order=order,
                    sql_columns=SORTABLE, computed=COMPUTED, tiebreaker=Sale.id)


@router.get("/summary", response_model=SalesSummary)
def sales_summary(
    db: DbSession,
    _: CurrentUser,
    q: str | None = None,
    product_id: int | None = None,
    channel: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    group: Literal["day", "month", "year"] = "month",
):
    """Totales de ingresos, costos y ganancia, por periodo, por producto y por canal."""
    sales = db.scalars(_filtered(q, product_id, channel, date_from, date_to)).unique().all()
    return {"date_from": date_from, "date_to": date_to, "group": group, **summarize(sales, group)}


@router.get("/channels", response_model=list[str])
def list_channels(db: DbSession, _: CurrentUser):
    stmt = select(distinct(Sale.channel)).where(Sale.channel.is_not(None)).order_by(Sale.channel)
    return db.scalars(stmt).all()


@router.get("/next-code", response_model=str)
def get_next_code(db: DbSession, _: CurrentUser):
    return next_sale_code(db)


@router.get("/defaults/{product_id}", response_model=ProductSaleDefaults)
def product_defaults(product_id: int, db: DbSession, _: CurrentUser):
    """Precio y costo unitario que se propondrán al vender este producto."""
    product = db.get(Product, product_id)
    if product is None:
        raise HTTPException(404, "Producto no encontrado")
    cost, source = default_unit_cost(db, product)
    return ProductSaleDefaults(product_id=product.id, unit_price=product.reference_price,
                               unit_cost=cost, cost_source=source, stock=product.stock)


@router.post("", response_model=SaleOut, status_code=201)
def create_sale(data: SaleIn, db: DbSession, _: CurrentUser):
    sale = Sale()
    db.add(sale)
    return _apply(db, sale, data)


@router.get("/{sale_id}", response_model=SaleOut)
def get_sale(sale_id: int, db: DbSession, _: CurrentUser):
    return get_or_404(db, sale_id)


@router.put("/{sale_id}", response_model=SaleOut)
def update_sale(sale_id: int, data: SaleIn, db: DbSession, _: CurrentUser):
    """Reemplaza la venta: devuelve al stock lo vendido antes y descuenta lo nuevo."""
    return _apply(db, get_or_404(db, sale_id), data)


@router.delete("/{sale_id}", status_code=204)
def delete_sale(sale_id: int, db: DbSession, _: CurrentUser):
    """Elimina la venta y devuelve sus unidades al inventario."""
    sale = get_or_404(db, sale_id)
    restore_stock(db, sale)
    db.delete(sale)
    db.commit()
