/* Lector de precios con la cámara. Se carga solo al tocar el botón (app.js).
 * Todo ocurre en el teléfono: la imagen se lee, se descarta y nunca se envía.
 *
 * Son dos pasos a la vez: un detector propio, muy rápido, encuentra el número y lo sigue en
 * pantalla; y Tesseract, más lento, lee solo ese pedacito. */
"use strict";

// ---------- Del texto leído al precio ----------
// Lo que no cuadra se descarta, no se adivina: al leer es fácil perder una coma,
// y "Bs 860,73" convertido en 86073 sería peor que no mostrar nada.
function numeroDeEtiqueta(t) {
  // "55.442.58": la coma y el punto se confunden al leer; dos cifras al final son decimales
  if (/^\d{1,3}([.,]\d{3})+[.,]\d{2}$/.test(t)) return Number(t.replace(/[.,]/g, "")) / 100;
  if (!MONTO_BIEN.test(t) || !/\d$/.test(t)) return null;
  // sin separadores: hasta 4 cifras, o más si termina en 0 (15000). 86073 perdió su coma;
  // con más de 8 es un código de barras o un teléfono
  if (!/[.,]/.test(t)) return t.length <= 4 || (t.length <= 8 && t.endsWith("0")) ? Number(t) : null;
  const cola = t.length - 1 - Math.max(t.lastIndexOf("."), t.lastIndexOf(","));
  if (cola > 3 || /^\d+,\d{3}$/.test(t)) return null;   // ninguna etiqueta trae 3 decimales
  if (cola === 3) return /^[1-9]/.test(t) ? Number(t.replace(/[.,]/g, "")) : null;
  return calcNum(t);
}

const SIMBOLOS = [
  ["bs", /(?<![A-Za-z])(?:B[sS]\.?|VES|VED|Bol[ií]vares)(?![A-Za-z])/g],
  ["usd", /(?:\$|(?<![A-Za-z])(?:USD|REF|D[oó]lares)(?![A-Za-z]))/gi],
];
function simbolosDe(texto) {
  return SIMBOLOS.flatMap(([m, re]) => [...texto.matchAll(re)].map((x) => ({ m, ini: x.index, fin: x.index + x[0].length })));
}
// La moneda que dice un texto, solo si dice una.
function monedaDe(texto) {
  const m = new Set(simbolosDe(texto).map((s) => s.m));
  return m.size === 1 ? [...m][0] : null;
}

// Del renglón leído saca { n, moneda } o null. Un renglón con un número que no se entiende
// no da precio: mejor nada que otro número de la etiqueta.
function precioDeTexto(texto) {
  if (/sub\s?total/i.test(texto)) return null;   // en una factura interesa el total
  const simb = simbolosDe(texto), hallados = [];
  // une "55.442, 58" y "55 442,58", que a veces salen partidos
  for (const x of texto.matchAll(/\d{1,3}(?: \d{3})+[.,]\d{2}(?!\d)|\d+(?:\s?[.,]\s?\d+)*/g)) {
    const ini = x.index, fin = ini + x[0].length, antes = texto.slice(0, ini), despues = texto.slice(fin);
    const pegado = (/[A-Za-z]$/.test(antes) && !simb.some((s) => s.fin === ini)) || (/^[A-Za-z]/.test(despues) && !simb.some((s) => s.ini === fin));
    if (pegado || /[\d/:%-]$/.test(antes)) continue;
    if (/^\s?(?:%|[/:x-]\s?\d|(?:kg|grs?|g|ml|lts?|l|cc|oz|und?s?|uds?|cm|mm)\b)/i.test(despues)) continue;
    const n = /^\s\d{2}(?!\d)/.test(despues) ? null : numeroDeEtiqueta(x[0].replace(/\s/g, ""));   // "103 91": se perdió la coma
    const cerca = simb.filter((s) => s.fin <= ini && ini - s.fin <= 4).pop() || simb.find((s) => s.ini >= fin && s.ini - fin <= 4);
    hallados.push({ n, moneda: cerca ? cerca.m : null });
  }
  if (!hallados.length) return null;
  const c = hallados.find((h) => h.moneda) || hallados[hallados.length - 1];   // "TOTAL 2 1.160,00": el último
  return c.n ? c : null;
}

function convertirPrecio(n, moneda) {
  const bcv = tasaActual().bcv;
  return moneda === "bs" ? n / bcv : n * bcv;
}
const enMoneda = { bs: (n) => `Bs ${fmt(n)}`, usd: (n) => `${fmt(n)} $` };
const otraMoneda = { bs: "usd", usd: "bs" };

// ---------- El detector: encuentra números sin leerlos ----------
function copiar(lienzo, origen, [x, y, w, h], ancho, alto) {
  lienzo.width = ancho; lienzo.height = alto;
  const ctx = lienzo.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(origen, x, y, w, h, 0, 0, ancho, alto);
}

