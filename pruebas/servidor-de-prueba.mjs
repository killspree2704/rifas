/**
 * Servidor de prueba: sirve el sitio real y finge ser Supabase.
 * No toca la base de verdad; solo comprueba que el panel y el boleto
 * hagan lo que deben con las respuestas que el servidor real daría.
 */
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = fileURLToPath(new URL('..', import.meta.url)).replace(/[/\\]$/, '');
// Cambia: el panel puede reemplazarla desde la pestaña «Perfil», y la prueba
// necesita ver que el cambio surte efecto de verdad.
let clavePanel = 'secreta';

// El diseño que heredará la próxima rifa creada, como `panel_ajustes`.
let disenoNuevo = null;

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png' };

// --- estado fingido ---------------------------------------------------------
const rifas = [{
  id: 'mm-2026-09', nombre: 'Rifa El Muerde Manos', serie: 'A', estado: 'espera',
  activa: true, folio_ganador: null,
  // Relativa a hoy, no fija: una fecha escrita a mano se vuelve pasado y la
  // prueba empieza a fallar sola, sin que nada se haya roto.
  fecha_sorteo: new Date(Date.now() + 3 * 86400000).toISOString(),
  // Con desfase explícito y no «Z»: a medianoche UTC, la zona del evento
  // (UTC-6) ya está en el día anterior, y una prueba que mida la fecha
  // impresa fallaría sola sin que nada se hubiera roto.
  revelado_en: null, creada_en: '2026-09-01T00:00:00-06:00', emision: null, precio_boleto: 50, folios_por_boleto: 4,
  transmision_url: null, transmite_desde: null,
}, {
  id: 'vieja-2025-01', nombre: 'Rifa de estreno', serie: 'Z', estado: 'cerrado',
  activa: false, folio_ganador: '90001', fecha_sorteo: '2025-01-10T18:00:00-06:00',
  revelado_en: '2025-01-10T18:30:00Z', creada_en: '2025-01-01T00:00:00Z', emision: null, precio_boleto: null, folios_por_boleto: 2,
  transmision_url: null, transmite_desde: null,
}];
rifas.push({
  id: 'pronto', nombre: 'Rifa que va a empezar', serie: 'P', estado: 'espera',
  activa: false, folio_ganador: null,
  // A minuto y medio: la pantalla del boleto entra en su ritmo rápido. La
  // prueba que la usa reescribe esta fecha al momento —ver «El sorteo, de
  // punta a punta»—, porque para cuando llega ahí ya pasó de sobra.
  fecha_sorteo: new Date(Date.now() + 90000).toISOString(),
  revelado_en: null, creada_en: new Date().toISOString(), emision: null, precio_boleto: null, folios_por_boleto: 2,
  transmision_url: null, transmite_desde: null,
});
// Una rifa con fecha FIJA, para la prueba del «Hoy»/«Mañana» del panel. El
// 13-nov-2026 a las 21:30 en hora de México son las 03:30 UTC del 14: si el
// panel cuenta días con la fecha en UTC, o restando milisegundos, se le va a
// otro día. Fija y no relativa a propósito: esa prueba congela el reloj.
rifas.push({
  id: 'esta-noche', nombre: 'BONO DE ESTA NOCHE', serie: 'EN', estado: 'espera',
  activa: false, folio_ganador: null, fecha_sorteo: '2026-11-14T03:30:00Z',
  revelado_en: null, creada_en: '2026-11-11T00:00:00Z', emision: null,
  precio_boleto: 20, folios_por_boleto: 2, archivada: false,
  transmision_url: null, transmite_desde: null,
});
// Una rifa con la plantilla de foto «Bono Gana Hoy», con las medidas REALES
// que el dueño tiene guardadas en la base (sacadas de `plantillas_guardadas`;
// solo la foto se sustituye por un rectángulo del mismo tamaño, porque para
// medir texto importa la geometría, no el dibujo). Sirve para comprobar que
// al pie le caben el folio del boleto, la caducidad y el código sin que
// ninguno salga cortado.
const FOTO_LISA = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="1801">'
  + '<rect width="1400" height="1801" fill="%23e0e0e2" stroke="%23605156"'
  + ' stroke-width="12"/></svg>');

// Las medidas tal como están guardadas en la base para las rifas que el dueño
// imprime de verdad. El pie va de 23.89 % a 24.39 %: poco más de la MITAD del
// ancho del boleto, y ahí tienen que caber el folio, la caducidad y el
// código. Es la plantilla que cortaba la caducidad en «Caduc…».
export const PLANTILLA_BONO = {
  foto: FOTO_LISA, fotoAncho: 1400, fotoAlto: 1801,
  borde: '#605156', fondo: '#e0e0e2', tinta: '#641431', acento: '#531c31',
  qr: { top: 51.65, left: 34.54, width: 35.07, height: 21.65 },
  pie: { top: 95.46, left: 23.89, right: 24.39, height: 2.55 },
  caja: { alto: 7.26, ancho: 25.46, primer: 39.6, ultimo: 79.5, columna: [7.1, 68.4] },
  precio: { top: 77.14, left: 38.54, width: 23.21, height: 9.05 },
};

