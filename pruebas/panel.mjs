/**
 * Prueba de punta a punta del panel y de la pantalla del boleto.
 *
 * Levanta un servidor que finge ser Supabase (`servidor-de-prueba.mjs`) y
 * conduce un navegador de verdad: entrar con la clave, crear una rifa, sacar
 * la hoja de boletos —y leer el QR impreso para comprobar que apunta al
 * boleto correcto—, cambiar de rifa, verificar un boleto de papel, y correr
 * el sorteo entero mirando cómo la pantalla del participante cambia sola.
 *
 * No toca la base de datos real.
 *
 *   npm install playwright jsqr pngjs && npx playwright install chromium
 *   node pruebas/panel.mjs
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';

const BASE = 'http://localhost:8891';

// El servidor de prueba se levanta aquí para que cada corrida empiece limpia.
// `fileURLToPath` y no `.pathname`: en Windows el pathname trae la unidad con
// una barra delante («/C:/Users/…») y pasarlo tal cual a `spawn` la duplica.
const servidor = spawn(process.execPath, [fileURLToPath(new URL('./servidor-de-prueba.mjs', import.meta.url))],
  { stdio: 'inherit' });
process.on('exit', () => servidor.kill());
// Se espera a que conteste, en vez de confiar en un plazo fijo: si el puerto
// está ocupado por otra corrida, más vale enterarse aquí que ver fallar
// pruebas sueltas contra un servidor viejo.
for (let i = 0; ; i++) {
  try { await fetch(BASE + '/assets/config.js'); break; } catch (e) {
    if (i > 40) { throw new Error('el servidor de prueba no levantó en ' + BASE); }
    await new Promise((r) => setTimeout(r, 100));
  }
}
const fallos = [];
function ok(nombre, cond, extra) {
  console.log((cond ? '  ok   ' : '  FALLA') + '  ' + nombre + (extra ? '  — ' + extra : ''));
  if (!cond) fallos.push(nombre);
}

/**
 * Qué piezas del boleto se enciman con cuáles, medido en el navegador.
 *
 * Leer el HTML no alcanza: en el boleto vertical todo va colocado a
 * porcentajes, y un número tapado por el QR o por un trébol se imprime igual
 * de ilegible aunque el HTML esté perfecto. Con un solo selector compara
 * todas esas piezas entre sí; con dos, las del primero contra las del segundo.
 */
async function encimadas(hoja, selA, selB) {
  return hoja.$eval('.boleto', (art, sels) => {
    const lista = (sel) => [...art.querySelectorAll(sel)].map((e, i) => ({
      que: (e.getAttribute('class') || e.tagName).split(' ')[0] + '#' + i,
      r: e.getBoundingClientRect(),
    }));
    const unos = lista(sels[0]);
    const otros = sels[1] ? lista(sels[1]) : unos;
    const malos = [];
    unos.forEach((a, i) => otros.forEach((b, j) => {
      if (!sels[1] && j <= i) return;
      const ancho = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const alto = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (ancho > 0.5 && alto > 0.5) malos.push(a.que + '×' + b.que);
    }));
    return malos;
  }, [selA, selB || null]);
}

/** Qué piezas se salen de su boleto, que es donde `overflow` las recorta. */
async function fuera(hoja, sel) {
  return hoja.$eval('.boleto', (art, s) => {
    const caja = art.getBoundingClientRect();
    return [...art.querySelectorAll(s)].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.left < caja.left - 0.5 || r.right > caja.right + 0.5 ||
             r.top < caja.top - 0.5 || r.bottom > caja.bottom + 0.5;
    }).map((e) => (e.getAttribute('class') || e.tagName) + ' «' +
                  (e.textContent || '').trim().slice(0, 20) + '»');
  }, sel);
}

// Lo que hay que poder leer en el boleto impreso. El marco, el título, la
// rana y demás adorno ya no son elementos del DOM: vienen impresos en la
// foto de fondo del boleto «suertudito», así que no hay nada que comprobar
// ahí aparte de que no se encimen con lo que SÍ se pinta encima.
const LEIBLE = '.caja, .qr, .precio, .pie, .aviso, .fechas';

// El navegador. En un entorno donde Chromium ya viene instalado —como el de
// integración continua— se le pasa su ruta en CHROMIUM_BIN en vez de que
// Playwright se descargue el suyo.
const navegador = await chromium.launch(
  process.env.CHROMIUM_BIN ? { executablePath: process.env.CHROMIUM_BIN } : {});
const ctx = await navegador.newContext({ serviceWorkers: 'block' });
const pagina = await ctx.newPage();
const errores = [];
pagina.on('pageerror', (e) => errores.push(String(e)));
let cuerpoCreacion = null;
pagina.on('request', (r) => {
  if (r.url().endsWith('/functions/v1/sorteo') && r.postData() &&
      r.postData().includes('crear_rifa')) { cuerpoCreacion = JSON.parse(r.postData()); }
});

// ------------------------------------------------- PANEL SIN RIFAS ---------
// Una base recién estrenada, o borrada para volver a empezar. Antes el panel
// no dejaba ni entrar: pedía el estado de una rifa que no existía.
{
  console.log('\n== Panel con cero rifas ==');
  const ctx0 = await navegador.newContext({ serviceWorkers: 'block' });
  const p0 = await ctx0.newPage();
  const err0 = [];
  p0.on('pageerror', (e) => err0.push(String(e)));
  // Se le hace creer al panel que no hay nada.
  await p0.route('**/functions/v1/sorteo', async (ruta) => {
    const cuerpo = JSON.parse(ruta.request().postData() || '{}');
    if (cuerpo.accion === 'rifas') {
      return ruta.fulfill({ status: 200, contentType: 'application/json',
                            body: JSON.stringify({ rifas: [] }) });
    }
    return ruta.continue();
  });
  await p0.goto(BASE + '/panel.html');
  await p0.fill('#clave', 'secreta');
  await p0.click('#btnEntrar');
  await p0.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  ok('se puede entrar aunque no haya ninguna rifa', true);
  ok('y aterriza en Rifas, no en Sorteo', await p0.isVisible('#paneRifas'));
  ok('con el formulario de nueva rifa ya abierto',
     await p0.isVisible('#nvNombre'));
  ok('y lo dice en el encabezado',
     (await p0.textContent('#tituloRifa')).includes('Todavía no hay ninguna rifa'),
     await p0.textContent('#tituloRifa'));
  await p0.click('.pestana[data-panel="paneSorteo"]');
  ok('la pestaña Sorteo avisa que no hay nada que manejar',
     (await p0.textContent('#mensaje')).includes('Crea una'),
     await p0.textContent('#mensaje'));
  // Diseñar SIN ninguna rifa. Es el caso real de una base recién vaciada, y
  // era un callejón sin salida: el botón de guardar nacía deshabilitado.
  await p0.click('.pestana[data-panel="paneDiseno"]');
  await p0.waitForSelector('#vistaBoleto .boleto');
  ok('la pestaña Diseño sirve aunque no haya ninguna rifa',
     !(await p0.isDisabled('#btnGuardarDiseno')));
  ok('y el botón dice para qué va a servir lo que se guarde',
     (await p0.textContent('#btnGuardarDiseno')) === 'Guardar para la próxima rifa',
     await p0.textContent('#btnGuardarDiseno'));
  ok('y lo explica arriba, sin dejar a nadie adivinando',
     (await p0.textContent('#disenoDeQuien')).includes('próxima que crees'),
     await p0.textContent('#disenoDeQuien'));
  await p0.fill('#dsAviso', 'Aviso de prueba sin rifa todavía');
  await p0.click('#btnGuardarDiseno');
  await p0.waitForFunction(() =>
    document.getElementById('mensajeDiseno').textContent.includes('va a nacer'),
    null, { timeout: 10000 });
  ok('se guarda para la próxima rifa', true);

  ok('sin errores de JavaScript con la base vacía', err0.length === 0, err0.join(' | '));
  await ctx0.close();
}

// ---------------------------------------------------------------- PANEL ----
console.log('\n== Panel ==');
await pagina.goto(BASE + '/panel.html');
await pagina.waitForSelector('#clave');

// Ver lo que uno teclea: la clave es larga y se escribe en un celular.
ok('la clave nace oculta', await pagina.getAttribute('#clave', 'type') === 'password');
ok('la casilla nace apagada', !(await pagina.isChecked('#verClave')));
await pagina.check('#verClave');
ok('marcándola, la clave se ve', await pagina.getAttribute('#clave', 'type') === 'text');
await pagina.uncheck('#verClave');
ok('y desmarcándola vuelve a ocultarse',
   await pagina.getAttribute('#clave', 'type') === 'password');

// clave mala
await pagina.fill('#clave', 'nopes');
await pagina.click('#btnEntrar');
await pagina.waitForFunction(() => document.getElementById('mensajeClave').textContent.includes('incorrecta'));
ok('clave incorrecta se rechaza', true);
ok('el panel sigue oculto con clave mala', await pagina.isHidden('#pestanas'));

// clave buena
await pagina.fill('#clave', 'secreta');
await pagina.click('#btnEntrar');
await pagina.waitForSelector('#pestanas:not([hidden])');
ok('entra con la clave buena', true);
// `#pestanas` se destapa en cuanto arranca a pintar, pero cuál PESTAÑA
// queda abierta —Sorteo, con la rifa ya cargada— se decide un paso después,
// al terminar `pintar()`. Sin esperar eso de verdad, `isVisible` corría la
// carrera y a veces perdía: una condición de carrera que ya estaba ahí,
// agrandada —no causada— por cualquier cambio que alargue un pelo el
// arranque del script.
await pagina.waitForSelector('#paneSorteo:not([hidden])', { timeout: 15000 });
ok('abre en la pestaña Sorteo', await pagina.isVisible('#paneSorteo'));
ok('toma la rifa activa', (await pagina.textContent('#tituloRifa')) === 'Rifa El Muerde Manos',
   await pagina.textContent('#tituloRifa'));
ok('el subtítulo separa boletos de números, que ya no son lo mismo',
   /^Serie A · 2 boletos · 8 números · \d{1,2} \w+\.? \d{4},/.test(await pagina.textContent('#subtitulo')),
   await pagina.textContent('#subtitulo'));

// Las cuatro cifras de arriba, con los datos REALES de esta rifa —nada de
// muestra—: 2 boletos, 8 números, $50 c/u (de la base de prueba).
ok('«Boletos vendidos» trae el número real, no un cero ni una muestra',
   (await pagina.textContent('#statBoletos')) === '2', await pagina.textContent('#statBoletos'));
ok('«Números en juego» también', (await pagina.textContent('#statFolios')) === '8',
   await pagina.textContent('#statFolios'));
ok('«Recaudado» se calcula de precio × boletos, no se inventa',
   (await pagina.textContent('#statRecaudado')) === '$100.00', await pagina.textContent('#statRecaudado'));
ok('«Para el sorteo» dice días, no una fecha pelona',
   /\d+ días/.test(await pagina.textContent('#statFaltan')), await pagina.textContent('#statFaltan'));

// --- pestaña Rifas ---
console.log('\n== Rifas ==');
await pagina.click('.pestana[data-panel="paneRifas"]');
// Son las rifas sin archivar del servidor de prueba. El número va a mano a
// propósito: si alguien añade una al montaje y no lo actualiza, esta prueba
// lo dice, que es justo lo que se quiere de una lista que debe salir entera.
//
// Un solo número para esperar y para contar. Antes se esperaba «alguna
// tarjeta» y luego se contaban todas: eso es una carrera que gana el azar
// —si el navegador va un pelo lento, la cuenta sale corta y la prueba falla
// sin que nada esté roto—, y pasó de verdad al añadir rifas al montaje.
// Se espera la CUENTA y no la enésima tarjeta: `:nth-child` mira todos los
// hijos del contenedor, y entre ellos hay rifas archivadas que no se ven.
const RIFAS_SIN_ARCHIVAR = 11;
await pagina.waitForFunction(
  (n) => document.querySelectorAll('#listaRifas .rifa').length === n, RIFAS_SIN_ARCHIVAR);
const tarjetas = await pagina.$$('#listaRifas .rifa');
ok('lista todo el historial', tarjetas.length === RIFAS_SIN_ARCHIVAR,
   tarjetas.length + ' tarjetas');
ok('marca cuál se está manejando', await pagina.isVisible('#listaRifas .rifa.manejando'));
const textoVieja = await pagina.locator('.rifa', { hasText: 'Rifa de estreno' }).textContent();
ok('la rifa vieja conserva su ganador', textoVieja.includes('Ganador: Z-90001'), textoVieja.trim().replace(/\s+/g,' '));
const textoNueva = await pagina.locator('.rifa', { hasText: 'Rifa El Muerde Manos' }).textContent();
ok('calcula el ingreso por BOLETO, no por número',
   textoNueva.includes('$50 c/u') && textoNueva.includes('$100.00 en total'),
   textoNueva.trim().replace(/\s+/g,' '));

// --- hoja de boletos de una rifa vieja ---
console.log('\n== Hoja para imprimir ==');
const [hoja] = await Promise.all([
  ctx.waitForEvent('page'),
  pagina.locator('.rifa', { hasText: 'Rifa de estreno' }).getByText('Hoja de boletos').click(),
]);
await hoja.waitForLoadState('domcontentloaded');
await hoja.waitForSelector('.boleto');
const boletosHoja = await hoja.$$('.boleto');
ok('la hoja trae un boleto de papel por cada boleto, no por folio',
   boletosHoja.length === 1, boletosHoja.length + ' boletos');
const numerosHoja = await hoja.$$eval('.boleto .num', (n) => n.map((e) => e.textContent));
ok('y cada boleto imprime TODOS sus números',
   numerosHoja.join(' ') === '90001 90002', numerosHoja.join(' '));
ok('imprime un solo código para todo el boleto',
   (await hoja.textContent('.boleto .codigo')) === 'Código ZZZZ');
ok('y su número de boleto, el que va en el QR',
   (await hoja.textContent('.boleto .serial')) === '9000009001',
   await hoja.textContent('.boleto .serial'));
ok('trae botón de imprimir/PDF', await hoja.isVisible('button'));

// el QR tiene que decodificarse de verdad
const caja = await hoja.$('.boleto .qr');
const foto = await caja.screenshot({ scale: 'css' });
const png = PNG.sync.read(foto);
const leido = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
ok('el QR se lee y apunta al boleto correcto',
   !!leido && leido.data === BASE + '/?b=9000009001&c=ZZZZ', leido ? leido.data : 'no se pudo leer');
await hoja.close();

// --- crear una rifa nueva ---
console.log('\n== Nueva rifa ==');
await pagina.click('#cajaNueva > summary');
ok('la casilla de boletos arranca vacía: el número lo elige quien crea la rifa',
   (await pagina.inputValue('#nvCantidad')) === '',
   JSON.stringify(await pagina.inputValue('#nvCantidad')));
// El tope ya no se cuenta en boletos sino en números: con 4 por boleto,
// en 4 dígitos (la cantidad por omisión ahora, para el estilo de rifa
// tradicional) caben 2,700 números, o sea 675 boletos.
ok('el tope que anuncia descuenta los números por boleto',
   (await pagina.textContent('#cuentaNueva')).includes('675 boletos'),
   await pagina.textContent('#cuentaNueva'));

await pagina.click('#atajosCantidad button[data-cantidad="25"]');
ok('los atajos llenan la casilla', (await pagina.inputValue('#nvCantidad')) === '25');
ok('y el resumen dice boletos y números por separado',
   (await pagina.textContent('#cuentaNueva'))
     .includes('25 boletos con 4 números cada uno: 100 folios de 4 dígitos'),
   await pagina.textContent('#cuentaNueva'));

// avisa antes de apretar el botón, no después
await pagina.fill('#nvDigitos', '4');
await pagina.fill('#nvCantidad', '4000');
ok('avisa cuando los folios no alcanzan para tantos boletos',
   (await pagina.textContent('#cuentaNueva')).includes('no caben en el tope de 2,700'),
   await pagina.textContent('#cuentaNueva'));

// El caso real que lo motivó: una rifa de 250 boletos × 4 números, tope
// puesto en 1000 exacto —justo lo que hacía falta—, con una canasta de
// cuatro dígitos (bolitas 0 y 1 en la de más a la izquierda). De los 1000
// folios, 999 empiezan en 0 y SOLO UNO en 1: la bolita del 1 casi nunca
// encuentra pareja al sacarla en vivo. Esto no se vio hasta tener los
// boletos ya impresos en la mano — de ahí el aviso, antes de generar nada.
await pagina.fill('#nvDigitos', '4');
await pagina.fill('#nvCantidad', '250');
await pagina.fill('#nvFoliosPorBoleto', '4');
await pagina.fill('#nvTope', '1000');
ok('avisa cuando el tope deja casi vacía la canasta de más a la izquierda, con las dos salidas',
   (await pagina.textContent('#cuentaNueva')).includes('casi vacía') &&
   (await pagina.textContent('#cuentaNueva')).includes('sube el tope hasta 1,999') &&
   (await pagina.textContent('#cuentaNueva')).includes('bájalo a 999'),
   await pagina.textContent('#cuentaNueva'));
await pagina.fill('#nvTope', '1999');
ok('y con el tope que SÍ aprovecha esa bolita, el aviso desaparece',
   !(await pagina.textContent('#cuentaNueva')).includes('casi vacía'),
   await pagina.textContent('#cuentaNueva'));

