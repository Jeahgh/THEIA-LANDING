# Pagos y mensualidades con Flow

La primera entrega incorpora Mis mensualidades en el perfil y Pagos y mensualidades en administración. El catálogo de planes aporta el precio de cada contratación. Cada mensualidad conserva su importe y período para consultar el comprobante del pago.

El entorno inicial es Flow Sandbox. Las tablas distinguen los datos de pruebas y producción.

## Configurar las pruebas locales

Con Docker abierto, inicia PostgreSQL local y la web desde la raíz del proyecto.

```bash
docker compose up --build --watch
```

Añade estas variables a `.env.development.local`.

| Variable | Valor y origen |
| --- | --- |
| `FLOW_ENVIRONMENT` | `sandbox` |
| `FLOW_API_KEY` | API key de tu cuenta de Flow Sandbox |
| `FLOW_SECRET_KEY` | Secret key de esa misma cuenta |
| `FLOW_PUBLIC_URL` | Origen HTTPS público del entorno de pruebas, por ejemplo `https://tu-tunel.example` |
| `FLOW_SYNC_SECRET` | Secreto aleatorio de al menos 32 caracteres para la conciliación periódica |
| `FLOW_ANNUAL_BILLING_ENABLED` | Habilita el año en producción para planes con precio anual configurado |
| `FLOW_AUTO_RENEW_ENABLED` | Habilita nuevas autorizaciones de renovación en producción |
| `BILLING_PRICE_VAT_BPS` | Tasa para desglosar el IVA ya incluido en el precio. Sandbox usa `1900` por defecto, equivalente a 19%. En producción, configura la tasa confirmada por contabilidad. Usa `0` para omitir el desglose. |

