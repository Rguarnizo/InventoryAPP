import io

import pytest
from PIL import Image


def find(client, path, **params):
    return client.get(path, params={"size": 500, **params}).json()["items"]


def product_by_name(client, name):
    return next(p for p in find(client, "/api/products") if p["name"] == name)


def material_by_name(client, name):
    return next(m for m in find(client, "/api/materials") if m["name"] == name)


def test_requires_auth(client):
    del client.headers["Authorization"]
    assert client.get("/api/products").status_code == 401
    assert client.post("/api/auth/login", data={"username": "admin", "password": "mal"}).status_code == 401


def test_seed_costs_match_spreadsheet(seeded):
    products = find(seeded, "/api/products")
    assert len(products) == 58
    manos = product_by_name(seeded, "Manos")
    assert manos["weight_g"] == 940
    assert manos["estimated_cost"] == pytest.approx(1134, abs=1)
    luna_velas = product_by_name(seeded, "Luna Velas")
    assert luna_velas["estimated_cost"] == pytest.approx(4800)
    assert material_by_name(seeded, "Cemento Blanco")["unit_cost"] == pytest.approx(1.676)


def test_sorting_and_search(seeded):
    by_cost = find(seeded, "/api/products", sort="estimated_cost", order="desc")
    costs = [p["estimated_cost"] for p in by_cost]
    assert costs == sorted(costs, reverse=True)
    by_name = [p["name"] for p in find(seeded, "/api/products", sort="name")]
    assert by_name == sorted(by_name)
    assert {p["name"] for p in find(seeded, "/api/products", q="halloween")} >= {"Cuenco Fantasma Halloween"}
    page = seeded.get("/api/products", params={"size": 10, "page": 2}).json()
    assert page["total"] == 58 and len(page["items"]) == 10
    assert seeded.get("/api/products", params={"sort": "password"}).status_code == 400


def test_cost_preview_with_other_wax(seeded):
    luna = seeded.get(f"/api/products/{product_by_name(seeded, 'Luna Velas')['id']}").json()
    palm = next(m for m in seeded.get("/api/mixtures").json() if m["name"] == "Cera de palma")
    res = seeded.post(f"/api/products/{luna['id']}/cost",
                      json={"quantity": 2, "mixture_overrides": {str(luna["components"][0]["id"]): palm["id"]}})
    assert res.status_code == 200
    assert res.json()["total"] == pytest.approx(2 * 160 * 22)


def buy(client, name, amount):
    m = material_by_name(client, name)
    assert client.post(f"/api/materials/{m['id']}/adjust", json={"type": "compra", "quantity": amount}).status_code == 200


def test_batch_lifecycle(seeded):
    luna = product_by_name(seeded, "Luna")
    res = seeded.post("/api/batches", json={"items": [{"product_id": luna["id"], "planned_quantity": 10}]})
    assert res.status_code == 201, res.text
    batch = res.json()
    assert batch["code"].startswith("LN-") and batch["status"] == "planificado"
    qty = {m["material"]["name"]: m["quantity"] for m in batch["materials"]}
    assert qty["Cemento Blanco"] == pytest.approx(3350)
    assert qty["Marmolina"] == pytest.approx(1005)
    assert qty["Arena Silica"] == pytest.approx(2345)

    # Sin stock de materia prima → 409, a menos que se fuerce
    res = seeded.post(f"/api/batches/{batch['id']}/status", json={"status": "en_proceso"})
    assert res.status_code == 409
    assert len(res.json()["detail"]["shortages"]) == 3

    for name, amount in (("Cemento Blanco", 25000), ("Marmolina", 45000), ("Arena Silica", 40000)):
        buy(seeded, name, amount)

    res = seeded.post(f"/api/batches/{batch['id']}/status", json={"status": "en_proceso"})
    assert res.status_code == 200, res.text
    assert material_by_name(seeded, "Cemento Blanco")["stock"] == pytest.approx(25000 - 3350)
    # No se pueden editar materiales ni productos ya descontados
    assert seeded.put(f"/api/batches/{batch['id']}", json={"materials": []}).status_code == 409

    item_id = batch["items"][0]["id"]
    res = seeded.post(f"/api/batches/{batch['id']}/status", json={
        "status": "terminado", "results": [{"item_id": item_id, "produced_quantity": 10, "defective_quantity": 2}]})
    done = res.json()
    item = done["items"][0]
    assert item["good_quantity"] == 8
    assert done["total_cost"] == pytest.approx(670 * 10 * 1.20675, rel=1e-4)
    assert item["allocated_cost"] == pytest.approx(done["total_cost"])
    assert item["unit_cost"] == pytest.approx(done["total_cost"] / 8)
    assert product_by_name(seeded, "Luna")["stock"] == 8

    # Cancelar revierte todo
    res = seeded.post(f"/api/batches/{batch['id']}/status", json={"status": "cancelado"})
    assert res.status_code == 200
    assert product_by_name(seeded, "Luna")["stock"] == 0
    assert material_by_name(seeded, "Cemento Blanco")["stock"] == pytest.approx(25000)

    # Transición inválida
    assert seeded.post(f"/api/batches/{batch['id']}/status", json={"status": "terminado"}).status_code == 409
    assert seeded.delete(f"/api/batches/{batch['id']}").status_code == 204