// El aviso de arriba solo cubre la canasta de la izquierda. Pero el mismo
// tope 1999, con muchos menos folios impresos, deja la MAYORÍA de las
// sacadas posibles sin ningún boleto que les corresponda —sin que el aviso
// de arriba lo note, porque ahí las dos bolitas de la izquierda SÍ están
// bien repartidas: el problema es que casi no hay boletos, no el reparto—.
// El espacio real con tope 1999 es de 0 a 1999: 2,000 números, no 1999 —el
// 0000 también juega—. Con 250×4 = 1000 folios de esos 2,000 (exacto 50%)
// el aviso de cobertura todavía no salta: justo pasa la mitad.
ok('con más de la mitad de las canastas cubiertas, no avisa por cobertura',
   !(await pagina.textContent('#cuentaNueva')).includes('esa saca no tiene ganador'),
   await pagina.textContent('#cuentaNueva'));

await pagina.fill('#nvCantidad', '10');
ok('con pocos boletos sobre un tope grande, avisa cuánto quedó sin cubrir y qué hacer en vivo',
   (await pagina.textContent('#cuentaNueva')).includes('40') &&
   (await pagina.textContent('#cuentaNueva')).includes('2,000') &&
   (await pagina.textContent('#cuentaNueva')).includes('esa saca no tiene ganador'),
   await pagina.textContent('#cuentaNueva'));
await pagina.fill('#nvCantidad', '250');

await pagina.fill('#nvTope', '');
await pagina.fill('#nvFoliosPorBoleto', '4');
await pagina.fill('#nvDigitos', '5');

await pagina.fill('#nvNombre', 'Rifa de prueba');
await pagina.fill('#nvSerie', 'B');
await pagina.fill('#nvFecha', '2026-12-24T20:00');
await pagina.fill('#nvCantidad', '4');
await pagina.fill('#nvPrecio', '100');
ok('el resumen calcula lo que suma el lote',
   (await pagina.textContent('#cuentaNueva')).includes('$400.00'),
   await pagina.textContent('#cuentaNueva'));
await pagina.click('#btnCrear');
await pagina.waitForFunction(() => document.getElementById('mensajeNueva').textContent.includes('confirmar'));
ok('pide confirmar antes de generar folios', true);
const [hoja2] = await Promise.all([
  ctx.waitForEvent('page'),
  pagina.click('#btnCrear'),
]);
await hoja2.waitForSelector('.boleto');
ok('genera los boletos pedidos', (await hoja2.$$('.boleto')).length === 4);
const numerosNueva = await hoja2.$$eval('.boleto .num', (n) => n.map((e) => e.textContent));
ok('y cada uno con sus cuatro números', numerosNueva.length === 16, numerosNueva.length + ' números');
await hoja2.close();

// Crear una rifa deja el panel manejándola: si no, se quedaba con la
// anterior —normalmente ya cerrada— y parecía trabado.
await pagina.waitForSelector('#paneSorteo:not([hidden])', { timeout: 15000 });
ok('tras crearla, el panel salta solo a la pestaña Sorteo', true);
ok('y ya está manejando la rifa nueva, no la anterior',
   (await pagina.textContent('#tituloRifa')) === 'Rifa de prueba',
   await pagina.textContent('#tituloRifa'));
ok('lo dice en voz alta',
   (await pagina.textContent('#mensaje')).includes('El panel ya la está manejando'),
   await pagina.textContent('#mensaje'));

await pagina.click('.pestana[data-panel="paneRifas"]');
// Las de arriba más la que se acaba de crear. Mismo cuidado: se espera a que
// estén TODAS, no a que haya alguna.
const CON_LA_NUEVA = RIFAS_SIN_ARCHIVAR + 1;
await pagina.waitForFunction(
  (n) => document.querySelectorAll('#listaRifas .rifa').length === n, CON_LA_NUEVA);
ok('la rifa nueva entra al historial',
   (await pagina.$$('#listaRifas .rifa')).length === CON_LA_NUEVA);
ok('y queda marcada como la que se maneja',
   (await pagina.locator('.rifa.manejando').textContent()).includes('Rifa de prueba'),
   (await pagina.locator('.rifa.manejando').textContent()).replace(/\s+/g, ' ').slice(0, 60));
await pagina.click('#cajaNueva > summary');
ok('el formulario queda limpio para la siguiente',
   (await pagina.inputValue('#nvNombre')) === '' &&
   (await pagina.inputValue('#nvCantidad')) === '');

// la hora tecleada se guarda como hora del evento, no del navegador que la
// escribió: 20:00 en Ciudad de México son las 02:00 UTC del día siguiente.
ok('manda la hora en la zona del evento, no la del navegador',
   cuerpoCreacion && cuerpoCreacion.fecha_sorteo === '2026-12-25T02:00:00.000Z',
   cuerpoCreacion && cuerpoCreacion.fecha_sorteo);

// --- sorteo de rango chico: números que SÍ se repiten entre rifas ---
// Aparte y con su propio navegador: crea rifas de verdad en el servidor de
// prueba, y eso le movería el conteo a las pruebas de más arriba si se
// colara en medio de ellas.
console.log('\n== Sorteo de rango chico (tope) ==');
{
  const ctxT = await navegador.newContext({ serviceWorkers: 'block' });
  const pt = await ctxT.newPage();
  const errT = [];
  pt.on('pageerror', (e) => errT.push(String(e)));
  await pt.goto(BASE + '/panel.html');
  await pt.fill('#clave', 'secreta');
  await pt.click('#btnEntrar');
  await pt.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  await pt.click('.pestana[data-panel="paneRifas"]');

  /**
   * Tope = EXACTAMENTE los folios que hacen falta (2 boletos × 4 números =
   * 8, tope 7): el espacio real va de 0 a tope —0 a 7, ocho números—, así
   * que la rifa queda obligada a usar los ocho completos, sin dejarlo a la
   * suerte de una corrida de pruebas a otra.
   */
  async function crearConTope(nombre) {
    await pt.click('#cajaNueva > summary');
    await pt.fill('#nvNombre', nombre);
    await pt.fill('#nvSerie', 'T');
    await pt.fill('#nvFecha', '2026-12-24T20:00');
    await pt.fill('#nvTope', '7');
    await pt.fill('#nvCantidad', '2');
    await pt.fill('#nvFoliosPorBoleto', '4');
    await pt.click('#btnCrear');
    await pt.waitForFunction(() => document.getElementById('mensajeNueva').textContent.includes('confirmar'));
    const [hojaN] = await Promise.all([ctxT.waitForEvent('page'), pt.click('#btnCrear')]);
    await hojaN.waitForSelector('.boleto');
    const boletosInfo = await hojaN.$$eval('.boleto', (arts) => arts.map((a) => ({
      numeros: [...a.querySelectorAll('.num')].map((e) => e.textContent),
      codigo: a.querySelector('.codigo').textContent.replace('Código ', '').trim(),
    })));
    await hojaN.close();
    // Crear una rifa salta solo a la pestaña Sorteo: se regresa a Rifas
    // para que la siguiente llamada a esta función encuentre «Nueva rifa».
    await pt.waitForSelector('#paneSorteo:not([hidden])', { timeout: 15000 });
    await pt.click('.pestana[data-panel="paneRifas"]');
    await pt.waitForSelector('#cajaNueva > summary');
    return boletosInfo;
  }

  const uno = await crearConTope('Rifa Tope Uno');
  const numerosUno = uno.flatMap((b) => b.numeros);
  ok('el tope de 7 produce folios de 4 dígitos, con cero a la izquierda',
     numerosUno.every((n) => /^\d{4}$/.test(n)), numerosUno.join(' '));

  const dos = await crearConTope('Rifa Tope Dos');
  const numerosDos = dos.flatMap((b) => b.numeros);
  ok('la segunda rifa con el mismo tope repite exactamente los mismos ocho números',
     new Set(numerosUno).size === 8 && new Set(numerosDos).size === 8 &&
     numerosUno.slice().sort().join(',') === numerosDos.slice().sort().join(','),
     'uno: ' + numerosUno.join(',') + ' | dos: ' + numerosDos.join(','));

  // El mismo número, con el código de cada rifa, tiene que resolver a SU
  // propia rifa — y no a la otra, aunque el folio sea idéntico.
  const folioCompartido = uno[0].numeros[0];
  const codigoUno = uno[0].codigo;
  const boletoDos = dos.find((b) => b.numeros.includes(folioCompartido));
  const codigoDos = boletoDos.codigo;

  await pt.click('.pestana[data-panel="paneVerificar"]');
  await pt.fill('#vfFolio', folioCompartido);
  await pt.fill('#vfCodigo', codigoUno);
  await pt.click('#btnVerificar');
  await pt.waitForSelector('#resultadoVerificar:not([hidden])');
  ok('con el código de la primera rifa, el mismo número resuelve a ESA rifa',
     (await pt.textContent('#resultadoVerificar')).includes('Rifa Tope Uno'),
     (await pt.textContent('#resultadoVerificar')).replace(/\s+/g, ' '));

  await pt.fill('#vfCodigo', codigoDos);
  await pt.click('#btnVerificar');
  await pt.waitForFunction((esperado) =>
    document.getElementById('resultadoVerificar').textContent.includes(esperado),
    'Rifa Tope Dos', { timeout: 10000 });
  ok('y con el código de la segunda, el MISMO número resuelve a la otra rifa',
     (await pt.textContent('#resultadoVerificar')).includes('Rifa Tope Dos'),
     (await pt.textContent('#resultadoVerificar')).replace(/\s+/g, ' '));

  ok('sin errores de JavaScript con el sorteo de rango chico', errT.length === 0, errT.join(' | '));
  await ctxT.close();
}

// --- pasar el mando a otra rifa ---
console.log('\n== Cambiar de rifa ==');
await pagina.locator('.rifa', { hasText: 'Rifa de estreno' })
  .getByText('Manejar esta').click();
await pagina.waitForFunction(() => document.getElementById('mensajeRifas').textContent.includes('Ahora manejas'));
ok('el panel cambia de rifa', (await pagina.textContent('#tituloRifa')) === 'Rifa de estreno',
   await pagina.textContent('#tituloRifa'));

// --- verificador ---
console.log('\n== Verificar boleto ==');
await pagina.click('.pestana[data-panel="paneVerificar"]');
await pagina.fill('#vfFolio', 'A-11052');      // con prefijo de serie, como viene impreso
await pagina.fill('#vfCodigo', 'r5vr');        // en minúsculas, como lo teclea cualquiera
await pagina.click('#btnVerificar');
await pagina.waitForSelector('#resultadoVerificar:not([hidden])');
ok('acepta el boleto original', (await pagina.getAttribute('#resultadoVerificar', 'class')).includes('valido'));
ok('dice de qué rifa es', (await pagina.textContent('#resultadoVerificar')).includes('Rifa El Muerde Manos'),
   (await pagina.textContent('#resultadoVerificar')).replace(/\s+/g,' '));

await pagina.fill('#vfCodigo', 'XXXX');
await pagina.click('#btnVerificar');
await pagina.waitForFunction(() =>
  document.getElementById('resultadoVerificar').className.includes('falso'));
ok('rechaza un código inventado', true);

await pagina.fill('#vfFolio', '90001');
await pagina.fill('#vfCodigo', 'ZZZZ');
await pagina.click('#btnVerificar');
await pagina.waitForFunction(() =>
  document.getElementById('resultadoVerificar').textContent.includes('GANADOR'));
ok('reconoce el boleto ganador de una rifa vieja', true);

// ------------------------ UN FOLIO QUE EXISTE EN DOS RIFAS -----------------
/*
 * El caso que pasó de verdad: el folio 0215 con código SG74 existe a la vez
 * en dos rifas. Cuatro caracteres sobre un alfabeto de 32 son 1.048.576
 * códigos, y con miles de parejas de boletos compartiendo folio las
 * coincidencias llegan.
 *
 * Antes, verificar por el número grande tomaba «el primero que cuadre»: con
 * dos candidatos eso era echarlo a la suerte, y podía contestar con el boleto
 * de la otra rifa y con él su veredicto de ganador. Pagar un premio con eso
 * es el daño que estas pruebas existen para impedir.
 */
console.log('\n== Un folio que existe en dos rifas ==');

async function manejar(nombre) {
  await pagina.click('.pestana[data-panel="paneRifas"]');
  await pagina.locator('.rifa', { hasText: nombre }).getByText('Manejar esta').click();
  await pagina.waitForFunction(() =>
    document.getElementById('mensajeRifas').textContent.includes('Ahora manejas'));
  await pagina.click('.pestana[data-panel="paneVerificar"]');
}

async function comprobar(folio, codigo) {
  await pagina.fill('#vfFolio', folio);
  await pagina.fill('#vfCodigo', codigo);
  await pagina.click('#btnVerificar');
  // Al pulsar, el recuadro se esconde y no vuelve hasta que el servidor
  // contesta. Esperar a que reaparezca evita leer el veredicto ANTERIOR, que
  // es justo lo que haría pasar estas pruebas sin haber comprobado nada.
  await pagina.waitForFunction(() =>
    document.getElementById('resultadoVerificar').hidden === false, null, { timeout: 10000 });
  return (await pagina.textContent('#resultadoVerificar')).replace(/\s+/g, ' ');
}

// Sea cual sea la rifa abierta, el folio suelto NO distingue los dos papeles.
// Las tres veces tiene que contestar lo mismo: que no se puede saber.
//
// La segunda es la que de verdad importa, y es la que Codex señaló en el #63:
// con la rifa del 14 abierta —la que tiene el 0215 como ganador— un primer
// arreglo elegía «el de la rifa abierta» y cantaba ganador al papel del 12.
// Es el caso en que se paga, así que es el caso que no puede fallar.
for (const abierta of ['BONO CHOQUE DOCE', 'BONO CHOQUE CATORCE', 'Rifa El Muerde Manos']) {
  await manejar(abierta);
  const v = await comprobar('0215', 'SG74');
  ok('con «' + abierta + '» abierta, el 0215 suelto no se resuelve: es ambiguo',
     v.includes('No se puede saber de qué rifa es'), v);
  ok('  …y NO canta ningún ganador', !v.includes('GANADOR'), v);
  ok('  …y manda al QR o al serial del pie',
     v.includes('QR') && v.includes('serial'), v);
}

// El serial sí distingue los papeles, y es la salida que se le ofrece a quien
// atiende. Con la rifa del 14 abierta, cada serial lleva a SU rifa.
await manejar('BONO CHOQUE CATORCE');
let veredicto = await comprobar('6355808537', 'SG74');
ok('el serial del boleto del 12 lleva a la rifa del 12, no a la abierta',
   veredicto.includes('BONO CHOQUE DOCE') && !veredicto.includes('CATORCE ·'), veredicto);
ok('y no lo da por ganador: esa rifa no ha sorteado',
   veredicto.includes('sorteo pendiente') && !veredicto.includes('ES EL BOLETO GANADOR'),
   veredicto);
ok('y avisa de que ese papel NO es de la rifa abierta',
   veredicto.includes('NO es de la rifa que tienes abierta'), veredicto);

veredicto = await comprobar('2204642818', 'SG74');
ok('y el serial del boleto del 14 sí es el ganador de la rifa abierta',
   veredicto.includes('BONO CHOQUE CATORCE') && veredicto.includes('ES EL BOLETO GANADOR'),
   veredicto);
ok('y de ese no se avisa nada, porque es de la rifa abierta',
   !veredicto.includes('NO es de la rifa que tienes abierta'), veredicto);

// El panel se deja como estaba antes de este bloque.
await manejar('Rifa de estreno');

// ------------------------------------------------------------- BOLETO ------
console.log('\n== Pantalla del participante ==');
const p2 = await ctx.newPage();
const err2 = [];
p2.on('pageerror', (e) => err2.push(String(e)));

// boleto de la rifa vieja: tiene que enseñar SU rifa, no la activa
await p2.goto(BASE + '/?b=9000009001&c=ZZZZ');
await p2.waitForSelector('#vistaResultado:not([hidden])', { timeout: 15000 });
ok('un boleto viejo abre en su propio resultado', true);
ok('lo pone a nombre de su rifa, no de la activa',
   (await p2.textContent('#tituloRifa')) === 'Rifa de estreno', await p2.textContent('#tituloRifa'));

// Un boleto lleva varios números: se enseñan TODOS, con su serie.
const numerosViejo = await p2.$$eval('#folios .folio', (n) => n.map((e) => e.textContent));
ok('enseña los dos números del boleto, no uno solo',
   numerosViejo.join(' ') === 'Z-90001 Z-90002', numerosViejo.join(' '));
ok('y le dice que ganó', (await p2.textContent('#veredicto')).includes('Ganaste'),
   await p2.textContent('#veredicto'));
const marcado = await p2.$$eval('#folios .folioGanador', (n) => n.map((e) => e.textContent));
ok('marca cuál de sus números fue el ganador, y solo ese',
   marcado.length === 1 && marcado[0] === 'Z-90001', marcado.join(' ') || 'ninguno marcado');

// boleto de la rifa en espera
await p2.goto(BASE + '/?b=9000001052&c=R5VR');
await p2.waitForSelector('#vistaEspera:not([hidden])', { timeout: 15000 });
ok('un boleto de la rifa pendiente ve la cuenta regresiva', true);
ok('con el nombre de su rifa', (await p2.textContent('#tituloRifa')) === 'Rifa El Muerde Manos');
const numerosEspera = await p2.$$eval('#folios .folio', (n) => n.map((e) => e.textContent));
ok('con sus cuatro números y su serie',
   numerosEspera.join(' ') === 'A-11052 A-11053 A-11054 A-11055', numerosEspera.join(' '));
ok('y ninguno marcado como ganador antes del sorteo',
   (await p2.$$('#folios .folioGanador')).length === 0);