// Blanco apenas distinto: marca dónde había una mancha borrada, para no fiarse de un número
// que la tenía pegada (pudo perder sus decimales).
const BORRADO = 250;

// Deja letra negra sobre blanco y devuelve las manchas que quedan (letras y cifras).
//  - Iguala la luz por zonas: divide cada punto por lo más claro de su alrededor, así las
//    sombras y los brillos desaparecen. Con invertir, busca letra clara sobre fondo oscuro.
//  - Borra lo que toca la orilla (el fondo junto a la etiqueta), lo muy ancho y los marcos.
function analizar(lienzo, invertir) {
  const W = lienzo.width, H = lienzo.height, ctx = lienzo.getContext("2d");
  const img = ctx.getImageData(0, 0, W, H), d = img.data;
  const lado = Math.max(16, Math.round(Math.min(W / 16, H / 5))), nx = Math.ceil(W / lado), ny = Math.ceil(H / lado);
  const gris = new Uint8Array(W * H), cuenta = new Uint32Array(nx * ny * 64), total = new Uint32Array(nx * ny);
  for (let y = 0, i = 0; y < H; y++) {
    const fila = Math.floor(y / lado) * nx;
    for (let x = 0; x < W; x++, i++) {
      const j = i * 4, g = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8, z = fila + Math.floor(x / lado);
      gris[i] = invertir ? 255 - g : g;
      cuenta[z * 64 + (gris[i] >> 2)]++; total[z]++;
    }
  }
  const claro = Float32Array.from(total, (t, z) => {   // lo más claro de la zona, sin contar puntos sueltos
    let v = 63, s = 0;
    while (v > 0 && (s += cuenta[z * 64 + v]) < t * 0.15) v--;
    return Math.max(24, v * 4 + 2);
  });
  const en = (x, y) => claro[Math.min(ny - 1, Math.max(0, y)) * nx + Math.min(nx - 1, Math.max(0, x))];
  for (let y = 0, i = 0; y < H; y++) {
    const fy = y / lado - 0.5, y0 = Math.floor(fy), ty = fy - y0;
    let zona = -9, a = 0, b = 0;
    for (let x = 0; x < W; x++, i++) {
      const fx = x / lado - 0.5, x0 = Math.floor(fx);
      if (x0 !== zona) { zona = x0; a = en(x0, y0) * (1 - ty) + en(x0, y0 + 1) * ty; b = en(x0 + 1, y0) * (1 - ty) + en(x0 + 1, y0 + 1) * ty; }
      const v = (gris[i] / (a + (b - a) * (fx - x0)) - 0.35) * 510;
      gris[i] = v >= BORRADO ? 255 : Math.max(0, v);
    }
  }

  const manchas = [], visto = new Uint8Array(W * H), pila = new Int32Array(W * H);
  let cortado = false, brillo = 0;
  for (let z = 0; z < total.length; z++) if (claro[z] > brillo) brillo = claro[z];
  const oscuro = !invertir && brillo < 80;   // ni lo más claro de la imagen se ve claro
  for (let ini = 0; ini < gris.length; ini++) {
    if (visto[ini] || gris[ini] >= 160) continue;
    let n = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;   // pila guarda la mancha entera: sirve para borrarla
    const ver = (i) => { if (!visto[i] && gris[i] < 160) { visto[i] = 1; pila[n++] = i; } };
    ver(ini);
    for (let k = 0; k < n; k++) {
      const i = pila[k], x = i % W, y = (i - x) / W;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0) ver(i - 1);
      if (x < W - 1) ver(i + 1);
      if (y > 0) ver(i - W);
      if (y < H - 1) ver(i + W);
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const orilla = x0 === 0 || y0 === 0 || x1 === W - 1 || y1 === H - 1;
    const marco = w > W * 0.08 && h > H * 0.08 && n < w * h * 0.12;
    if (orilla || marco || w > W * 0.4) {
      if (orilla && h > H * 0.15 && h < H * 0.8 && w < h * 1.1 && n > w * h * 0.15) cortado = true;   // parece una cifra a medias
      for (let k = 0; k < n; k++) gris[pila[k]] = BORRADO;
    } else if (h >= 4) manchas.push({ x0, x1: x1 + 1, y0, y1: y1 + 1, w, h, n });
  }
  for (let i = 0; i < gris.length; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = gris[i];
  ctx.putImageData(img, 0, 0);
  return { manchas, cortado, oscuro };
}

const mediana = (v) => v.slice().sort((a, b) => a - b)[v.length >> 1];

// Junta las manchas en renglones de cifras del mismo alto y los ordena: el más grande primero.
// cola: cifras más pequeñas pegadas detrás, como los céntimos en "12⁵⁰" o los ceros en "30.⁰⁰⁰".
function renglones(manchas, H) {
  const min = Math.max(11, H * 0.07);
  const letras = manchas.filter((m) => m.h >= min && m.h < H * 0.9 && m.w < m.h * 3.5 && m.n > m.w * m.h * 0.12).sort((a, b) => a.x0 - b.x0);
  const grupos = [];
  // entre dos cifras cabe más espacio si hay un punto o una coma
  const separa = (a, b, h) => manchas.some((q) => q.h < h * 0.5 && q.x0 >= a.x1 - h * 0.2 && q.x1 <= b.x0 + h * 0.2 && q.y1 > a.y0 + h * 0.7 && q.y0 < a.y1 + h * 0.3);
  for (const m of letras) {
    const g = grupos.find((g) => {
      const u = g.ultima, h = Math.max(u.h, m.h);
      const hueco = m.x0 - g.x1;
      return hueco < h * 1.8 && (hueco < h * 1.05 || separa(u, m, h)) && m.x0 > u.x0 && Math.min(u.h, m.h) > h * 0.72 && Math.abs(u.y0 + u.y1 - m.y0 - m.y1) < h * 0.6;
    });
    if (g) { g.lista.push(m); g.ultima = m; g.x1 = Math.max(g.x1, m.x1); }
    else grupos.push({ lista: [m], ultima: m, x1: m.x1 });
  }
  return grupos.map((g) => {
    const h = mediana(g.lista.map((m) => m.h));
    const c = { x0: g.lista[0].x0, x1: g.x1, y0: Math.min(...g.lista.map((m) => m.y0)), y1: Math.max(...g.lista.map((m) => m.y1)), h, cifras: g.lista.length, cola: null };
    const cola = [];
    for (const m of manchas.filter((m) => m.x0 >= c.x1 - h * 0.05 && m.h >= h * 0.36 && m.h < h * 0.75).sort((a, b) => a.x0 - b.x0)) {
      const fin = cola.length ? cola[cola.length - 1].x1 : c.x1;
      if (m.x0 - fin < h * (cola.length ? 0.35 : 0.7) && m.y0 > c.y0 - h * 0.2 && m.y1 < c.y1 + h * 0.15 && m.w < m.h * 1.3) cola.push(m);
    }
    if (cola.length === 2 || cola.length === 3)
      c.cola = { x0: cola[0].x0, x1: cola[cola.length - 1].x1, y0: Math.min(...cola.map((m) => m.y0)), y1: Math.max(...cola.map((m) => m.y1)), h: mediana(cola.map((m) => m.h)), cifras: cola.length };
    // algo más pegado al número y sin explicar: puede ser un pedazo suyo, así que no se lee
    const alto = c.y1 - c.y0;
    c.dudoso = manchas.some((m) => {
      if (g.lista.includes(m) || cola.length > 1 && cola.length < 4 && cola.includes(m) || m.w > m.h * 3.5) return false;
      if (Math.min(m.y1, c.y1) - Math.max(m.y0, c.y0) < Math.min(m.h, alto) * 0.5) return false;
      return m.x0 >= c.x1 - h * 0.1 ? m.h > h * 0.36 && m.x0 - c.x1 < h * 1.3 : m.x1 <= c.x0 + h * 0.1 && m.h > h * 0.8 && c.x0 - m.x1 < Math.max(h, m.h) * 1.3;
    });
    return c;
  }).filter((c) => c.cifras >= 2 || c.cola).sort((a, b) => b.h * Math.sqrt(Math.min(b.cifras, 6)) - a.h * Math.sqrt(Math.min(a.cifras, 6))).slice(0, 5);
}

// ---------- El lector: lee el pedacito encontrado ----------
// A veces confunde un 5 con un 9 y está "seguro", pero en cada tamaño se equivoca distinto:
// por eso se lee en tres tamaños, algo ensanchado en dos (las letras apretadas confunden el 7
// con el 1), y solo vale si coinciden.
const FORMAS = [[30, 1], [24, 1.3], [40, 1.15]];   // alto de las cifras en puntos, y ensanche
const _rec = document.createElement("canvas");
async function leerCaja(lector, lienzo, c, [alto, ancho], tope = Infinity, izq = Infinity) {
  const z = alto / c.h, m = c.h * 0.45, der = Math.min(m, tope), sep = Math.min(m, izq);
  const x = c.x0 - sep, y = c.y0 - m, w = c.x1 + der - x, h = c.y1 + m - y, pad = 8;
  _rec.width = Math.round(w * z * ancho) + pad * 2; _rec.height = Math.round(h * z) + pad * 2;
  const ctx = _rec.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, _rec.width, _rec.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(lienzo, x, y, w, h, pad, pad, w * z * ancho, h * z);
  const { data } = await lector.recognize(_rec, {}, { text: false, blocks: true });
  const palabras = (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
  const conCifras = palabras.filter((w) => /\d/.test(w.text));
  return { texto: palabras.map((w) => w.text).join(" "), seguro: conCifras.length > 0 && Math.min(...conCifras.map((w) => w.confidence)) >= 60 };
}

// ¿Se borró una mancha justo al lado del número? Pudo llevarse una cifra.
function pegadoABorrado(lienzo, c) {
  const m = c.h * 0.6, x = Math.max(0, Math.floor(c.x0 - m)), y = Math.max(0, Math.floor(c.y0));
  const w = Math.min(lienzo.width, Math.ceil(c.x1 + m)) - x, h = Math.min(lienzo.height, Math.ceil(c.y1)) - y;
  const d = lienzo.getContext("2d").getImageData(x, y, w, h).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] === BORRADO) n++;
  return n > c.h * c.h * 0.03;
}