rifas.push({
  id: 'bono-foto', nombre: 'BONO GANA HOY', serie: 'AB', estado: 'espera',
  activa: false, folio_ganador: null, fecha_sorteo: '2026-11-14T03:30:00Z',
  revelado_en: null, creada_en: '2026-11-11T00:00:00Z', emision: null,
  precio_boleto: 20, folios_por_boleto: 4, archivada: false,
  transmision_url: null, transmite_desde: null,
  diseno: { plantilla: PLANTILLA_BONO, caducidad: '1 día', columnas: 3, aviso: '' },
});

// Dos rifas gemelas con la plantilla angosta del cliente. La caducidad es un
// campo libre de 40 caracteres que teclea el operador, y «20 & 21 nov» —una
// rifa válida dos días— no tiene nada de rebuscado.
//
// Las dos dicen lo mismo y ocupan lo mismo en el papel: once caracteres. La
// única diferencia es el «&». Si el pie se mide con el texto YA escapado,
// «&amp;» cuenta cinco letras donde la impresora pinta una, el pie se cree
// más lleno de lo que está y borra una caducidad que sí cabía. La gemela con
// «y» es el testigo: lo que le pase a una tiene que pasarle a la otra.
rifas.push({
  id: 'bono-rara', nombre: 'BONO CADUCIDAD RARA', serie: 'AR', estado: 'espera',
  activa: false, folio_ganador: null, fecha_sorteo: '2026-11-20T03:30:00Z',
  revelado_en: null, creada_en: '2026-11-11T00:00:00Z', emision: null,
  precio_boleto: 20, folios_por_boleto: 4, archivada: false,
  transmision_url: null, transmite_desde: null,
  diseno: { plantilla: PLANTILLA_BONO, caducidad: '20 & 21 nov', columnas: 3, aviso: '' },
});
rifas.push({
  id: 'bono-llana', nombre: 'BONO CADUCIDAD LLANA', serie: 'AL', estado: 'espera',
  activa: false, folio_ganador: null, fecha_sorteo: '2026-11-20T03:30:00Z',
  revelado_en: null, creada_en: '2026-11-11T00:00:00Z', emision: null,
  precio_boleto: 20, folios_por_boleto: 4, archivada: false,
  transmision_url: null, transmite_desde: null,
  diseno: { plantilla: PLANTILLA_BONO, caducidad: '20 y 21 nov', columnas: 3, aviso: '' },
});

// Dos rifas que comparten folio Y código. No es un caso inventado para la
// prueba: pasó en producción. El folio 0215 con código SG74 existe a la vez
// en «BONO GANA HOY» del 12 y del 14 de noviembre, con seriales 6355808537 y
// 2204642818. El código son cuatro caracteres sobre un alfabeto de 32, y con
// miles de parejas de boletos compartiendo folio las coincidencias llegan.
//
// Antes, verificar por el número grande tomaba «el primero que cuadre», que
// con dos candidatos era elegir a la suerte: podía devolver el boleto de la
// otra rifa y con él su veredicto de ganador. Estas dos rifas están aquí para
// que esa elección a ciegas no pueda volver sin que una prueba se ponga roja.
//
// La del 14 lleva el 0215 como GANADOR a propósito: así, si verificar se
// equivoca de rifa, la prueba no ve solo otro nombre sino un «ES EL BOLETO
// GANADOR» que no toca. Ése es el daño de verdad, y es dinero.
rifas.push({
  id: 'choque-doce', nombre: 'BONO CHOQUE DOCE', serie: 'CD', estado: 'espera',
  activa: false, folio_ganador: null, fecha_sorteo: '2026-11-12T03:00:00Z',
  revelado_en: null, creada_en: '2026-11-05T00:00:00Z', emision: null,
  precio_boleto: 20, folios_por_boleto: 4, archivada: false,
  transmision_url: null, transmite_desde: null,
});
rifas.push({
  id: 'choque-catorce', nombre: 'BONO CHOQUE CATORCE', serie: 'CC', estado: 'cerrado',
  activa: false, folio_ganador: '0215', fecha_sorteo: '2026-11-14T03:30:00Z',
  revelado_en: '2026-11-14T04:00:00Z', creada_en: '2026-11-07T00:00:00Z', emision: null,
  precio_boleto: 20, folios_por_boleto: 4, archivada: false,
  transmision_url: null, transmite_desde: null,
});