// boleto falso
await p2.goto(BASE + '/?b=9000001052&c=0000');
await p2.waitForSelector('#vistaInvalido:not([hidden])', { timeout: 15000 });
ok('un código que no cuadra sale como boleto no válido', true);

// --------------------------------------- RESOLVER LA RIFA, CON RED LENTA ---
// El bug real que motivó esta prueba: si el PRIMER intento de saber a qué
// rifa pertenece el boleto se cuelga (red saturada al escanear el QR, el
// momento más probable para que pase), la página seguía funcionando a
// simple vista —el reloj corre solo— pero `rifaId` nunca se llegaba a
// llenar, y sin él el sondeo y el canal en vivo se quedaban mudos PARA
// SIEMPRE: ni con la red ya de vuelta se enteraba de la transmisión ni del
// ganador. Contexto aparte, con su propia interceptación de red —no se
// puede colar en `p2`, que otras pruebas siguen usando sin esperar colgarse—.
{
  console.log('\n== Resolver la rifa cuando el primer intento se cuelga ==');
  const ctxR = await navegador.newContext({ serviceWorkers: 'block' });
  const pr = await ctxR.newPage();
  const errR = [];
  pr.on('pageerror', (e) => errR.push(String(e)));

  let llamadasRpc = 0;
  await pr.route('**/rest/v1/rpc/rifa_de_boleto', async (ruta) => {
    llamadasRpc++;
    if (llamadasRpc === 1) {
      // Más que el límite de la página (7 s por omisión): fuerza el mismo
      // tiempo agotado que daría una antena saturada.
      await new Promise((r) => setTimeout(r, 8000));
      return ruta.abort('timedout');
    }
    return ruta.continue();
  });

  await pr.goto(BASE + '/?b=9000001052&c=R5VR');
  await pr.waitForSelector('#vistaEspera:not([hidden]), #vistaEnVivo:not([hidden])', { timeout: 15000 });
  ok('con la red colgada, la pantalla igual se pinta —guiada por el reloj—',
     (await pr.textContent('#tituloRifa')) === 'Rifa', await pr.textContent('#tituloRifa'));

  // Vuelve la red: el mismo evento que dispara un teléfono real.
  await pr.evaluate(() => window.dispatchEvent(new Event('online')));
  await pr.waitForFunction(
    () => document.getElementById('tituloRifa').textContent === 'Rifa El Muerde Manos',
    null, { timeout: 15000 }
  );
  ok('y al volver la red, SÍ se entera de cuál es su rifa —ya no se queda muda—',
     true, 'tras «online»: ' + llamadasRpc + ' llamadas a rifa_de_boleto');

  ok('sin errores de JavaScript resolviendo la rifa con red lenta',
     errR.length === 0, errR.join(' | '));
  await ctxR.close();
}

await pagina.click('.pestana[data-panel="paneSorteo"]');

// Una rifa se puede cerrar sin revelar a nadie. Ahí no hay perdedores.
await p2.goto(BASE + '/?b=9000000301&c=SSSS');
await p2.waitForSelector('#vistaResultado:not([hidden])', { timeout: 15000 });
ok('una rifa cerrada sin ganador no le dice «no ganaste» a nadie',
   (await p2.textContent('#veredicto')) === 'Rifa cerrada',
   await p2.textContent('#veredicto'));
ok('ni le enseña un hueco donde iría el folio',
   !(await p2.textContent('#notaResultado')).includes('null') &&
   (await p2.textContent('#notaResultado')).includes('Conserva tu boleto'),
   await p2.textContent('#notaResultado'));

// ------------------------------------------- COTEJO DEL FOLIO -------------
console.log('\n== Cotejo del folio ganador ==');
await pagina.click('.pestana[data-panel="paneRifas"]');
await pagina.locator('.rifa', { hasText: 'Rifa El Muerde Manos' }).getByText('Manejar esta').click();
await pagina.waitForFunction(() =>
  document.getElementById('mensajeRifas').textContent.includes('Ahora manejas'));
await pagina.click('.pestana[data-panel="paneSorteo"]');

ok('revelar arranca apagado, sin folio que cotejar',
   await pagina.isDisabled('#btnRevelarFolio'));

await pagina.fill('#folioGanador', '99999');
await pagina.waitForFunction(() =>
  document.getElementById('cotejoFolio').className.includes('ajeno'), null, { timeout: 10000 });
ok('un folio ajeno se marca antes de revelar, no después',
   (await pagina.textContent('#cotejoRotulo')).includes('no es de esta rifa'),
   await pagina.textContent('#cotejoRotulo'));
ok('y el botón sigue apagado', await pagina.isDisabled('#btnRevelarFolio'));

await pagina.fill('#folioGanador', '11052');
await pagina.waitForFunction(() =>
  document.getElementById('cotejoFolio').className.includes('bien'), null, { timeout: 10000 });
// La bolita trae un número, pero lo que hay que pedir es el PAPEL. El cotejo
// enseña de qué boleto salió, con su código y sus otros números.
const cotejo = await pagina.textContent('#cotejoCodigo');
ok('el cotejo dice de qué boleto salió la bolita',
   cotejo.includes('boleto 9000001052'), cotejo);
ok('con el código del papel para comparar', cotejo.includes('código R5VR'), cotejo);
ok('y los otros números del mismo boleto, para no confundirlo',
   cotejo.includes('A-11053') && cotejo.includes('A-11054') && cotejo.includes('A-11055'), cotejo);
ok('sin repetir el número que salió', !cotejo.includes('sus otros números: A-11052'), cotejo);
ok('con su serie delante',
   (await pagina.textContent('#cotejoNumero')) === 'A-11052',
   await pagina.textContent('#cotejoNumero'));
ok('y ahora sí se puede revelar', !(await pagina.isDisabled('#btnRevelarFolio')));

// acepta el folio tal como viene impreso, con la serie pegada
await pagina.fill('#folioGanador', 'A-11053');
await pagina.waitForFunction(() =>
  document.getElementById('cotejoNumero').textContent === 'A-11053', null, { timeout: 10000 });
ok('acepta el folio tecleado con la serie, como viene en el boleto', true);

// cambiar el folio tiene que tumbar una confirmación a medias
await pagina.click('#btnRevelarFolio');
await pagina.waitForFunction(() => document.getElementById('mensaje').textContent.includes('confirmar'));
await pagina.fill('#folioGanador', '11060');
await pagina.waitForFunction(() =>
  document.getElementById('cotejoCodigo').textContent.includes('código EFGH'), null, { timeout: 10000 });
await pagina.click('#btnRevelarFolio');
await pagina.waitForFunction(() => document.getElementById('mensaje').textContent.includes('confirmar'));
ok('cambiar el folio anula la confirmación anterior: vuelve a pedirla', true);
await pagina.fill('#folioGanador', '');

// ------------------------------------------------- SORTEO EN VIVO ---------
console.log('\n== El sorteo, de punta a punta ==');
// En su propio contexto: así el teléfono del participante no queda «en
// segundo plano» cuando el panel toma el foco, que es lo que pasa de verdad.
const ctx3 = await navegador.newContext({ serviceWorkers: 'block' });
const p3 = await ctx3.newPage();
const err3 = [];
p3.on('pageerror', (e) => err3.push(String(e)));

// La hora del sorteo de esta rifa se fijó al ARRANCAR el servidor de prueba
// (unos segundos adelante, a propósito), pero esta sección corre varios
// minutos después, cuando ya pasó de sobra. Se reescribe aquí, al momento,
// para que la cuenta regresiva de verdad tenga unos segundos que contar
// —y de paso se comprueba el cruce real a «en vivo», que ahora es la ÚNICA
// forma en que eso pasa: ya no hay botón «Transmitir» que lo adelante—.
const fechaSorteoPrueba = new Date(Date.now() + 3000).toISOString();
await p3.route('**/rest/v1/rpc/rifa_de_boleto', async (ruta) => {
  const resp = await ruta.fetch();
  const datos = await resp.json();
  if (datos[0]) { datos[0].fecha_sorteo = fechaSorteoPrueba; }
  await ruta.fulfill({ response: resp, json: datos });
});
await p3.route('**/rest/v1/rifas*', async (ruta) => {
  const resp = await ruta.fetch();
  const datos = await resp.json();
  (Array.isArray(datos) ? datos : [datos]).forEach((r) => { if (r) { r.fecha_sorteo = fechaSorteoPrueba; } });
  await ruta.fulfill({ response: resp, json: datos });
});

await p3.goto(BASE + '/?b=9000000501&c=PPPP');
await p3.waitForSelector('#vistaEspera:not([hidden])', { timeout: 15000 });
ok('el boleto arranca en la cuenta regresiva', true);

// El panel toma esa rifa. Ya no hay ningún botón «Transmitir» que tocar: el
// paso a «en vivo» lo decide solo el reloj de cada teléfono, cruzando la
// hora del sorteo —pedido explícito del dueño, sin video de YouTube—.
await pagina.click('.pestana[data-panel="paneRifas"]');
await pagina.locator('.rifa', { hasText: 'Rifa que va a empezar' })
  .getByText('Manejar esta').click();
await pagina.waitForFunction(() =>
  document.getElementById('mensajeRifas').textContent.includes('Ahora manejas'));
await pagina.click('.pestana[data-panel="paneSorteo"]');

await p3.waitForSelector('#vistaEnVivo:not([hidden])', { timeout: 15000 });
ok('el teléfono cambia solo a «en vivo» al cruzar la hora, sin que nadie toque nada en el panel', true);
ok('con el letrero de siempre',
   (await p3.textContent('#vistaEnVivo .destacada')) === 'La rifa se está llevando a cabo',
   await p3.textContent('#vistaEnVivo .destacada'));
ok('y sin ningún botón ni enlace de transmisión —se quitó entero—',
   (await p3.locator('#verAqui, #alternaTransmision, #marcoVideo').count()) === 0);

// Revelar un número del OTRO boleto: así el teléfono que está abierto tiene
// que perder con sus dos números, que es lo que se quiere comprobar. Con uno
// del suyo ganaría, y la prueba de la derrota no probaría nada.
await pagina.fill('#folioGanador', '55503');
await pagina.click('#btnRevelarFolio');
await pagina.waitForFunction(() => document.getElementById('mensaje').textContent.includes('confirmar'));
ok('revelar pide confirmación', true);
await pagina.click('#btnRevelarFolio');
// El refresco de cortesía puede reescribir el aviso con la otra redacción
// («Folio ganador: … registrado y bloqueado»). Las dos dicen lo mismo, así
// que lo que se comprueba es que el folio quede a la vista.
await pagina.waitForFunction(() =>
  document.getElementById('mensaje').textContent.includes('55503'));
ok('queda registrado el ganador', true);
ok('y ya no deja volver a revelar', await pagina.isDisabled('#btnRevelarFolio'));

await p3.waitForSelector('#vistaResultado:not([hidden])', { timeout: 25000 });
ok('el teléfono se entera del resultado solo', true);
ok('a un boleto cuyos DOS números fallaron le toca perder',
   (await p3.textContent('#veredicto')).includes('No ganaste'), await p3.textContent('#veredicto'));
ok('pero le dice cuál ganó',
   (await p3.textContent('#notaResultado')).includes('55503'), await p3.textContent('#notaResultado'));
ok('y no le marca ninguno de los suyos como ganador',
   (await p3.$$('#folios .folioGanador')).length === 0);
ok('sin errores de JavaScript en el sorteo', err3.length === 0, err3.join(' | '));

// ------------------------------------------------- DIAGNÓSTICO ------------
// Esta página existe para no mentir: si dice «Todo en orden» el domingo, más
// vale que sea verdad.
console.log('\n== Diagnóstico de red ==');
const ctxD = await navegador.newContext({ serviceWorkers: 'block' });
const diag = await ctxD.newPage();
const errD = [];
diag.on('pageerror', (e) => errD.push(String(e)));

await diag.goto(BASE + '/diagnostico.html');
await diag.waitForFunction(() =>
  !document.getElementById('veredicto').textContent.includes('Midiendo'), null, { timeout: 20000 });

ok('prueba el sitio', (await diag.getAttribute('#p-sitio', 'class')).includes('bien'),
   await diag.textContent('#d-sitio'));
ok('prueba la base de datos', (await diag.getAttribute('#p-base', 'class')).includes('bien'),
   await diag.textContent('#d-base'));
ok('y ahora también el motor del panel',
   (await diag.getAttribute('#p-panel', 'class')).includes('bien'),
   await diag.textContent('#d-panel'));
ok('que se comprueba sin mandar ninguna clave',
   (await diag.textContent('#d-panel')).includes('pide clave'),
   await diag.textContent('#d-panel'));
ok('con todo arriba, el veredicto es que sí sirve',
   (await diag.textContent('#veredicto')) === 'Todo en orden',
   await diag.textContent('#veredicto'));

// Y el caso que antes salía en verde engañando: base viva, panel caído.
const diag2 = await ctxD.newPage();
diag2.on('pageerror', (e) => errD.push(String(e)));
await diag2.route('**/functions/v1/sorteo', (ruta) => ruta.abort());
await diag2.goto(BASE + '/diagnostico.html');
await diag2.waitForFunction(() =>
  !document.getElementById('veredicto').textContent.includes('Midiendo'), null, { timeout: 25000 });
ok('con el panel caído, la base sigue en verde',
   (await diag2.getAttribute('#p-base', 'class')).includes('bien'));
ok('pero el motor del panel sale en rojo',
   (await diag2.getAttribute('#p-panel', 'class')).includes('mal'),
   await diag2.textContent('#d-panel'));
ok('y el veredicto YA NO dice que todo está en orden',
   (await diag2.textContent('#veredicto')) === 'El panel no va a poder revelar',
   await diag2.textContent('#veredicto'));
ok('sin errores de JavaScript en el diagnóstico', errD.length === 0, errD.join(' | '));
await ctxD.close();

