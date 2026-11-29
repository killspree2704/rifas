# Rifas con boleto de varios folios y código QR

> **¿Retomando el proyecto, o desde otro equipo?** Empieza por
> [`CONTINUIDAD.md`](CONTINUIDAD.md): direcciones, acceso al panel, cómo está
> armado, qué hacer el día de la rifa y qué queda pendiente. Y
> [`BITACORA.md`](BITACORA.md) para **por qué** está hecho así, con lo que se
> intentó antes y no funcionó.

Sitio del participante y panel de sorteo en vivo. Página estática servida por
Cloudflare; el estado de la rifa vive en Supabase y llega a los teléfonos por
Realtime.

**Sin datos personales.** La base guarda folios, códigos y el estado del
sorteo. Nada más: ni nombres, ni teléfonos, ni correos. El registro de a quién
se le vendió cada boleto lo lleva el organizador a mano, en papel.

## Cómo se usa

Un **boleto de papel lleva varios folios** —cuatro por omisión—, y cada uno es
una oportunidad distinta de ganar el mismo premio. El ganador sigue siendo uno
solo: el boleto entra cuatro veces a la tómbola, no se lleva cuatro premios.
Un QR, un código y un precio por boleto; cuatro números impresos.

**El participante** escanea el QR de su boleto y cae en
`…/rifas/?b=9171057830&c=R5VR`. La página valida el boleto y le muestra:

| Estado | Pantalla |
| --- | --- |
| `espera` | Sus números, «Pronto conoceremos al ganador o la ganadora» y el cronómetro |
| `en_vivo` | «La rifa se está llevando a cabo» — entra sola al llegar la hora del sorteo |
| `revelado` | Sus números contra el ganador: ¡Ganaste! —con el número que salió subrayado— o Suerte para la próxima |
| `cerrado` | Igual que revelado, con la rifa terminada |

Una rifa se puede **cerrar sin haber revelado a nadie** —se suspende, se
pospone—. En ese caso la pantalla dice «Rifa cerrada · se cerró sin registrar
ganador», no «no ganaste»: decirle a alguien que perdió cuando no ganó nadie
es mentirle.

Un boleto inventado, o con código equivocado, ve **Boleto no válido**.

Cada boleto sabe a qué rifa pertenece: la pantalla no está atada a ninguna
rifa fija, la manda el boleto impreso. Un boleto de hace un año sigue abriendo
su propio resultado, y uno recién impreso abre el sorteo que viene.

**El organizador** entra a `…/panel.html` con la clave del panel. Seis
pestañas:

| Pestaña | Para qué |
| --- | --- |
| **Sorteo** | Revelar al ganador (capturando el folio de la tómbola o dejando que el sistema sortee) y cerrar |
| **Rifas** | Crear una rifa nueva —eligiendo cuántos números lleva cada boleto—, ver el historial completo, sacar la hoja de boletos para imprimir, cambiar la fecha del sorteo si hay que aplazarlo, y archivar |
| **Verificar** | Teclear el número del boleto —o cualquiera de sus folios— con su código, y saber si es original |
| **Diseño** | El aspecto del boleto impreso: la plantilla (la foto del boleto real, ya medida), la caducidad, el aviso al pie, cuántos boletos por renglón y el precio |
| **Perfil** | Cambiar la clave del panel |
| **Ayuda** | La explicación de las otras cinco, en español llano y con los nombres reales de los botones |

### Cotejar el folio ganador antes de revelarlo

Registrar al ganador es lo único del sistema que **no tiene vuelta atrás**: un
disparador de la base impide cambiarlo después, ni con la llave de servicio.
Y el error más fácil de cometer no es técnico, es humano: teclear `11053` en
vez de `11052` con gente mirando y la cámara encendida. Si ese folio también
existe, queda coronada otra persona para siempre.

Con cuatro números por boleto esto importa más, no menos: la bolita trae un
número, pero lo que hay que pedir es el papel. Por eso, al escribir el folio,
el panel enseña **de qué boleto salió, con su código y sus otros números**, y el
botón de revelar no se enciende hasta entonces:

```
        COMPARA CON EL TALÓN QUE TRAES EN LA MANO
                     A-11052
                  código R5VR
```

Se compara contra el papel. Si el talón no dice `R5VR`, el folio está mal
tecleado. Un folio que no pertenece a la rifa se marca ahí mismo, y cambiar el
folio anula cualquier confirmación a medias.

### La doble confirmación del boleto