def test_batch_with_several_products(seeded):
    manos = product_by_name(seeded, "Manos")          # concreto 940 g
    luna = product_by_name(seeded, "Luna")            # concreto 670 g
    vela = product_by_name(seeded, "Luna Velas")      # cera 160 g
    vela_detail = seeded.get(f"/api/products/{vela['id']}").json()
    palm = next(m for m in seeded.get("/api/mixtures").json() if m["name"] == "Cera de palma")
    items = [
        {"product_id": manos["id"], "planned_quantity": 2},
        {"product_id": luna["id"], "planned_quantity": 3},
        {"product_id": vela["id"], "planned_quantity": 5,
         "mixture_overrides": {str(vela_detail["components"][0]["id"]): palm["id"]}},
    ]
    preview = seeded.post("/api/batches/preview", json={"items": items}).json()
    qty = {line["material"]["name"]: line["quantity"] for line in preview["lines"]}
    assert qty["Cemento Blanco"] == pytest.approx((2 * 940 + 3 * 670) / 2)  # mismo material sumado
    assert qty["Cera de palma"] == pytest.approx(5 * 160)
    assert "Cera de Soya" not in qty

    res = seeded.post("/api/batches", json={"items": items})
    assert res.status_code == 201, res.text
    batch = res.json()
    assert len(batch["items"]) == 3 and batch["planned_quantity"] == 10
    assert [i["estimated_unit_cost"] for i in batch["items"]] == pytest.approx(
        [940 * 1.20675, 670 * 1.20675, 160 * 22], rel=1e-4)

    # Se reparte el costo real según el costo estimado de cada producto
    by_id = {i["product"]["id"]: i for i in batch["items"]}
    res = seeded.post(f"/api/batches/{batch['id']}/status", json={
        "status": "terminado", "force": True,
        "results": [{"item_id": by_id[vela["id"]]["id"], "produced_quantity": 5, "defective_quantity": 1}]})
    assert res.status_code == 200, res.text
    done = res.json()
    assert sum(i["allocated_cost"] for i in done["items"]) == pytest.approx(done["total_cost"])
    vela_item = next(i for i in done["items"] if i["product"]["id"] == vela["id"])
    assert vela_item["allocated_cost"] == pytest.approx(5 * 160 * 22, rel=1e-4)
    assert vela_item["unit_cost"] == pytest.approx(5 * 160 * 22 / 4, rel=1e-4)
    assert product_by_name(seeded, "Manos")["stock"] == 2
    assert product_by_name(seeded, "Luna Velas")["stock"] == 4

    # Historial y filtro por producto
    assert [b["code"] for b in seeded.get(f"/api/products/{luna['id']}/batches").json()] == [batch["code"]]
    assert len(find(seeded, "/api/batches", product_id=manos["id"])) == 1
    assert len(find(seeded, "/api/batches", q="Luna Velas")) == 1
    assert "Luna Velas" in seeded.get("/api/export/batches").text