Obtén las claves en [Mi cuenta de Flow Sandbox](https://sandbox.flow.cl/app/web/misDatos.php). La cuenta de pruebas y sus credenciales son independientes de producción. Revisa la habilitación de suscripciones y de los medios de pago en Flow.

En local, conserva [http://localhost:3000](http://localhost:3000) como dirección para abrir THEIA en el navegador. Usa `FLOW_PUBLIC_URL` para el origen HTTPS que recibe los retornos de Flow. Introduce solo el origen, sin rutas ni parámetros.

El perfil de Docker Compose para Sandbox inicia un [Quick Tunnel de Cloudflare](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) y un proxy que solo publica los cuatro retornos de Flow.

```bash
docker compose --profile flow-tunnel up -d flow-tunnel
docker compose logs flow-tunnel
```

Copia la dirección `https://...trycloudflare.com` del log en `FLOW_PUBLIC_URL` y recarga la configuración de la web con `docker compose up -d --no-deps --force-recreate web`. Mantén el contenedor `flow-tunnel` activo durante las pruebas. Si cambia la dirección, las órdenes y los planes ya registrados en Flow conservan las URLs que recibieron al crearse. Consulta el estado desde THEIA o usa la conciliación para recuperar esas confirmaciones.

Las claves pertenecen al servidor. Usa el archivo local de variables y el almacén de secretos del servidor cuando prepares producción.

## Recorrido de prueba

1. Inicia sesión y abre **Mi perfil → Mis mensualidades**. También puedes pulsar Contratar en el catálogo de planes.
2. Elige un plan y su período. Revisa el total y acepta las condiciones. El servidor recalcula el importe antes de crear el contrato.
3. Pulsa **Pagar** para abrir la pasarela de Flow con el primer cobro. La orden expira en diez minutos. Una orden compatible y vigente se reutiliza. Si el medio sigue procesando un pago, espera su resultado antes de iniciar otro.
4. Completa el pago con uno de los medios habilitados para tu comercio. El retorno abre el resultado de esa orden en THEIA.
5. El servidor consulta Flow. Con un pago verificado asigna el plan y el comprobante una sola vez. Si la orden ya estaba cerrada o el importe no coincide, el dinero queda visible en **Conciliación** para revisión.
6. Revisa el mismo período en **Administración → Pagos y mensualidades**. Puedes buscar atletas y filtrar por mes y estado.
7. Después del primer pago, autoriza el importe y la frecuencia en **Agregar tarjeta** para habilitar la renovación automática. Flow gestiona el registro de tarjeta y los cargos posteriores.
8. Para cambiar de plan, pulsa **Revisar cambio**. La propuesta muestra la fecha y el saldo calculados por Flow. Confirma después de revisar esos valores. Puedes cancelar un cambio pendiente.
9. La cancelación de la suscripción se tramita con Flow al término del período vigente. La opción para quitar la tarjeta permite continuar con pagos iniciados por el atleta.

El acceso al plan en THEIA empieza al confirmar el primer pago y dura hasta el último día cubierto. En Flow, la suscripción del próximo cobro puede figurar como **Inactiva** mientras espera su fecha de inicio.

El precio anual se configura por plan. En Sandbox, los planes sin precio anual muestran una tarifa de prueba equivalente a doce mensualidades. En producción el año requiere precio anual y `FLOW_ANNUAL_BILLING_ENABLED=true`. La renovación automática requiere autorización expresa y su habilitación independiente en producción.

El plan se crea sin período de prueba, con vencimiento al generar el importe y cero reintentos automáticos. El cambio de plan se solicita en la fecha final del ciclo que informa Flow y se presenta su cálculo antes de confirmarlo.

El cobro automático exige autorización y una tarjeta habilitada en Flow. Desde **Medios de pago** se puede quitar la última tarjeta vinculada. Desvincularla permite seguir con pagos manuales durante y después del período vigente. Las nuevas tarifas del catálogo se aplican a nuevas contrataciones o a un cambio de tarifa confirmado por el atleta. Los comprobantes anteriores mantienen el monto pagado.

Los correos de THEIA usan la configuración SMTP o Resend del proyecto. Un pago confirmado por el checkout o por una renovación adjunta el mismo PDF de **Mis mensualidades** e incluye el enlace de descarga. Los avisos de activación, desactivación y baja se registran con el cambio confirmado y enlazan a **Mis mensualidades** y **Solicitudes de pago**. La conciliación periódica reintenta los correos pendientes. En desarrollo sin proveedor, la consola muestra el enlace y el correo queda pendiente.

## Confirmaciones y conciliación

Para una contratación nueva, Flow usa `/api/payments/flow/checkout/{id}/confirm` para notificar y `/api/payments/flow/checkout/{id}/return` para regresar al usuario. Ambas rutas verifican el mismo intento autenticándose ante Flow. Si trabajas con un túnel limitado, habilita esas dos rutas además de las rutas ya existentes para renovación y tarjeta. Los contratos previos siguen usando `/api/payments/flow/{subscriptionId}/confirm`.

Las confirmaciones repetidas conservan un único registro de mensualidad. Las operaciones de una misma suscripción se serializan en la base de datos. Si una creación pierde la respuesta, la siguiente consulta busca el cliente, plan y suscripción existentes antes de repetirla.

El registro de tarjeta vuelve por `/api/payments/flow/{subscriptionId}/card`. Se comprueban el token de la solicitud, el cliente y el resultado del registro. Si se pierde el retorno, **Mis mensualidades** vuelve a consultar las inscripciones pendientes de la cuenta. También se recuperan durante la conciliación periódica. THEIA muestra la marca y los últimos cuatro dígitos.

Antes de enviar un nuevo checkout, iniciar una inscripción o crear un plan recurrente, THEIA comprueba por HTTPS los retornos correspondientes. Cada ruta admite una consulta `HEAD` con un identificador de prueba como `flowcallbackprobe` y responde `204` con `X-Theia-Flow-Callback: 1`. Esta consulta verifica el enrutamiento sin consultar Flow ni crear una orden.

Para recuperar avisos perdidos y consultar mensualidades pendientes, un programador de tareas puede invocar periódicamente `POST /api/payments/flow/reconcile` con la cabecera `Authorization: Bearer <FLOW_SYNC_SECRET>`. Cada ejecución consulta hasta 20 contratos, empezando por los que llevan más tiempo sin actualizarse. Este proceso consulta los contratos y pagos, mientras Flow se encarga de generar los cargos mensuales.

Puedes generar `FLOW_SYNC_SECRET` con `docker compose exec web node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` y guardar el resultado en tu archivo local de variables.

Antes de pasar a producción, fija un origen HTTPS estable para los retornos y configura `AUTH_URL` con el origen público que usa el navegador. Usa el servidor publicado de THEIA o un [túnel administrado de Cloudflare con un hostname propio](https://developers.cloudflare.com/tunnel/concepts/). La aplicación rechaza los Quick Tunnels en producción. Verifica los cuatro retornos desde fuera del servidor, programa y monitoriza la conciliación, y prueba con el comercio correspondiente el primer cobro recurrente posterior a la cobertura inicial, los pagos tardíos y los cambios de ciclo.

Para inspeccionar datos descartados de Sandbox, ejecuta `scripts/simular-depuracion-pagos-sandbox.sql` sobre el PostgreSQL local. Conserva los pagos y movimientos en revisión. Cualquier depuración posterior requiere autorización, una copia con `pg_dump` en un destino aprobado y cotejar las referencias abiertas con Flow antes de modificar filas.

## Referencias de la integración

- [API oficial de Flow](https://developers.flow.cl/api)
- [Ayuda de suscripciones y cargos automáticos](https://web.flow.cl/es-cl/ayuda/)
- [Tarifas oficiales de Flow](https://web.flow.cl/es-cl/tarifas/)

Flow publica para tarjetas una tarifa de 2,89 % más IVA con abono al tercer día hábil, o 3,19 % más IVA al día hábil siguiente. Para transferencias publica una alternativa de 0,99 % más $100 CLP, ambos afectos a IVA, con abono al tercer día hábil. Consulta la tarifa y los medios habilitados en la cuenta receptora antes de activar producción.