// --------------------------------------------------------------- DISEÑO ----
// Aparte y con su propio navegador: guarda un diseño en el servidor de prueba
// y eso cambiaría la hoja que revisan las demás.
{
  console.log('\n== Diseño del boleto ==');
  const ctxG = await navegador.newContext({ serviceWorkers: 'block' });
  const pg = await ctxG.newPage();
  const errG = [];
  pg.on('pageerror', (e) => errG.push(String(e)));
  await pg.goto(BASE + '/panel.html');
  await pg.fill('#clave', 'secreta');
  await pg.click('#btnEntrar');
  await pg.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });

  // Cuál rifa se maneja se deja dicho aquí y no se hereda: las pruebas de más
  // arriba mueven la rifa activa, y el diseño es de la rifa que se maneja.
  await pg.click('.pestana[data-panel="paneRifas"]');
  await pg.waitForSelector('#listaRifas .rifa');
  await pg.locator('.rifa', { hasText: 'Rifa El Muerde Manos' }).getByText('Manejar esta').click();
  await pg.waitForFunction(() =>
    document.getElementById('tituloRifa').textContent === 'Rifa El Muerde Manos',
    null, { timeout: 10000 });

  await pg.click('.pestana[data-panel="paneDiseno"]');
  ok('hay una pestaña Diseño y se abre', await pg.isVisible('#paneDiseno'));
  ok('y dice de cuál rifa es el boleto que se está diseñando',
     (await pg.textContent('#disenoDeQuien')).includes('Rifa El Muerde Manos'),
     await pg.textContent('#disenoDeQuien'));

  // La vista previa dibuja un boleto de verdad, con tantos números como lleve
  // esta rifa: cuatro. Sin plantilla cargada, sale el boleto clásico.
  await pg.waitForSelector('#vistaBoleto .boleto');
  ok('sin plantilla, lo dice claro en vez de dejar a nadie adivinando',
     (await pg.textContent('#plantillaEstado')).includes('diseño clásico'),
     await pg.textContent('#plantillaEstado'));
  ok('y el botón de quitarla está escondido: no hay nada que quitar',
     await pg.isHidden('#btnQuitarPlantilla'));
  ok('la vista previa dibuja un boleto con sus cuatro números',
     (await pg.locator('#vistaBoleto .boleto .num').count()) === 4,
     String(await pg.locator('#vistaBoleto .boleto .num').count()));
  ok('y trae su QR', await pg.isVisible('#vistaBoleto .boleto .qr svg'));

  // El QR va sobre blanco pase lo que pase: es lo que lo hace legible.
  const fondoQr = () => pg.$eval('#vistaBoleto .boleto .qr',
    (e) => getComputedStyle(e).backgroundColor);
  ok('el QR nace sobre blanco', (await fondoQr()) === 'rgb(255, 255, 255)', await fondoQr());

  ok('la caducidad está escondida sin plantilla: el clásico no tiene dónde imprimirla',
     await pg.isHidden('#campoCaducidad'));

  // El aviso al pie.
  await pg.fill('#dsAviso', 'No se aceptan cambios ni devoluciones.');
  await pg.waitForFunction(() => {
    const a = document.querySelector('#vistaBoleto .boleto .aviso');
    return a && a.textContent.includes('devoluciones');
  }, null, { timeout: 5000 });
  ok('el aviso al pie se ve en la vista previa al escribirlo', true);

  // Guardar, y que se quede guardado.
  await pg.click('#btnGuardarDiseno');
  await pg.waitForFunction(() =>
    document.getElementById('mensajeDiseno').textContent.includes('va a salir así'),
    null, { timeout: 10000 });
  ok('el diseño se guarda', true);

  await pg.click('.pestana[data-panel="paneRifas"]');
  await pg.click('.pestana[data-panel="paneDiseno"]');
  await pg.waitForSelector('#vistaBoleto .boleto');
  ok('y al volver a la pestaña sigue puesto',
     (await pg.inputValue('#dsAviso')).includes('devoluciones'),
     await pg.inputValue('#dsAviso'));

  // Lo que de verdad importa: que la HOJA salga como la vista previa.
  await pg.click('.pestana[data-panel="paneRifas"]');
  await pg.waitForSelector('#listaRifas .rifa');
  const [hojaD] = await Promise.all([
    ctxG.waitForEvent('page'),
    pg.locator('.rifa', { hasText: 'Rifa El Muerde Manos' }).getByText('Hoja de boletos').click(),
  ]);
  await hojaD.waitForLoadState('domcontentloaded');
  await hojaD.waitForSelector('.boleto');
  ok('y con el aviso que se escribió',
     (await hojaD.textContent('.boleto .aviso')).includes('devoluciones'),
     await hojaD.textContent('.boleto .aviso'));
  ok('el QR de la hoja también va sobre blanco',
     (await hojaD.$eval('.boleto .qr', (e) => getComputedStyle(e).backgroundColor))
       === 'rgb(255, 255, 255)');
  await hojaD.close();

  // --- Cargar una plantilla: la foto real de un boleto + su JSON de medidas,
  // el mismo trabajo que antes vivía cableado a mano dentro de panel.js para
  // «Suertudito». Las medidas son las mismas que esa plantilla ya tenía
  // medidas —no se vuelven a adivinar aquí—, solo que ahora llegan por un
  // archivo que el dueño sube, no por un catálogo en el código.
  await pg.click('.pestana[data-panel="paneDiseno"]');
  await pg.waitForSelector('#vistaBoleto .boleto');
  const medidasSuertudito = {
    fondo: '#e4e9e3', tinta: '#2a5a30', acento: '#1b4d1b', borde: '#2e7d32',
    caja: { primer: 39.25, ultimo: 77.58, alto: 7.1, ancho: 26.3, columna: [6.81, 68.19] },
    qr: { left: 34, width: 31, top: 50, height: 23 },
    fechas: { left: 4.5, width: 12, top: 46.5, height: 30.5, vertical: true, fuente: 1.5 },
    precio: { left: 33.5, width: 28.5, top: 75, height: 9 },
    pie: { left: 13, right: 6, top: 93.6, height: 2.4 },
  };
  const rutaJson = fileURLToPath(new URL('./medidas-suertudito.json', import.meta.url));
  fs.writeFileSync(rutaJson, JSON.stringify(medidasSuertudito));
  const rutaFoto = fileURLToPath(new URL('../assets/boleto-suertudito-colon.png', import.meta.url));

  await pg.setInputFiles('#dsPlantillaFoto', rutaFoto);
  await pg.waitForFunction(() =>
    !document.getElementById('mensajeDiseno').textContent.includes('Preparando'),
    null, { timeout: 10000 });
  await pg.setInputFiles('#dsPlantillaJson', rutaJson);
  await pg.waitForFunction(() =>
    document.getElementById('mensajeDiseno').textContent.includes('Plantilla cargada'),
    null, { timeout: 10000 });
  await pg.waitForSelector('#vistaBoleto .boleto .caja');
  fs.unlinkSync(rutaJson);

  ok('al cargar los dos archivos, el estado deja de decir que no hay plantilla',
     (await pg.textContent('#plantillaEstado')).includes('Plantilla cargada'),
     await pg.textContent('#plantillaEstado'));
  ok('y aparece el botón para quitarla', await pg.isVisible('#btnQuitarPlantilla'));
  ok('el boleto trae de fondo la foto real que se subió, no un dibujo',
     (await pg.$eval('#vistaBoleto .boleto', (e) => getComputedStyle(e, '::before').backgroundImage))
       .startsWith('url("data:image/'));
  ok('con los cuatro números en sus cuatro recuadros',
     (await pg.$$eval('#vistaBoleto .caja', (n) => n.map((e) => e.textContent.trim())))
       .join(',') === '1018,4307,2850,3267',
     (await pg.$$eval('#vistaBoleto .caja', (n) => n.map((e) => e.textContent.trim()))).join(','));
  // El panel ya tenía una regla genérica `.caja { padding: 20px; }` para las
  // tarjetas del panel —coincide el nombre de clase con el recuadro del
  // número por pura casualidad— y ese relleno nunca se sobreescribía: con
  // `box-sizing: border-box` la altura no podía bajar de padding + borde
  // (42px en pantalla), por más que `height` dijera otra cosa. Esta prueba
  // es justo para que ese 42px no vuelva a colarse sin que nadie lo note.
  const altoCaja = await pg.$eval('#vistaBoleto .boleto .caja', (e) => {
    const c = e.closest('.boleto').getBoundingClientRect();
    return (e.getBoundingClientRect().height / c.height) * 100;
  });
  ok('la caja del número mide lo que el boleto dice, no el mínimo del relleno',
     Math.abs(altoCaja - 7.1) < 0.5, altoCaja.toFixed(2) + '% del boleto');
  ok('el QR sigue sobre blanco también con la plantilla cargada',
     (await pg.$eval('#vistaBoleto .qr', (e) => getComputedStyle(e).backgroundColor))
       === 'rgb(255, 255, 255)');
  ok('y el papel queda vertical, no horizontal',
     await pg.$eval('#vistaBoleto .boleto', (e) => e.offsetHeight > e.offsetWidth * 1.3),
     await pg.$eval('#vistaBoleto .boleto', (e) => e.offsetWidth + '×' + e.offsetHeight));
  ok('ahora sí aparece la caducidad, que solo tiene dónde imprimirse con plantilla',
     await pg.isVisible('#campoCaducidad'));

  await pg.selectOption('#dsColumnas', '3');
  await pg.fill('#dsCaducidad', '2 días');
  await pg.waitForFunction(() => {
    const f = document.querySelector('#vistaBoleto .fechas');
    return f && f.textContent.includes('2 días');
  }, null, { timeout: 5000 });
  ok('la caducidad escrita se ve en el boleto', true);

  // Lo que importa: que la hoja impresa salga vertical igual que la vista.
  await pg.click('#btnGuardarDiseno');
  await pg.waitForFunction(() =>
    document.getElementById('mensajeDiseno').textContent.includes('va a salir así'),
    null, { timeout: 10000 });
  await pg.click('.pestana[data-panel="paneRifas"]');
  await pg.waitForSelector('#listaRifas .rifa');
  const [hojaV] = await Promise.all([
    ctxG.waitForEvent('page'),
    pg.locator('.rifa', { hasText: 'Rifa El Muerde Manos' }).getByText('Hoja de boletos').click(),
  ]);
  await hojaV.waitForLoadState('domcontentloaded');
  await hojaV.waitForSelector('.boleto .caja');
  ok('la hoja impresa sale con la plantilla cargada, no con el clásico',
     (await hojaV.$eval('.boleto', (e) => getComputedStyle(e, '::before').backgroundImage))
       .startsWith('url("data:image/') &&
     (await hojaV.locator('.boleto .caja').count()) === 8,
     (await hojaV.locator('.boleto .caja').count()) + ' recuadros en 2 boletos');
  // Chrome no imprime `background` de nada por omisión —la casilla
  // «Gráficos de fondo» del diálogo de impresión nace destildada—, y sin
  // esto la foto entera del boleto desaparecía al imprimir: solo quedaban
  // bordes y texto. `printBackground: false` imita esa casilla apagada; si
  // el PDF resultante pesa lo mismo que uno CON los fondos forzados, es que
  // el CSS los está forzando de verdad y no que Playwright los puso solo.
  const pdfSinForzar = await hojaV.pdf({ printBackground: false, format: 'Letter' });
  const pdfConForzar = await hojaV.pdf({ printBackground: true, format: 'Letter' });
  ok('la foto del boleto se imprime aunque el navegador no fuerce los fondos',
     pdfSinForzar.length === pdfConForzar.length && pdfSinForzar.length > 100000,
     pdfSinForzar.length + ' bytes (sin forzar) vs ' + pdfConForzar.length + ' (forzado)');
  ok('y con la caducidad que se escribió, sin la fecha de emisión al lado',
     (await hojaV.textContent('.boleto .fechas')).trim() === 'Caducidad: 2 días',
     (await hojaV.textContent('.boleto .fechas')).replace(/\s+/g, ' '));
  // El día del sorteo hay que cotejar el código del panel contra el talón del
  // ganador. Si el boleto solo lo lleva dentro del QR, un QR que no se lee
  // deja el cotejo sin hacer y el sorteo sin cerrar.
  ok('la plantilla imprime su identificador y su código, como el clásico',
     (await hojaV.textContent('.boleto .serial')) === '9000001052' &&
     (await hojaV.textContent('.boleto .codigo')) === 'Código R5VR',
     (await hojaV.textContent('.boleto .pie')).replace(/\s+/g, ' '));
  // No basta con que el texto esté en el DOM: una regla `.pie` de OTRA
  // pantalla (la del participante, sin relación con esto) lo empujaba FUERA
  // del boleto con un `margin-top` que no era de aquí, y `overflow: hidden`
  // se lo comía enterito sin que ninguna prueba de texto lo notara.
  const pieDentroV = await hojaV.$eval('.boleto', (art) => {
    const c = art.getBoundingClientRect();
    const r = art.querySelector('.pie').getBoundingClientRect();
    return (r.top - c.top) + r.height <= c.height + 0.5;
  });
  ok('y ese pie queda DENTRO del boleto, no recortado por el margen de otra pantalla', pieDentroV);
  // Con cuatro números los recuadros tienen que caer donde el boleto del
  // cliente, no «más o menos ahí».
  const esquinas = await hojaV.$eval('.boleto', (art) => {
    const caja = art.getBoundingClientRect();
    return [...art.querySelectorAll('.caja')].map((e) => {
      const r = e.getBoundingClientRect();
      return Math.round((r.left - caja.left) / caja.width * 1000) / 10 + ',' +
             Math.round((r.top - caja.top) / caja.height * 1000) / 10;
    }).join(' ');
  });
  ok('y los cuatro caen en las cuatro esquinas de la foto real',
     esquinas === '6.8,39.2 68.2,39.2 6.8,77.6 68.2,77.6', esquinas);
  const choca4 = await encimadas(hojaV, LEIBLE);
  ok('y en el boleto de cuatro tampoco se encima nada', choca4.length === 0,
     choca4.join(' | '));
  const sale4 = await fuera(hojaV, LEIBLE + ', .pie span');
  ok('ni se sale nada del boleto de cuatro', sale4.length === 0, sale4.join(' | '));
  await hojaV.close();

  await pg.click('.pestana[data-panel="paneDiseno"]');
  await pg.waitForSelector('#vistaBoleto .boleto .caja');

  // El precio pedido: no solo se fija al crear la rifa (ahí ya era
  // editable), también se puede CORREGIR después, con su propio botón —
  // igual que antes se corregía la fecha de emisión—. Va aparte de
  // «Guardar el diseño» porque el precio es DE LA RIFA, no del diseño.
  ok('el campo de precio aparece al estar manejando una rifa',
     await pg.isVisible('#campoPrecio'));
  ok('y llega prellenado con el precio de verdad de esta rifa',
     (await pg.inputValue('#dsPrecio')) === '50',
     await pg.inputValue('#dsPrecio'));
  await pg.fill('#dsPrecio', '75');
  await pg.click('#btnGuardarPrecio');
  await pg.waitForFunction(() =>
    document.getElementById('mensajePrecio').textContent.includes('va a imprimir ese precio'),
    null, { timeout: 10000 });
  ok('guardar el precio lo confirma en voz alta', true);
  ok('y se ve reflejado al toque en la vista previa del boleto',
     (await pg.textContent('#vistaBoleto .precio')).trim() === '$75',
     await pg.textContent('#vistaBoleto .precio'));

  // La tarjeta «Recaudado» de Sorteo se calcula del precio: sin refrescar
  // sola al guardar, se quedaba con el número viejo hasta el siguiente
  // refresco aparte —el bug real que motivó este cuidado—.
  await pg.waitForFunction(() =>
    document.getElementById('statRecaudado').textContent.includes('150'),
    null, { timeout: 10000 });
  ok('«Recaudado» en Sorteo se actualiza solo al guardar el precio, sin tocar nada más',
     true, 'statRecaudado tras guardar: revisado por separado');

  // Sobrevive recargar la pestaña, no solo quedarse en memoria del
  // navegador.
  await pg.click('.pestana[data-panel="paneRifas"]');
  await pg.waitForSelector('#listaRifas .rifa');
  await pg.click('.pestana[data-panel="paneDiseno"]');
  await pg.waitForSelector('#vistaBoleto .boleto .caja');
  ok('el precio nuevo sobrevive guardar y recargar, no solo la vista previa en memoria',
     (await pg.inputValue('#dsPrecio')) === '75',
     await pg.inputValue('#dsPrecio'));
  ok('y la plantilla también sobrevive recargar la pestaña',
     (await pg.textContent('#plantillaEstado')).includes('Plantilla cargada'),
     await pg.textContent('#plantillaEstado'));

  // Quitar la plantilla cargada, sin pasar por «Volver al de siempre».
  await pg.click('#btnQuitarPlantilla');
  ok('quitar la plantilla la saca de inmediato, sin pedir confirmación',
     (await pg.textContent('#plantillaEstado')).includes('diseño clásico'),
     await pg.textContent('#plantillaEstado'));
  ok('y el boleto vuelve a ser el clásico',
     !(await pg.$eval('#vistaBoleto .boleto', (e) => getComputedStyle(e, '::before').backgroundImage))
       .startsWith('url("data:image/'));

  // --- El medidor dentro del panel: la foto se mide a clics y arrastres
  // DENTRO de esta misma página, sin pasar por herramientas/medir_plantilla.py
  // ni por un archivo de medidas. Reimplementa en JavaScript, sobre un
  // <canvas>, el mismo algoritmo del script —clic aproximado → borde exacto
  // por salto de contraste—, así que aquí se comprueba que ese algoritmo de
  // verdad encuentra los recuadros reales de la foto, no solo que el botón
  // exista.
  await pg.setInputFiles('#dsPlantillaFoto', rutaFoto);
  await pg.waitForFunction(() => !document.getElementById('btnIniciarMedidor').hidden,
    null, { timeout: 10000 });
  ok('tras subir la foto aparece «Medir esta foto aquí mismo»', true);

  await pg.click('#btnIniciarMedidor');
  await pg.waitForSelector('#medidorPlantilla:not([hidden])');
  ok('el medidor arranca en el paso 1, los cuatro recuadros de número',
     (await pg.textContent('#medidorTitulo')).includes('Paso 1 de 9'),
     await pg.textContent('#medidorTitulo'));

  // Clic, deshacer, y que el contador de puntos lo refleje —antes de confiar
  // en el resto del asistente, que el primer paso lleve la cuenta bien.
  const clickFrac = (xFrac, yFrac) => pg.evaluate(([xf, yf]) => {
    const c = document.getElementById('medidorLienzo');
    const r = c.getBoundingClientRect();
    c.dispatchEvent(new MouseEvent('click', {
      bubbles: true, cancelable: true, clientX: r.left + xf * r.width, clientY: r.top + yf * r.height,
    }));
  }, [xFrac, yFrac]);
  const dragFrac = (x0, y0, x1, y1, id) => pg.evaluate(([x0f, y0f, x1f, y1f, pid]) => {
    const c = document.getElementById('medidorLienzo');
    const r = c.getBoundingClientRect();
    const pt = (xf, yf) => ({ clientX: r.left + xf * r.width, clientY: r.top + yf * r.height, pointerId: pid, bubbles: true });
    c.dispatchEvent(new PointerEvent('pointerdown', pt(x0f, y0f)));
    c.dispatchEvent(new PointerEvent('pointermove', pt(x1f, y1f)));
    c.dispatchEvent(new PointerEvent('pointerup', pt(x1f, y1f)));
  }, [x0, y0, x1, y1, id]);

  await clickFrac(0.1996, 0.428);
  ok('el primer clic queda contado', (await pg.textContent('#medidorAyuda')).includes('(1 de 4'),
     await pg.textContent('#medidorAyuda'));
  await pg.click('#btnMedidorDeshacer');
  ok('«Deshacer» le quita el último punto marcado', (await pg.textContent('#medidorAyuda')).includes('(0 de 4'),
     await pg.textContent('#medidorAyuda'));

  await pg.click('#btnMedidorCancelar');
  ok('«Cancelar el medidor» lo esconde y no deja ninguna plantilla a medias',
     await pg.isHidden('#medidorPlantilla'));
  ok('y vuelve a ofrecer empezar de nuevo', !(await pg.isHidden('#btnIniciarMedidor')));

  // Ahora sí, de corrido: las medidas reales de «Suertudito» —de cuando
  // existía el catálogo fijo— sirven de verdad conocida para los cuatro
  // puntos aproximados: si el algoritmo de verdad encuentra el borde solo,
  // lo que mida tiene que caer MUY cerca de esos números, no a ojo.
  await pg.click('#btnIniciarMedidor');
  await pg.waitForSelector('#medidorPlantilla:not([hidden])');
  await clickFrac(0.1996, 0.428);
  await clickFrac(0.8134, 0.428);
  await clickFrac(0.1996, 0.8113);
  await clickFrac(0.8134, 0.8113);
  await pg.waitForFunction(() => document.getElementById('medidorTitulo').textContent.includes('Paso 2 de 9'),
    null, { timeout: 5000 });
  ok('los cuatro clics aproximados arman solos el paso al QR', true);

  await dragFrac(0.34, 0.50, 0.65, 0.73, 11);   // QR
  await dragFrac(0.335, 0.75, 0.62, 0.84, 12);  // precio
  await dragFrac(0.13, 0.936, 0.94, 0.96, 13);  // pie
  await pg.waitForFunction(() => document.getElementById('medidorTitulo').textContent.includes('Paso 5 de 9'),
    null, { timeout: 5000 });
  ok('arrastrar un rectángulo basta para QR, precio y pie', true);

  // Este boleto SÍ trae una muestra de fecha que tapar —se prueba el botón
  // de saltar en la foto de «Bono», que no la trae—: aquí se mide de
  // corrido para no dejar ese camino sin probar tampoco.
  await pg.locator('#medidorVertical').check();
  await pg.fill('#medidorFuente', '1.5');
  await dragFrac(0.045, 0.465, 0.165, 0.77, 14);
  await pg.waitForFunction(() => document.getElementById('medidorTitulo').textContent.includes('Paso 6 de 9'),
    null, { timeout: 5000 });

  // Los cuatro colores, con cuentagotas: cada clic avanza solo tras un
  // instante —para que se alcance a ver qué color se tomó— así que hay que
  // esperar el paso siguiente en vez de seguir de inmediato.
  await clickFrac(0.5, 0.02);
  await pg.waitForFunction(() => document.getElementById('medidorTitulo').textContent.includes('Paso 7 de 9'),
    null, { timeout: 3000 });
  await clickFrac(0.02, 0.1);
  await pg.waitForFunction(() => document.getElementById('medidorTitulo').textContent.includes('Paso 8 de 9'),
    null, { timeout: 3000 });
  await clickFrac(0.3, 0.9);
  await pg.waitForFunction(() => document.getElementById('medidorTitulo').textContent.includes('Paso 9 de 9'),
    null, { timeout: 3000 });
  await clickFrac(0.02, 0.4);

  await pg.waitForFunction(() =>
    document.getElementById('mensajeDiseno').textContent.includes('Plantilla cargada'),
    null, { timeout: 5000 });
  ok('al completar los nueve pasos, el medidor se cierra solo y arma la plantilla',
     await pg.isHidden('#medidorPlantilla'));
  await pg.waitForSelector('#vistaBoleto .boleto .caja');

  // La verdad conocida de «Suertudito»: caja{primer:39.25, ultimo:77.58,
  // alto:7.1, ancho:26.3, columna:[6.81,68.19]}. Un clic aproximado no cae
  // siempre en el mismo píxel exacto que midió a mano la primera vez —de ahí
  // la tolerancia—, pero tiene que quedar MUY cerca, no «más o menos».
  const esquinasMedidor = await pg.$eval('#vistaBoleto .boleto', (art) => {
    const caja = art.getBoundingClientRect();
    return [...art.querySelectorAll('.caja')].map((e) => {
      const r = e.getBoundingClientRect();
      return [(r.left - caja.left) / caja.width * 100, (r.top - caja.top) / caja.height * 100];
    });
  });
  const ESPERADO = [[6.81, 39.25], [68.19, 39.25], [6.81, 77.58], [68.19, 77.58]];
  const desvioMax = Math.max(...esquinasMedidor.map((e, i) =>
    Math.max(Math.abs(e[0] - ESPERADO[i][0]), Math.abs(e[1] - ESPERADO[i][1]))));
  ok('los recuadros que el medidor encontró solo caen a menos de 1.5% de las medidas reales',
     desvioMax < 1.5, 'mayor desvío: ' + desvioMax.toFixed(2) + ' puntos porcentuales');

  ok('el medidor también deja puesta la franja de fechas, de lado',
     await pg.$eval('#vistaBoleto .fechas', (e) => getComputedStyle(e).writingMode.includes('vertical')));

  // --- Biblioteca de plantillas guardadas: la que acaba de armar el medidor
  // se guarda con nombre, aparece en la lista, se puede volver a usar, se
  // puede renombrar y se puede borrar —sin tocar la que sigue puesta en la
  // rifa, que es una cosa aparte—.
  ok('sin nada guardado, la biblioteca lo dice', (await pg.textContent('#bibliotecaEstado'))
     .includes('Todavía no has guardado ninguna plantilla'), await pg.textContent('#bibliotecaEstado'));

  await pg.fill('#nombrePlantillaGuardar', 'Suertudito de prueba');
  await pg.click('#btnGuardarEnBiblioteca');
  await pg.waitForFunction(() => document.getElementById('mensajeBiblioteca').textContent.includes('Guardada'),
    null, { timeout: 10000 });
  await pg.waitForSelector('.plantilla-guardada');
  ok('se guarda en la biblioteca y aparece en la lista',
     (await pg.locator('.plantilla-guardada .nombre-plantilla').textContent()) === 'Suertudito de prueba',
     await pg.locator('.plantilla-guardada .nombre-plantilla').textContent());
  ok('con la foto real como miniatura, no un cuadro vacío',
     (await pg.$eval('.plantilla-guardada img', (e) => e.src)).startsWith('data:image/'));

  // Quitar la que está puesta y traerla de vuelta desde la biblioteca: tiene
  // que quedar exactamente como antes de quitarla.
  await pg.click('#btnQuitarPlantilla');
  ok('se puede quitar la plantilla activa sin que eso borre la guardada',
     (await pg.textContent('#plantillaEstado')).includes('diseño clásico'));
  await pg.locator('.plantilla-guardada').getByText('Usar esta').click();
  await pg.waitForSelector('#vistaBoleto .boleto .caja');
  ok('«Usar esta» la vuelve a poner, con su foto real otra vez',
     (await pg.$eval('#vistaBoleto .boleto', (e) => getComputedStyle(e, '::before').backgroundImage))
       .startsWith('url("data:image/'));

  // Renombrar: no hace falta volver a medir para corregir un título.
  await pg.locator('.plantilla-guardada').getByText('Renombrar').click();
  await pg.fill('.plantilla-guardada input[type="text"]', 'Suertudito');
  await pg.locator('.plantilla-guardada').getByText('Guardar nombre').click();
  await pg.waitForFunction(() =>
    document.querySelector('.plantilla-guardada .nombre-plantilla')?.textContent === 'Suertudito',
    null, { timeout: 10000 });
  ok('renombrarla no pide volver a medir nada', true);

  // Borrar: doble confirmación, como el resto de acciones irreversibles del
  // panel —el primer toque arma, el segundo confirma—.
  await pg.locator('.plantilla-guardada').getByText('Borrar').click();
  ok('borrar pide confirmar, no se va directo',
     await pg.locator('.plantilla-guardada').getByText('¿Seguro?').isVisible());
  await pg.locator('.plantilla-guardada').getByText('¿Seguro?').click();
  await pg.waitForFunction(() => document.getElementById('bibliotecaEstado').textContent
    .includes('Todavía no has guardado ninguna plantilla'), null, { timeout: 10000 });
  ok('y al confirmar se borra de verdad de la biblioteca', true);

  // Limpia lo que dejó el medidor antes de seguir con «Volver al de siempre».
  await pg.click('#btnQuitarPlantilla');
  ok('y se puede volver a quitar sin problema la que armó el medidor',
     (await pg.textContent('#plantillaEstado')).includes('diseño clásico'));

  // Volver al de siempre, con su confirmación —esto también limpia el aviso
  // y el precio del diseño en el servidor, no solo lo que quedó en memoria—.
  await pg.click('#btnDisenoDeSiempre');
  ok('volver al diseño de siempre pide confirmación',
     (await pg.textContent('#btnDisenoDeSiempre')) === 'Confirmar',
     await pg.textContent('#btnDisenoDeSiempre'));
  await pg.click('#btnDisenoDeSiempre');
  await pg.waitForFunction(() =>
    document.getElementById('mensajeDiseno').textContent.includes('de siempre'),
    null, { timeout: 10000 });
  ok('y al confirmar vuelve al clásico, con el aviso de siempre',
     (await pg.inputValue('#dsAviso')).includes('anulará'),
     await pg.inputValue('#dsAviso'));

  ok('sin errores de JavaScript en Diseño', errG.length === 0, errG.join(' | '));
  await ctxG.close();
}