Cada boleto lleva sus **folios** (los números grandes), su **número de boleto**
—el largo, el que va en el QR— y un **código** de cuatro caracteres, uno solo
para todo el papel. El código no es un número más: sale de firmar el boleto
con una llave que solo conoce el servidor —HMAC-SHA256, recortado a cuatro
caracteres en base32 de Crockford, sin I, L, O ni U para que nadie confunda un
1 con una I al teclearlo—. Sin esa llave no se puede calcular, así que un
boleto fotocopiado con otro folio no pasa la comprobación.

Quién impide la falsificación es **el código, no el número**. Importa tenerlo
claro porque hay dos clases de rifa y se comportan distinto:

- **Sin tope** (la de siempre): los folios **no se repiten jamás entre
  rifas**. Al crear una, el servidor descarta cualquier número que ya se haya
  usado alguna vez.
- **Con tope** (el sorteo de canastas con bolitas por dígito): los folios
  **sí se repiten** de una rifa a otra, y es a propósito — el sorteo real
  puede sacar cualquier número de 0 al tope, lo hayan vendido o no. Dentro de
  una misma rifa siguen sin repetirse.

En las dos, un boleto fotocopiado con otro folio no pasa la comprobación,
porque el código está firmado con una llave que solo conoce el servidor.

Pero con tope hay un detalle que conviene saber, y no es teórico: el código
tiene **cuatro caracteres**, así que de vez en cuando dos boletos de rifas
distintas acaban con el mismo número Y el mismo código. En la base de hoy ya
hay un caso —el 0215 con código SG74 existe en «BONO GANA HOY» del 12 y en la
del 14 de noviembre—. Así que **el código no basta para saber de qué rifa es
un boleto.**

Lo que sí identifica un boleto sin ninguna duda es **el serial** —el número
largo del pie, distinto en cada boleto que se haya impreso jamás— y **el QR**,
que lleva ese mismo serial dentro. Por eso, en una rifa con tope:

> Para comprobar un boleto, **escanea el QR o teclea el serial del pie**. El
> número grande con su código vale para una rifa sin tope, pero con tope puede
> llevarte al boleto de otra rifa.

El registro de a quién se le vendió cada boleto sigue en la libreta del
vendedor. Aquí solo viven números.

## Estructura

| Archivo | Para qué |
| --- | --- |
| `index.html`, `assets/app.js` | Pantalla del participante |
| `panel.html`, `assets/panel.js` | Panel de sorteo |
| `assets/config.js` | Rifa activa, fecha del sorteo y llaves públicas |
| `assets/panel.css` | Estilos del panel |
| `supabase/funciones/sorteo/index.ts` | Función de borde: todo lo que el panel puede hacer |
| `supabase/esquema.sql` | Qué hay en la base y qué garantiza |
| `herramientas/*.mjs` | Lo mismo desde la línea de comandos, de cuando no existía el panel |
| `herramientas/medir_plantilla.py` | Mide una foto de boleto nueva y saca las coordenadas que pide `PLANTILLAS` en `assets/panel.js` — ver su propio docstring |

## Preparar una rifa

Todo desde el panel, sin tocar código ni volver a publicar el sitio:

1. **Rifas → Nueva rifa**: nombre, serie, día y hora del sorteo, cuántos
   boletos, cuántos dígitos y —si se quiere llevar la cuenta— el precio.
   La cantidad **la elige quien crea la rifa**, de 1 a 5000: la casilla
   arranca vacía y los atajos (10, 25, 50, 100, 250, 500) solo la llenan.
   Debajo va diciendo qué se va a generar y avisa **antes** de apretar el
   botón si los folios no alcanzan —con pocos dígitos el lote se apretuja y
   los números se vuelven adivinables, así que hay un tope: 2.700 boletos
   con 4 dígitos, 27.000 con 5—. La hora se guarda siempre como hora del
   lugar del evento, sin importar desde qué huso se llene el formulario.
2. El servidor inventa los folios, los firma y los guarda. Al terminar abre
   la **hoja de boletos** con folio, código y QR de cada uno: de ahí sale a
   la impresora o a un PDF (*Imprimir → Guardar como PDF*).
3. Al terminar, **el panel se pasa solo a la rifa recién creada** y salta a la
   pestaña Sorteo. No hay que activarla a mano.

Si la base está vacía —recién estrenada, o borrada para empezar de nuevo— el
panel entra igual y aterriza en «Rifas» con el formulario abierto.

Para volver a una rifa anterior, **Manejar esta** en el historial.

