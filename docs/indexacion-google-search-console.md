# Revisión de indexación de Google Search Console

Fecha de revisión: 9 de noviembre de 2026. Propiedad: `sc-domain:theiasport.cl`.

## Diagnóstico de las seis URLs reportadas

Las capturas iniciales de Search Console muestran 11 URLs indexadas y seis sin
indexar en un informe actualizado el 5 de noviembre. De esas seis, cinco tienen
una exclusión esperada. Una captura posterior del 9 de noviembre confirma en
Inspección de URLs que `/contacto` ya está indexada. Las capturas no permiten
identificar cuáles son todas las demás URLs indexadas.

| URL o recurso | Estado mostrado por Google | Diagnóstico y acción |
| --- | --- | --- |
| `/registro?callbackUrl=/planes` | Excluida por `noindex` | Esperado. Mantener excluida la pantalla de creación de cuentas. |
| `/recuperar-contrasena` | Excluida por `noindex` | Esperado. Mantener excluida la recuperación de acceso. |
| `/login?callbackUrl=/planes` | Excluida por `noindex` | Esperado. Mantener excluido el inicio de sesión. |
| `/_next/static/media/Nunito_Latin_Variable-s.p.1wzrasd95pxo_.woff2` | Rastreada: actualmente sin indexar | Es una tipografía, no una página de contenido. No solicitar su indexación. |
| `/_next/static/media/Montserrat_Latin_Variable-s.p.0s216eisv2o7-.woff2` | Rastreada: actualmente sin indexar | Es una tipografía, no una página de contenido. No solicitar su indexación. |
| `/contacto` | Inicialmente «Descubierta»; la inspección posterior confirma «La URL está en Google» y «La página está indexada» | Indexación confirmada. El usuario también informa haber solicitado la indexación. No repetir la solicitud. |

No corresponde pulsar «Validar corrección» para las tres pantallas de acceso:
su exclusión sigue siendo deliberada. Tampoco bloquear las tipografías,
`/_next/`, JavaScript o CSS para intentar reducir el contador del informe;
Google necesita acceder a los recursos para representar las páginas.

## Comprobaciones realizadas sobre la web publicada

Se consultó directamente la web, sin sesión de usuario ni cambios en producción:

- Las 11 URLs del sitemap responden HTTP 200: inicio, planes, nosotros,
  competencias, noticias, contacto y las cinco noticias publicadas.
- Todas devuelven HTML con título propio, una URL canónica coherente y un solo
  encabezado H1. No se detectó `noindex` en sus etiquetas `robots`, `googlebot`
  ni en la cabecera `X-Robots-Tag`.
- `/contacto` responde HTTP 200 sin redirección ni inicio de sesión. Su canónica
  es `https://theiasport.cl/contacto`; incluye contenido y datos de contacto en
  el HTML recibido.
- Las 11 páginas contienen enlaces HTML a `/contacto`. La página también está
  incluida en `https://theiasport.cl/sitemap.xml`.
- `/robots.txt` responde HTTP 200, permite las páginas públicas y anuncia el
  sitemap. Las reglas observadas no bloquean a Googlebot en `/contacto`.
- El sitemap responde HTTP 200 con XML y contiene solo las seis páginas
  públicas y las cinco noticias. No incluye las pantallas de acceso ni fuentes.
- Las tres URLs de acceso señaladas responden HTTP 200 y devuelven `noindex`
  tanto para `robots` como para `googlebot`, de acuerdo con el código existente.
- Ambas tipografías responden HTTP 200 con `Content-Type: font/woff2`.
- `http://theiasport.cl/contacto` termina en HTTPS. La variante con `www`
  responde HTTP 200 y señala la URL sin `www` como canónica.
- `npm run test:seo`: las dos pruebas existentes pasan.

No se identificó un bloqueo técnico de indexación en las respuestas públicas
comprobadas. Estas solicitudes no equivalen a una prueba en tiempo real desde
la infraestructura de Google. Posteriormente, la captura de Inspección de URLs
confirma directamente que `/contacto` está indexada y se sirve por HTTPS. No se
ha aportado el resultado de «Probar URL publicada», pero esa prueba no es un
requisito pendiente para resolver esta alerta al estar confirmada la indexación.
La discrepancia con el informe general es compatible con datos de fechas
distintas; no demuestra un fallo actual en la página.

No se modificó la configuración de la aplicación: quitar el `noindex` de las
pantallas de acceso, añadir `index, follow` a una página que ya lo permite o
inventar fechas de modificación en el sitemap no resuelve este diagnóstico.

## Confirmación final en Search Console

El 9 de noviembre de 2026 el usuario aporta nuevas capturas y comunica que ha
solicitado la indexación. La evidencia visible confirma:

- Inspección de `https://theiasport.cl/contacto`: «La URL está en Google»,
  «La página está indexada» y «La página se sirve a través de HTTPS».
- Sitemap `https://theiasport.cl/sitemap.xml`: estado «Correcto», enviado el
  22 de septiembre y última lectura el 2 de noviembre, con ocho páginas
  descubiertas en esa lectura.
- La solicitud de indexación es una acción comunicada por el usuario; la
  captura muestra el estado indexado, no el aviso de confirmación de envío.
  No se atribuye la indexación a esa solicitud: la evidencia no permite saber
  cuándo se incorporó la página al índice.

El sitemap publicado contiene actualmente 11 URLs, mientras que la lectura
anterior de Google muestra ocho. Ese contador corresponde a la lectura que
indica el informe y no certifica cuántas páginas están indexadas. No se observa
un error de procesamiento del sitemap; se puede comprobar el contador cuando
Google vuelva a leerlo, sin prometer una fecha de actualización.

Estado de esta alerta: seis casos aclarados, sin una corrección de código
pendiente por las URLs reportadas. Mantener las exclusiones intencionales y no
repetir la solicitud de Contacto. El informe general puede seguir mostrando
datos anteriores hasta su actualización; no se exige que todas las URLs
conocidas, incluidas las pantallas de acceso y tipografías, aparezcan indexadas.

## Referencias de Google

- [Informe de indexación y exclusiones esperadas](https://support.google.com/webmasters/answer/7440203?hl=es).
- [Inspeccionar la URL publicada y solicitar indexación](https://support.google.com/webmasters/answer/9012289?hl=es).
- [Formatos de archivo admitidos para indexación](https://developers.google.com/search/docs/crawling-indexing/indexable-file-types?hl=es).
- [Uso y límites de robots.txt](https://developers.google.com/search/docs/crawling-indexing/robots/intro?hl=es).