async function leerRenglon(lector, lienzo, c, forma) {
  const { texto, seguro } = await leerCaja(lector, lienzo, c, forma, c.cola ? (c.cola.x0 - c.x1) * 0.6 : undefined);
  if (!seguro) return null;
  // el detector contó las cifras: si el lector devuelve menos, se saltó alguna
  if ((texto.match(/[A-Za-z0-9$]/g) || []).length < c.cifras) return null;
  if (!c.cola) return precioDeTexto(texto);
  const cola = await leerCaja(lector, lienzo, c.cola, forma, undefined, c.cola.h * 0.06), t = cola.texto.replace(/\D/g, "");
  if (/^\W*(?:kg|k|grs?|g|ml|lts?|c\/?u|und|uds?|bs)\W*$/i.test(cola.texto)) return precioDeTexto(texto);   // una unidad, no céntimos
  if (t.length !== c.cola.cifras || (!cola.seguro && t === cola.texto)) return null;
  return precioDeTexto(`${texto.replace(/[\s.,]+$/, "")}${t.length === 3 ? "." : ","}${t}`);
}

// ---------- La cámara ----------
const CAM = {
  turno: 0, stream: null, lector: null, leyendo: null, apagarLector: 0,
  moneda: "bs", elegida: false, precio: null,
  vista: null,      // lo último que encontró el detector
  oscuro: false,
  cantidad: 1,
  sumando: false,   // ya sumó algo desde que abrió la cámara: aparece «Terminar»
  sumado: null,     // precio recién sumado: no se vuelve a ofrecer hasta que salga del recuadro
};

