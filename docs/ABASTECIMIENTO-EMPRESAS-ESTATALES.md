# Abastecimiento entre empresas estatales

## Objetivo

Evitar que una avería deje a una empresa bloqueada por falta de combustible o repuestos cuando existen reservas disponibles en otro almacén estatal. El inventario se mueve entre localidades; la entrega no crea recursos.

## Funcionamiento automático

- El ciclo de distribución se ejecuta cada 30 segundos y no depende de jugadores conectados.
- Un almacén solicita suministro al caer al 55 % o menos de su capacidad; las entregas se encadenan hasta acercarlo al 60 %.
- La entrega busca primero reservas de la misma empresa y después el proveedor estatal correspondiente: Empresa Eléctrica para combustible y Comercio y Abastecimiento para repuestos. Se permite el suministro desde otra empresa en la misma localidad.
- El almacén de origen conserva como mínimo el 70 % de su capacidad.
- Una entrega eleva el destino hacia el 60 % de capacidad, con lotes máximos de 160 unidades de combustible o 20 piezas.
- Se utiliza personal NPC de Transporte Provincial en la localidad de origen. El traslado consume 3 unidades de combustible dentro de la misma provincia y 8 entre provincias.
- El tiempo de recorrido sigue las reglas de viaje del juego: 15 segundos dentro de una provincia y 60 segundos entre provincias.
- Solo puede existir una entrega activa por empresa, recurso y localidad de destino. Las claves idempotentes y los movimientos de almacén evitan duplicar descuentos o recepciones.
- Si el almacén de destino no tiene espacio para recibir el lote completo, la entrega queda en estado «llegada» hasta que haya capacidad.

## Consecuencias jugables

Los niveles de combustible y repuestos ya forman parte del cálculo de operación de las empresas estatales. Cuando los recursos caen, baja su capacidad; si se agotan, algunos servicios quedan limitados o paralizados. Si no hay reservas en los almacenes proveedores o Transporte Provincial no tiene combustible o personal de guardia, la distribución no sale y la escasez continúa visible.

## API

- `GET /api/world/public-enterprises`: devuelve las empresas, órdenes de mantenimiento y entregas activas que se dirigen a la localidad del jugador.
- `GET /api/jobs/tasks`: indica los materiales disponibles, los envíos entrantes y si una brigada debe esperar el abastecimiento.
- `GET /api/admin/public-enterprises/stock`: consulta inventarios por empresa, provincia y localidad. Requiere `WORLD_ADMIN_TOKEN`.
- `GET /api/admin/public-enterprises/supply-deliveries`: consulta entregas, origen, destino, conductor NPC y estado. Requiere `WORLD_ADMIN_TOKEN`.

## Persistencia

`public_enterprise_supply_deliveries` conserva la ruta, el recurso, la cantidad, el conductor y los tiempos de cada entrega. `public_enterprise_stock_movements` registra por separado la salida y la entrada mediante `supply_transfer_out` y `supply_transfer_in`. El combustible utilizado por el transporte se registra como consumo operativo.

Los saldos iniciales del sistema siguen siendo inventarios simulados de arranque, no mediciones reales de almacenes cubanos. Las transferencias posteriores sí descuentan el origen y acreditan el destino.