La hoja se puede volver a sacar cuando sea desde **Hoja de boletos** en
cualquier rifa del historial. Nada se borra: cada rifa conserva sus folios y
su ganador para siempre.

Las herramientas de `herramientas/` hacen lo mismo desde la terminal y siguen
sirviendo, pero ya no hacen falta. Los archivos `lote*.json` y `lote*.csv` que
generan **no se suben al repositorio**: llevan el código de cada folio y
publicarlos permitiría fabricar URLs válidas.

## Seguridad

- El público solo puede leer el estado de la rifa. No hay escritura pública en
  ninguna tabla, y `boletos` y `folios` no tienen ni una política: ni los
  códigos ni los números salen de la base. Para saber de qué rifa es un boleto hay que traer boleto y
  código ya escritos: `rifa_de_boleto` solo contesta cuando los dos coinciden,
  y nunca devuelve el código.
- La llave que firma los códigos vive en `llave_firma`, una tabla **sin
  ninguna política**: solo la alcanza la función de borde. Si saliera de ahí,
  cualquiera podría fabricar boletos.
- **El ganador es inmutable**: un disparador impide escribirlo antes de revelar
  y cambiarlo después. Ni siquiera con la llave de servicio.
- El panel no escribe en la base: llama a la función de borde `sorteo`, que
  exige la clave del panel en cada acción y compara contra un hash que el
  navegador no puede leer, en tiempo constante y con un retardo si falla.
- Cada acción del sorteo queda en `sorteo_log` con su hora.

Lo que esto **no** resuelve: un QR se fotografía y se reenvía, y la URL se
puede editar a mano. La página es un visor; el comprobante es el boleto
físico.

## Aguante de red

En un evento con mucha gente en el mismo lugar la antena se satura y las
cargas se cortan (`ERR_NETWORK_CHANGED` y compañía). Tres decisiones para que
eso no arruine el sorteo:

- **Un solo host y una sola conexión.** La página no pide nada fuera de su
  propio dominio: ni CDN, ni tipografías de Google. Cada host extra son más
  apretones de manos DNS y TLS, y en una red saturada cada uno es otra
  oportunidad de que la carga se corte.
- **Nada bloquea el primer pintado.** La hoja de estilos de Google Fonts era
  bloqueante: hasta que no respondía, la pantalla se quedaba en blanco. Medido
  en 3G saturado (400 kbps, 400 ms de latencia): con ella, **el boleto no
  aparecía ni en 12 segundos**; sin ella, 2.4 s; y moviendo además `supabase-js`
  fuera del camino crítico, **1.4 s**. La librería (55 KB) se descarga después,
  con el boleto ya en pantalla, y si no llega la página funciona con el reloj.
- **`sw.js`**: quien ya abrió la página una vez la vuelve a abrir aunque no
  haya red. Lo único que necesita conexión es consultar el estado, que son
  unos cuantos bytes. Verificado: con la red apagada del todo, recargar sigue
  mostrando el boleto.
- **Reintentos discretos.** Si la consulta falla, la pantalla no se rompe:
  reintenta, y al segundo fallo avisa «Sin conexión estable». Vuelve a
  preguntar en cuanto regresa la red y en cuanto la persona desbloquea el
  teléfono, que es justo lo que pasa a la hora del sorteo.

Al cambiar archivos del sitio hay que subir la versión del caché en `sw.js`
(`CACHE = 'rifa-v18'`, etc.) para que los teléfonos tomen la versión nueva. Los
archivos del panel son la excepción a la regla de «copia primero»: se piden
siempre a la red, y sus etiquetas en `panel.html` llevan un `?v=` que sube al
mismo tiempo, porque al operador servirle una versión vieja es peor que hacerlo
esperar unos segundos.

## Qué aguanta, medido

Se simularon 30 pantallas reales (Chromium) contra un servidor de pruebas,
con la red cayéndose y volviendo en un tercio de ellas justo alrededor del
reveal. El canal en vivo estaba **deshabilitado a propósito**: estas cifras
son el peor caso, cuando solo queda el sondeo.

| | Antes de blindar | Después |
| --- | --- | --- |
| Pantallas que vieron el resultado | 30/30 | 30/30 |
| Tiempo hasta verlo (mediana) | 7.2 s | 7.1 s |
| Peor caso | 22.7 s | **13.7 s** |
| Consultas al servidor | 1316 | 1233 |
| Proyección a 500 pantallas | 200/s | 167/s |