rifas.push({
  id: 'suspendida', nombre: 'Rifa suspendida', serie: 'S', estado: 'cerrado',
  activa: false, folio_ganador: null, fecha_sorteo: '2025-06-01T18:00:00-06:00',
  revelado_en: null, creada_en: '2025-05-01T00:00:00Z', emision: null, precio_boleto: null, folios_por_boleto: 2,
  transmision_url: null, transmite_desde: null,
});
// Una rifa de nueve números por boleto, ya con la disposición vertical puesta:
// el boleto del cliente trae cuatro, pero el formulario acepta hasta diez y
// los nueve tienen que caber impresos.
rifas.push({
  id: 'generosa', nombre: 'Rifa de nueve números', serie: 'G', estado: 'cerrado',
  activa: false, folio_ganador: null, fecha_sorteo: '2025-08-01T18:00:00-06:00',
  // Una fecha de emisión distinta de la de creación, para probar que el
  // boleto imprime ESA y no `creada_en` cuando la primera existe. Con
  // desfase explícito: a medianoche UTC la zona del evento ya está en el
  // día anterior.
  revelado_en: null, creada_en: '2025-07-01T00:00:00-06:00', emision: '2025-07-15T00:00:00-06:00', precio_boleto: 100,
  folios_por_boleto: 9, transmision_url: null, transmite_desde: null,
  diseno: { caducidad: '3 días' },
});
// Un boleto de papel con varios números. Igual que en el servidor de verdad:
// el código es del boleto, no de cada folio.
const boletos = {
  suspendida: [{ id: '9000000301', codigo: 'SSSS', folios: ['33301', '33302'] }],
  pronto: [
    { id: '9000000501', codigo: 'PPPP', folios: ['55501', '55502'] },
    { id: '9000000502', codigo: 'QQQQ', folios: ['55503', '55504'] },
  ],
  'mm-2026-09': [
    { id: '9000001052', codigo: 'R5VR', folios: ['11052', '11053', '11054', '11055'] },
    { id: '9000001060', codigo: 'EFGH', folios: ['11060', '11061', '11062', '11063'] },
  ],
  'vieja-2025-01': [{ id: '9000009001', codigo: 'ZZZZ', folios: ['90001', '90002'] }],
  'bono-foto': Array.from({ length: 9 }, (_, i) => ({
    id: String(1009571465 + i), codigo: 'EPT' + i,
    folios: [i * 4 + 1, i * 4 + 2, i * 4 + 3, i * 4 + 4]
      .map((n) => String(n).padStart(4, '0')),
  })),
  'esta-noche': [{ id: '9000008001', codigo: 'NOCH', folios: ['80001', '80002'] }],
  'bono-rara': [{ id: '1009571480', codigo: 'RARA', folios: ['0101', '0102', '0103', '0104'] }],
  'bono-llana': [{ id: '1009571481', codigo: 'LLAN', folios: ['0201', '0202', '0203', '0204'] }],
  generosa: [{
    id: '9000007001', codigo: 'NUE9',
    folios: ['70001', '70002', '70003', '70004', '70005', '70006', '70007', '70008', '70009'],
  }],
  // Mismo folio 0215, mismo código SG74, seriales distintos. Los seriales son
  // los de verdad, los que tiene la base de producción.
  'choque-doce': [{ id: '6355808537', codigo: 'SG74', folios: ['0215', '0386', '0669', '0672'] }],
  'choque-catorce': [{ id: '2204642818', codigo: 'SG74', folios: ['0215', '0681', '0709', '0973'] }],
};
let contadorNuevas = 0;

// Biblioteca de plantillas guardadas, vacía al arrancar: cada prueba que la
// necesite guarda la suya, igual que pasaría con una base nueva.
const plantillasGuardadas = [];
let contadorPlantillas = 0;

/** La misma comprobación que hace el servidor de verdad en `limpiarPlantilla`. */
function limpiarPlantillaFingida(entrada) {
  if (!entrada || typeof entrada !== 'object') throw new Error('falta la plantilla');
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(String(entrada.foto || ''))) {
    throw new Error('la foto de la plantilla no es una imagen válida');
  }
  for (const [campo, cual] of [['fondo', 'fondo'], ['tinta', 'letra'],
                               ['acento', 'números'], ['borde', 'marco']]) {
    if (!/^#[0-9a-fA-F]{6}$/.test(String(entrada[campo]))) {
      throw new Error(`el color de ${cual} en la plantilla no es válido`);
    }
  }
  if (!entrada.caja || !entrada.qr || !entrada.precio || !entrada.pie) {
    throw new Error('a la plantilla le faltan medidas');
  }
  const limpia = {
    foto: entrada.foto, fotoAncho: Number(entrada.fotoAncho), fotoAlto: Number(entrada.fotoAlto),
    fondo: entrada.fondo, tinta: entrada.tinta, acento: entrada.acento, borde: entrada.borde,
    caja: entrada.caja, qr: entrada.qr, precio: entrada.precio, pie: entrada.pie,
  };
  if (entrada.fechas) { limpia.fechas = entrada.fechas; }
  return limpia;
}