// ------------------------------------------- BOLETO VERTICAL APRETADO ----
// El boleto del cliente trae cuatro números, pero el formulario acepta hasta
// diez por boleto. Un folio que no se imprime sigue valiendo y puede salir
// ganador sin que el papel del comprador lo muestre, así que lo que se prueba
// aquí es que los nueve salgan impresos y que nada se encime con nada.
{
  console.log('\n== Boleto vertical con nueve números ==');
  const ctxN = await navegador.newContext({ serviceWorkers: 'block' });
  const pn = await ctxN.newPage();
  const errN = [];
  pn.on('pageerror', (e) => errN.push(String(e)));
  await pn.goto(BASE + '/panel.html');
  await pn.fill('#clave', 'secreta');
  await pn.click('#btnEntrar');
  await pn.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  await pn.click('.pestana[data-panel="paneRifas"]');
  await pn.waitForSelector('#listaRifas .rifa');

  const [hojaN] = await Promise.all([
    ctxN.waitForEvent('page'),
    pn.locator('.rifa', { hasText: 'Rifa de nueve números' }).getByText('Hoja de boletos').click(),
  ]);
  await hojaN.waitForLoadState('domcontentloaded');
  await hojaN.waitForSelector('.boleto .num');

  const impresos = await hojaN.$$eval('.boleto .num', (n) => n.map((e) => e.textContent.trim()));
  ok('imprime los nueve números del boleto, no los primeros cuatro',
     impresos.join(',') === '70001,70002,70003,70004,70005,70006,70007,70008,70009',
     impresos.join(','));
  ok('y también aquí van el identificador y el código impresos',
     (await hojaN.textContent('.boleto .serial')) === '9000007001' &&
     (await hojaN.textContent('.boleto .codigo')) === 'Código NUE9',
     (await hojaN.textContent('.boleto .pie')).replace(/\s+/g, ' '));

  // La prueba de verdad: medir. Un número tapado por el QR o por el precio se
  // imprime igual y no se puede leer, y de eso uno se entera con los boletos
  // ya repartidos. Esto es el boleto CLÁSICO (sin plantilla, nueve números):
  // ahí `.precio` vive A PROPÓSITO dentro de `.pie` —son tres datos en la
  // misma fila, no cajas sueltas como en una plantilla con foto—, así que se
  // compara sin `.pie` para no marcar como «encimado» lo que es, de hecho,
  // un hijo dentro de su propio contenedor.
  const encimados = await encimadas(hojaN, '.num, .qr');
  ok('nada de lo que hay que leer se encima con nada', encimados.length === 0,
     encimados.join(' | '));

  // Y todo adentro del marco: lo que se sale lo recorta `overflow: hidden` y
  // desaparece sin avisar.
  const desbordes = await fuera(hojaN, '.num, .qr, .pie span');
  ok('y nada se sale del boleto', desbordes.length === 0, desbordes.join(' | '));

  await hojaN.close();
  ok('sin errores de JavaScript con el boleto apretado', errN.length === 0, errN.join(' | '));
  await ctxN.close();
}

// ----------------------------------------- EL PIE QUE NO CABE Y EL PAPEL ----
// Dos quejas del mismo día, las dos del papel ya impreso:
//
//   1. «la fecha de caducidad sale cortada». En la plantilla del cliente el
//      pie es un rectángulo que va del 23.9 % al 24.4 % del boleto: poco más
//      de la mitad del ancho. Ahí no caben folio, caducidad y código al
//      tamaño de siempre, y el recorte de CSS los dejaba en «Caduc…».
//   2. «la impresora ya no me respetó los márgenes». Al revés: la hoja se
//      pedía con 10 mm de margen por lado, así que sobraba papel blanco y
//      los boletos salían más chicos de lo que el papel permite.
//
// Las dos se miden, no se miran: un pie que «parece» caber en la pantalla de
// uno es justo lo que ya salió mal antes.
{
  console.log('\n== El pie apretado y la hoja completa ==');
  const ctxP = await navegador.newContext({ serviceWorkers: 'block' });
  const pp = await ctxP.newPage();
  const errP = [];
  pp.on('pageerror', (e) => errP.push(String(e)));
  await pp.goto(BASE + '/panel.html');
  await pp.fill('#clave', 'secreta');
  await pp.click('#btnEntrar');
  await pp.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  await pp.click('.pestana[data-panel="paneRifas"]');
  await pp.waitForSelector('#listaRifas .rifa');

  const [hojaP] = await Promise.all([
    ctxP.waitForEvent('page'),
    pp.locator('.rifa', { hasText: 'BONO GANA HOY' }).getByText('Hoja de boletos').click(),
  ]);
  await hojaP.waitForLoadState('domcontentloaded');
  await hojaP.waitForSelector('.boleto .pie');
  // Carta a 96 ppp, que es como mide el navegador cuando imprime.
  await hojaP.setViewportSize({ width: 816, height: 1056 });
  await hojaP.emulateMedia({ media: 'print' });
  await hojaP.waitForTimeout(300);

  const papel = await hojaP.evaluate(() => {
    const mm = (px) => +(px / 96 * 25.4).toFixed(2);
    const hoja = document.querySelector('.rejilla').getBoundingClientRect();
    const bol = document.querySelector('.boleto').getBoundingClientRect();
    return { rejilla: mm(hoja.width), boleto: mm(bol.width),
             columnas: getComputedStyle(document.querySelector('.rejilla')).gridTemplateColumns };
  });
  // Carta mide 215.9 mm. Con los 10 mm de margen de antes quedaban 195.8.
  ok('la hoja usa el ancho entero del papel, sin marco blanco',
     papel.rejilla > 214, papel.rejilla + ' mm de 215.9');
  ok('y por eso el boleto sale más grande que con el margen viejo',
     papel.boleto > 68, papel.boleto + ' mm (antes 65.3)');

  // El pie: lo que importa no es que el texto ESTÉ, es que quepa. `scrollWidth`
  // mayor que `clientWidth` es exactamente lo que el navegador tapa con «…».
  const pie = await hojaP.evaluate(() => {
    const mm = (px) => +(px / 96 * 25.4).toFixed(2);
    const caja = document.querySelector('.boleto .pie');
    const f = document.querySelector('.boleto .fechas-pie');
    return {
      ancho: mm(caja.getBoundingClientRect().width),
      fuente: parseFloat(getComputedStyle(caja).fontSize),
      hay: !!f,
      texto: f ? f.textContent.trim() : '',
      cortado: f ? f.scrollWidth > f.clientWidth + 1 : false,
      // La caducidad va en letra normal, no monoespaciada: `.pie span` es más
      // específica que `.fechas-pie` y se la comía, y monoespaciada mide casi
      // una cuarta parte más —por eso no cabía—.
      familia: f ? getComputedStyle(f).fontFamily : '',
    };
  });
  ok('el pie del cliente es angosto de verdad (poco más de media anchura)',
     pie.ancho > 35 && pie.ancho < 40, pie.ancho + ' mm');
  ok('la caducidad se imprime y NO sale cortada',
     pie.hay && pie.texto && !pie.cortado, pie.texto + ' / cortado: ' + pie.cortado);
  ok('y se imprime en letra normal, no en monoespaciada',
     !/mono/i.test(pie.familia), pie.familia);
  // Encogerla sin límite sería hacer trampa: ilegible también es cortado.
  ok('sin encogerla por debajo de lo que se lee impreso',
     pie.fuente >= 1.3 / 60 * (papel.boleto / 25.4 * 96), pie.fuente + 'px');

  const fueraP = await fuera(hojaP, '.pie span');
  ok('nada del pie se sale del boleto', fueraP.length === 0, fueraP.join(' | '));
  await hojaP.close();

  // La caducidad la teclea el operador y puede traer un «&»: «20 & 21 nov»
  // es una rifa válida dos días. Hay que ESCAPARLA al escribir el HTML, pero
  // NO al medir: «&amp;» son cinco letras donde la impresora pinta una, y con
  // esta plantilla angosta esa diferencia basta para que el pie se crea
  // demasiado lleno y BORRE una caducidad que sí cabía.
  //
  // Por eso se comparan dos rifas gemelas que solo se diferencian en el «&»
  // frente a una «y». En el papel ocupan lo mismo, así que tienen que salir
  // igual; si una desaparece y la otra no, es que se midió el escape.
  const pieDe = async (nombre) => {
    await pp.click('.pestana[data-panel="paneRifas"]');
    await pp.waitForSelector('#listaRifas .rifa');
    const [h] = await Promise.all([
      ctxP.waitForEvent('page'),
      pp.locator('.rifa', { hasText: nombre }).getByText('Hoja de boletos').click(),
    ]);
    await h.waitForLoadState('domcontentloaded');
    await h.waitForSelector('.boleto .pie');
    const r = await h.evaluate(() => {
      const f = document.querySelector('.boleto .fechas-pie');
      const caja = document.querySelector('.boleto .pie');
      return { texto: f ? f.textContent : '', html: f ? f.innerHTML : '',
               fuente: parseFloat(getComputedStyle(caja).fontSize).toFixed(2) };
    });
    const desbordado = await fuera(h, '.pie span');
    await h.close();
    return { ...r, desbordado };
  };

  const conAmpersand = await pieDe('BONO CADUCIDAD RARA');
  const conYe = await pieDe('BONO CADUCIDAD LLANA');

  ok('una caducidad con «&» se imprime, no desaparece por medirse escapada',
     conAmpersand.texto.indexOf('20 & 21 nov') !== -1,
     conAmpersand.texto || '(no se imprimió la caducidad)');
  // El testigo: la gemela sin «&» dice lo mismo y ocupa casi lo mismo, así
  // que tiene que salir con el mismo recorte y a un tamaño parecido. Esto es
  // lo que de verdad ata el error, porque no depende de dónde estén puestos
  // los topes: si un día se mueven, las dos se mueven juntas.
  //
  // «Parecido» y no idéntico a propósito: el «&» es un pelo más ancho que la
  // «y» de verdad, y eso son décimas. Lo que no puede pasar es que una se
  // mida como cinco letras —que es la diferencia entre que salga y que no—.
  const fuenteA = parseFloat(conAmpersand.fuente);
  const fuenteY = parseFloat(conYe.fuente);
  const desvio = Math.abs(fuenteA - fuenteY) / fuenteY;
  ok('y sale igual que su gemela sin «&»: mismo texto y prácticamente el mismo tamaño',
     conAmpersand.texto.replace(' & ', ' y ') === conYe.texto && desvio < 0.03,
     '«' + conAmpersand.texto + '» a ' + conAmpersand.fuente + 'px  vs  «' +
     conYe.texto + '» a ' + conYe.fuente + 'px  (' +
     (desvio * 100).toFixed(1) + ' % de diferencia)');
  // Pero en el HTML sí va escapada: si no, un «&» suelto puede comerse lo que
  // venga detrás al interpretarse como entidad.
  ok('y aun así se escribe escapada en el HTML, no cruda',
     conAmpersand.html.indexOf('&amp;') !== -1, conAmpersand.html);
  ok('y tampoco esa se sale del boleto',
     conAmpersand.desbordado.length === 0, conAmpersand.desbordado.join(' | '));
  ok('sin errores de JavaScript en la hoja del cliente', errP.length === 0, errP.join(' | '));
  await ctxP.close();
}