El peor caso son los teléfonos que estuvieron **sin señal durante el reveal**
y la recuperaron seis segundos después. Con señal estable, todos ven el
resultado en menos de cinco segundos.

Con el servidor caído (60 respuestas 503 seguidas): ninguna pantalla se rompe,
todas siguen mostrando el cronómetro, y al volver el servicio las diez se
enteran del resultado en menos de 13 segundos.

Con la red apagada del todo, recargar sigue mostrando el boleto (lo guarda
`sw.js`).

### Cuánto pesa esto en Supabase

El plan gratuito da **200 conexiones simultáneas y 100 mensajes por segundo**
de Realtime. Con 500 boletos eso no alcanza si todos abren la página a la vez,
y por eso el sondeo es la red de seguridad y no un adorno. Los ritmos se
ajustan en `assets/config.js` sin tocar código.

## Diagnóstico desde el propio teléfono

`…/diagnostico.html` — se abre con la red que se quiera probar (wifi de la
sede, datos de cada compañía) y dice en segundos qué alcanza y qué no. Cuatro
pruebas: el sitio, la base de datos, **el motor del panel** y el reloj del
teléfono. Trae un botón para copiar el resultado y mandarlo.

La tercera es la que evita el peor engaño. La base y la función `sorteo` son
servicios distintos: la base puede contestar perfecto mientras el motor del
panel está caído, y entonces los boletos se ven y el cronómetro corre, pero a
la hora del sorteo no se puede poner en vivo ni registrar al ganador. Antes
eso salía en verde. Ahora sale:

> **El panel no va a poder revelar**
> La página y la base responden, pero el motor del panel no.

La prueba se hace **sin mandar ninguna clave**: se llama a la función a
propósito sin ella, y que conteste «clave incorrecta» es justo la prueba de
que está viva y cuidando la puerta.

Conviene correrlo en la sede el día del evento, antes de que llegue la gente.

## Dónde vive

| | |
| --- | --- |
| Página del participante | `https://rifas.el-original.workers.dev/` |
| Panel de sorteo | `https://rifas.el-original.workers.dev/panel.html` |
| Diagnóstico de red | `https://rifas.el-original.workers.dev/diagnostico.html` |
| Hosting | Cloudflare Workers (estáticos), desplegado desde este repositorio |
| Base de datos | Supabase, proyecto `rifas` |

Se mudó desde GitHub Pages porque **su red móvil no alcanzaba los servidores
de GitHub**: la página no cargaba en datos, en ninguna de sus formas.
Comprobado con el diagnóstico: en Cloudflare responde en 103 ms sobre una
conexión de 0.25 Mbps.

## Cambiar de hosting

El sitio no depende de dónde esté publicado: todas sus rutas son relativas y
no pide nada a terceros. Para moverlo basta con servir esta carpeta en otro
lado y regenerar los QR con la URL nueva:

```bash
node herramientas/hoja-boletos.mjs lote.json "https://rifas.el-original.workers.dev/" hoja.html
```

En **Cloudflare Pages** son cuatro pasos, sin tocar el código: crear cuenta,
*Workers & Pages → Create → Pages → Connect to Git*, elegir este repositorio,
y dejar los ajustes de compilación vacíos (no hay compilación, es HTML). Cada
`git push` se publica solo, igual que ahora.

## Probar sin tocar nada real

```bash
npm install playwright jsqr pngjs && npx playwright install chromium
node pruebas/panel.mjs
```

Levanta un servidor que finge ser Supabase y conduce un navegador de verdad:
entra con la clave, crea una rifa, saca la hoja de boletos —y **lee el QR
impreso** para comprobar que apunta al boleto correcto—, cambia de rifa,
verifica un boleto de papel, y corre el sorteo entero mirando cómo la
pantalla del participante pasa sola a «en vivo» y luego al resultado, además
del cotejo del folio, del propio diagnóstico —incluido el caso de la base
viva con el panel caído— y del panel contra una base vacía. Ver
`CONTINUIDAD.md` para el número de comprobaciones al día, que sube seguido;
ninguna toca la base real.

## Ensayo sin tocar la rifa real

`?ensayo=1` corre la pantalla del participante contra el reloj, sin servidor:

```
?b=9171057830&c=R5VR&ensayo=1&folios=1018,4307,2850,3267
                                         → espera / en vivo según la hora
?b=9171057830&c=R5VR&ensayo=1&folios=1018,4307&ganador=4307
                                         → fuerza la pantalla de ganador
```