def test_batch_expected_profit(seeded):
    manos = product_by_name(seeded, "Manos")              # mín. 20.000, máx. 30.000
    bandeja = product_by_name(seeded, "Bandeja Grande")   # sin precios ni receta
    detail = seeded.get(f"/api/products/{manos['id']}").json()
    seeded.put(f"/api/products/{manos['id']}", json={**{k: detail[k] for k in (
        "code", "name", "type", "category", "description", "can_be_candle", "water_weight_ml", "mold_price",
        "mold_count", "min_price", "max_price", "active")}, "sale_price": 25000})
    batch = seeded.post("/api/batches", json={"items": [{"product_id": manos["id"], "planned_quantity": 4},
                                                         {"product_id": bandeja["id"], "planned_quantity": 1}]}).json()
    cost = batch["total_cost"]
    assert batch["expected_revenue"] == pytest.approx(4 * 25000)   # usa el precio de venta
    assert batch["expected_revenue_min"] == pytest.approx(4 * 20000)
    assert batch["expected_revenue_max"] == pytest.approx(4 * 30000)
    assert batch["expected_profit"] == pytest.approx(4 * 25000 - cost)
    assert batch["expected_profit_min"] == pytest.approx(4 * 20000 - cost)
    assert batch["items_without_price"] == 1
    item = next(i for i in batch["items"] if i["product"]["id"] == manos["id"])
    assert item["expected_profit"] == pytest.approx(4 * 25000 - item["allocated_cost"])

    # Al terminar se cuentan solo las unidades buenas
    res = seeded.post(f"/api/batches/{batch['id']}/status", json={
        "status": "terminado", "force": True,
        "results": [{"item_id": item["id"], "produced_quantity": 4, "defective_quantity": 1}]}).json()
    assert res["expected_revenue"] == pytest.approx(3 * 25000)
    by_profit = find(seeded, "/api/batches", sort="expected_profit", order="desc")
    assert by_profit[0]["id"] == batch["id"]


def test_edit_batch_items(seeded):
    luna = product_by_name(seeded, "Luna")
    manos = product_by_name(seeded, "Manos")
    batch = seeded.post("/api/batches", json={"items": [{"product_id": luna["id"], "planned_quantity": 1}]}).json()
    res = seeded.put(f"/api/batches/{batch['id']}", json={
        "items": [{"product_id": luna["id"], "planned_quantity": 4}, {"product_id": manos["id"], "planned_quantity": 1}]})
    assert res.status_code == 200, res.text
    assert [i["planned_quantity"] for i in res.json()["items"]] == [4, 1]
    assert seeded.put(f"/api/batches/{batch['id']}", json={"items": []}).status_code == 400
    assert seeded.post("/api/batches", json={"items": []}).status_code == 422


def test_batch_force_and_custom_materials(seeded):
    vela = product_by_name(seeded, "Vela Ondas")
    soya = material_by_name(seeded, "Cera de Soya")
    mecha = material_by_name(seeded, "Mecha Madera Delgada")
    res = seeded.post("/api/batches", json={
        "items": [{"product_id": vela["id"], "planned_quantity": 3}], "code": "MI-LOTE",
        "materials": [{"material_id": soya["id"], "quantity": 520}, {"material_id": mecha["id"], "quantity": 3}],
    })
    assert res.status_code == 201
    batch = res.json()
    res = seeded.post(f"/api/batches/{batch['id']}/status", json={"status": "terminado", "force": True})
    assert res.status_code == 200
    assert material_by_name(seeded, "Cera de Soya")["stock"] == pytest.approx(-520)
    assert res.json()["total_cost"] == pytest.approx(520 * 30 + 3 * 180)
    assert seeded.post("/api/batches", json={"items": [{"product_id": vela["id"], "planned_quantity": 1}],
                                             "code": "MI-LOTE"}).status_code == 409


def test_product_crud_and_photo(client):
    m = client.post("/api/materials", json={"name": "Yeso", "unit": "g", "package_quantity": 1000,
                                            "package_price": 5000, "stock": 2000}).json()
    mix = client.post("/api/mixtures", json={"name": "Yeso puro", "type": "otro",
                                             "components": [{"material_id": m["id"], "proportion": 1}]}).json()
    assert mix["cost_per_unit"] == pytest.approx(5)
    res = client.post("/api/products", json={
        "code": "X1", "name": "Prueba", "type": "otro", "sale_price": 10000,
        "components": [{"mixture_id": mix["id"], "quantity": 200}],
    })
    assert res.status_code == 201, res.text
    product = res.json()
    assert product["estimated_cost"] == pytest.approx(1000)
    assert product["margin"] == pytest.approx(0.9)
    assert client.post("/api/products", json={"code": "X1", "name": "Otra"}).status_code == 409

    buf = io.BytesIO()
    Image.new("RGB", (800, 600), "red").save(buf, "PNG")
    res = client.post(f"/api/products/{product['id']}/photo", files={"file": ("a.png", buf.getvalue(), "image/png")})
    assert res.status_code == 200
    assert client.get(res.json()["thumb_url"]).status_code == 200
    bad = client.post(f"/api/products/{product['id']}/photo", files={"file": ("a.png", b"nope", "image/png")})
    assert bad.status_code == 400

    assert client.delete(f"/api/materials/{m['id']}").status_code == 409
    assert client.delete(f"/api/products/{product['id']}").status_code == 204