// --------------------------------------------- MOVER LA FECHA DEL SORTEO ----
// Nació de un aplazamiento de verdad: la rifa del 21 de noviembre de 2026 se
// sorteó el 25, cuatro días tarde, porque las ventas no cerraban. Los boletos
// ya estaban repartidos y el cronómetro del participante decía «Ya pasó»
// durante esos cuatro días, sin forma de corregirlo desde ningún lado.
//
// Lo que se prueba aquí es lo que el cliente pidió, con sus dos mitades: que
// el cronómetro SÍ cambie, y que no se mande ningún aviso. Y sobre todo que
// la hora no se corra: esto cruza zona horaria y campo `datetime-local`, que
// es justo donde este proyecto ya se equivocó una vez.
{
  console.log('\n== Mover la fecha del sorteo ==');
  const ctxM = await navegador.newContext({ serviceWorkers: 'block' });
  const pm = await ctxM.newPage();
  const errM = [];
  pm.on('pageerror', (e) => errM.push(String(e)));
  await pm.goto(BASE + '/panel.html');
  await pm.fill('#clave', 'secreta');
  await pm.click('#btnEntrar');
  await pm.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  await pm.click('.pestana[data-panel="paneRifas"]');
  await pm.waitForSelector('#listaRifas .rifa');

  const tarjeta = (nombre) => pm.locator('.rifa', { hasText: nombre });

  // --- Una rifa ya revelada NO se mueve: ahí ya pasó lo que pasó ---
  ok('una rifa con ganador no ofrece siquiera el botón de cambiar fecha',
     (await tarjeta('Rifa de estreno').getByText('Cambiar fecha').count()) === 0);

  // Una rifa CERRADA sin ganador tampoco. Existe de verdad —se suspende, se
  // pospone, o simplemente se cierra— y es el caso traicionero: la pantalla
  // del participante trata `cerrado` como final, deja de preguntar al
  // servidor y se queda en «Rifa cerrada». Moverle la fecha cambiaría el
  // dato sin mover ni un reloj, y encima parecería que funcionó.
  ok('una rifa cerrada sin ganador tampoco ofrece el botón',
     (await tarjeta('Rifa suspendida').getByText('Cambiar fecha').count()) === 0);

  // Y el servidor la rechaza aunque alguien llame sin pasar por el botón.
  const rechazo = await fetch(BASE + '/functions/v1/sorteo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accion: 'mover_sorteo', rifa: 'suspendida', clave: 'secreta',
      fecha_sorteo: '2027-06-01T18:00:00.000Z',
    }),
  });
  const dichoRechazo = await rechazo.json();
  ok('y el servidor la rechaza aunque no se pase por el botón',
     rechazo.status === 409 && /cerrada/i.test(dichoRechazo.error || ''),
     rechazo.status + ' · ' + (dichoRechazo.error || ''));

  // --- La que sí ---
  const laQueSeMueve = 'BONO GANA HOY';
  await tarjeta(laQueSeMueve).getByText('Cambiar fecha').click();
  await pm.waitForSelector('.editor-fecha input');

  // El campo nace con la fecha que YA tiene, leída en la zona del evento.
  // Si naciera vacío o en UTC, el operador correría la hora sin querer.
  const traia = await pm.inputValue('.editor-fecha input');
  ok('el editor nace con la fecha actual del sorteo, no vacío',
     /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(traia), traia);

  // La rifa está guardada como 2026-11-14T03:30:00Z y la zona del evento es
  // America/Mexico_City (UTC-6): en pantalla tienen que ser las 21:30 del 13.
  ok('y la enseña en la hora del evento, no en UTC',
     traia === '2026-11-13T21:30', traia + ' (se esperaba 2026-11-13T21:30)');

  // Se avisa de lo que hace y de lo que NO hace.
  const aviso = await pm.textContent('.editor-fecha .nota');
  ok('explica que no se manda ningún aviso a los participantes',
     /no se manda ning[úu]n aviso/i.test(aviso), aviso.trim().replace(/\s+/g, ' '));

  // --- Moverla dos horas más tarde ---
  await pm.fill('.editor-fecha input', '2026-11-13T23:30');
  await pm.click('.editor-fecha .boton:not(.fantasma)');
  await pm.waitForSelector('.editor-fecha', { state: 'detached', timeout: 10000 });
  await pm.waitForFunction(
    () => /se sortear/.test(document.getElementById('mensajeRifas').textContent),
    null, { timeout: 10000 });

  const dice = await tarjeta(laQueSeMueve).textContent();
  ok('la tarjeta ya muestra la hora nueva', /23:30|11:30/.test(dice),
     dice.trim().replace(/\s+/g, ' ').slice(0, 120));

  // Lo que de verdad importa: que lo guardado sean las 05:30 UTC del 14, o
  // sea las 23:30 del 13 en la zona del evento. Un error de signo aquí
  // adelanta o atrasa el sorteo doce horas y nadie lo nota hasta el día.
  const movidas = await (await fetch(BASE + '/__movidas')).json();
  const ultima = movidas[movidas.length - 1];
  ok('se guardó la hora correcta, sin correrse por la zona horaria',
     !!ultima && new Date(ultima.a).toISOString() === '2026-11-14T05:30:00.000Z',
     ultima ? ultima.a : '(no se movió nada)');
  ok('y queda anotado de dónde a dónde se movió',
     !!ultima && !!ultima.de && ultima.de !== ultima.a,
     ultima ? ultima.de + '  ->  ' + ultima.a : '');

  // --- Cancelar no mueve nada ---
  const antesDeCancelar = (await (await fetch(BASE + '/__movidas')).json()).length;
  await tarjeta(laQueSeMueve).getByText('Cambiar fecha').click();
  await pm.waitForSelector('.editor-fecha input');
  await pm.fill('.editor-fecha input', '2027-01-01T10:00');
  await pm.click('.editor-fecha .boton.fantasma');
  await pm.waitForSelector('.editor-fecha', { state: 'detached' });
  const despuesDeCancelar = (await (await fetch(BASE + '/__movidas')).json()).length;
  ok('cancelar cierra el editor sin mover nada',
     despuesDeCancelar === antesDeCancelar,
     antesDeCancelar + ' -> ' + despuesDeCancelar);

  // --- Poner la misma fecha que ya tiene se rechaza, con palabras claras ---
  await tarjeta(laQueSeMueve).getByText('Cambiar fecha').click();
  await pm.waitForSelector('.editor-fecha input');
  await pm.click('.editor-fecha .boton:not(.fantasma)');
  await pm.waitForFunction(
    () => /ya es la fecha/.test(document.getElementById('mensajeRifas').textContent),
    null, { timeout: 10000 });
  ok('guardar la misma fecha se rechaza en español llano',
     /ya es la fecha del sorteo/i.test(await pm.textContent('#mensajeRifas')),
     await pm.textContent('#mensajeRifas'));
  await pm.click('.editor-fecha .boton.fantasma');

  // --- La mitad que el cliente pidió con esas palabras: «que no se enteren
  // por un mensaje, pero el cronómetro sí cambie» ---
  //
  // Mover la rifa que se está MANEJANDO tiene que mover el contador de
  // arriba en el acto. Que la tarjeta diga una hora y la cabecera otra es
  // justo la confusión que esto viene a quitar.
  await pm.locator('.rifa', { hasText: 'Rifa de estreno' })
    .getByText('Manejar esta').click().catch(() => {});
  await pm.click('.pestana[data-panel="paneRifas"]');
  await pm.waitForSelector('#listaRifas .rifa');
  await tarjeta(laQueSeMueve).getByText('Manejar esta').click();
  await pm.waitForFunction(
    () => /manejas/.test(document.getElementById('mensajeRifas').textContent),
    null, { timeout: 10000 });

  await pm.click('.pestana[data-panel="paneSorteo"]');
  const cronoAntes = (await pm.textContent('#statFaltan')).trim();

  await pm.click('.pestana[data-panel="paneRifas"]');
  await pm.waitForSelector('#listaRifas .rifa');
  await tarjeta(laQueSeMueve).getByText('Cambiar fecha').click();
  await pm.waitForSelector('.editor-fecha input');
  // Bien lejos, para que el contador tenga que decir otra cosa sí o sí.
  await pm.fill('.editor-fecha input', '2027-03-15T20:00');
  await pm.click('.editor-fecha .boton:not(.fantasma)');
  await pm.waitForSelector('.editor-fecha', { state: 'detached', timeout: 10000 });

  await pm.click('.pestana[data-panel="paneSorteo"]');
  const cronoDespues = (await pm.textContent('#statFaltan')).trim();
  ok('al mover la rifa que se maneja, el cronómetro de arriba cambia solo',
     cronoDespues !== cronoAntes && /^En \d+ días$/.test(cronoDespues),
     '«' + cronoAntes + '» -> «' + cronoDespues + '»');

  await ctxM.close();
  ok('sin errores de JavaScript al mover la fecha', errM.length === 0, errM.join(' | '));

  // --- Y lo que de verdad importa: el teléfono que YA tiene el boleto abierto ---
  //
  // Aplazar existe para corregir esos relojes. Si quien escaneó su QR hace
  // rato sigue viendo la hora vieja hasta que recargue, la función no sirve
  // para lo que se pidió. Y nadie recarga: deja el boleto abierto esperando.
  //
  // `fechaSorteo` se leía SOLO al arrancar la pantalla; ni el sondeo ni el
  // canal en vivo la tocaban, aunque los dos ya traían `fecha_sorteo` en la
  // consulta.
  const mover = (cuando) => fetch(BASE + '/functions/v1/sorteo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accion: 'mover_sorteo', rifa: 'bono-foto', clave: 'secreta',
      fecha_sorteo: cuando,
    }),
  }).then((r) => r.json());

  // Dentro de la ventana caliente (15 min), que es cuando la pantalla
  // pregunta cada 3.5 s. Si no, esperaría un minuto entre consultas y esta
  // prueba tardaría eso en enterarse.
  await mover(new Date(Date.now() + 8 * 60 * 1000).toISOString());

  const ctxB = await navegador.newContext({ serviceWorkers: 'block' });
  const pb2 = await ctxB.newPage();
  const errB = [];
  pb2.on('pageerror', (e) => errB.push(String(e)));
  await pb2.goto(BASE + '/?b=1009571465&c=EPT0');
  await pb2.waitForSelector('#vistaEspera:not([hidden])', { timeout: 15000 });
  const fechaAntes = (await pb2.textContent('#fechaTexto')).trim();
  const diasAntes = (await pb2.textContent('#cDias').catch(() => '')).trim();

  // Se aplaza tres meses, SIN tocar esa pestaña.
  const lejos = new Date(Date.now() + 92 * 24 * 60 * 60 * 1000);
  await mover(lejos.toISOString());

  // Si no cambia, esto tiene que dar UNA línea roja, no tumbar la suite
  // entera con un timeout y esconder todo lo que viene detrás.
  await pb2.waitForFunction(
    (antes) => document.getElementById('fechaTexto').textContent.trim() !== antes,
    fechaAntes, { timeout: 20000 },
  ).catch(() => {});

  const fechaDespues = (await pb2.textContent('#fechaTexto')).trim();
  ok('el boleto ya abierto se entera del aplazamiento sin recargar',
     fechaDespues !== fechaAntes, '«' + fechaAntes + '» -> «' + fechaDespues + '»');

  const diasDespues = (await pb2.textContent('#cDias').catch(() => '')).trim();
  ok('y su cuenta regresiva apunta a la fecha nueva, no a la vieja',
     Number(diasDespues) >= 90, diasAntes + ' días -> ' + (diasDespues || '(nada)') + ' días');

  // Y sigue siendo la pantalla de espera, no se quedó en «en vivo».
  ok('y vuelve a esperar en vez de quedarse en la pantalla de en vivo',
     await pb2.isVisible('#vistaEspera'));

  await ctxB.close();
  ok('sin errores de JavaScript en el boleto aplazado', errB.length === 0, errB.join(' | '));

  // --- Aplazar una rifa que YA SALIÓ AL AIRE ---
  //
  // La pantalla de en vivo enseña «La rifa se está llevando a cabo» y un
  // tambor: ni cronómetro ni fecha. Si se le mueve la hora y se la deja al
  // aire, el aplazamiento se guarda donde nadie puede verlo y la gente sigue
  // mirando un tambor que no gira. Así que aplazarla la BAJA del aire.
  const llamar2 = (cuerpo) => fetch(BASE + '/functions/v1/sorteo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ clave: 'secreta' }, cuerpo)),
  }).then((r) => r.json());

  await llamar2({ accion: 'en_vivo', rifa: 'bono-llana', transmision: 'https://youtu.be/xyz' });

  const ctxV = await navegador.newContext({ serviceWorkers: 'block' });
  const pv = await ctxV.newPage();
  const errV = [];
  pv.on('pageerror', (e) => errV.push(String(e)));
  await pv.goto(BASE + '/?b=1009571481&c=LLAN');
  await pv.waitForSelector('#vistaEnVivo:not([hidden])', { timeout: 15000 });
  ok('con la rifa al aire, el boleto enseña la pantalla de en vivo', true);

  // Sin confirmar no se mueve nada: bajar una rifa del aire no se hace por
  // sorpresa, ni siquiera llamando al servidor a pelo.
  const cuandoNueva = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000).toISOString();
  const sinConfirmar = await llamar2({
    accion: 'mover_sorteo', rifa: 'bono-llana', fecha_sorteo: cuandoNueva,
  });
  ok('aplazar una rifa al aire sin confirmar no mueve nada y avisa',
     sinConfirmar.al_aire === true && /AL AIRE/.test(sinConfirmar.error || ''),
     JSON.stringify(sinConfirmar));
  ok('y de verdad sigue al aire, no se movió a medias',
     (await pv.isVisible('#vistaEnVivo')));

  const movido = await llamar2({
    accion: 'mover_sorteo', rifa: 'bono-llana',
    fecha_sorteo: cuandoNueva, bajar_del_aire: true,
  });
  ok('aplazar una rifa al aire la devuelve a «en espera»',
     movido.rifa && movido.rifa.estado === 'espera',
     movido.rifa ? movido.rifa.estado : JSON.stringify(movido));

  const anotado = (await (await fetch(BASE + '/__movidas')).json()).pop();
  ok('y queda anotado en la bitácora que se bajó del aire',
     !!anotado && anotado.bajada_del_aire === true, JSON.stringify(anotado));

  // Lo que importa: el teléfono que estaba mirando el tambor vuelve solo a
  // la cuenta regresiva, con la hora nueva, sin recargar.
  await pv.waitForSelector('#vistaEspera:not([hidden])', { timeout: 20000 })
    .catch(() => {});
  ok('y el teléfono que miraba el tambor vuelve solo a la cuenta regresiva',
     await pv.isVisible('#vistaEspera'),
     'en vivo: ' + (await pv.isVisible('#vistaEnVivo')));
  const diasAlAire = (await pv.textContent('#cDias').catch(() => '')).trim();
  ok('con los días que faltan de verdad, no en cero',
     Number(diasAlAire) >= 38, diasAlAire + ' días');

  await ctxV.close();
  ok('sin errores de JavaScript al bajar del aire', errV.length === 0, errV.join(' | '));

  // --- La lista del panel se queda vieja: otro aparato abre la transmisión ---
  //
  // El aviso amarillo se arma con lo que decía la lista al cargarla. Si otro
  // aparato pone la rifa al aire después, aquí no nos enteramos y el aviso
  // no sale. Sin la confirmación que exige el servidor, se cortaría una rifa
  // en vivo en silencio, delante de la gente.
  const ctxR = await navegador.newContext({ serviceWorkers: 'block' });
  const pr = await ctxR.newPage();
  const errR = [];
  pr.on('pageerror', (e) => errR.push(String(e)));
  await pr.goto(BASE + '/panel.html');
  await pr.fill('#clave', 'secreta');
  await pr.click('#btnEntrar');
  await pr.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  await pr.click('.pestana[data-panel="paneRifas"]');
  await pr.waitForSelector('#listaRifas .rifa');            // lista cargada...

  await llamar2({ accion: 'en_vivo', rifa: 'bono-rara',     // ...y ahora se queda vieja
                  transmision: 'https://youtu.be/abc' });

  const tarjetaR = (n) => pr.locator('.rifa', { hasText: n });
  await tarjetaR('BONO CADUCIDAD RARA').getByText('Cambiar fecha').click();
  await pr.waitForSelector('.editor-fecha input');
  ok('con la lista vieja, el editor abre sin el aviso de «al aire»',
     (await pr.locator('.editor-fecha .aviso-al-aire').count()) === 0);

  await pr.fill('.editor-fecha input', '2027-05-05T20:00');
  await pr.click('.editor-fecha .boton:not(.fantasma)');
  await pr.waitForFunction(
    () => /AL AIRE/.test(document.getElementById('mensajeRifas').textContent),
    null, { timeout: 10000 }).catch(() => {});
  ok('el servidor lo para: no se mueve nada y se explica por qué',
     /AL AIRE/.test(await pr.textContent('#mensajeRifas')),
     await pr.textContent('#mensajeRifas'));
  ok('y ahora sí aparece el aviso, con el editor todavía abierto',
     (await pr.locator('.editor-fecha .aviso-al-aire').count()) === 1);
  ok('y el botón pasa a pedir la confirmación, no a repetir lo mismo',
     /bajar del aire/i.test(await pr.textContent('.editor-fecha .boton:not(.fantasma)')),
     await pr.textContent('.editor-fecha .boton:not(.fantasma)'));

  // Segundo toque: ahora sí, con los ojos abiertos.
  await pr.click('.editor-fecha .boton:not(.fantasma)');
  await pr.waitForSelector('.editor-fecha', { state: 'detached', timeout: 10000 });
  const trasConfirmar = (await (await fetch(BASE + '/__movidas')).json()).pop();
  ok('confirmando sí se aplaza, y queda anotada la bajada del aire',
     !!trasConfirmar && trasConfirmar.rifa === 'bono-rara' &&
     trasConfirmar.bajada_del_aire === true, JSON.stringify(trasConfirmar));

  // --- La rendija más estrecha: sale al aire ENTRE la lectura y la escritura ---
  //
  // Las comprobaciones de arriba valen para el estado que se leyó. Si otra
  // sesión abre la transmisión en ese hueco, pedir la confirmación ya no
  // sirve de nada: cuando se decidió no pedirla, la rifa todavía no estaba
  // al aire. Por eso la escritura va condicionada al estado leído, y si
  // cambió no se guarda nada.
  //
  // El montaje no tiene concurrencia de verdad, así que se le pide que
  // simule ese hueco exacto en la siguiente llamada.
  const antesDeLaCarrera = (await (await fetch(BASE + '/__movidas')).json()).length;
  await fetch(BASE + '/__al-aire-al-guardar');
  const enLaRendija = await llamar2({
    accion: 'mover_sorteo', rifa: 'bono-foto',
    fecha_sorteo: new Date(Date.now() + 77 * 24 * 60 * 60 * 1000).toISOString(),
  });
  ok('si la rifa sale al aire justo al guardar, no se guarda nada',
     enLaRendija.estado_cambiado === true, JSON.stringify(enLaRendija));
  ok('y se dice en español llano que se vuelva a intentar',
     /vuelve a intentarlo/i.test(enLaRendija.error || ''), enLaRendija.error);
  const despuesDeLaCarrera = (await (await fetch(BASE + '/__movidas')).json()).length;
  ok('y de verdad no quedó anotada ninguna movida a medias',
     despuesDeLaCarrera === antesDeLaCarrera,
     antesDeLaCarrera + ' -> ' + despuesDeLaCarrera);

  // Y al reintentar, ahora sí ve que está al aire y pide la confirmación.
  const alReintentar = await llamar2({
    accion: 'mover_sorteo', rifa: 'bono-foto',
    fecha_sorteo: new Date(Date.now() + 77 * 24 * 60 * 60 * 1000).toISOString(),
  });
  ok('al reintentar sí ve que está al aire y pide confirmación',
     alReintentar.al_aire === true, JSON.stringify(alReintentar));

  // --- Dos paneles guardando la misma rifa: ni se pisan, ni miente la bitácora ---
  //
  // Los dos leen la misma hora. Si el segundo escribiera encima sin más,
  // perdería el cambio del primero —eso se puede rehacer— pero además
  // anotaría que la movió DESDE una hora que ya no era la suya. Y esa
  // bitácora existe justo para explicar por qué un sorteo salió a otra hora:
  // una que miente es peor que no tenerla.
  const antesDeLaPisada = await (await fetch(BASE + '/__movidas')).json();
  await fetch(BASE + '/__otra-fecha-al-guardar');
  const pisando = await llamar2({
    accion: 'mover_sorteo', rifa: 'bono-foto', bajar_del_aire: true,
    fecha_sorteo: new Date(Date.now() + 55 * 24 * 60 * 60 * 1000).toISOString(),
  });
  ok('si otro panel guardó primero, el segundo no pisa su cambio',
     pisando.estado_cambiado === true, JSON.stringify(pisando));
  ok('y el aviso menciona que pudo moverla otro aparato',
     /otro aparato/i.test(pisando.error || ''), pisando.error);
  const despuesDeLaPisada = await (await fetch(BASE + '/__movidas')).json();
  ok('y no se anotó una movida con una hora de origen falsa',
     despuesDeLaPisada.length === antesDeLaPisada.length,
     antesDeLaPisada.length + ' -> ' + despuesDeLaPisada.length);

  await ctxR.close();
  ok('sin errores de JavaScript en la carrera con la lista vieja',
     errR.length === 0, errR.join(' | '));
}

