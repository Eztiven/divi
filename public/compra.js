/* Divi - «Mi compra»: suma precios leídos con la cámara o escritos en la calculadora.
 * Se guarda solo en este teléfono. Cada producto conserva la moneda de su etiqueta y el total
 * se calcula con la tasa del momento. Usa $, fmt, tasaActual y calcNum de app.js.
 */
const MAX_PRODUCTOS = 200, MAX_CANTIDAD = 99;
let COMPRA = leerCompra();
let _compraAbierta = false;   // cerrarla no borra nada: el botón «Mi compra» la vuelve a abrir
let _compraAntes = null;   // lo que había antes de vaciar, para «Deshacer»

function leerCompra() {
  try {
    const l = JSON.parse(localStorage.getItem("divi-compra") || "[]");
    return (Array.isArray(l) ? l : [])
      .filter((p) => p && Number.isFinite(p.n) && p.n > 0 && (p.m === "bs" || p.m === "usd") && Number.isInteger(p.c) && p.c > 0)
      .slice(0, MAX_PRODUCTOS);
  } catch { return []; }
}

function guardarCompra() {
  try { localStorage.setItem("divi-compra", JSON.stringify(COMPRA)); } catch { /* sin espacio o modo privado: sigue en pantalla */ }
  pintarCompra();
}

// Cada producto se redondea a céntimos, como en la caja.
const centimos = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
function totalCompra(lista, bcv) {
  let bs = 0, usd = 0, piezas = 0;
  for (const p of lista) {
    const enBs = p.m === "bs" ? p.n : p.n * bcv, enUsd = p.m === "usd" ? p.n : p.n / bcv;
    bs += centimos(enBs * p.c); usd += enUsd * p.c; piezas += p.c;
  }
  return { bs: centimos(bs), usd: centimos(usd), piezas };
}
const enSuMoneda = (n, m) => (m === "bs" ? `${fmt(n)} Bs` : `${fmt(n)} $`);

function sumarProducto(n, m, c = 1) {
  if (!(n > 0)) return false;
  if (COMPRA.length >= MAX_PRODUCTOS) { toast(`Máximo ${MAX_PRODUCTOS} productos`); return false; }
  _compraAntes = null;
  COMPRA.push({ n: centimos(n), m, c });
  guardarCompra();
  return true;
}

function pintarCompra() {
  const bcv = DATA && tasaActual().bcv, hay = COMPRA.length > 0;
  const piezas = COMPRA.reduce((s, p) => s + p.c, 0);
  $("compra").hidden = !_compraAbierta;
  $("compraAbrir").setAttribute("aria-expanded", _compraAbierta);
  $("compraNombre").textContent = hay ? `Mi compra (${piezas})` : "Mi compra";
  pintarSumar();
  $("compraDeshacer").hidden = !_compraAntes;
  $("compraVaciar").hidden = !hay;
  const t = bcv ? totalCompra(COMPRA, bcv) : null;
  const cuantos = t ? `${t.piezas} ${t.piezas === 1 ? "producto" : "productos"}` : "";
  $("compraCuantos").textContent = hay ? cuantos : _compraAntes ? "La vaciaste" : "Suma precios con la cámara o con el monto que escribas arriba.";
  $("compraBs").hidden = $("compraUsd").hidden = !hay;
  $("compraBs").textContent = t ? `${fmt(t.bs)} Bs` : "--";
  $("compraUsd").textContent = t ? `${fmt(t.usd)} $ al BCV` : "";
  $("compraLista").innerHTML = COMPRA.map((p, i) => {
    const otra = !bcv ? "" : p.m === "bs" ? enSuMoneda(p.n * p.c / bcv, "usd") : enSuMoneda(p.n * p.c * bcv, "bs");
    return `<li class="producto"><span>${enSuMoneda(p.n * p.c, p.m)}<small>${p.c > 1 ? `${p.c} de ${enSuMoneda(p.n, p.m)}, ` : ""}${otra}</small></span>
      <span class="cantidad"><button type="button" data-i="${i}" data-d="-1" aria-label="${p.c === 1 ? "Quitar" : "Uno menos de"} ${enSuMoneda(p.n, p.m)}">${p.c === 1 ? '<svg class="ico" aria-hidden="true"><use href="#i-cerrar"></use></svg>' : "−"}</button><b>${p.c}</b><button type="button" data-i="${i}" data-d="1" aria-label="Uno más de ${enSuMoneda(p.n, p.m)}">+</button></span></li>`;
  }).reverse().join("");
  // el total a la vista también dentro de la cámara
  $("camTitulo").textContent = hay && t ? `${fmt(t.bs)} Bs` : "Leer un precio";
  $("camSubtitulo").textContent = hay && t ? `${cuantos}, ${fmt(t.usd)} $` : "";
}

// Lo que está escrito en la calculadora, en la moneda de la casilla que se usó. Los pesos entran como dólares.
function montoEscrito() {
  const m = _calcSource === "bs" ? "bs" : "usd", el = $(m === "bs" ? "calcBs" : "calcUsd");
  return { m, n: _calcSource === "cop" && el._monto ? el._monto : calcNum(el.value) };
}
function pintarSumar() {
  const { n, m } = montoEscrito();
  $("calcSumar").disabled = !n;
  $("calcSumar").textContent = n ? `Sumar ${enSuMoneda(n, m)}` : "Escribe arriba un precio para sumarlo";
}
function abrirCompra(si) { _compraAbierta = si; if (!si) _compraAntes = null; pintarCompra(); }

function cambiarCantidad(i, d) {
  const p = COMPRA[i];
  if (!p) return;
  _compraAntes = null;
  if (p.c + d < 1) { _compraAntes = COMPRA.slice(); COMPRA.splice(i, 1); }
  else p.c = Math.min(MAX_CANTIDAD, p.c + d);
  guardarCompra();
}

function setupCompra() {
  $("compraLista").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const { i, d } = b.dataset;
    cambiarCantidad(Number(i), Number(d));
    // la lista se vuelve a pintar: el foco sigue en el mismo botón
    ($("compraLista").querySelector(`[data-i="${i}"][data-d="${d}"]`) || $("compraDeshacer")).focus({ preventScroll: true });
  });
  $("compraVaciar").addEventListener("click", () => { _compraAntes = COMPRA; COMPRA = []; guardarCompra(); $("compraDeshacer").focus({ preventScroll: true }); });
  $("compraDeshacer").addEventListener("click", () => { COMPRA = _compraAntes || COMPRA; _compraAntes = null; guardarCompra(); });
  $("calcSumar").addEventListener("click", () => { const { n, m } = montoEscrito(); sumarProducto(n, m); });
  $("compraAbrir").addEventListener("click", () => abrirCompra(!_compraAbierta));
  $("compraCerrar").addEventListener("click", () => { abrirCompra(false); $("compraAbrir").focus({ preventScroll: true }); });
  pintarCompra();
}