// Cada movimiento de fecha, para que la prueba compruebe que SÍ queda
// anotado de dónde a dónde: sin eso no hay forma de explicar después por
// qué un sorteo salió a una hora distinta de la anunciada.
const movidas = [];

// Interruptor de un solo uso, solo para pruebas: ver `/__al-aire-al-guardar`.
let alAireAntesDeEscribir = false;
// Igual, para simular que OTRO panel guardó su fecha primero.
let otraFechaAntesDeEscribir = false;

function rifaDe(id) { return rifas.find((r) => r.id === id); }

/** Todos los folios de una rifa, como los devuelve el servidor real. */
function foliosDe(id) {
  return (boletos[id] || []).flatMap((b) => b.folios);
}

/** De un folio al boleto de papel que lo lleva, en cualquier rifa. */
/**
 * El folio ya no es único entre rifas —el sorteo de rango chico lo repite a
 * propósito—, así que puede haber VARIOS boletos, en rifas distintas, con el
 * mismo número. El código es lo que de verdad desempata: se busca el que
 * calce con los dos a la vez, igual que hace el servidor real.
 */
/**
 * TODOS los boletos con este folio y este código, no solo el primero.
 *
 * Devolver uno solo era el error del servidor de verdad, y si este remedo
 * siguiera haciéndolo, la prueba del caso ambiguo pasaría en verde sin que
 * nadie lo hubiera resuelto: el remedo decidiría por su cuenta lo que se
 * quiere comprobar que el servidor NO decide.
 */
function boletosConFolio(folio, codigo) {
  const encontrados = [];
  for (const [id, lote] of Object.entries(boletos)) {
    for (const b of lote) {
      if (b.folios.includes(folio) && b.codigo === codigo) encontrados.push([id, b]);
    }
  }
  return encontrados;
}