def test_csv_round_trip(seeded):
    res = seeded.get("/api/export/products")
    assert res.status_code == 200 and "Manos" in res.text
    csv_text = "code;name;type;sale_price;stock\nC07;Manos;concreto;$25.000;4\nZ9;Nuevo;vela;12000;\n;sin código;;;\n"
    res = seeded.post("/api/import/products", files={"file": ("p.csv", csv_text.encode(), "text/csv")})
    body = res.json()
    assert body["created"] == 1 and body["updated"] == 1 and len(body["errors"]) == 1
    manos = product_by_name(seeded, "Manos")
    assert manos["sale_price"] == 25000 and manos["stock"] == 4


def test_dashboard(seeded):
    data = seeded.get("/api/dashboard").json()
    assert data["products"] == 58 and data["currency"] == "COP"
    assert data["molds_investment"] > 0


def set_stock(client, product, stock):
    res = client.post(f"/api/products/{product['id']}/adjust", json={"type": "ajuste", "quantity": stock - product["stock"]})
    assert res.status_code == 200, res.text
    return res.json()


def test_sale_lifecycle(seeded):
    luna = set_stock(seeded, product_by_name(seeded, "Luna"), 5)
    manos = set_stock(seeded, product_by_name(seeded, "Manos"), 2)

    # Sin stock suficiente → 409 con el detalle, a menos que se fuerce
    res = seeded.post("/api/sales", json={"items": [{"product_id": manos["id"], "quantity": 3}]})
    assert res.status_code == 409
    assert res.json()["detail"]["shortages"][0]["available"] == 2

    defaults = seeded.get(f"/api/sales/defaults/{luna['id']}").json()
    assert defaults["cost_source"] == "receta"
    assert defaults["unit_cost"] == pytest.approx(luna["estimated_cost"])

    res = seeded.post("/api/sales", json={
        "sale_date": "2026-10-15", "customer": "Ana", "channel": "Feria", "discount": 1000,
        "items": [{"product_id": luna["id"], "quantity": 2, "unit_price": 10000},
                  {"product_id": manos["id"], "quantity": 1, "unit_price": 5000, "unit_cost": 1500}],
    })
    assert res.status_code == 201, res.text
    sale = res.json()
    assert sale["code"] == "V-2026-0001"
    assert sale["subtotal"] == 25000 and sale["total"] == 24000
    assert sale["total_cost"] == pytest.approx(2 * luna["estimated_cost"] + 1500)
    assert sale["profit"] == pytest.approx(24000 - sale["total_cost"])
    # El descuento se reparte proporcional al subtotal
    assert sale["items"][0]["revenue"] == pytest.approx(20000 - 800)
    assert seeded.get(f"/api/products/{luna['id']}").json()["stock"] == 3
    assert seeded.get(f"/api/products/{manos['id']}").json()["stock"] == 1
    moves = seeded.get(f"/api/products/{luna['id']}/movements").json()
    assert moves[0]["type"] == "venta" and moves[0]["quantity"] == -2 and moves[0]["sale_id"] == sale["id"]

    # Editar devuelve lo anterior y descuenta lo nuevo; el precio por defecto es el de referencia
    res = seeded.put(f"/api/sales/{sale['id']}", json={
        "sale_date": "2026-10-15", "channel": "Feria",
        "items": [{"product_id": luna["id"], "quantity": 5}],
    })
    assert res.status_code == 200, res.text
    assert res.json()["items"][0]["unit_price"] == (luna["sale_price"] or luna["min_price"])
    assert seeded.get(f"/api/products/{luna['id']}").json()["stock"] == 0
    assert seeded.get(f"/api/products/{manos['id']}").json()["stock"] == 2

    # Una edición rechazada no toca el stock
    res = seeded.put(f"/api/sales/{sale['id']}", json={"items": [{"product_id": luna["id"], "quantity": 6}]})
    assert res.status_code == 409
    assert seeded.get(f"/api/products/{luna['id']}").json()["stock"] == 0

    # El descuento no puede superar el subtotal
    res = seeded.put(f"/api/sales/{sale['id']}", json={"discount": 10**9, "items": [{"product_id": luna["id"], "quantity": 1}]})
    assert res.status_code == 400
    assert seeded.get(f"/api/products/{luna['id']}").json()["stock"] == 0

    # Un producto con ventas no se puede eliminar
    assert seeded.delete(f"/api/products/{luna['id']}").status_code == 409

    assert seeded.delete(f"/api/sales/{sale['id']}").status_code == 204
    assert seeded.get(f"/api/products/{luna['id']}").json()["stock"] == 5
    assert seeded.get("/api/sales").json()["total"] == 0