function cargarScript(src) {
  return new Promise((ok, mal) => {
    const s = document.createElement("script");
    s.src = src; s.onload = ok;
    s.onerror = () => { s.remove(); mal(new Error("sin conexión")); };
    document.head.appendChild(s);
  });
}

function prepararLector() {
  clearTimeout(CAM.apagarLector);
  CAM.lector ||= (async () => {
    if (!window.Tesseract) await cargarScript("vendor/ocr/tesseract.min.js");
    const base = new URL("vendor/ocr/", location.href).href;
    // si falla la descarga del idioma, createWorker no avisa por su promesa: solo por errorHandler
    const lector = await new Promise((ok, mal) => {
      Tesseract.createWorker("eng", 1, {
        workerPath: base + "worker.min.js", corePath: base + "tesseract-core-simd-lstm.js", langPath: base.slice(0, -1),
        workerBlobURL: false, cacheMethod: "none", logger: () => {}, errorHandler: mal,
      }).then(ok, mal);
    });
    await lector.setParameters({ user_defined_dpi: "300", tessedit_pageseg_mode: "7" });   // 7: un solo renglón
    return lector;
  })();
  const intento = CAM.lector;
  intento.catch(() => { if (CAM.lector === intento) CAM.lector = null; });
  return intento;
}

// Lo que ve el usuario: buscar → leer → listo o fallo ("fijo": avisos y permisos).
// Mientras busca y lee, el texto no cambia más de dos veces por segundo.
let _estadoEn = 0;
function camEstado(texto, fase) {
  const ya = performance.now();
  if ((fase === "buscar" || fase === "leer") && ya - _estadoEn < 500) return;
  $("camara").dataset.fase = fase;
  $("camUsar").hidden = fase === "fallo" || CAM.sumando;
  $("camListo").hidden = !CAM.sumando;
  $("camara").toggleAttribute("data-sumando", CAM.sumando);
  $("camOtra").hidden = fase !== "fallo" && !(fase === "listo" && CAM.stream);
  $("camOtra").textContent = fase === "fallo" ? "Intentar otra vez" : "Leer otro";
  if ($("camEstado").textContent !== texto) { $("camEstado").textContent = texto; _estadoEn = ya; }
}