// ------------------------------------------------------------- AYUDA ----
// La pestaña no hace ninguna llamada al servidor: solo texto y los iconos
// animados de cada paso. Lo que hay que comprobar es que exista, se abra, y
// que explique con los nombres REALES de los botones (si algún botón cambia
// de texto algún día, esto lo nota).
{
  console.log('\n== Pestaña Ayuda ==');
  const ctxH = await navegador.newContext({ serviceWorkers: 'block' });
  const ph = await ctxH.newPage();
  const errH = [];
  ph.on('pageerror', (e) => errH.push(String(e)));
  await ph.goto(BASE + '/panel.html');
  await ph.fill('#clave', 'secreta');
  await ph.click('#btnEntrar');
  await ph.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });

  await ph.click('.pestana[data-panel="paneAyuda"]');
  ok('hay una pestaña Ayuda y se abre', await ph.isVisible('#paneAyuda'));

  const texto = await ph.textContent('#paneAyuda');
  ok('explica cómo crear una rifa, con el nombre real del botón',
     texto.includes('Generar rifa y boletos'));
  ok('explica cómo revelar, con los nombres reales de los botones',
     texto.includes('Revelar') && texto.includes('Sortear al azar'));
  ok('explica que archivar no borra nada',
     texto.includes('nunca borra nada de verdad'));
  ok('menciona «Reactivar», el botón real para recuperar una archivada',
     texto.includes('Reactivar'));
  ok('explica cómo cargar una plantilla, con los nombres reales de los botones',
     texto.includes('Medir esta foto aquí mismo') && texto.includes('Guardar el diseño') &&
     texto.includes('Plantilla cargada'));
  ok('y dice que guardarla es lo que la manda a llamar para la hoja impresa',
     texto.includes('«la manda a llamar»'));

  // Los GIFs son grabaciones reales del panel, no los iconos animados: un
  // `src` roto ahí se queda mudo en la pantalla, nadie lo nota sin mirar.
  const gifs = await ph.locator('#paneAyuda img.gif-ayuda').all();
  ok('trae un GIF real por cada paso importante, no solo los iconos',
     gifs.length === 10, String(gifs.length));
  for (const img of gifs) {
    const src = await img.getAttribute('src');
    const estado = await ph.evaluate((s) => fetch(s).then((r) => r.status), src);
    ok('el GIF ' + src + ' existe de verdad (200, no un enlace roto)', estado === 200, String(estado));
  }

  ok('sin errores de JavaScript en Ayuda', errH.length === 0, errH.join(' | '));
  await ctxH.close();
}

// ---------------------------------------------- BARRA LATERAL DEL PANEL ----
// El resto de este archivo corre en el ancho por omisión de Playwright
// (1280px), que ya cae dentro del umbral de la barra lateral —por eso las
// pruebas de arriba, sin darse cuenta, ya la vienen ejercitando entera—.
// Esto es lo que les falta: comprobar el otro lado del quiebre, los 880px,
// en los dos sentidos.
{
  console.log('\n== La barra lateral, angosta y ancha ==');
  const ctxB = await navegador.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
  const pb = await ctxB.newPage();
  const errB = [];
  pb.on('pageerror', (e) => errB.push(String(e)));
  await pb.goto(BASE + '/panel.html');
  await pb.fill('#clave', 'secreta');
  await pb.click('#btnEntrar');
  await pb.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });

  const anchaAntes = await pb.$eval('#pestanas', (e) => getComputedStyle(e).flexDirection);
  ok('a 1280px de ancho, la navegación ya es la barra lateral (columna)', anchaAntes === 'column', anchaAntes);
  ok('y ahí la marca del panel se ve', await pb.isVisible('#pestanas .marca'));
  // Para comparar a simple vista si alguien está viendo una copia vieja
  // guardada en su navegador —el mismo síntoma que ya pasó dos veces con
  // el ?v= de panel.html—, sin tener que abrir las herramientas de
  // desarrollador. Tiene que coincidir con el ?v= de panel.html y el
  // CACHE de sw.js: los tres suben juntos.
  // No se compara contra un número escrito a mano aquí: eso solo mueve el
  // olvido de sitio. Se leen los tres de donde viven y se exige que digan lo
  // mismo, que es la regla de verdad. Ya pasó dos veces que uno subiera y
  // otro no, y entonces el navegador de alguien sigue con la copia vieja sin
  // que nada lo avise.
  const raiz = fileURLToPath(new URL('..', import.meta.url));
  const versionEnlaces = [...fs.readFileSync(raiz + 'panel.html', 'utf8')
    .matchAll(/assets\/[\w.-]+\?v=(\d+)/g)].map((m) => m[1]);
  const versionCache = (fs.readFileSync(raiz + 'sw.js', 'utf8')
    .match(/CACHE = 'rifa-v(\d+)'/) || [])[1];
  const versionRotulo = (await pb.textContent('#pestanas .version-panel')).trim();
  const todas = versionEnlaces.concat([versionCache, versionRotulo.replace(/^v/, '')]);
  ok('el rótulo de versión, el ?v= de cada archivo y el CACHE de sw.js dicen lo mismo',
     versionEnlaces.length >= 3 && !!versionCache &&
     todas.every((v) => v === todas[0]),
     'enlaces: ' + versionEnlaces.join(',') + ' · sw.js: ' + versionCache +
     ' · rótulo: ' + versionRotulo);

  await pb.setViewportSize({ width: 600, height: 800 });
  // El cambio es puro CSS —ninguna media query dispara JavaScript—, pero una
  // repintada hace falta para que el layout recalculado llegue al DOM.
  await pb.waitForTimeout(100);
  const angostaDespues = await pb.$eval('#pestanas', (e) => getComputedStyle(e).flexDirection);
  ok('a 600px (el celular del día del evento) vuelve a ser una fila',
     angostaDespues === 'row', angostaDespues);
  ok('y ahí la marca se esconde —no cabe en una fila que se desliza—',
     !(await pb.isVisible('#pestanas .marca')));
  ok('y ahí también se esconde el número de versión',
     !(await pb.isVisible('#pestanas .version-panel')));

  // Las cinco pestañas siguen ahí y siguen cambiando de panel, aunque ya no
  // quepan en el ancho sin deslizar: el cambio de layout no les rompió el
  // clic a ninguna.
  await pb.click('.pestana[data-panel="paneDiseno"]');
  await pb.waitForSelector('#vistaBoleto .boleto');
  ok('y las pestañas se siguen pudiendo tocar, angostas o anchas',
     await pb.isVisible('#paneDiseno:not([hidden])'));

  ok('sin errores de JavaScript cambiando de ancho', errB.length === 0, errB.join(' | '));
  await ctxB.close();
}

// ------------------------------------------------------------ ARCHIVAR ----
// Aparte y con su propio navegador: de verdad archiva una rifa en el
// servidor de prueba, y eso le movería el conteo a las pruebas de más
// arriba si se colara en medio de ellas. «Rifa suspendida» no la usa
// ninguna otra prueba — es justo la fija para tocarla aquí.
{
  console.log('\n== Archivar una rifa ==');
  const ctxE = await navegador.newContext({ serviceWorkers: 'block' });
  const pe = await ctxE.newPage();
  const errE = [];
  pe.on('pageerror', (e) => errE.push(String(e)));
  await pe.goto(BASE + '/panel.html');
  await pe.fill('#clave', 'secreta');
  await pe.click('#btnEntrar');
  await pe.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  await pe.click('.pestana[data-panel="paneRifas"]');
  await pe.waitForSelector('#listaRifas .rifa');

  // Archivar no borra nada, así que sirve igual con ganador revelado que
  // sin él: el botón no se esconde en ninguna tarjeta.
  ok('una rifa con ganador revelado también enseña el botón de archivar',
     (await pe.locator('.rifa', { hasText: 'Rifa de estreno' }).getByText('Archivar').count()) === 1);

  // Se pone a manejar «Rifa suspendida» primero, para probar de paso que
  // archivar justo la rifa activa deja dicho que no hay ninguna, en vez de
  // adivinar otra en su lugar.
  await pe.locator('.rifa', { hasText: 'Rifa suspendida' }).getByText('Manejar esta').click();
  await pe.waitForFunction(() =>
    document.getElementById('tituloRifa').textContent === 'Rifa suspendida', null, { timeout: 10000 });

  const antes = (await pe.locator('#listaRifas .rifa').count());
  const botonArchivar = pe.locator('.rifa', { hasText: 'Rifa suspendida' }).getByText('Archivar');
  await botonArchivar.click();
  await pe.waitForFunction(() =>
    document.getElementById('mensajeRifas').textContent.includes('Toca otra vez para confirmar'));
  ok('pide confirmar antes de archivar', true);
  await botonArchivar.click();
  await pe.waitForFunction(() =>
    document.getElementById('mensajeRifas').textContent.includes('se archivó'), null, { timeout: 10000 });
  ok('se archiva y lo dice en voz alta', true);
  ok('desaparece del historial de siempre',
     (await pe.locator('#listaRifas .rifa').count()) === antes - 1);
  ok('ya no está ahí, ni rastro del nombre',
     !(await pe.textContent('#listaRifas')).includes('Rifa suspendida'));

  // Era la que se estaba manejando: el panel no adivina otra, deja dicho
  // que no hay ninguna — igual que con la base recién vaciada.
  ok('al archivar la rifa activa, el panel deja de manejar cualquiera',
     (await pe.textContent('#tituloRifa')) === 'Todavía no hay ninguna rifa',
     await pe.textContent('#tituloRifa'));

  // Pero sigue en la base: aparece en «Archivadas», con sus folios intactos.
  await pe.click('#cajaArchivadas > summary');
  await pe.waitForFunction(() =>
    document.getElementById('listaArchivadas').textContent.includes('Rifa suspendida'), null, { timeout: 10000 });
  ok('sigue existiendo, solo que en la pila de archivadas', true);

  await pe.locator('#listaArchivadas .rifa', { hasText: 'Rifa suspendida' }).getByText('Reactivar').click();
  await pe.waitForFunction(() =>
    document.getElementById('mensajeRifas').textContent.includes('volvió al historial'), null, { timeout: 10000 });
  ok('reactivar la regresa al historial de siempre',
     (await pe.textContent('#listaRifas')).includes('Rifa suspendida'));
  ok('y sale de la pila de archivadas',
     !(await pe.textContent('#listaArchivadas')).includes('Rifa suspendida'));

  ok('sin errores de JavaScript al archivar', errE.length === 0, errE.join(' | '));
  await ctxE.close();
}