def test_sale_cost_from_finished_batch(seeded):
    luna = product_by_name(seeded, "Luna")
    for name, amount in (("Cemento Blanco", 25000), ("Marmolina", 45000), ("Arena Silica", 40000)):
        buy(seeded, name, amount)
    batch = seeded.post("/api/batches", json={"items": [{"product_id": luna["id"], "planned_quantity": 10}]}).json()
    res = seeded.post(f"/api/batches/{batch['id']}/status", json={
        "status": "terminado", "results": [{"item_id": batch["items"][0]["id"], "produced_quantity": 10, "defective_quantity": 2}],
    })
    assert res.status_code == 200, res.text
    real_cost = res.json()["items"][0]["unit_cost"]
    defaults = seeded.get(f"/api/sales/defaults/{luna['id']}").json()
    assert defaults["cost_source"] == "lote" and defaults["unit_cost"] == pytest.approx(real_cost)
    assert defaults["stock"] == 8
    sale = seeded.post("/api/sales", json={"items": [{"product_id": luna["id"], "quantity": 3, "unit_price": 9000}]}).json()
    assert sale["items"][0]["unit_cost"] == pytest.approx(real_cost)


def test_sales_summary_and_export(seeded):
    luna = set_stock(seeded, product_by_name(seeded, "Luna"), 10)
    manos = set_stock(seeded, product_by_name(seeded, "Manos"), 10)
    for day, channel, items in (
        ("2026-09-03", "Instagram", [(luna, 1, 10000)]),
        ("2026-10-01", "Feria", [(luna, 2, 10000), (manos, 1, 6000)]),
        ("2026-10-20", None, [(manos, 3, 6000)]),
    ):
        res = seeded.post("/api/sales", json={"sale_date": day, "channel": channel, "items": [
            {"product_id": p["id"], "quantity": q, "unit_price": price, "unit_cost": 1000} for p, q, price in items]})
        assert res.status_code == 201, res.text

    summary = seeded.get("/api/sales/summary").json()
    assert summary["totals"] == pytest.approx({"sales": 3, "units": 7, "revenue": 54000, "cost": 7000,
                                               "profit": 47000, "discount": 0, "margin": 47000 / 54000})
    assert [p["period"] for p in summary["periods"]] == ["2026-09", "2026-10"]
    assert summary["periods"][1]["revenue"] == 44000
    by_product = [(p["product"]["name"], p["units"], p["sales"], p["revenue"]) for p in summary["products"]]
    assert by_product == [("Luna", 3, 2, 30000), ("Manos", 4, 2, 24000)]
    assert {c["channel"] for c in summary["channels"]} == {"Instagram", "Feria", None}

    october = seeded.get("/api/sales/summary", params={"date_from": "2026-10-01", "date_to": "2026-10-31", "group": "day"}).json()
    assert october["totals"]["sales"] == 2 and [p["period"] for p in october["periods"]] == ["2026-10-01", "2026-10-20"]
    assert seeded.get("/api/sales/summary", params={"channel": "Feria"}).json()["totals"]["revenue"] == 26000

    listing = seeded.get("/api/sales", params={"sort": "profit", "order": "desc"}).json()
    assert [s["total"] for s in listing["items"]] == [26000, 18000, 10000]
    assert seeded.get("/api/sales", params={"q": "manos"}).json()["total"] == 2
    assert seeded.get("/api/sales/channels").json() == ["Feria", "Instagram"]

    csv_text = seeded.get("/api/export/sales").text
    assert csv_text.count("\n") == 5 and "Feria" in csv_text


def test_next_product_code(seeded):
    def next_code(type_):
        res = seeded.get("/api/products/next-code", params={"type": type_})
        assert res.status_code == 200, res.text
        return res.json()

    assert next_code("concreto") == "C29"
    assert next_code("vela") == "V32"
    assert next_code("concreto_con_vela") == "CV01"
    assert next_code("otro") == "O01"
    assert seeded.post("/api/products", json={"code": "C29", "name": "Nueva", "type": "concreto"}).status_code == 201
    assert next_code("concreto") == "C30"