function apagarCamara() {
  CAM.turno++;
  if (CAM.stream) CAM.stream.getTracks().forEach((t) => t.stop());
  CAM.stream = CAM.vista = null;
  $("camVideo").srcObject = null;
  $("camCaja").hidden = true;
  $("camLuz").hidden = true;   // la linterna se apaga sola con la cámara
  $("camLuz").setAttribute("aria-pressed", "false");
}

// ---------- La linterna ----------
// No todos los teléfonos dejan usarla desde el navegador: el botón solo sale si la cámara la ofrece.
const luzPrendida = () => $("camLuz").getAttribute("aria-pressed") === "true";
function revisarLuz() {
  const pista = CAM.stream?.getVideoTracks()[0];
  $("camLuz").hidden = !pista?.getCapabilities?.().torch;
}
async function cambiarLuz() {
  const stream = CAM.stream, prender = !luzPrendida();
  if (!stream) return;
  try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: prender }] }); }
  catch (_) {
    if (stream !== CAM.stream) return;
    $("camLuz").hidden = true;
    $("camEstado").textContent = "Este teléfono no dejó usar la linterna.";
    _estadoEn = performance.now() + 1500;
    return;
  }
  if (stream !== CAM.stream) return;
  $("camLuz").setAttribute("aria-pressed", String(prender));
  // con la luz nueva se empieza de cero, también si ya había dicho que no pudo
  if (prender && ["buscar", "leer", "fallo"].includes($("camara").dataset.fase)) leerOtro();
}

async function encenderCamara() {
  apagarCamara();
  const turno = CAM.turno;
  $("camFoto").hidden = true;
  if (!navigator.mediaDevices?.getUserMedia) return sinCamara("Este navegador no permite usar la cámara en vivo.");
  camEstado("Acepta el permiso de la cámara. La imagen no sale de tu teléfono.", "fijo");
  const preparando = prepararLector();   // se adelanta mientras el usuario acepta
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  } catch (e) {
    if (turno !== CAM.turno) return;
    return sinCamara(e.name === "NotAllowedError" ? "No hay permiso para la cámara. Actívalo en los ajustes del navegador."
      : e.name === "NotFoundError" ? "No encontré una cámara." : "No se pudo abrir la cámara.");
  }
  if (turno !== CAM.turno) return stream.getTracks().forEach((t) => t.stop());   // cerró mientras aceptaba
  CAM.stream = stream;
  // iPhone corta la cámara si entra una llamada u otra app la toma
  stream.getVideoTracks()[0].addEventListener("ended", () => { if (CAM.stream === stream) { apagarCamara(); sinCamara("La cámara se cerró."); } });
  const video = $("camVideo");
  video.srcObject = stream;
  try { await video.play(); } catch (_) {}
  if (turno !== CAM.turno) return;
  revisarLuz();
  camEstado("Preparando el lector… (la primera vez descarga unos 4 MB)", "fijo");
  let lector;
  try { lector = await preparando; }
  catch (_) {
    if (turno === CAM.turno) { apagarCamara(); sinCamara("No se pudo descargar el lector. Revisa tu conexión y vuelve a abrir."); }
    return;
  }
  if (turno !== CAM.turno) return;
  revisarLuz();   // en algunos Android la linterna aparece un momento después
  empezarLectura(lector);
}

function empezarLectura(lector) {
  const turno = ++CAM.turno;
  CAM.vista = CAM.precio = null;
  CAM.elegida = false;
  CAM.cantidad = 1;
  $("camFoto").hidden = true;
  $("camCaja").hidden = true;
  etiquetar("");
  pintarPrecio();
  camEstado(CAM.sumado ? "Sumado. Apunta al siguiente precio" : "Pon el precio dentro del recuadro", "fijo");
  $("camara").dataset.fase = "buscar";
  $("camVideo").play().catch(() => {});
  seguir(turno);
  CAM.leyendo = leerEnVivo(turno, lector);
}

// Deja de leer y congela la imagen: así se nota que ya terminó.
function terminarLectura() {
  CAM.turno++;
  $("camVideo").pause();
}

function sinCamara(texto) { camEstado(texto, "fijo"); $("camFoto").hidden = false; }

// Recorta del video solo lo que se ve dentro del recuadro (el video llena su espacio con "cover").
const ANCHO_MAX = 640;
function recorteGuia(lienzo) {
  const v = $("camVideo"), a = v.getBoundingClientRect(), g = $("camGuia").getBoundingClientRect();
  const k = Math.max(a.width / v.videoWidth, a.height / v.videoHeight);
  const x = (g.left - a.left - (a.width - v.videoWidth * k) / 2) / k;
  const y = (g.top - a.top - (a.height - v.videoHeight * k) / 2) / k;
  const w = g.width / k, h = g.height / k, ancho = Math.round(Math.min(ANCHO_MAX, w));
  copiar(lienzo, v, [x, y, w, h], ancho, Math.round(h * ancho / w));
}