// -------------------------------------------- ESCENARIO CATASTRÓFICO -------
// Pedido explícito del dueño: provocar fallos a propósito para blindar el
// sistema antes del evento real, no solo esperar a que uno aparezca solo.
// Este es el peor caso razonable —Supabase entero cae en el peor momento,
// con la rifa ya en vivo— y lo que debe pasar es que NADA mienta: ni un
// resultado inventado en la pantalla del participante, ni el panel creyendo
// que guardó algo que nunca llegó a guardarse. Va ANTES de «Perfil» a
// propósito: esa prueba cambia la clave de verdad, y esta necesita la de
// siempre («secreta») para entrar en el panel.
{
  console.log('\n== Escenario catastrófico: el backend entero cae en vivo ==');

  // --- Lado del participante ---
  const ctxCat = await navegador.newContext({ serviceWorkers: 'block' });
  const pCat = await ctxCat.newPage();
  const errCat = [];
  pCat.on('pageerror', (e) => errCat.push(String(e)));

  await pCat.goto(BASE + '/?b=9000001052&c=R5VR');
  await pCat.waitForFunction(
    () => document.getElementById('tituloRifa').textContent === 'Rifa El Muerde Manos',
    null, { timeout: 15000 }
  );

  let backendCaido = true;
  await pCat.route('**/functions/v1/sorteo', (r) => backendCaido ? r.abort('connectionrefused') : r.continue());
  await pCat.route('**/rest/v1/**', (r) => backendCaido ? r.abort('connectionrefused') : r.continue());
  await pCat.evaluate(() => window.dispatchEvent(new Event('online')));
  await pCat.waitForTimeout(2000);

  const veredictoCaido = await pCat.textContent('#veredicto').catch(() => '');
  ok('con el backend caído, no aparece ningún "ganaste"/"no ganaste" inventado',
     !/ganaste/i.test(veredictoCaido), 'veredicto durante la caída: "' + veredictoCaido + '"');
  ok('el cronómetro sigue corriendo —la pantalla no se congela—',
     /\d/.test(await pCat.textContent('#cDias').catch(() => '')));

  backendCaido = false;
  await pCat.evaluate(() => window.dispatchEvent(new Event('online')));
  await pCat.waitForFunction(
    () => !document.getElementById('vistaEspera').hidden || !document.getElementById('vistaEnVivo').hidden,
    null, { timeout: 15000 }
  );
  ok('y al volver la red se recupera SOLA, sin que nadie recargue la página', true);
  ok('sin errores de JavaScript del lado del participante durante la caída',
     errCat.length === 0, errCat.join(' | '));
  await ctxCat.close();

  // --- Lado del operador ---
  const ctxCat2 = await navegador.newContext({ serviceWorkers: 'block' });
  const pCat2 = await ctxCat2.newPage();
  const errCat2 = [];
  pCat2.on('pageerror', (e) => errCat2.push(String(e)));

  await pCat2.goto(BASE + '/panel.html');
  await pCat2.fill('#clave', 'secreta');
  await pCat2.click('#btnEntrar');
  await pCat2.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });

  await pCat2.click('#btnRevelarAzar');
  await pCat2.waitForFunction(() => document.getElementById('mensaje').textContent.includes('no se puede deshacer'));
  await pCat2.route('**/functions/v1/sorteo', (r) => r.abort('connectionrefused'));
  await pCat2.click('#btnRevelarAzar');
  await pCat2.waitForSelector('#mensaje.error', { timeout: 10000 });
  ok('al operador se le explica el fallo en español llano, no «Failed to fetch»',
     (await pCat2.textContent('#mensaje')).includes('No se pudo conectar'),
     await pCat2.textContent('#mensaje'));
  ok('y el panel NO se cree que reveló algo que nunca se guardó',
     (await pCat2.textContent('#estadoTexto')) !== 'Revelado');
  ok('sin errores de JavaScript del lado del operador durante la caída',
     errCat2.length === 0, errCat2.join(' | '));
  await ctxCat2.close();
}

// ------------------------------------------- «HOY» O «MAÑANA» EN EL PANEL --
// El panel anunciaba «Mañana» el DÍA de la rifa. Contaba ratos de 24 horas
// en vez de días de calendario, así que cualquier sorteo más tarde el mismo
// día salía como del día siguiente. Con dos rifas seguidas que se llaman
// igual, eso es justo como se revela la que no era.
//
// El reloj se congela para que la prueba no dependa de cuándo se corra.
{
  console.log('\n== El día del sorteo en el panel ==');
  const ctxF = await navegador.newContext({ serviceWorkers: 'block' });
  const pf = await ctxF.newPage();
  const errF = [];
  pf.on('pageerror', (e) => errF.push(String(e)));

  // Mismo instante de la captura del dueño: 13-nov-2026, 14:48 en México
  // (20:48 UTC). El sorteo de «BONO DE ESTA NOCHE» es ese mismo 13 a las
  // 21:30 de México, o sea 03:30 UTC del 14: distinto DÍA en UTC, mismo día
  // en la zona del evento. Ahí es donde se rompía.
  await pf.clock.setFixedTime(new Date('2026-11-13T20:48:00Z'));
  await pf.goto(BASE + '/panel.html');
  await pf.fill('#clave', 'secreta');
  await pf.click('#btnEntrar');
  await pf.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  await pf.click('.pestana[data-panel="paneRifas"]');
  await pf.waitForSelector('#listaRifas .rifa');
  await pf.locator('.rifa', { hasText: 'BONO DE ESTA NOCHE' }).getByText('Manejar esta').click();
  await pf.waitForFunction(() =>
    document.getElementById('tituloRifa').textContent.includes('ESTA NOCHE'),
    null, { timeout: 10000 });

  const cuando = (await pf.textContent('#statFaltan')).trim();
  ok('un sorteo de HOY más tarde dice «Hoy», no «Mañana»', cuando === 'Hoy', cuando);

  // Y que no se haya arreglado rompiendo el resto: la víspera sigue diciendo
  // «Mañana». 12-nov 14:48 de México contra el mismo sorteo del 13.
  await pf.clock.setFixedTime(new Date('2026-11-12T20:48:00Z'));
  await pf.reload();
  await pf.fill('#clave', 'secreta');
  await pf.click('#btnEntrar');
  await pf.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  await pf.waitForFunction(() =>
    document.getElementById('statFaltan').textContent.trim().length > 0,
    null, { timeout: 10000 });
  const vispera = (await pf.textContent('#statFaltan')).trim();
  ok('y la víspera sí dice «Mañana»', vispera === 'Mañana', vispera);

  ok('sin errores de JavaScript en el día del sorteo', errF.length === 0, errF.join(' | '));
  await ctxF.close();
}

// ---------------------------------------------------------------- PERFIL ---
// Aparte y con su propio navegador: esta prueba cambia la clave del servidor
// de verdad, y si se colara en medio de las otras las dejaría fuera.
{
  console.log('\n== Perfil: cambiar la clave ==');
  const ctxP = await navegador.newContext({ serviceWorkers: 'block' });
  const pp = await ctxP.newPage();
  const errP = [];
  pp.on('pageerror', (e) => errP.push(String(e)));
  await pp.goto(BASE + '/panel.html');
  await pp.fill('#clave', 'secreta');
  await pp.click('#btnEntrar');
  await pp.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  await pp.click('.pestana[data-panel="panePerfil"]');
  ok('hay una pestaña Perfil y se abre', await pp.isVisible('#panePerfil'));

  const mensajeP = () => pp.textContent('#mensajePerfil');

  // Las tres negativas, antes de dejar cambiar nada.
  await pp.fill('#clActual', 'secreta');
  await pp.fill('#clNueva', 'corta');
  await pp.fill('#clRepetir', 'corta');
  await pp.click('#btnCambiarClave');
  ok('una clave de menos de ocho caracteres se rechaza',
     (await mensajeP()).includes('ocho caracteres'), await mensajeP());

  await pp.fill('#clNueva', 'clavenueva1');
  await pp.fill('#clRepetir', 'clavenueva2');
  await pp.click('#btnCambiarClave');
  ok('dos claves nuevas distintas se rechazan',
     (await mensajeP()).includes('no son iguales'), await mensajeP());

  // Y la actual mal tecleada: es lo que impide que un panel abierto y sin
  // dueño sirva para dejar al dueño fuera.
  await pp.fill('#clActual', 'noesesta');
  await pp.fill('#clNueva', 'clavenueva1');
  await pp.fill('#clRepetir', 'clavenueva1');
  await pp.click('#btnCambiarClave');
  await pp.waitForFunction(() =>
    document.getElementById('mensajePerfil').textContent.includes('incorrecta'), null, { timeout: 10000 });
  ok('con la clave actual mal tecleada, el servidor no cambia nada', true);

  // Ver las claves, igual que en la entrada.
  ok('las tres claves nacen ocultas',
     (await pp.getAttribute('#clActual', 'type')) === 'password' &&
     (await pp.getAttribute('#clNueva', 'type')) === 'password' &&
     (await pp.getAttribute('#clRepetir', 'type')) === 'password');
  await pp.check('#verClaves');
  ok('la casilla las enseña las tres',
     (await pp.getAttribute('#clActual', 'type')) === 'text' &&
     (await pp.getAttribute('#clNueva', 'type')) === 'text' &&
     (await pp.getAttribute('#clRepetir', 'type')) === 'text');
  await pp.uncheck('#verClaves');

  // Ahora sí, el cambio bueno.
  await pp.fill('#clActual', 'secreta');
  await pp.fill('#clNueva', 'clavenueva1');
  await pp.fill('#clRepetir', 'clavenueva1');
  await pp.click('#btnCambiarClave');
  await pp.waitForFunction(() =>
    document.getElementById('mensajePerfil').textContent.includes('quedó cambiada'), null, { timeout: 10000 });
  ok('la clave se cambia', true);
  ok('y los campos quedan vacíos, sin la clave a la vista',
     (await pp.inputValue('#clActual')) === '' && (await pp.inputValue('#clNueva')) === '');

  // Ya con una clave lo bastante larga, sí se alcanza esta negativa: antes el
  // largo saltaba primero y la tapaba.
  await pp.fill('#clActual', 'clavenueva1');
  await pp.fill('#clNueva', 'clavenueva1');
  await pp.fill('#clRepetir', 'clavenueva1');
  await pp.click('#btnCambiarClave');
  ok('poner de nuevo la clave que ya se tiene se rechaza',
     (await mensajeP()).includes('misma de antes'), await mensajeP());
  await pp.fill('#clActual', '');
  await pp.fill('#clNueva', '');
  await pp.fill('#clRepetir', '');

  // Lo que más importa: esta pantalla NO se queda hablando con la clave vieja.
  await pp.click('.pestana[data-panel="paneRifas"]');
  // Se espera a que la consulta TERMINE, no a que arranque: «Cargando…»
  // tampoco dice «incorrecta», así que mirar ahí daría un verde de mentira.
  await pp.waitForFunction(() =>
    document.getElementById('mensajeRifas').textContent !== 'Cargando…', null, { timeout: 10000 });
  ok('y la misma pantalla sigue trabajando con la clave nueva',
     (await pp.textContent('#mensajeRifas')) === '' &&
     (await pp.locator('#listaRifas .rifa').count()) > 0,
     'mensaje: «' + (await pp.textContent('#mensajeRifas')) + '» · rifas: ' +
     (await pp.locator('#listaRifas .rifa').count()));

  // Un aparato nuevo ya no entra con la vieja, y sí con la nueva.
  const otroP = await ctxP.newPage();
  otroP.on('pageerror', (e) => errP.push(String(e)));
  await otroP.goto(BASE + '/panel.html');
  await otroP.fill('#clave', 'secreta');
  await otroP.click('#btnEntrar');
  await otroP.waitForFunction(() =>
    document.getElementById('mensajeClave').textContent.includes('incorrecta'), null, { timeout: 10000 });
  ok('la clave vieja ya no sirve en otro aparato', true);
  await otroP.fill('#clave', 'clavenueva1');
  await otroP.click('#btnEntrar');
  await otroP.waitForSelector('#pestanas:not([hidden])', { timeout: 15000 });
  ok('y la nueva sí', true);

  // Se deja como estaba, para no ensuciarle el estado a nadie más. Hay que
  // volver a Perfil: la prueba anterior se fue a Rifas y este pane está oculto.
  await pp.click('.pestana[data-panel="panePerfil"]');
  await pp.fill('#clActual', 'clavenueva1');
  await pp.fill('#clNueva', 'secretaotra');
  await pp.fill('#clRepetir', 'secretaotra');
  await pp.click('#btnCambiarClave');
  await pp.waitForFunction(() =>
    document.getElementById('mensajePerfil').textContent.includes('quedó cambiada'), null, { timeout: 10000 });
  ok('y se puede volver a cambiar cuantas veces haga falta', true);

  ok('sin errores de JavaScript en Perfil', errP.length === 0, errP.join(' | '));
  await ctxP.close();
}

// ------------------------------------------ EL TRABAJADOR DE SERVICIO ------
// Aparte y con el trabajador de servicio ENCENDIDO: todas las demás pruebas
// lo apagan con `serviceWorkers: 'block'`, y por eso `sw.js` era el único
// archivo del proyecto sin una sola prueba. Fue justo el que dejó a varias
// personas con «Sin conexión» la noche de la primera rifa, teniendo señal.
{
  console.log('\n== El trabajador de servicio ==');
  const ctxS = await navegador.newContext();   // SIN bloquearlo, a propósito
  const ps = await ctxS.newPage();
  const errS = [];
  ps.on('pageerror', (e) => errS.push(String(e)));

  await ps.goto(BASE + '/?b=9000001052&c=R5VR');
  await ps.waitForFunction(() => navigator.serviceWorker &&
    navigator.serviceWorker.controller !== undefined, null, { timeout: 15000 });
  // Que se active y termine de guardar.
  await ps.waitForFunction(async () => {
    const n = await caches.keys();
    if (!n.length) { return false; }
    const c = await caches.open(n[0]);
    return !!(await c.match('index.html'));
  }, null, { timeout: 15000 });
  ok('guarda la página del boleto para abrirla sin red', true);

  // Una sola llave para la página. Antes guardaba './' Y 'index.html' —dos
  // peticiones a lo mismo— y abajo solo leía una: si fallaba esa, el teléfono
  // tenía la página guardada y aun así enseñaba «Sin conexión».
  const llaves = await ps.evaluate(async () => {
    const n = await caches.keys();
    const c = await caches.open(n[0]);
    return (await c.keys()).map((r) => new URL(r.url).pathname).sort();
  });
  ok('y guarda UNA sola llave para ella, no dos',
     llaves.filter((k) => k === '/' || k.endsWith('/index.html')).length === 1,
     llaves.join(' '));

  // --- Lo que falló en la rifa: copia vacía + red lenta ---
  // Se borra la copia para dejar al teléfono como quedaba cuando la
  // instalación no alcanzó a guardarla, y se hace lenta la red: 9 segundos,
  // por encima del tope de 8 que el trabajador se imponía a sí mismo.
  await ps.evaluate(async () => {
    for (const n of await caches.keys()) {
      const c = await caches.open(n);
      for (const r of await c.keys()) {
        const p = new URL(r.url).pathname;
        if (p === '/' || p.endsWith('/index.html')) { await c.delete(r); }
      }
    }
  });
  await ctxS.route('**/index.html', async (ruta) => {
    await new Promise((r) => setTimeout(r, 9000));
    await ruta.continue();
  });
  await ctxS.route(BASE + '/?*', async (ruta) => {
    await new Promise((r) => setTimeout(r, 9000));
    await ruta.continue();
  });

  await ps.goto(BASE + '/?b=9000001052&c=R5VR', { timeout: 40000 });
  const texto = await ps.textContent('body');
  ok('con la copia vacía y la red LENTA, espera en vez de rendirse a los 8 s',
     !texto.includes('Sin conexión'),
     texto.replace(/\s+/g, ' ').slice(0, 80));
  await ctxS.unroute('**/index.html');
  await ctxS.unroute(BASE + '/?*');

  // --- Un estado HTTP malo PASAJERO no es «no hay nada que ofrecer» ---
  // `fetch` resuelve con un 502 igual que con un 200, así que ningún
  // `.catch()` lo atrapa: sin reintento, esa página de error cruda del
  // servidor es lo que ve quien acaba de escanear el QR. Ya pasó una vez en
  // producción y ya se había corregido; esta prueba existe para que no
  // vuelva a perderse al tocar este archivo.
  await ps.evaluate(async () => {
    for (const n of await caches.keys()) { await caches.delete(n); }
  });
  let vecesBoleto = 0;
  await ctxS.route(BASE + '/?*', async (ruta) => {
    vecesBoleto++;
    if (vecesBoleto === 1) {
      return ruta.fulfill({ status: 502, contentType: 'text/html', body: 'Bad Gateway' });
    }
    await ruta.continue();
  });
  await ps.goto(BASE + '/?b=9000001052&c=R5VR', { timeout: 30000 });
  const trasBache = await ps.textContent('body');
  ok('un 502 de un instante se reintenta: sale el boleto, no el error crudo',
     !trasBache.includes('Bad Gateway') && !trasBache.includes('Sin conexión') &&
     vecesBoleto >= 2,
     vecesBoleto + ' intentos — ' + trasBache.replace(/\s+/g, ' ').slice(0, 60));
  await ctxS.unroute(BASE + '/?*');

  // Y si el servidor sigue mal, se enseña la pantalla de cortesía, nunca su
  // página de error.
  await ps.evaluate(async () => {
    for (const n of await caches.keys()) { await caches.delete(n); }
  });
  await ctxS.route(BASE + '/?*', (ruta) =>
    ruta.fulfill({ status: 502, contentType: 'text/html', body: 'Bad Gateway' }));
  await ps.goto(BASE + '/?b=9000001052&c=R5VR', { timeout: 30000 });
  const siempreMal = await ps.textContent('body');
  ok('y si el servidor sigue mal, sale la pantalla de cortesía, no «Bad Gateway»',
     siempreMal.includes('Sin conexión') && !siempreMal.includes('Bad Gateway'),
     siempreMal.replace(/\s+/g, ' ').slice(0, 70));
  await ctxS.unroute(BASE + '/?*');

  // --- Y cuando la red de verdad no está, sí avisa, y con el texto correcto ---
  await ps.evaluate(async () => {
    for (const n of await caches.keys()) { await caches.delete(n); }
  });
  await ctxS.route('**/panel.html', (ruta) => ruta.abort());
  await ps.goto(BASE + '/panel.html').catch(() => {});
  const textoPanel = await ps.textContent('body').catch(() => '');
  ok('sin red de verdad, el PANEL dice que no cargó el panel, no «tu boleto»',
     textoPanel.includes('Sin conexión') && textoPanel.includes('el panel') &&
     !textoPanel.includes('tu boleto'),
     textoPanel.replace(/\s+/g, ' ').slice(0, 90));
  await ctxS.unroute('**/panel.html');

  ok('sin errores de JavaScript con el trabajador encendido', errS.length === 0, errS.join(' | '));
  await ctxS.close();
}

ok('sin errores de JavaScript en el panel', errores.length === 0, errores.join(' | '));
ok('sin errores de JavaScript en el boleto', err2.length === 0, err2.join(' | '));

await navegador.close();
servidor.kill();
console.log('\n' + (fallos.length ? 'FALLARON ' + fallos.length + ': ' + fallos.join(', ') : 'Todo pasó.'));
process.exit(fallos.length ? 1 : 0);
