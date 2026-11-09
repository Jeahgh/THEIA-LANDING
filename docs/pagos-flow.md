# Pagos y mensualidades con Flow

La primera entrega incorpora Mis mensualidades en el perfil y Pagos y mensualidades en administración. El catálogo de planes aporta el precio de cada contratación. Cada mensualidad conserva su importe y período para consultar el comprobante del pago.

El entorno inicial es Flow Sandbox. Las tablas distinguen los datos de pruebas y producción.

## Configurar las pruebas locales

Docker debe estar abierto. El comando habitual inicia PostgreSQL local, aplica las migraciones y abre la web.

```powershell
npm run db:generate
npm run dev -- --webpack
```

El parámetro de Webpack permite trabajar con el servidor local de Windows. La imagen de producción usa Turbopack en Linux.

Añade estas variables a `.env.development.local`.

| Variable | Valor y origen |
| --- | --- |
| `FLOW_ENVIRONMENT` | `sandbox` |
| `FLOW_API_KEY` | API key de tu cuenta de Flow Sandbox |
| `FLOW_SECRET_KEY` | Secret key de esa misma cuenta |
| `FLOW_PUBLIC_URL` | Origen HTTPS público del entorno de pruebas, por ejemplo `https://tu-tunel.example` |
| `FLOW_SYNC_SECRET` | Secreto aleatorio opcional de al menos 32 caracteres para la conciliación periódica |

Obtén las claves en [Mi cuenta de Flow Sandbox](https://sandbox.flow.cl/app/web/misDatos.php). La cuenta de pruebas y sus credenciales son independientes de producción. Revisa la habilitación de suscripciones y de los medios de pago en Flow.

Para usar localhost, la dirección de FLOW_PUBLIC_URL debe pertenecer a un túnel HTTPS que apunte a [localhost, puerto 3000](http://localhost:3000). También puedes usar un entorno de desarrollo publicado con HTTPS. Flow necesita llegar desde Internet a las confirmaciones. Introduce solo el origen, sin rutas ni parámetros, y reinicia el servidor al cambiar las variables.

Puedes obtener una dirección temporal siguiendo la [guía oficial de Quick Tunnels de Cloudflare](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/). Con cloudflared instalado, el comando para este proyecto es `cloudflared tunnel --url http://localhost:3000`. La terminal mostrará la dirección HTTPS que debes copiar en FLOW_PUBLIC_URL. El túnel permite que Flow llegue a la aplicación local mientras mantengas ese proceso abierto.

Las URLs de confirmación y registro de tarjeta se envían automáticamente a Flow. Mantén estable el origen público durante la prueba de una suscripción. Si reemplazas el túnel, los planes ya creados en Flow conservan la URL anterior.

Las claves pertenecen al servidor. Usa el archivo local de variables y el almacén de secretos del servidor cuando prepares producción.

## Recorrido de prueba

1. Inicia sesión y abre **Mi perfil → Mis mensualidades**. También puedes pulsar Contratar en el catálogo de planes.
2. Elige un plan y confirma el importe mostrado. El servidor vuelve a consultar el precio antes de crear el contrato.
3. Flow crea la suscripción y sus importes mensuales. Pulsa **Actualizar estado** para consultar la primera mensualidad. Si Flow aún la está generando, vuelve a consultar cuando esté disponible.
4. Pulsa **Pagar en Flow**. El checkout se abre en otra pestaña y ofrece los medios habilitados en tu cuenta, incluidas las transferencias que tengas contratadas. Vuelve al perfil al terminar.
5. La confirmación consulta el pago y la mensualidad en Flow. Al recibir el pago confirmado, el período queda activo y aparece el comprobante. **Actualizar estado** permite recuperar la operación si el aviso demora.
6. Revisa el mismo período en **Administración → Pagos y mensualidades**. Puedes buscar atletas y filtrar por mes y estado.
7. Después del primer pago, autoriza el importe mensual y pulsa **Registrar tarjeta en Flow** para habilitar la renovación automática. Flow gestiona el registro de tarjeta y los cargos posteriores.
8. Para cambiar de plan, pulsa **Revisar cambio**. La propuesta muestra la fecha y el saldo calculados por Flow. Confirma después de revisar esos valores. Puedes cancelar un cambio pendiente.
9. La cancelación de la suscripción se tramita con Flow al término del período vigente. La opción para quitar la tarjeta permite continuar con pagos iniciados por el atleta.

El plan de prueba se crea con intervalo mensual, sin trial, vencimiento al generar el importe y cero reintentos automáticos. El cambio de plan se solicita en la fecha final del ciclo que informa Flow y se presenta su cálculo antes de confirmarlo.

El cobro automático empieza con la autorización y el registro de la tarjeta. Las nuevas tarifas del catálogo se aplican a nuevas contrataciones o a un cambio de tarifa confirmado por el atleta. Los comprobantes anteriores mantienen el monto pagado.

La confirmación por correo utiliza la configuración SMTP o Resend existente del proyecto. En desarrollo sin proveedor configurado, la consola muestra el enlace del comprobante.

## Confirmaciones y conciliación

Flow envía el token del pago mediante POST a `/api/payments/flow/{subscriptionId}/confirm`. El servidor consulta el estado autenticado en Flow y verifica su relación con la cuenta y la mensualidad.

Las confirmaciones repetidas conservan un único registro de mensualidad. Las operaciones de una misma suscripción se serializan en la base de datos. Si una creación pierde la respuesta, la siguiente consulta busca el cliente, plan y suscripción existentes antes de repetirla.

El registro de tarjeta vuelve por `/api/payments/flow/{subscriptionId}/card`. Se comprueban el token de la solicitud, el cliente y el resultado del registro.

Para recuperar avisos perdidos y consultar mensualidades pendientes, un programador de tareas puede invocar periódicamente `POST /api/payments/flow/reconcile` con la cabecera `Authorization: Bearer <FLOW_SYNC_SECRET>`. Cada ejecución consulta hasta 20 contratos, empezando por los que llevan más tiempo sin actualizarse. Este proceso consulta los contratos y pagos, mientras Flow se encarga de generar los cargos mensuales.

Puedes generar FLOW_SYNC_SECRET con `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` y guardar el resultado en tu archivo local de variables.

En localhost puedes usar **Actualizar estado** y **Consultar Flow** desde las dos vistas.

## Referencias de la integración

- [API oficial de Flow](https://developers.flow.cl/api)
- [Ayuda de suscripciones y cargos automáticos](https://web.flow.cl/es-cl/ayuda/)
- [Tarifas oficiales de Flow](https://web.flow.cl/es-cl/tarifas/)

Flow publica para tarjetas una tarifa de 2,89 % más IVA con abono al tercer día hábil, o 3,19 % más IVA al día hábil siguiente. Para transferencias publica una alternativa de 0,99 % más $100 CLP, ambos afectos a IVA, con abono al tercer día hábil. Consulta la tarifa y los medios habilitados en la cuenta receptora antes de activar producción.