function sorteo(cuerpo) {
  if (cuerpo.clave !== clavePanel) return [401, { error: 'clave incorrecta' }];
  const a = cuerpo.accion;

  if (a === 'cambiar_clave') {
    const nueva = String(cuerpo.nueva ?? '');
    if (nueva.length < 8) return [400, { error: 'la clave nueva necesita ocho caracteres o más' }];
    if (nueva === cuerpo.clave) return [400, { error: 'la clave nueva es la misma de antes' }];
    clavePanel = nueva;
    return [200, { ok: true }];
  }

  if (a === 'rifas') {
    const verArchivadas = cuerpo.archivadas === true;
    return [200, {
      rifas: rifas.filter((r) => !!r.archivada === verArchivadas).map((r) => ({
        ...r, boletos: (boletos[r.id] || []).length, folios: foliosDe(r.id).length,
      })),
      diseno_nuevo: disenoNuevo,
    }];
  }
  if (a === 'guardar_diseno') {
    const entrada = cuerpo.diseno;
    let d = null;
    if (entrada) {
      const columnas = Number(entrada.columnas ?? 2);
      if (![1, 2, 3].includes(columnas)) {
        return [400, { error: 'los boletos por renglón deben ser 1, 2 o 3' }];
      }
      let plantilla = null;
      if (entrada.plantilla) {
        const p = entrada.plantilla;
        if (!/^data:image\/(png|jpeg|webp);base64,/.test(String(p.foto || ''))) {
          return [400, { error: 'la foto de la plantilla no es una imagen válida' }];
        }
        for (const [campo, cual] of [['fondo', 'fondo'], ['tinta', 'letra'],
                                     ['acento', 'números'], ['borde', 'marco']]) {
          if (!/^#[0-9a-fA-F]{6}$/.test(String(p[campo]))) {
            return [400, { error: `el color de ${cual} en la plantilla no es válido` }];
          }
        }
        if (!p.caja || !p.qr || !p.precio || !p.pie) {
          return [400, { error: 'a la plantilla le faltan medidas' }];
        }
        // Reconstruye SOLO los campos que el servidor de verdad guarda —no un
        // passthrough del objeto entero—: así, si el panel manda un campo
        // nuevo que el servidor de verdad todavía no conoce, la prueba lo
        // nota en vez de dejarlo pasar de panza.
        plantilla = {
          foto: p.foto, fotoAncho: Number(p.fotoAncho), fotoAlto: Number(p.fotoAlto),
          fondo: p.fondo, tinta: p.tinta, acento: p.acento, borde: p.borde,
          caja: p.caja, qr: p.qr, precio: p.precio, pie: p.pie,
        };
        if (p.fechas) { plantilla.fechas = p.fechas; }
      }
      d = {
        plantilla,
        aviso: String(entrada.aviso || '').slice(0, 200),
        columnas,
        caducidad: String(entrada.caducidad || '').slice(0, 40),
      };
    }
    // Sin rifa: es el diseño que heredará la próxima que se cree.
    if (!cuerpo.rifa) {
      disenoNuevo = d;
      return [200, { diseno_nuevo: disenoNuevo }];
    }
    const r = rifaDe(cuerpo.rifa);
    if (!r) return [404, { error: 'rifa no encontrada' }];
    r.diseno = d;
    return [200, { rifa: { id: r.id, diseno: r.diseno } }];
  }
  if (a === 'plantillas') {
    return [200, { plantillas: [...plantillasGuardadas].sort((x, y) =>
      y.actualizada_en.localeCompare(x.actualizada_en)) }];
  }
  if (a === 'guardar_plantilla') {
    const nombre = String(cuerpo.nombre || '').trim().slice(0, 60);
    if (!nombre) return [400, { error: 'ponle un nombre a la plantilla' }];
    let limpia;
    try { limpia = limpiarPlantillaFingida(cuerpo.plantilla); }
    catch (e) { return [400, { error: e.message }]; }
    const ahora = new Date().toISOString();
    if (cuerpo.id) {
      const existente = plantillasGuardadas.find((p) => p.id === cuerpo.id);
      if (!existente) return [404, { error: 'esa plantilla ya no existe' }];
      existente.nombre = nombre;
      existente.plantilla = limpia;
      existente.actualizada_en = ahora;
      return [200, { plantilla: existente }];
    }
    const fila = {
      id: 'plantilla-' + (++contadorPlantillas), nombre, plantilla: limpia,
      creada_en: ahora, actualizada_en: ahora,
    };
    plantillasGuardadas.push(fila);
    return [200, { plantilla: fila }];
  }
  if (a === 'renombrar_plantilla') {
    const nombre = String(cuerpo.nombre || '').trim().slice(0, 60);
    if (!cuerpo.id) return [400, { error: 'falta cuál plantilla' }];
    if (!nombre) return [400, { error: 'ponle un nombre a la plantilla' }];
    const existente = plantillasGuardadas.find((p) => p.id === cuerpo.id);
    if (!existente) return [404, { error: 'esa plantilla ya no existe' }];
    existente.nombre = nombre;
    existente.actualizada_en = new Date().toISOString();
    return [200, { plantilla: existente }];
  }
  if (a === 'borrar_plantilla') {
    if (!cuerpo.id) return [400, { error: 'falta cuál plantilla' }];
    const i = plantillasGuardadas.findIndex((p) => p.id === cuerpo.id);
    if (i >= 0) plantillasGuardadas.splice(i, 1);
    return [200, { ok: true }];
  }
  if (a === 'boletos') {
    const r = rifaDe(cuerpo.rifa);
    if (!r) return [404, { error: 'rifa no encontrada' }];
    // SOLO los campos que el servidor de verdad devuelve en esta acción.
    // Antes se mandaba la rifa entera y eso tapaba un hueco: la hoja usaba
    // `creada_en` para la fecha de emisión y el servidor real no la incluía
    // en su `select`, pero aquí sí llegaba y la prueba pasaba igual.
    const ficha = {
      id: r.id, nombre: r.nombre, serie: r.serie, fecha_sorteo: r.fecha_sorteo,
      creada_en: r.creada_en, emision: r.emision ?? null, precio_boleto: r.precio_boleto,
      folios_por_boleto: r.folios_por_boleto, diseno: r.diseno,
    };
    return [200, { rifa: ficha, boletos: boletos[r.id] || [] }];
  }
  if (a === 'verificar') {
    // Se puede preguntar por el boleto (con su código) o por cualquiera de
    // sus números, que es lo que sale de la tómbola. Las mismas reglas que
    // el servidor real: la rifa abierta desempata, un solo candidato se
    // acepta avisando de que es de otra rifa, y varios no se adivinan.
    const codigo = String(cuerpo.codigo || '').toUpperCase();
    const rifaPedida = String(cuerpo.rifa || '');
    let id = null, hit = null, deOtraRifa = false;
    if (cuerpo.boleto) {
      for (const [rid, lote] of Object.entries(boletos)) {
        const b = lote.find((x) => x.id === cuerpo.boleto);
        if (b) { id = rid; hit = b; break; }
      }
    } else {
      const aciertos = boletosConFolio(cuerpo.folio, codigo);
      if (!aciertos.length) return [200, { valido: false }];
      const enLaAbierta = rifaPedida ? aciertos.filter(([rid]) => rid === rifaPedida) : [];
      const elegidos = enLaAbierta.length ? enLaAbierta : aciertos;
      if (elegidos.length > 1) {
        return [200, { valido: false, ambiguo: true, rifas: elegidos.map(([rid]) => rid).sort() }];
      }
      [id, hit] = elegidos[0];
    }
    if (!hit) return [200, { valido: false }];
    // El código se exige por los dos caminos: sin él esto no confirma nada.
    if (hit.codigo !== codigo) return [200, { valido: false }];
    if (rifaPedida && id !== rifaPedida) deOtraRifa = true;
    const r = rifaDe(id);
    return [200, {
      valido: true, boleto: hit.id, codigo: hit.codigo, folios: hit.folios, rifa: r,
      otra_rifa: deOtraRifa,
      ganador: !!r.folio_ganador && hit.folios.includes(r.folio_ganador),
      folio_ganador: r.folio_ganador,
    }];
  }
  if (a === 'crear_rifa') {
    if (!cuerpo.nombre) return [400, { error: 'falta el nombre de la rifa' }];
    const porBoleto = cuerpo.folios_por_boleto || 4;
    const digitos = cuerpo.digitos || 4;
    const tope = Number.isInteger(cuerpo.tope) && cuerpo.tope > 0 ? cuerpo.tope : null;
    const totalFolios = cuerpo.cantidad * porBoleto;
    // El espacio de folios va de 0 a tope, no de 1 a tope: el 0000 también
    // es un resultado posible de la saca —tope + 1 números, no tope—.
    if (tope && totalFolios > tope + 1) {
      return [400, { error: `${totalFolios} folios no caben en un tope de ${tope} (caben ${tope + 1})` }];
    }
    const id = 'nueva-' + (++contadorNuevas);
    const nueva = { id, nombre: cuerpo.nombre, serie: cuerpo.serie, estado: 'espera', activa: false,
      folio_ganador: null, fecha_sorteo: cuerpo.fecha_sorteo, emision: cuerpo.fecha_emision || null,
      precio_boleto: cuerpo.precio, folios_por_boleto: porBoleto,
      // El diseño se copia, no se referencia: igual que en el servidor real.
      diseno: disenoNuevo };
    rifas.unshift(nueva);

    // Con tope: sorteo de rango chico, números que SÍ se repiten entre
    // rifas —barajado de 0 a `tope`, igual que hace el servidor real—.
    // Sin tope: la numeración de siempre del servidor de prueba, única
    // dentro de esta corrida.
    let numeros = null;
    if (tope) {
      numeros = Array.from({ length: tope + 1 }, (_, i) => i);
      for (let i = numeros.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [numeros[i], numeros[j]] = [numeros[j], numeros[i]];
      }
      numeros = numeros.slice(0, totalFolios).map((n) => String(n).padStart(digitos, '0'));
    }

    const lote = [];
    let siguiente = 70000 + contadorNuevas * 1000;
    let cursor = 0;
    for (let i = 0; i < cuerpo.cantidad; i++) {
      const suyos = [];
      for (let j = 0; j < porBoleto; j++) suyos.push(tope ? numeros[cursor++] : String(siguiente++));
      lote.push({
        id: String(8000000000 + contadorNuevas * 1000 + i),
        // Con el número de rifa adentro, no solo el del boleto: el código
        // real se firma sobre el id del boleto y nunca se repite entre
        // rifas, así que el de prueba tampoco debe repetirse.
        codigo: 'C' + String(contadorNuevas).padStart(2, '0') + String(i).padStart(2, '0'), folios: suyos,
      });
    }
    boletos[id] = lote;
    return [200, {
      rifa: { ...nueva, boletos: lote.length, folios: lote.length * porBoleto },
      boletos: lote,
    }];
  }
  if (a === 'activar') {
    rifas.forEach((r) => { r.activa = r.id === cuerpo.rifa; });
    return [200, { rifa: rifaDe(cuerpo.rifa) }];
  }
  // Archivar NO borra nada: solo deja de salir en el historial de siempre.
  // El borrado de verdad no tiene acción aquí a propósito — solo pasa a
  // mano, directo en la base, cuando lo pide quien administra el proyecto.
  if (a === 'archivar_rifa' || a === 'reactivar_rifa') {
    const r = rifaDe(cuerpo.rifa);
    if (!r) return [404, { error: 'rifa no encontrada' }];
    r.archivada = a === 'archivar_rifa';
    const eraActiva = r.activa;
    if (r.archivada && r.activa) r.activa = false;
    return [200, { id: r.id, archivada: r.archivada, era_activa: eraActiva }];
  }
  if (a === 'fijar_emision') {
    const r2 = rifaDe(cuerpo.rifa);
    if (!r2) return [400, { error: 'falta la rifa' }];
    r2.emision = cuerpo.fecha_emision || null;
    return [200, { rifa: { id: r2.id, emision: r2.emision } }];
  }
  // Espeja a la función de borde, negativas incluidas: una prueba que pasa
  // contra un montaje más permisivo que el servidor de verdad no prueba nada.
  if (a === 'mover_sorteo') {
    const rm = rifaDe(cuerpo.rifa);
    const cruda = String(cuerpo.fecha_sorteo ?? '').trim();
    if (!cruda || isNaN(Date.parse(cruda))) {
      return [400, { error: 'la fecha del sorteo no es válida' }];
    }
    if (!rm) return [404, { error: 'rifa no encontrada' }];

    // El orden importa y es el mismo que el del servidor de verdad: se lee
    // el estado UNA vez, se comprueba todo contra esa lectura, y la
    // escritura se condiciona a que siga siendo esa. Si el montaje
    // comprobara contra el estado de cada momento, la carrera de abajo no
    // se podría reproducir y la prueba no probaría nada.
    const estadoLeido = rm.estado;
    const fechaLeida = rm.fecha_sorteo;

    if (rm.folio_ganador) {
      return [409, { error: 'esta rifa ya tiene ganador: su fecha no se mueve' }];
    }
    if (estadoLeido === 'cerrado') {
      return [409, { error: 'esta rifa está cerrada: su fecha ya no se mueve. ' +
        'Si hay que volver a sortearla, crea una rifa nueva.' }];
    }
    const nueva = new Date(cruda).toISOString();
    if (rm.fecha_sorteo && new Date(rm.fecha_sorteo).toISOString() === nueva) {
      return [400, { error: 'esa ya es la fecha del sorteo' }];
    }

    const bajadaDelAire = estadoLeido === 'en_vivo';
    if (bajadaDelAire && cuerpo.bajar_del_aire !== true) {
      return [409, { al_aire: true,
        error: 'esta rifa está AL AIRE ahora mismo. Aplazarla la baja del ' +
          'aire y la devuelve a «en espera». Confirma para hacerlo.' }];
    }

    // Solo para las pruebas: simula que otra sesión mueve la rifa justo en
    // el hueco entre la comprobación y la escritura. Es la única forma de
    // reproducir esa carrera contra un montaje que no tiene concurrencia.
    if (alAireAntesDeEscribir) {
      alAireAntesDeEscribir = false;
      rm.estado = 'en_vivo';
      rm.transmite_desde = 'otro aparato';
    }
    if (otraFechaAntesDeEscribir) {
      otraFechaAntesDeEscribir = false;
      rm.fecha_sorteo = new Date(Date.parse(rm.fecha_sorteo) + 3600000).toISOString();
    }

    // La escritura condicionada a TODO lo leído, igual que el servidor de
    // verdad: si el estado o la fecha ya no son los que se leyeron, lo
    // comprobado arriba no vale para la rifa de ahora y no se guarda nada.
    if (rm.estado !== estadoLeido || rm.fecha_sorteo !== fechaLeida) {
      return [409, { estado_cambiado: true,
        error: 'la rifa cambió mientras se guardaba —puede que la hayan ' +
          'revelado, cerrado, puesto al aire, o movido desde otro aparato—. ' +
          'No se movió nada: vuelve a intentarlo.' }];
    }

    movidas.push({ rifa: rm.id, de: rm.fecha_sorteo, a: nueva,
                   bajada_del_aire: bajadaDelAire || undefined });
    rm.fecha_sorteo = nueva;
    if (bajadaDelAire) {
      rm.estado = 'espera';
      rm.transmite_desde = null;
      rm.transmite_en = null;
    }
    return [200, { rifa: {
      id: rm.id, nombre: rm.nombre, serie: rm.serie, estado: rm.estado,
      activa: rm.activa, folio_ganador: rm.folio_ganador,
      fecha_sorteo: rm.fecha_sorteo,
    } }];
  }
  if (a === 'fijar_precio') {
    const r2 = rifaDe(cuerpo.rifa);
    if (!r2) return [400, { error: 'falta la rifa' }];
    const crudo = cuerpo.precio;
    const precio = crudo === undefined || crudo === null || crudo === '' ? null : Number(crudo);
    if (precio !== null && (!Number.isFinite(precio) || precio < 0)) {
      return [400, { error: 'el precio debe ser un número mayor o igual a cero' }];
    }
    r2.precio_boleto = precio;
    return [200, { rifa: { id: r2.id, precio_boleto: r2.precio_boleto } }];
  }

  const r = rifaDe(cuerpo.rifa);
  if (!r) return [404, { error: 'rifa no encontrada' }];
  const folios = foliosDe(r.id);
  if (a === 'estado') return [200, { rifa: r, folios }];

  if (r.folio_ganador && a !== 'cerrar') return [409, { error: 'ya tiene ganador' }];

  if (a === 'cerrar') { r.estado = 'cerrado'; r.transmite_desde = null; }
  // Espeja al servidor de verdad: al aire se guarda quién transmite y desde
  // cuándo, y al volver a espera se suelta ese candado.
  else if (a === 'en_vivo') {
    r.estado = 'en_vivo';
    if (cuerpo.transmision) { r.transmision_url = cuerpo.transmision; }
    r.transmite_desde = 'prueba';
    r.transmite_en = new Date().toISOString();
  }
  else if (a === 'espera') {
    r.estado = 'espera';
    r.transmite_desde = null;
    r.transmite_en = null;
  }
  else if (a === 'revelar') {
    const g = cuerpo.folio || folios[0];
    if (!folios.includes(g)) return [400, { error: `el folio ${g} no pertenece a esta rifa` }];
    r.estado = 'revelado'; r.folio_ganador = g;
  } else return [400, { error: 'acción desconocida' }];
  return [200, { rifa: r, folios }];
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }

  if (req.method === 'POST') {
    let datos = '';
    req.on('data', (t) => { datos += t; });
    req.on('end', () => {
      const cuerpo = JSON.parse(datos || '{}');
      let estado = 200, salida;
      if (url.pathname === '/functions/v1/sorteo') { [estado, salida] = sorteo(cuerpo); }
      else if (url.pathname === '/rest/v1/rpc/rifa_de_boleto') {
        salida = [];
        for (const [id, lote] of Object.entries(boletos)) {
          const hit = lote.find((b) => b.id === cuerpo.p_boleto &&
            b.codigo.toUpperCase() === String(cuerpo.p_codigo).toUpperCase());
          if (hit) { const r = rifaDe(id); salida = [{ id: r.id, nombre: r.nombre, serie: r.serie,
            estado: r.estado, folio_ganador: r.folio_ganador, fecha_sorteo: r.fecha_sorteo,
            transmision_url: r.transmision_url, folios: hit.folios }]; }
        }
      } else { estado = 404; salida = { error: 'no' }; }
      res.writeHead(estado, { ...cors, 'content-type': 'application/json' });
      res.end(JSON.stringify(salida));
    });
    return;
  }

  // Lectura del estado, como la hace PostgREST.
  // Solo para las pruebas: deja leer la bitácora de movimientos de fecha.
  // En el servidor de verdad eso vive en `sorteo_log`, que no es público.
  // Solo para las pruebas: hace que la SIGUIENTE llamada a `mover_sorteo`
  // encuentre la rifa al aire justo antes de escribir, como si otra sesión
  // hubiera abierto la transmisión en ese preciso hueco.
  if (url.pathname === '/__al-aire-al-guardar') {
    alAireAntesDeEscribir = true;
    res.writeHead(204); res.end();
    return;
  }
  // Solo para las pruebas: hace que la SIGUIENTE llamada a `mover_sorteo`
  // encuentre la fecha ya cambiada justo antes de escribir, como si otro
  // panel hubiera guardado la suya en ese hueco.
  if (url.pathname === '/__otra-fecha-al-guardar') {
    otraFechaAntesDeEscribir = true;
    res.writeHead(204); res.end();
    return;
  }
  if (url.pathname === '/__movidas') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(movidas));
    return;
  }
  if (url.pathname === '/rest/v1/rifas') {
    const filtro = (url.searchParams.get('id') || '').replace(/^eq\./, '');
    const encontradas = rifas.filter((r) => !filtro || r.id === filtro);
    const uno = String(req.headers.accept || '').includes('pgrst.object');
    res.writeHead(uno && !encontradas.length ? 406 : 200,
      { ...cors, 'content-type': 'application/json' });
    return res.end(JSON.stringify(uno ? (encontradas[0] || null) : encontradas));
  }

  let ruta = url.pathname === '/' ? '/index.html' : url.pathname;
  const archivo = resolve(join(RAIZ, ruta));
  if (!archivo.startsWith(RAIZ) || !existsSync(archivo)) { res.writeHead(404); return res.end('no'); }

  // La configuración apunta al Supabase de verdad; aquí se desvía a este mismo
  // servidor para no tocar nada real durante la prueba.
  if (ruta === '/assets/config.js') {
    const texto = readFileSync(archivo, 'utf8')
      .replace(/supabaseUrl: '[^']*'/, "supabaseUrl: 'http://localhost:8891'");
    res.writeHead(200, { ...cors, 'content-type': TIPOS['.js'] });
    return res.end(texto);
  }
  res.writeHead(200, { ...cors, 'content-type': TIPOS[extname(archivo)] || 'application/octet-stream' });
  res.end(readFileSync(archivo));
})
  .on('error', (e) => {
    console.error(e.code === 'EADDRINUSE'
      ? 'El puerto 8891 ya está ocupado: cierra la otra corrida antes de esta.'
      : e.message);
    process.exit(1);
  })
  .listen(8891);
