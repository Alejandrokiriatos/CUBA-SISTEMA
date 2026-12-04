# Abastecimiento de comercios estatales

## Qué conecta

Los cinco productos del mercado local comparten inventario por tienda y localidad. El almacén de Comercio y Abastecimiento mantiene una reserva mayorista separada. Las compras descuentan el estante de la tienda; las reposiciones descuentan el almacén y acreditan la tienda cuando el reparto llega.

Los saldos de apertura de tiendas y almacenes son valores iniciales simulados del juego. No son inventarios reales medidos.

## Ciclo automático

- Cada 30 segundos el servidor revisa los estantes registrados de las localidades.
- Cuando un producto cae al 25 % o menos de su stock inicial, se prepara una reposición hacia el nivel de stock inicial.
- El almacén mayorista conserva al menos el 30 % de su capacidad como reserva.
- Se busca primero un almacén de la misma localidad, después otro de la misma provincia y finalmente otros almacenes con existencias disponibles.
- Los lotes no superan lo necesario para completar el estante objetivo.
- Cada reparto asigna un NPC de almacén en origen, un NPC receptor en destino y un conductor NPC de Transporte Provincial.
- Al llegar, la mercancía espera a que haya un receptor de turno y que Comercio y Abastecimiento pueda operar; si cambia el turno, la recepción se reasigna al personal NPC que está trabajando.
- El reparto consume 3 unidades de combustible dentro de la misma provincia y 8 entre provincias. El viaje usa el tiempo de desplazamiento del juego.
- Solo puede haber un reparto activo por producto, tienda y localidad. Las claves idempotentes y los libros de movimientos protegen contra descuentos y recepciones duplicadas.

## Qué detiene el reparto

La preparación se detiene cuando no hay mercancía por encima de la reserva, no hay trabajadores NPC disponibles, Transporte Provincial no tiene combustible o la operación de Comercio/Transporte cae por debajo del nivel crítico. Una entrega llegada espera cuando no hay receptor de turno, el comercio está paralizado o no existe espacio suficiente en el estante.

Esto hace que una localidad pueda quedarse sin un producto aunque haya existencias en otra parte del país: todavía hace falta almacén operativo, personal, combustible y tiempo de traslado.

## Información de juego

- `GET /api/market` incluye existencias, unidades entrantes, estado del reparto y disponibilidad general de productos.
- `GET /api/world/public-enterprises` incluye repartos activos hacia la localidad y los NPC de almacén, recepción y transporte.
- `GET /api/admin/market/warehouses` consulta reservas mayoristas por provincia, localidad y producto.
- `POST /api/admin/market/warehouse-restock` permite registrar una entrada administrativa idempotente al almacén mayorista.
- `GET /api/admin/market/supply-deliveries` consulta entregas, personal asignado y estado del reparto.
- Los tres endpoints administrativos requieren `WORLD_ADMIN_TOKEN`.

## Persistencia y auditoría

- `public_enterprise_goods_stock`: existencias de almacén mayorista.
- `public_enterprise_goods_movements`: aperturas, reposiciones administrativas y salidas del almacén.
- `locality_market_supply_deliveries`: origen, destino, cantidad, ruta, personal y estado de cada reparto.
- `locality_market_stock_movements`: aperturas de estantes, ventas, entradas de mercancía y ajustes administrativos.
- `market_transactions`: cobros y compras de ciudadanos.

El sistema usa NPC y tiempos simulados del servidor; todavía no representa camiones físicos en el mundo 3D.