// Sigue el número unas 8 veces por segundo, sin esperar al lector.
async function seguir(turno) {
  let invertir = false, vacios = 0;
  while (turno === CAM.turno) {
    const t0 = performance.now();
    if ($("camVideo").videoWidth && !document.hidden) {
      const lienzo = document.createElement("canvas");
      recorteGuia(lienzo);
      const { manchas, cortado, oscuro } = analizar(lienzo, invertir), lista = renglones(manchas, lienzo.height);
      CAM.vista = { lienzo, lista, cortado, t: t0 };
      if (!invertir) CAM.oscuro = oscuro;
      if (lista.length) vacios = 0;
      else { vacios++; invertir = !invertir; }   // quizá es letra clara sobre fondo oscuro
      if (lista.length || vacios > 3) pintarCaja();
      if (!lista.length && vacios > 3) CAM.sumado = null;   // la etiqueta ya salió del recuadro
      if (!lista.length && vacios > 3) camEstado(CAM.oscuro ? avisoOscuro() : cortado ? "El precio se corta: aléjate un poco" : "Pon el precio dentro del recuadro", "buscar");
    }
    await new Promise((r) => setTimeout(r, Math.max(40, 120 - (performance.now() - t0))));
  }
}

const avisoOscuro = () => $("camLuz").hidden || luzPrendida() ? "Está muy oscuro: busca más luz" : "Está muy oscuro: enciende la linterna";

let _cual = 0;   // cuál de los renglones se está leyendo
function pintarCaja() {
  const v = CAM.vista, caja = $("camCaja"), c = v && v.lista[_cual % v.lista.length];
  caja.hidden = !c;
  if (!c) return;
  const g = $("camGuia"), k = g.offsetWidth / v.lienzo.width, x1 = c.cola ? c.cola.x1 : c.x1, m = 7;
  caja.style.width = `${(x1 - c.x0) * k + m * 2}px`;
  caja.style.height = `${(c.y1 - c.y0) * k + m * 2}px`;
  caja.style.transform = `translate(${g.offsetLeft + c.x0 * k - m}px, ${g.offsetTop + c.y0 * k - m}px)`;
}

const LIMITE = 5000;   // ms sin conseguir una lectura antes de decir que no se pudo
async function leerEnVivo(turno, lector) {
  let vuelta = 0, fallos = 0, visto = 0, votos = [], motivo = "";
  const inicio = performance.now();
  _cual = 0;
  while (turno === CAM.turno) {
    const v = CAM.vista, ahora = performance.now();
    votos = votos.filter((q) => ahora - q.t < 2000);
    // si ya va leyendo, se le da un poco más para que termine
    if (ahora - inicio > (votos.length ? LIMITE + 1500 : LIMITE)) {
      terminarLectura();
      $("camCaja").hidden = true;
      if (CAM.oscuro) motivo = `${avisoOscuro()}.`;
      const sigue = COMPRA.length && !votos.length && (CAM.sumado || !motivo);   // va caminando hacia el próximo producto
      camEstado(sigue ? "Cuando estés frente al siguiente precio, toca el botón." : `No pude leerlo. ${motivo || "No encontré un precio en el recuadro."}`, "fallo");
      if (sigue) $("camOtra").textContent = "Leer el siguiente";
      $("camara").toggleAttribute("data-sigue", !!sigue);
      CAM.sumado = null;
      return;
    }
    if (!v || v.t === visto || !v.lista.length) {
      if (v && v.cortado && !v.lista.length) motivo = "Se cortaba: aléjate un poco.";
      await new Promise((r) => setTimeout(r, 25));
      continue;
    }
    visto = v.t;
    const c = v.lista[_cual % v.lista.length];
    let p = null;
    try { if (!c.dudoso && !pegadoABorrado(v.lienzo, c)) p = await leerRenglon(lector, v.lienzo, c, FORMAS[vuelta++ % FORMAS.length]); }
    catch (_) { /* un cuadro ilegible no detiene la lectura */ }
    if (turno !== CAM.turno) return;
    if (!p) {
      if (++fallos >= 3) { fallos = 0; _cual++; votos = []; etiquetar(""); }   // no era el precio: prueba otro renglón
      motivo = v.cortado ? "Se cortaba: aléjate un poco." : c.h < 20 ? "Estaba lejos: acércate un poco." : "Busca más luz y mantén el teléfono quieto.";
      if (!votos.length) camEstado(v.cortado ? "Se corta: aléjate un poco" : c.h < 20 ? "Acércate un poco más" : "Leyendo… no muevas el teléfono", "leer");
      continue;
    }
    fallos = 0;
    if (CAM.sumado === p.n) { camEstado("Sumado. Apunta al siguiente precio", "buscar"); etiquetar(""); await new Promise((r) => setTimeout(r, 150)); continue; }
    CAM.sumado = null;
    if (votos.some((q) => q.p.n !== p.n)) motivo = "No se veía claro: acércate y mantén el teléfono quieto.";
    votos = votos.filter((q) => q.p.n === p.n);
    votos.push({ p, t: performance.now() });
    if (votos.length < 3) {
      etiquetar(fmt(p.n, Number.isInteger(p.n) ? 0 : 2));
      camEstado("Leyendo… no muevas el teléfono", "leer");
      continue;
    }
    const conMoneda = votos.find((q) => q.p.moneda);
    CAM.vista = v;
    pintarCaja();
    mostrarPrecio({ n: p.n, moneda: conMoneda ? conMoneda.p.moneda : null });
    terminarLectura();
    // el símbolo puede estar en otro renglón ("REF" encima del precio)
    if (!conMoneda) {
      const m = await buscarMoneda(lector, v.lienzo, v.lista.filter((q) => q !== c));
      if (m && CAM.precio && CAM.precio.n === p.n && !CAM.elegida) { CAM.moneda = m; pintarPrecio(); }
    }
    return;
  }
}

// Busca el símbolo en los demás renglones de la etiqueta y, si no aparece, en toda la imagen.
async function buscarMoneda(lector, lienzo, lista = []) {
  try {
    for (const c of lista) {
      const m = monedaDe((await leerCaja(lector, lienzo, c, FORMAS[0])).texto);
      if (m) return m;
    }
    await lector.setParameters({ tessedit_pageseg_mode: "6" });   // 6: bloque de texto
    return monedaDe((await lector.recognize(lienzo)).data.text);
  } catch (_) { return null; }
  finally { await lector.setParameters({ tessedit_pageseg_mode: "7" }).catch(() => {}); }
}

function etiquetar(texto) { if ($("camEtiqueta").textContent !== texto) $("camEtiqueta").textContent = texto; }

function mostrarPrecio(p) {
  CAM.precio = p;
  // sin símbolo sigue la última moneda, salvo que en bolívares no llegue ni a 10 centavos de dólar
  if (p.moneda) CAM.moneda = p.moneda;
  else if (DATA && p.n < tasaActual().bcv * 0.1) CAM.moneda = "usd";
  pintarPrecio();
  camEstado("Revisa que sea el precio", "listo");
  navigator.vibrate?.(40);
}

function pintarPrecio() {
  document.querySelectorAll('input[name="camMoneda"]').forEach((r) => { r.checked = r.value === CAM.moneda; });
  const p = CAM.precio, hay = p && DATA, otra = otraMoneda[CAM.moneda];
  $("camUsar").disabled = $("camSumar").disabled = !hay;
  $("camCantidad").textContent = CAM.cantidad;
  $("camMenos").disabled = CAM.cantidad <= 1;
  $("camSumar").textContent = hay ? `Sumar ${enSuMoneda(p.n * CAM.cantidad, CAM.moneda)}` : "Sumar";
  $("camLeido").textContent = p ? enMoneda[CAM.moneda](p.n) : "";
  $("camCambio").textContent = hay ? enMoneda[otra](convertirPrecio(p.n, CAM.moneda)) : p ? "Cargando las tasas…" : "";
  $("camTasa").textContent = DATA ? `Dólar BCV a ${fmt(tasaActual().bcv)} Bs${$("calcTag").textContent}` : "";
  if (hay) etiquetar($("camCambio").textContent);
}

// Busca el precio en una imagen quieta: prueba varios tamaños, y letra clara sobre fondo oscuro.
// Solo vale si las tres lecturas dan el mismo número.
async function precioDeImagen(turno, lector, origen, intentos) {
  for (const [k, invertir] of intentos) {
    const lienzo = document.createElement("canvas");
    copiar(lienzo, origen, [0, 0, origen.width, origen.height], Math.round(origen.width * k), Math.round(origen.height * k));
    const { manchas, oscuro } = analizar(lienzo, invertir);
    if (!invertir) CAM.oscuro = oscuro;
    for (const c of renglones(manchas, lienzo.height / 4)) {
      if (c.dudoso || pegadoABorrado(lienzo, c)) continue;
      const l = [];
      for (const forma of FORMAS) {
        if (turno !== CAM.turno) return null;
        const q = await leerRenglon(lector, lienzo, c, forma);
        if (!q || (l.length && q.n !== l[0].n)) break;
        l.push(q);
      }
      if (l.length === FORMAS.length) return { p: l.find((q) => q.moneda) || l[0], lienzo, c };
    }
  }
  return null;
}

async function leerFoto(archivo) {
  apagarCamara();
  const turno = CAM.turno;
  CAM.precio = null;
  pintarPrecio();
  $("camFoto").hidden = false;
  camEstado("Leyendo la foto…", "fijo");
  try {
    const img = await createImageBitmap(archivo), lector = await prepararLector();
    const k = (lado) => Math.min(1, lado / Math.max(img.width, img.height));
    const r = await precioDeImagen(turno, lector, img, [[k(1400), false], [k(800), false], [k(1400), true]]);
    let p = r && r.p;
    img.close();
    if (p && !p.moneda) p = { ...p, moneda: await buscarMoneda(lector, r.lienzo) };
    if (turno !== CAM.turno) return;
    if (p) mostrarPrecio(p); else camEstado("No encontré un precio en la foto. Acércate más y prueba otra vez.", "fijo");
  } catch (_) { if (turno === CAM.turno) camEstado("No se pudo leer la foto.", "fijo"); }
}

function usarPrecio() {
  if (!CAM.precio) return;
  const m = CAM.moneda;
  ponerMonto($(m === "usd" ? "calcUsd" : "calcBs"), CAM.precio.n);
  _calcSource = m;
  recalc(m);
  $("camara").close();
}

// Suma el precio a «Mi compra» y sigue leyendo sin cerrar la cámara.
function sumarPrecio() {
  if (!CAM.precio || !sumarProducto(CAM.precio.n, CAM.moneda, CAM.cantidad)) return;
  navigator.vibrate?.(25);
  CAM.sumando = true;
  _compraAbierta = true;   // al cerrar la cámara se ve la lista
  pintarCompra();
  CAM.sumado = CAM.precio.n;
  if (CAM.stream) return leerOtro();
  // sin cámara en vivo (foto): queda listo para tomar otra
  CAM.precio = null; CAM.cantidad = 1;
  pintarPrecio();
  sinCamara("Sumado. Toma el siguiente precio.");
}

let _conTeclado = false;
function abrirCamara(conTeclado) {
  _conTeclado = conTeclado;
  if ($("camara").open) return;
  Object.assign(CAM, { moneda: "bs", elegida: false, precio: null, sumado: null, cantidad: 1, sumando: false });
  etiquetar("");
  pintarPrecio();
  // al cerrar, el foco vuelve adonde estaba: que sea al botón y no a toda la calculadora
  $("camAbrir").focus({ preventScroll: true });
  $("camara").showModal();
  encenderCamara();
}

$("camCerrar").addEventListener("click", () => $("camara").close());
$("camUsar").addEventListener("click", usarPrecio);
$("camSumar").addEventListener("click", sumarPrecio);
$("camListo").addEventListener("click", () => {
  $("camara").close();
  $("compra").scrollIntoView({ block: "nearest" });
});
$("camMenos").addEventListener("click", () => { CAM.cantidad = Math.max(1, CAM.cantidad - 1); pintarPrecio(); });
$("camMas").addEventListener("click", () => { CAM.cantidad = Math.min(MAX_CANTIDAD, CAM.cantidad + 1); pintarPrecio(); });
async function leerOtro() {
  if (!CAM.stream) return encenderCamara();
  const turno = ++CAM.turno;
  await CAM.leyendo;   // que termine lo que quedó a medias
  const lector = await prepararLector().catch(() => null);
  if (turno === CAM.turno && lector) empezarLectura(lector);
}
$("camOtra").addEventListener("click", () => { CAM.sumado = null; leerOtro(); });
$("camLuz").addEventListener("click", cambiarLuz);
// cerrar por cualquier vía (botón, Esc, gesto atrás) apaga la cámara. El lector espera un minuto
// por si se vuelve a abrir (así arranca al instante) y luego libera la memoria.
$("camara").addEventListener("close", () => {
  apagarCamara();
  // con el dedo no hace falta marcar nada (el iPhone pintaba un recuadro azul)
  if (!_conTeclado) document.activeElement?.blur();
  clearTimeout(CAM.apagarLector);
  CAM.apagarLector = setTimeout(() => {
    const { lector, leyendo } = CAM;
    CAM.lector = CAM.leyendo = null;
    if (lector) lector.then(async (l) => { await leyendo; await l.terminate(); }).catch(() => {});
  }, 60000);
});
document.querySelectorAll('input[name="camMoneda"]').forEach((r) => r.addEventListener("change", () => {
  CAM.moneda = r.value; CAM.elegida = true; pintarPrecio();
}));
$("camArchivo").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) leerFoto(f); });
// al salir de Divi la cámara se apaga; al volver se enciende si seguía en uso
let _camPausada = false;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { _camPausada = !!CAM.stream; if (_camPausada) apagarCamara(); }
  else if (_camPausada && $("camara").open) { _camPausada = false; encenderCamara(); }
});
