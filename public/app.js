/* Divi - logica de la PWA
 * Lee el historial de tasas, calcula el % de ahorro y dibuja las graficas.
 */

// ============ CONFIG ============
// Si NO despliegas con cada actualizacion del cron, pega aqui la URL "raw" de tu
// history.json en GitHub para que la app lea los datos frescos directo del repo.
// Ej: "https://raw.githubusercontent.com/TU_USUARIO/divi/main/public/data/history.json"
// Dejalo en "" si el cron despliega a Firebase en cada corrida (entonces usa el archivo local).
const REMOTE_DATA_URL = "https://raw.githubusercontent.com/Eztiven/divi/main/public/data/history.json";
const LOCAL_DATA_URL = "./data/history.json";

// Usuario de tu bot de Telegram (sin @). Permite que el botón "Crear alerta" abra
// Telegram con el comando ya escrito. Ej: "DiviAlertasBot".
// Si lo dejas en "", el comando se copia al portapapeles para que lo pegues tú.
const TELEGRAM_BOT_USERNAME = "";

const LOCAL_ALERTS_URL = "./data/alerts.json";
const REMOTE_ALERTS_URL = REMOTE_DATA_URL ? REMOTE_DATA_URL.replace("history.json", "alerts.json") : "";

const LOCAL_NEWS_URL = "./data/news.json";
const REMOTE_NEWS_URL = REMOTE_DATA_URL ? REMOTE_DATA_URL.replace("history.json", "news.json") : "";

// ============ ESTADO ============
let DATA = null;           // { updatedAt, history: [...] }
let ALERTS = { notify: true, alerts: [] };   // { notify, offset, alerts: [...] }
let NEWS = { items: [] };  // { updatedAt, items: [...] }

// ---- moneda de referencia (USDT / Euro / ambos) ----
let MONEDA = localStorage.getItem("divi-moneda") || "usdt";   // 'usdt' | 'euro'
if (MONEDA !== "usdt" && MONEDA !== "euro") MONEDA = "usdt";
const ASSETS = {
  usdt: { bcvKey: "bcv", mktKey: "ves_compra", bcvLabel: "Dólar BCV", mktLabel: "Dólar USDT", unit: "USDT", sym: "$" },
};
const esEuro = () => MONEDA === "euro";

// Muestra/oculta secciones según la moneda elegida.
function applyMonedaView() {
  const euro = esEuro();
  $("cardsUsd").hidden = euro;
  $("cardsEur").hidden = !euro;
  $("vistaA").textContent = euro ? "En dólares" : "Ahorro";
}
// ¿hoy es fin de semana en Venezuela (GMT-4)? El BCV no publica sáb/dom.
function esFinDeSemana() {
  const ve = new Date(Date.now() - 4 * 3600 * 1000);
  const d = ve.getUTCDay();   // 0 = domingo, 6 = sábado
  return d === 0 || d === 6;
}

// ---- tasa aplicable en findes/feriados ----
let MODO_FINDE = localStorage.getItem("divi-finde") || "habil";   // 'habil' | 'viernes'
let EFF = [];   // historial con la tasa BCV "aplicable" ya resuelta

localStorage.removeItem("divi-banco");   // antes se podía elegir un banco: ahora siempre es el precio general

function caracasDate(iso) { return new Date(new Date(iso).getTime() - 4 * 3600 * 1000); }
function caracasDay(iso) { return caracasDate(iso).toISOString().slice(0, 10); }
function caracasWeekday(iso) { return caracasDate(iso).getUTCDay(); }

// ¿este punto "arrastra" la tasa? (cae en finde o feriado: el BCV no publicó ese día)
function isCarried(r) {
  if (r.bcv_date) return caracasDay(r.t) !== caracasDay(r.bcv_date);
  const wd = caracasWeekday(r.t);
  return wd === 0 || wd === 6;
}

// Resuelve la tasa BCV/euro-BCV aplicable a cada punto según el modo elegido.
//  'habil'   = los días sin publicación toman la tasa del PRÓXIMO día hábil (lunes/martes).
//  'viernes' = se queda con la última publicada (lo que muestra el BCV ese día).
function computeEffective() {
  const h = (DATA && DATA.history) ? DATA.history : [];
  if (!h.length) { EFF = []; return; }
  if (MODO_FINDE === "viernes") {
    EFF = h.slice();
  } else {
    EFF = new Array(h.length);
    // Semilla: la tasa con fecha valor del PRÓXIMO día hábil que el BCV publica por
    // adelantado (el viernes ya trae la del lunes). Permite que sáb/dom muestren la
    // tasa del lunes aunque todavía no exista ese punto en el historial.
    const last = h[h.length - 1] || {};
    const lastBiz = {
      bcv: last.bcv_next != null ? last.bcv_next : null,
      eur_bcv: last.eur_bcv_next != null ? last.eur_bcv_next : null,
    };
    for (let i = h.length - 1; i >= 0; i--) {   // recorre del futuro al pasado
      const r = h[i];
      const o = { ...r };
      const carried = isCarried(r);
      ["bcv", "eur_bcv"].forEach((key) => {
        if (!carried && r[key] != null) lastBiz[key] = r[key];
        if (carried && lastBiz[key] != null) o[key] = lastBiz[key];
      });
      EFF[i] = o;
    }
  }
}

// ---- tasa BCV elegida por el usuario ----
// 'auto'      = la que resuelve computeEffective (vigente / regla de findes)
// 'siguiente' = la que el BCV ya publicó con fecha valor posterior a la vigente
// 'manual'    = la que escribió el usuario (el euro es opcional)
// Solo cambia la tasa ACTUAL (tasaActual); el historial y las gráficas siguen
// mostrando lo que de verdad publicó el BCV.
const TASA_KEY = "divi-tasa";
const TASA_MAX = 10000000;
const tasaValida = (n) => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= TASA_MAX;
function leerTasa() {
  try {
    const t = JSON.parse(localStorage.getItem(TASA_KEY)) || {};
    const usd = tasaValida(t.usd) ? t.usd : null;
    const eur = tasaValida(t.eur) ? t.eur : null;
    const modo = t.modo === "siguiente" || (t.modo === "manual" && usd) ? t.modo : "auto";
    const fecha = Number.isFinite(t.fecha) ? t.fecha : null;   // cuándo la escribió
    return { modo, usd, eur, fecha };
  } catch (_) { return { modo: "auto", usd: null, eur: null, fecha: null }; }
}
let TASA = leerTasa();
function guardarTasa(cambios) {
  TASA = { ...TASA, ...cambios };
  localStorage.setItem(TASA_KEY, JSON.stringify(TASA));
}

// La tasa ya publicada para el próximo día hábil, o null si aún no hay una más
// nueva que la vigente. La fecha manda: antes de un feriado no es "la de mañana".
function tasaSiguiente(r) {
  // el dato viene de leer la página del BCV: si llega dañado, es como si no hubiera
  if (!r || !tasaValida(r.bcv_next)) return null;
  const sig = Date.parse(r.bcv_next_date), vig = Date.parse(r.bcv_date || r.t);
  if (!Number.isFinite(sig) || !Number.isFinite(vig)) return null;
  if (caracasDay(sig) <= caracasDay(vig)) return null;
  return {
    bcv: r.bcv_next,
    eur_bcv: tasaValida(r.eur_bcv_next) ? r.eur_bcv_next : null,
    fecha: r.bcv_next_date,
  };
}

// Precio por Pago Móvil para montos pequeños: el que vigilan las alertas, y el respaldo de las cifras
// si no llegan los precios por método. La gráfica y la señal del día siguen con el del mercado, que tiene todo el historial.
const conPagoMovil = (r) => r && ({ ...r, ves_venta: r.ves_venta_pm ?? r.ves_venta, ves_compra: r.ves_compra_pm ?? r.ves_compra });

// ---- método de pago en Binance: cada uno paga distinto ----
let METODO = localStorage.getItem("divi-metodo") || "Todos";
// Precio de `lado` ("compra" = vender USDT, "venta" = comprar USDT) para cambiar `usdt` dólares.
// Entre dos montos revisados usa el menor, que paga peor: es mejor que sobre a que falte.
function precioMetodo(lado, usdt) {
  const precios = DATA?.metodos?.[METODO]?.[lado], montos = DATA?.montos;
  if (!precios || !montos) return null;
  let precio = null;
  montos.forEach((m, i) => { if (precios[i] != null && (precio == null || m <= usdt)) precio = precios[i]; });
  return precio;
}
const conMetodo = (r, usdt = 1) => {
  const base = METODO === "Todos" ? r : conPagoMovil(r);
  return base && { ...base, ves_venta: precioMetodo("venta", usdt) ?? base.ves_venta, ves_compra: precioMetodo("compra", usdt) ?? base.ves_compra };
};

// Último punto con la tasa elegida ya aplicada. `tasaDe` dice de dónde salió.
function tasaActual() {
  const h = effHistory();
  const last = conMetodo(h[h.length - 1]);
  if (TASA.modo === "manual") {
    return { ...last, bcv: TASA.usd, eur_bcv: TASA.eur ?? last.eur_bcv, tasaDe: "manual" };
  }
  const sig = TASA.modo === "siguiente" ? tasaSiguiente(last) : null;
  if (sig) return { ...last, bcv: sig.bcv, eur_bcv: sig.eur_bcv ?? last.eur_bcv, tasaDe: "siguiente" };
  return { ...last, tasaDe: "auto" };
}
const effHistory = () => (EFF.length ? EFF : ((DATA && DATA.history) || []));
const ranges = { bolivar: 7, peso: 7 };   // dias (o "custom") por grafica
const customRange = { bolivar: {}, peso: {} };  // { from, to } en ms
const charts = { bolivar: null, peso: null };
let VISTA = "ahorro";   // gráfica de Bolívar: 'ahorro' | 'precios'

// metricas que se pueden vigilar (debe coincidir con update-rates.mjs)
const AL_METRICS = {
  bcv:       { label: "Dólar BCV",             unit: "Bs",  frac: 2 },
  venta:     { label: "Comprar USDT",          unit: "Bs",  frac: 2 },
  compra:    { label: "Vender USDT",           unit: "Bs",  frac: 2 },
  ahorro:    { label: "Ahorro al BCV",         unit: "%",   frac: 2 },
  copventa:  { label: "Comprar dólares",       unit: "pesos", frac: 0 },
  copcompra: { label: "Vender dólares",        unit: "pesos", frac: 0 },
};

// ============ HELPERS ============
const $ = (id) => document.getElementById(id);

const nfBs = new Intl.NumberFormat("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nfPct = new Intl.NumberFormat("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmt(n, frac = 2) {
  if (n == null || Number.isNaN(n)) return "--";
  return new Intl.NumberFormat("es-VE", { minimumFractionDigits: frac, maximumFractionDigits: frac }).format(n);
}

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 2600);
}

function ahorroPct(bcv, binance) {
  if (!bcv || !binance) return null;
  return ((binance - bcv) / binance) * 100;
}

// ============ CARGA DE DATOS ============
async function loadData() {
  const bust = `?t=${Math.floor(Date.now() / 60000)}`; // cache-bust por minuto
  const candidates = [];
  if (REMOTE_DATA_URL) candidates.push(REMOTE_DATA_URL + bust);
  candidates.push(LOCAL_DATA_URL + bust);

  for (const url of candidates) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const json = await res.json();
      if (json && Array.isArray(json.history) && json.history.length) {
        DATA = json;
        return true;
      }
    } catch (_) { /* intenta el siguiente */ }
  }
  return false;
}

// Las últimas tasas que guardó sw.js: con ellas la app abre al instante mientras llegan las nuevas.
async function loadGuardado() {
  try {
    const res = await caches.match(new URL(REMOTE_DATA_URL || LOCAL_DATA_URL, location.href).href);
    const json = res && await res.json();
    if (DATA || !Array.isArray(json?.history) || !json.history.length) return false;
    DATA = json;
    return true;
  } catch (_) { return false; }   // sin nada guardado o dañado: se espera a internet
}

// ============ RENDER NUMEROS ============
function renderNumbers() {
  const h = effHistory();
  const last = tasaActual();
  renderTasa(last);

  // ---- Bolívar / Euro ----
  if (esEuro()) {
    const e = last.eur_bcv, d = last.bcv;
    const ratio = (e && d) ? e / d : null;
    $("heroLabel").textContent = last.tasaDe === "manual" ? "1 euro, con tu tasa, equivale a" : "1 euro al BCV equivale a";
    $("ahorroPct").textContent = ratio != null ? `${fmt(ratio, 3)} $` : "--";
    $("ahorroDetalle").textContent = (e && d)
      ? `El euro cuesta ${fmt(Math.abs(e - d))} Bs ${e >= d ? "más" : "menos"} que el dólar`
      : "";
    $("eurBcvValue").textContent = `${fmt(e)} Bs`;
    $("eurUsdBcvValue").textContent = `${fmt(d)} Bs`;
  } else {
    const a = ASSETS.usdt;
    const pBcv = last[a.bcvKey], pMkt = last[a.mktKey];
    const pct = ahorroPct(pBcv, pMkt);
    $("ahorroPct").textContent = pct == null ? "--" : `${fmt(Math.abs(pct))} %`;
    const mia = last.tasaDe === "manual";
    $("heroLabel").textContent = `${pct < 0 ? "Pagas de más" : "Ahorro"} al comprar ${mia ? "a tu tasa" : "al BCV"}`;
    $("ahorroDetalle").textContent = pBcv && pMkt
      ? `Cada dólar te rinde ${fmt(Math.abs(pMkt - pBcv))} Bs ${pMkt >= pBcv ? "más" : "menos"}` : "";
    $("bcvValue").textContent = `${fmt(last.bcv)} Bs`;                       // BCV exacto
    $("vesVentaValue").textContent = `≈ ${fmt(last.ves_venta)} Bs`;     // Binance: aproximado
    $("vesCompraValue").textContent = `≈ ${fmt(last.ves_compra)} Bs`;   // Binance: aproximado
    pintarBrecha("brechaBolivar", pBcv, pMkt, mia);
  }
  applyMonedaView();
  // aviso de fin de semana
  const wn = $("weekendNote");
  if (esFinDeSemana()) {
    wn.hidden = false;
    const cual = last.tasaDe === "manual" ? "estás viendo la tasa que pusiste tú"
      : last.tasaDe === "siguiente" ? "estás viendo la siguiente ya publicada"
      : MODO_FINDE === "viernes"
      ? "estás viendo la del viernes (último día publicado)"
      : "estás viendo la del próximo día hábil (lunes)";
    wn.textContent = `El BCV no publica en fin de semana: ${cual}. Binance sí sigue moviéndose.`;
  } else {
    wn.hidden = true;
  }

  // ---- Peso ----
  $("copVentaHero").textContent = last.cop_venta ? `≈ ${fmt(last.cop_venta, 0)}` : "--";
  $("copVentaValue").textContent = `≈ ${fmt(last.cop_venta, 0)}`;
  $("copCompraValue").textContent = `≈ ${fmt(last.cop_compra, 0)}`;
  $("copOficialValue").textContent = fmt(last.cop_oficial, 0);

  // variacion del peso (Binance venta) en las ultimas 24h
  const ref = findRef(h, "cop_venta", 24 * 3600 * 1000);
  if (ref != null && last.cop_venta) {
    const v = ((last.cop_venta - ref) / ref) * 100;
    $("copVariacion").textContent = Math.abs(v) < 0.005 ? "Igual que hace 24 horas"
      : `${v > 0 ? "Subió" : "Bajó"} ${fmt(Math.abs(v))} % en 24 horas`;
  } else {
    $("copVariacion").textContent = "Sin variación registrada aún";
  }

  // ---- Semáforo ----
  renderSemaforo();
  pintarTrazo();
  pintarCompra();

}

// La brecha: dos barras a la misma escala, desde cero. Lo que le falta a la del BCV para
// alcanzar a la de Binance es el ahorro.
function pintarBrecha(id, bcv, mkt, mia) {
  const raiz = $(id), tope = Math.max(bcv, mkt), pct = ahorroPct(bcv, mkt);
  if (!tope || pct == null) return;
  raiz.querySelector(".br-de").textContent = mia ? "A tu tasa" : "Al BCV";
  raiz.querySelector(".br-bcv").style.width = `${(bcv / tope) * 100}%`;
  raiz.querySelector(".br-usdt").style.width = `${(mkt / tope) * 100}%`;
  raiz.querySelector(".br-falta").hidden = pct <= 0;
}

// ============ ¿BUEN DÍA PARA COMPRAR O VENDER? (la regla está en dias.js) ============
const DIAS_TXT = {
  vender: ["Buen día para vender dólares", "La brecha está alta: vende dólares y haz tus compras en bolívares, al BCV."],
  comprar: ["Buen día para comprar dólares", "La brecha está baja: conviene más comprar dólares que comprar al BCV."],
  normal: ["Día normal", "La brecha está cerca de su promedio: hoy no hay una ventaja clara."],
};

function renderSemaforo() {
  const d = DiviDias.evaluar(DATA.history), medidor = $("diaMedidor");
  const [titulo, consejo] = d ? DIAS_TXT[d.estado] : ["Reuniendo datos", "Hacen falta 3 días de precios."];
  $("diaTitulo").textContent = titulo;
  $("diaTitulo").className = "dia-titulo " + (d ? d.estado : "");
  $("diaConsejo").textContent = consejo;
  medidor.hidden = $("diaPuntas").hidden = !d;
  $("diaDetalle").hidden = !d;
  if (d) { $("diaHoy").textContent = `Brecha de hoy: ${fmt(d.brecha, 1)} %`; $("diaPromedio").textContent = `Promedio: ${fmt(d.promedio, 1)} %`; }
  if (d) {
    // De 3 puntos bajo el promedio a 3 sobre él; los tramos cambian donde cambia la recomendación.
    const orilla = ((3 - d.umbral) / 6) * 100;
    medidor.style.gridTemplateColumns = `${orilla}fr ${100 - 2 * orilla}fr ${orilla}fr`;
    medidor.querySelector("b").style.left = `${((Math.max(-3, Math.min(3, d.dif)) + 3) / 6) * 100}%`;
  }
  const hay = !!d && d.estado !== "normal";
  // el punto solo sale cuando hay una recomendación nueva sin ver; un día normal lo rearma
  if (d && !hay) localStorage.removeItem("divi-hoy-visto");
  if (hay && !$("hoyPanel").hidden) localStorage.setItem("divi-hoy-visto", d.estado);
  const nueva = hay && localStorage.getItem("divi-hoy-visto") !== d.estado;
  $("hoyPunto").hidden = !nueva;
  $("hoyPunto").className = "hoy-punto " + (d ? d.estado : "");
  $("hoyBtn").setAttribute("aria-label", nueva ? `¿Conviene hoy? Nuevo: ${titulo}` : "¿Conviene hoy?");
}

function setupHoy() {
  const btn = $("hoyBtn"), panel = $("hoyPanel");
  const abrir = (si) => {
    if (panel.hidden === !si) return;
    panel.hidden = !si;
    btn.setAttribute("aria-expanded", si);
    if (si && DATA) renderSemaforo();   // al abrirlo queda como visto
  };
  btn.addEventListener("click", () => abrir(panel.hidden));
  document.addEventListener("click", (e) => { if (!e.target.closest("#hoyPanel, #hoyBtn")) abrir(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !panel.hidden) { abrir(false); btn.focus(); } });
}

// valor de referencia ~N ms atras para calcular variacion
function findRef(history, key, msAgo) {
  const cutoff = Date.now() - msAgo;
  let ref = null;
  for (const r of history) {
    if (r[key] == null) continue;
    if (new Date(r.t).getTime() <= cutoff) ref = r[key];
    else { if (ref == null) ref = r[key]; break; }
  }
  // si todo es mas reciente que el corte, usa el primer punto disponible
  if (ref == null) {
    const first = history.find((r) => r[key] != null);
    ref = first ? first[key] : null;
  }
  return ref;
}

// ============ GRAFICAS ============
function filterByRange(history, days) {
  if (!days || days <= 0) return history;
  const cutoff = Date.now() - days * 24 * 3600 * 1000;
  const out = history.filter((r) => new Date(r.t).getTime() >= cutoff);
  return out.length ? out : history.slice(-2);
}

// Datos a graficar según el rango elegido (número de días o "custom" con fechas).
function rangeData(target) {
  const hist = effHistory();
  const mode = ranges[target];
  if (mode === "custom") {
    const c = customRange[target] || {};
    let arr = hist.slice();
    if (c.from != null) arr = arr.filter((r) => new Date(r.t).getTime() >= c.from);
    if (c.to != null) arr = arr.filter((r) => new Date(r.t).getTime() <= c.to);
    return arr.length ? arr : hist.slice(-2);
  }
  return filterByRange(hist, Number(mode));
}

// "días" que usa labelFor para decidir el formato de las etiquetas.
function labelDays(target, data) {
  const mode = ranges[target];
  if (mode !== "custom") return Number(mode);
  if (data.length < 2) return 1;
  const span = (new Date(data[data.length - 1].t) - new Date(data[0].t)) / 86400000;
  return span <= 1 ? 1 : span;
}

// Etiqueta corta para el eje ("23 dic") y completa para el detalle al tocar.
function labelFor(iso, days) {
  const d = new Date(iso), hora = d.toLocaleTimeString("es-VE", { hour: "numeric", minute: "2-digit" });
  if (days <= 1) return hora;
  const dia = d.toLocaleDateString("es-VE", { day: "numeric", month: "short" }).replace(".", "");
  return days <= 3 ? [dia, hora] : dia;
}
const labelLarga = (iso) => new Date(iso).toLocaleString("es-VE", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

// Los colores salen de styles.css.
const tono = (nombre) => getComputedStyle(document.documentElement).getPropertyValue(nombre).trim();

// Baja la lista a unos 150 puntos con la mediana de cada tramo: la línea queda limpia y un
// dato raro suelto no hace un pico. El último punto es siempre el precio real de ahora.
function resumir(data, max = 150) {
  const paso = Math.ceil(data.length / max);
  if (paso < 2) return data;
  const claves = ["bcv", "ves_venta", "ves_compra", "cop_venta", "cop_compra", "eur_bcv"], out = [];
  for (let i = 0; i < data.length - 1; i += paso) {
    const tramo = data.slice(i, Math.min(i + paso, data.length - 1)), r = { t: tramo[tramo.length >> 1].t };
    for (const k of claves) {
      const v = tramo.map((x) => x[k]).filter((n) => n != null).sort((x, y) => x - y);
      r[k] = v.length ? v[v.length >> 1] : null;
    }
    out.push(r);
  }
  out.push(data[data.length - 1]);
  return out;
}

// Dibujo propio encima de Chart.js: el resplandor de la línea, el punto de «ahora» y la guía del dedo.
const adornos = {
  id: "adornos",
  beforeDatasetDraw(c, { index }) {
    const d = c.data.datasets[index];
    c.ctx.save();
    if (!d._guia) { c.ctx.shadowColor = d.borderColor; c.ctx.shadowBlur = 14; }
  },
  afterDatasetDraw(c) { c.ctx.restore(); },
  afterDatasetsDraw(c) {
    const { ctx, chartArea: a } = c, tocado = c.getActiveElements()[0]?.index;
    ctx.save();
    if (tocado != null) {
      const x = c.getDatasetMeta(0).data[tocado].x;
      ctx.strokeStyle = tono("--texto-2"); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, a.top); ctx.lineTo(x, a.bottom); ctx.stroke();
    }
    c.data.datasets.forEach((d, i) => {
      if (d._guia) return;
      const pts = c.getDatasetMeta(i).data, p = pts[tocado ?? pts.length - 1];
      if (!p || p.skip) return;
      ctx.fillStyle = d.borderColor;
      ctx.globalAlpha = .22; ctx.beginPath(); ctx.arc(p.x, p.y, 10, 0, 7); ctx.fill();
      ctx.globalAlpha = 1; ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, 7); ctx.fill();
    });
    ctx.restore();
  },
};

function chartOpts(days) {
  const suave = tono("--texto-2"), letra = { family: "Plex, sans-serif", size: 12 };
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    layout: { padding: { top: 12, left: 0 } },
    events: [],   // el dedo y el ratón los maneja recorrer()
    plugins: { legend: { display: false }, tooltip: { enabled: false } },
    scales: {
      x: { border: { display: false }, grid: { display: false },
        ticks: { color: suave, font: letra, maxTicksLimit: 5, maxRotation: 0, callback(v) { return labelFor(this.getLabelForValue(v), days); } } },
      y: { position: "right", border: { display: false }, grid: { color: tono("--linea"), drawTicks: false }, grace: "8%",
        ticks: { color: suave, font: letra, padding: 8, maxTicksLimit: 4, callback: (v, i, t) => fmt(v, t.length > 1 && Math.abs(t[1].value - t[0].value) < 1 ? 2 : 0) } },
    },
  };
}

// `u` es la unidad de la lectura; con `area` la línea lleva debajo un degradado de su color.
const serie = (label, data, color, { area, ...extra } = {}) => ({
  label, data, borderColor: tono(color), fill: area ? "start" : false, cubicInterpolationMode: "monotone",
  backgroundColor: ({ chart: { ctx, chartArea: a } }) => {
    if (!a || !area) return "transparent";
    const g = ctx.createLinearGradient(0, a.top, 0, a.bottom);
    g.addColorStop(0, `rgb(${tono(color + "-rgb")} / .32)`); g.addColorStop(1, `rgb(${tono(color + "-rgb")} / 0)`);
    return g;
  },
  pointRadius: 0, pointHoverRadius: 0, borderWidth: 2.5, borderCapStyle: "round", borderJoinStyle: "round", _frac: 2, _u: "", ...extra,
});

const PERIODO = { 1: "en 24 horas", 7: "en 7 días", 30: "en 30 días", 365: "en el año", custom: "en esas fechas" };
const _dibujada = {};
const _elegido = {};   // el punto que se está mirando en cada gráfica

// Lo que ocupa la cifra más larga de una línea: así la de al lado no se corre al recorrerla.
function anchoCifras(d) {
  const c = anchoCifras.c ??= document.createElement("canvas").getContext("2d");
  c.font = "600 18px Plex, sans-serif";
  return Math.ceil(Math.max(0, ...d.data.map((v) => (v == null ? 0 : c.measureText((fmt(v, d._frac) + d._u).replace(/\d/g, "0")).width))));
}

// Un toque o deslizar de lado elige un punto y ahí se queda; tocar fuera de la gráfica vuelve a «ahora».
// Se usan solo eventos de puntero: tras cada toque el teléfono manda además un «ratón» falso, y eso hacía parpadear las cifras.
function recorrer(lienzo, chart, elegir) {
  const enX = (e) => {
    const x = e.clientX - lienzo.getBoundingClientRect().left, pts = chart.getDatasetMeta(0).data;
    let mejor = 0;
    pts.forEach((p, i) => { if (Math.abs(p.x - x) < Math.abs(pts[mejor].x - x)) mejor = i; });
    elegir(mejor);
  };
  let toque = null;   // dónde empezó el dedo
  lienzo.onpointerdown = (e) => { if (e.isPrimary && e.pointerType !== "mouse") toque = { x: e.clientX, y: e.clientY, recorre: false }; };
  lienzo.onpointermove = (e) => {
    if (e.pointerType === "mouse") return enX(e);
    if (!toque || !e.isPrimary) return;
    const dx = Math.abs(e.clientX - toque.x), dy = Math.abs(e.clientY - toque.y);
    if (!toque.recorre && dx > 6 && dx > dy) toque.recorre = true;   // hacia arriba o abajo está moviendo la página
    if (toque.recorre) enX(e);
  };
  lienzo.onpointerup = (e) => {
    if (toque && e.isPrimary && !toque.recorre && Math.hypot(e.clientX - toque.x, e.clientY - toque.y) < 10) enX(e);
    toque = null;
  };
  lienzo.onpointercancel = () => { toque = null; };
  lienzo.onpointerleave = (e) => { if (e.pointerType === "mouse") elegir(null); };
}
document.addEventListener("pointerup", (e) => {
  if (e.target.closest?.(".chart-wrap canvas")) return;
  Object.values(_elegido).forEach((x) => x.soltar());
});

// Arriba de la gráfica: el valor de cada línea ahora o en el punto que se toca. `extra(r)` agrega cifras.
function dibujar(nombre, canvas, data, ds, extra) {
  const lectura = $(canvas).closest(".grafica").querySelector(".lectura");
  if (!data.length) {   // aún cargando, o fechas sin datos
    charts[nombre]?.destroy();
    delete charts[nombre];
    lectura.innerHTML = `<p class="lec-cuando">${DATA ? "No hay datos en esas fechas" : "Cargando las tasas…"}</p>`;
    return;
  }
  let armada = false;
  const cifra = (nom, val, color, ancho) =>
    `<span class="lec"${color ? ` style="--c:${color};min-width:${ancho}px"` : ""}><small>${escapeHtml(nom)}</small><b>${escapeHtml(val)}</b></span>`;
  const leer = (i) => {
    const k = i ?? data.length - 1, d0 = ds[0];
    const primero = d0.data.find((n) => n != null), ultimo = d0.data[data.length - 1];
    let cuando = labelLarga(data[k].t);
    if (i == null && primero && ultimo != null) {
      const puntos = d0._u === " %";
      const cambio = puntos ? ultimo - primero : (ultimo / primero - 1) * 100;
      cuando = Math.abs(cambio) < 0.05 ? `Sin cambio ${PERIODO[ranges[nombre]]}`
        : `${cambio > 0 ? "Subió" : "Bajó"} ${fmt(Math.abs(cambio), 1)} ${puntos ? "puntos" : "%"} ${PERIODO[ranges[nombre]]}`;
    }
    const textos = [...ds.map((d) => (d.data[k] == null ? "--" : fmt(d.data[k], d._frac) + d._u)), ...(extra?.(data[k]) || []).map(([, v]) => v), cuando];
    const casillas = lectura.querySelectorAll(".lec b, .lec-cuando");
    // al recorrer solo cambia el texto que cambió: rehacer todo hace temblar los números
    if (armada && casillas.length === textos.length) {
      casillas.forEach((c, n) => { if (c.textContent !== textos[n]) c.textContent = textos[n]; });
      return cuando;
    }
    armada = true;
    lectura.innerHTML = ds.map((d, n) => cifra(d.label, textos[n], d.borderColor, anchoCifras(d))).join("") +
      (extra?.(data[k]) || []).map(([n, v]) => cifra(n, v)).join("") + `<p class="lec-cuando">${escapeHtml(cuando)}</p>`;
    return cuando;
  };
  const antes = _elegido[nombre];
  delete _elegido[nombre];
  charts[nombre]?.destroy();
  const chart = charts[nombre] = new Chart($(canvas), {
    type: "line", data: { labels: data.map((r) => r.t), datasets: ds }, options: chartOpts(labelDays(nombre, data)), plugins: [adornos],
  });
  $(canvas).setAttribute("aria-label", `Gráfica de ${ds.map((d) => d.label).join(" y ")}. ${leer(null)}`);
  const firma = [ranges[nombre], VISTA, MONEDA].join();
  const elegir = (i) => {
    if (i === (_elegido[nombre]?.i ?? null)) return;
    if (i == null) delete _elegido[nombre];
    else _elegido[nombre] = { i, t: data[i].t, firma, soltar: () => elegir(null) };
    chart.setActiveElements(i == null ? [] : ds.map((_, n) => ({ datasetIndex: n, index: i })));
    chart.draw();
    leer(i);
  };
  // si llegan tasas nuevas mientras se mira un punto, el punto se queda
  if (antes?.firma === firma) {
    const i = data.findIndex((r) => r.t === antes.t);
    if (i >= 0) elegir(i);
  }
  recorrer($(canvas), chart, elegir);
  // la línea se dibuja de izquierda a derecha solo cuando la persona cambia algo, no en cada refresco
  if (_dibujada[nombre] !== firma && $(canvas).offsetWidth && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    $(canvas).animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: 550, easing: "cubic-bezier(.2,.7,.2,1)" });
  }
  if ($(canvas).offsetWidth) _dibujada[nombre] = firma;
}

function renderBolivarChart() {
  if (typeof Chart === "undefined") return;   // la librería no cargó
  const data = resumir(rangeData("bolivar")), a = ASSETS.usdt, euro = esEuro();
  let ds, extra, titulo;
  if (VISTA === "precios") {
    titulo = "Precios en bolívares";
    ds = euro
      ? [serie("Euro BCV", data.map((r) => r.eur_bcv), "--usdt", { area: true }), serie("Dólar BCV", data.map((r) => r.bcv), "--accion")]
      : [serie("Binance", data.map((r) => r[a.mktKey]), "--usdt", { area: true }), serie("BCV", data.map((r) => r[a.bcvKey]), "--accion")];
    extra = (r) => {
      const [x, y] = euro ? [r.eur_bcv, r.bcv] : [r[a.mktKey], r[a.bcvKey]];
      return x && y ? [["Diferencia", `${fmt(x - y)}`]] : [];
    };
  } else if (euro) {
    titulo = "1 euro en dólares";
    ds = [serie("Dólares por euro", data.map((r) => (r.eur_bcv && r.bcv ? r.eur_bcv / r.bcv : null)), "--accion", { _frac: 3, area: true })];
  } else {
    titulo = "Ahorro al BCV";
    const v = data.map((r) => ahorroPct(r[a.bcvKey], r[a.mktKey])), validos = v.filter((n) => n != null);
    const prom = validos.length ? validos.reduce((x, y) => x + y, 0) / validos.length : null;
    ds = [serie("Ahorro", v, "--accion", { _u: " %", area: true }),
      serie("Promedio", data.map(() => prom), "--texto-2", { _u: " %", _guia: true, borderWidth: 1.5, borderDash: [3, 5] })];
  }
  $("bolivarChartTitle").textContent = titulo;
  dibujar("bolivar", "bolivarChart", data, ds, extra);
}

function renderPesoChart() {
  if (typeof Chart === "undefined") return;
  const data = resumir(rangeData("peso"));
  dibujar("peso", "pesoChart", data, [
    serie("Comprar", data.map((r) => r.cop_venta), "--usdt", { _frac: 0, area: true }),
    serie("Vender", data.map((r) => r.cop_compra), "--texto-2", { _frac: 0, _guia: true, borderWidth: 1.5 }),
  ]);
}

function renderCharts() {
  renderBolivarChart();
  renderPesoChart();
}

// ============ UI EVENTS ============
function activateTab(btn, focus = false) {
  const tabs = [...document.querySelectorAll(".tab")];
  tabs.forEach((b) => {
    const on = b === btn;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
    b.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  $(`tab-${btn.dataset.tab}`).classList.add("active");
  if (focus) btn.focus();
  // redibuja para que Chart.js calcule bien el tamaño al hacerse visible
  if (btn.dataset.tab === "peso") renderPesoChart();
  else if (btn.dataset.tab === "alertas") loadAlerts();
  else if (btn.dataset.tab === "calc") renderCalc();
  else if (btn.dataset.tab === "noticias") loadNews();
  else renderBolivarChart();
  scrollTo(0, 0);
}

function setupTabs() {
  const tabs = [...document.querySelectorAll(".tab")];
  tabs.forEach((btn, i) => {
    btn.addEventListener("click", () => activateTab(btn));
    // navegación por teclado entre pestañas (patrón ARIA tablist)
    btn.addEventListener("keydown", (e) => {
      let j = null;
      if (e.key === "ArrowRight") j = (i + 1) % tabs.length;
      else if (e.key === "ArrowLeft") j = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === "Home") j = 0;
      else if (e.key === "End") j = tabs.length - 1;
      if (j === null) return;
      e.preventDefault();
      activateTab(tabs[j], true);
    });
  });
}

// Deja marcado un botón de su grupo, a la vista y para lectores de pantalla.
function marcarSegmento(btn) {
  btn.parentElement.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("active", b === btn);
    b.setAttribute("aria-pressed", String(b === btn));
  });
}

function renderTarget(target) {
  if (target === "peso") renderPesoChart();
  else renderBolivarChart();
}

function setupRanges() {
  document.querySelectorAll(".vista-btn").forEach((b) => b.addEventListener("click", () => {
    VISTA = b.dataset.vista;
    marcarSegmento(b);
    if (DATA) renderBolivarChart();
  }));
  document.querySelectorAll(".range-bar").forEach((bar) => {
    const target = bar.dataset.target;
    const panel = bar.parentElement.querySelector(".custom-range");

    bar.querySelectorAll(".range-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        marcarSegmento(btn);
        const r = btn.dataset.range;
        if (r === "custom") {
          ranges[target] = "custom";
          if (panel) {
            panel.hidden = false;
            // el iPhone deja en blanco una fecha vacía: se abre con las que muestra la gráfica
            const h = DATA ? effHistory() : [], c = panel.querySelectorAll("input");
            if (h.length && !c[0].value && !c[1].value) [h[0], h[h.length - 1]].forEach((x, i) => { c[i].value = new Date(x.t).toLocaleDateString("en-CA"); });
          }
        } else {
          ranges[target] = Number(r);
          if (panel) panel.hidden = true;
        }
        renderTarget(target);
      });
    });

    if (panel) {
      const from = panel.querySelector(".cr-from");
      const to = panel.querySelector(".cr-to");
      const onChange = () => {
        let f = from.value ? new Date(from.value + "T00:00:00").getTime() : null;
        let t = to.value ? new Date(to.value + "T23:59:59").getTime() : null;
        if (f != null && t != null && f > t) [f, t] = [t, f];   // tolera fechas invertidas
        customRange[target] = { from: f, to: t };
        ranges[target] = "custom";
        renderTarget(target);
      };
      from.addEventListener("change", onChange);
      to.addEventListener("change", onChange);
    }
  });
}

let _refreshing = false;   // evita cargas solapadas (polling + manual + visibilitychange)
// ---- pantalla de carga: solo hasta que llegan las primeras tasas ----
let _cargaLenta = 0;
function mostrarCarga() {
  $("carga").classList.remove("fallo");
  $("cargaProgreso").hidden = false;
  $("cargaReintentar").hidden = true;
  $("cargaTexto").textContent = "Cargando las tasas…";
  clearTimeout(_cargaLenta);
  _cargaLenta = setTimeout(() => { $("cargaTexto").textContent = "Tu internet está lento. Seguimos cargando las tasas…"; }, 8000);
}
function terminarCarga() {
  const el = $("carga");
  if (!el || el.classList.contains("lista")) return;
  clearTimeout(_cargaLenta);
  document.querySelectorAll("body > [inert]").forEach((x) => { x.inert = false; });
  el.classList.add("lista");
  setTimeout(() => el.remove(), 250);
}
function fallarCarga() {
  clearTimeout(_cargaLenta);
  $("carga").classList.add("fallo");
  $("cargaProgreso").hidden = true;
  $("cargaReintentar").hidden = false;
  $("cargaTexto").textContent = "No pudimos cargar las tasas. Revisa tu internet.";
}

function pintarDatos() {
  computeEffective();
  renderNumbers();
  renderCharts();
  renderCalc();        // la calculadora también usa la tasa nueva
}
let _alDia = false;   // ya terminó la primera consulta a internet

async function refresh(showToast = true) {
  if (_refreshing) return;
  _refreshing = true;
  if (!DATA) mostrarCarga();
  try {
    const ok = await loadData();
    if (ok) {
      pintarDatos();
      if (showToast) toast("Datos actualizados");
    } else if (showToast) {
      toast("No se pudieron cargar los datos");   // los refrescos automáticos fallan en silencio
    }
  } finally {
    _refreshing = false;
    _alDia = true;
    if (DATA) terminarCarga(); else fallarCarga();
  }
}

// ============ ALERTAS ============
async function loadAlerts() {
  const bust = `?t=${Math.floor(Date.now() / 60000)}`;
  const urls = [];
  if (REMOTE_ALERTS_URL) urls.push(REMOTE_ALERTS_URL + bust);
  urls.push(LOCAL_ALERTS_URL + bust);
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const j = await res.json();
      if (j && Array.isArray(j.alerts)) { ALERTS = j; break; }
    } catch (_) { /* intenta el siguiente */ }
  }
  renderAlerts();
}

function renderAlerts() {
  const on = ALERTS.notify !== false;
  const toggle = $("notifyToggle");
  toggle.setAttribute("aria-checked", on ? "true" : "false");
  // El cron anota updatedAt cada vez que habla con el bot: sin eso, no hay bot conectado.
  const conectado = !!ALERTS.updatedAt;
  $("notifyState").textContent = !conectado ? "Falta conectar tu bot: todavía no llega ningún aviso"
    : on ? "Activados" : "Apagados";
  const dias = ALERTS.dias || {};
  for (const [id, cual] of [["avisoComprar", "comprar"], ["avisoVender", "vender"]]) {
    $(id).setAttribute("aria-checked", dias[cual]?.on === false ? "false" : "true");
  }

  const list = $("alertList");
  const arr = ALERTS.alerts || [];
  if (!arr.length) {
    list.innerHTML = '<p class="nota">Aún no tienes alertas.</p>';
    return;
  }
  list.innerHTML = "";
  arr.forEach((a, i) => {
    const m = AL_METRICS[a.metric] || { label: a.metric, unit: "", frac: 2 };
    const active = a.active !== false;
    const op = a.op === ">=" ? "sube a" : "baja a";
    const item = document.createElement("div");
    item.className = "alert-item" + (active ? "" : " off");
    item.innerHTML =
      `<div class="ai-main">
         <div class="ai-title">${escapeHtml(m.label)} ${op} ${fmt(a.value, m.frac)} ${escapeHtml(m.unit)}</div>
         <div class="ai-sub">${active ? "Activa" : "Ya avisó"}</div>
       </div>
       <button class="ai-btn link-btn${active ? " suave" : ""}" data-act="${active ? "del" : "act"}" data-i="${i + 1}">${active ? "Borrar" : "Activar"}</button>`;
    list.appendChild(item);
  });
  list.querySelectorAll(".ai-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const i = btn.dataset.i;
      if (btn.dataset.act === "del") sendBotCommand(`/borrar ${i}`, "Borrando alerta…");
      else sendBotCommand(`/activar ${i}`, "Reactivando alerta…");
    });
  });
}

// Manda un comando al bot: abre Telegram con el texto listo (o lo copia).
function sendBotCommand(cmd, note) {
  if (TELEGRAM_BOT_USERNAME) {
    const url = `https://t.me/${TELEGRAM_BOT_USERNAME}?text=${encodeURIComponent(cmd)}`;
    window.open(url, "_blank", "noopener");
    toast(note || "Abriendo Telegram… dale enviar al comando.");
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(cmd)
      .then(() => toast("Comando copiado, pégalo en tu bot: " + cmd))
      .catch(() => toast("Envíale a tu bot: " + cmd));
  } else {
    toast("Envíale a tu bot: " + cmd);
  }
}

function createAlert() {
  const metric = $("alMetric").value;
  const op = $("alOp").value;            // "mayor" | "menor"
  // "1.127,50" o "1.130" se entienden comparando con el valor de hoy. El ahorro es un
  // porcentaje: sin miles, y puede ser 0 o negativo.
  const campo = { venta: "ves_venta", compra: "ves_compra", bcv: "bcv", copventa: "cop_venta", copcompra: "cop_compra" }[metric];
  const hoy = DATA && conPagoMovil(DATA.history[DATA.history.length - 1]);
  const texto = $("alValue").value.trim();
  const value = campo ? leerTasaEscrita(texto, hoy && hoy[campo])
    : /^-?\d+([.,]\d+)?$/.test(texto) ? Number(texto.replace(",", ".")) : null;
  if (value == null) { toast("Escribe un valor válido"); return; }
  sendBotCommand(`/alerta ${metric} ${op} ${value}`, "Abriendo Telegram con tu alerta…");
  $("alHint").textContent = "Enviado. Aparecerá en la lista tras la próxima revisión (hasta 1 h).";
}

function toggleNotify() {
  const next = ALERTS.notify === false;  // si estaba apagado -> encender
  sendBotCommand(`/avisos ${next ? "on" : "off"}`, next ? "Activando notificaciones…" : "Silenciando notificaciones…");
  ALERTS.notify = next;                  // feedback inmediato (el bot lo confirma luego)
  renderAlerts();
}

function toggleDia(cual) {
  const dias = ALERTS.dias || (ALERTS.dias = {});
  const next = dias[cual]?.on === false;
  sendBotCommand(`/dia ${cual} ${next ? "on" : "off"}`, next ? "Activando el aviso…" : "Apagando el aviso…");
  dias[cual] = { ...dias[cual], on: next };   // feedback inmediato (el bot lo confirma luego)
  renderAlerts();
}

function setupAlerts() {
  $("avisoComprar").addEventListener("click", () => toggleDia("comprar"));
  $("avisoVender").addEventListener("click", () => toggleDia("vender"));
  $("alCreate").addEventListener("click", createAlert);
  $("notifyToggle").addEventListener("click", toggleNotify);
  $("alRefresh").addEventListener("click", () => { loadAlerts(); toast("Alertas actualizadas"); });
}

// ============ CALCULADORA (casillas enlazadas) ============
let _calcLock = false;   // evita bucles al rellenar las casillas
const MAX_FIELD_VALUE = 99999999;   // tope del monto en dólares (Bs y pesos derivan de él)
// Lee un monto en dólares o bolívares: "554,43", "554.43", "55.442,58", "1,014.42".
//  - Con punto y coma, el último que aparece es el decimal y el otro son miles.
//  - Uno solo repetido ("1.234.567") son miles.
//  - Un único punto con 3 cifras detrás ("1.500") son miles, como se escribe aquí.
//    La coma sola siempre es decimal.
function calcNum(texto) {
  const s = String(texto).replace(/[^\d.,]/g, "").replace(/[.,]+$/, "");
  const sep = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
  if (sep === -1) return Number(s) || 0;
  const ambos = s.includes(",") && s.includes(".");
  const repetido = !ambos && s.indexOf(s[sep]) !== sep;
  if (repetido || /^[1-9]\d{0,2}\.\d{3}$/.test(s)) return Number(s.replace(/[.,]/g, "")) || 0;
  return Number(s.slice(0, sep).replace(/[.,]/g, "") + "." + s.slice(sep + 1)) || 0;
}
const round2 = (n) => Number(n.toFixed(2));
// Formatea para escribir en una casilla editable: coma decimal, sin separador de miles.
const toField = (n, frac = 2) => Number(n.toFixed(frac)).toString().replace(".", ",");

// Al entrar a editar un monto calculado se quitan los ceros de los céntimos ("10.000,00" -> "10.000").
const paraEditar = (n) => conMiles(toField(n));
function ponerMonto(el, n) {
  const editando = el === document.activeElement;
  el._monto = n ? n : null;
  el.value = !n ? "" : editando ? paraEditar(n) : fmt(n);
}
function montoEditable(el) {
  el.addEventListener("focus", () => { if (el._monto && el.value === fmt(el._monto)) el.value = paraEditar(el._monto); });
  el.addEventListener("blur", () => { if (el._monto && el.value === paraEditar(el._monto)) el.value = fmt(el._monto); });
}


// Quita lo que no es número (letras, espacios, "Bs."), sin tocar puntos ni comas.
const limpiarMonto = (v) => String(v).replace(/bs\.?/gi, "").replace(/[^\d.,]/g, "");
// ¿Los separadores tienen sentido? Un decimal, o miles bien agrupados con su decimal. (La usa camara.js.)
const MONTO_BIEN = /^(\d*[.,]?\d*|\d{1,3}(\.\d{3})+(,\d*|\.)?|\d{1,3}(,\d{3})+(\.\d*|,)?)$/;

// Pesos (COP): sin decimales; el punto separa miles mientras se escribe ("3.45" es
// "3.452" a medio borrar). Los decimales solo pueden venir de algo pegado.
const COP_DECIMAL = /,|^\d{4,}\.\d{1,2}$/;
function copNum(texto) {
  const s = String(texto).replace(/[^\d.,]/g, "");
  if (!COP_DECIMAL.test(s)) return Number(s.replace(/\./g, "")) || 0;
  if (/^\d{1,3}(,\d{3})+$/.test(s)) return Number(s.replace(/,/g, ""));   // miles con coma
  return Math.round(calcNum(s));
}

// Agrupa los miles de un monto a medio escribir: "10000,5" -> "10.000,5".
function conMiles(v) {
  const [entero, ...dec] = v.replace(/\./g, "").split(",");
  const n = entero.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+$)/g, ".");
  return dec.length ? `${n},${dec.join("")}` : n;
}

// Limpia el campo en vivo y le pone el punto de mil mientras se escribe. El punto lo pone la app:
// si la persona teclea punto o coma es el decimal, salvo que siga con 3 cifras ("10.000" escrito a mano).
function sanitizeField(el, esCop, e) {
  const antes = el._previo || "", tecla = e?.data ?? "";
  const cruda = el.value, corte = el.selectionStart ?? cruda.length;
  let izq = limpiarMonto(cruda.slice(0, corte)), der = limpiarMonto(cruda.slice(corte)), v;
  const deGolpe = !e?.inputType || /^insertFrom|Replacement/.test(e.inputType) || tecla.length > 1;
  if (deGolpe && /[.,]/.test(e?.data ? tecla : izq + der)) {   // pegado o dictado: se lee completo
    const n = esCop ? copNum(izq + der) : calcNum(izq + der);
    v = n ? conMiles(toField(n, esCop ? 0 : 2)) : "";
    der = ""; el._punto = false;
  } else {
    if (/^delete/.test(e?.inputType || "") && cruda.length === antes.length - 1 && antes[corte] === "." &&
        izq + der === antes.slice(0, corte) + antes.slice(corte + 1)) {   // borró el punto de mil: borra la cifra de al lado
      if (e.inputType === "deleteContentForward") der = der.slice(1); else izq = izq.slice(0, -1);
    }
    if (tecla === "." || tecla === ",") {
      const cabe = !esCop && !(izq.slice(0, -1) + der).includes(",");
      izq = izq.slice(0, -1) + (cabe ? "," : "");
      if (cabe) el._punto = tecla === ".";
    }
    v = conMiles(izq + der);
    if (!v.includes(",")) el._punto = false;
    if (el._punto && /^[1-9][\d.]*,\d{3}$/.test(v)) { v = conMiles(v.replace(",", "")); der = der.replace(",", ""); el._punto = false; }
  }
  if (v !== cruda) {
    el.value = v;
    // el cursor queda con las mismas cifras a su derecha
    let faltan = der.replace(/\./g, "").length, pos = v.length;
    while (pos > 0 && faltan > 0) if (v[--pos] !== ".") faltan--;
    try { el.setSelectionRange(pos, pos); } catch (_) {}
  }
  el._previo = v;
}

// Al enfocar una casilla, deja el cursor al final (facilita borrar/editar).
function cursorAlFinal(el) {
  el.addEventListener("focus", () => setTimeout(() => {
    const v = el.value; try { el.setSelectionRange(v.length, v.length); } catch (_) {}
  }, 0));
}
const calcRow = (label, value, unit, frac = 2, approx = false) =>
  `<div class="fila"><span>${label}</span><span class="valor">${approx ? "≈ " : ""}${fmt(value, frac)} ${unit}</span></div>`;

// source = "usd" | "bs" | "cop": casilla que el usuario editó (no se reescribe).
// La casilla de bolívares usa la tasa BCV (es el valor oficial del dólar).
function recalc(source) {
  if (_calcLock || !DATA) return;
  const last = tasaActual();
  const bcv = last.bcv, cop = last.cop_venta;

  // todo se convierte pasando por dólares (USD)
  let usd = 0;
  if (source === "usd") usd = calcNum($("calcUsd").value);
  else if (source === "bs") usd = bcv ? calcNum($("calcBs").value) / bcv : 0;   // Bs ↔ BCV
  else if (source === "cop") usd = cop ? copNum($("calcCop").value) / cop : 0;   // COP ↔ Binance

  // Tope: el monto en DÓLARES no pasa de 99.999.999 (cifra ya altísima). Bs y pesos
  // quedan en lo que eso registre. Evita que se metan dígitos sin fin y desborde la UI.
  const capped = usd > MAX_FIELD_VALUE;
  if (capped) usd = MAX_FIELD_VALUE;

  _calcLock = true;
  if (capped || source !== "usd") ponerMonto($("calcUsd"), usd);
  if (capped || source !== "bs")  ponerMonto($("calcBs"), usd * (bcv || 0));
  if (capped || source !== "cop") $("calcCop").value = (usd && cop) ? fmt(usd * cop, 0) : "";   // pesos con punto de mil
  _calcLock = false;
  pintarSumar();
  if (capped) toast("Máximo: 99.999.999 dólares");

  // la cuenta de abajo: con la casilla vacía se muestra la de 1 dólar
  const n = usd || 1, mia = last.tasaDe === "manual";
  // el precio depende de cuánto se cambia: al vender, solo los USDT necesarios para pagar al BCV
  const ves = conMetodo(last, n).ves_venta, vesCompra = conMetodo(last, last.ves_compra ? n * bcv / last.ves_compra : n).ves_compra;
  if (!ves || !bcv || !vesCompra) { pintarGana("Sin precio de Binance por ahora", "--", ""); return; }
  // Lo que ahorra quien tiene dólares: vende en Binance (ves_compra) solo los necesarios para pagar en bolívares al BCV.
  const c2 = (x) => Math.round(x * 100) / 100, vendes = c2(n * bcv / vesCompra), ahorro = c2(c2(n) - vendes);
  const porc = `${fmt(Math.abs(ahorroPct(bcv, vesCompra)), 1)}\u00a0%`, donde = mia ? "A tu tasa" : "Al BCV", gana = vesCompra >= bcv;
  pintarGana(gana ? `${donde} ahorras ${porc}` : `${donde} pagas ${porc} de más`, `${fmt(Math.abs(ahorro))}\u00a0$`,
    `Pagas ${fmt(n)}\u00a0$ vendiendo ${gana ? "solo " : ""}${fmt(vendes)}\u00a0$`);
  const [enBcv, enBinance] = $("brechaCalc").querySelectorAll(".br-valor");
  enBcv.textContent = `${fmt(n * bcv)} Bs`;
  enBinance.textContent = `≈ ${fmt(n * vesCompra)} Bs`;
  pintarBrecha("brechaCalc", bcv, vesCompra, mia);
  $("calcFilas").innerHTML =
    calcRow(gana ? "Ahorro en bolívares" : "De más en bolívares", Math.abs(n * (vesCompra - bcv)), "Bs", 2, true) +
    calcRow(`Comprar ${fmt(n)} USDT cuesta`, n * ves, "Bs", 2, true);
  // sin precio de ese método, las cifras usan el de Pago Móvil: hay que decirlo
  if ($("calcAviso")) $("calcAviso").textContent = METODO === "Todos" || METODO === "PagoMovil" || precioMetodo("compra", n) ? "Binance es aproximado"
    : `Sin precio de ${$("metodoSelect").selectedOptions[0].textContent} ahora: usa Pago Móvil`;
  // lo normal, medido con 3 meses de datos: 95 de cada 100 veces varía menos de 1 %
  $("calcMargen").textContent = `Puede variar ± ${fmt(n * vesCompra * 0.01, n * vesCompra >= 1000 ? 0 : 2)} Bs`;
}

// Trazo del ahorro de los últimos 7 días, junto a la cifra de la calculadora.
function pintarTrazo() {
  const v = resumir(filterByRange(effHistory(), 7), 40).map((r) => ahorroPct(r.bcv, r.ves_compra)).filter((n) => n != null);
  const svg = $("calcTrazo");
  svg.toggleAttribute("hidden", v.length < 5);
  if (v.length < 5) return;
  const min = Math.min(...v), alto = Math.max(...v) - min || 1;
  const pts = v.map((n, i) => [(i / (v.length - 1)) * 112 + 4, 28 - ((n - min) / alto) * 22]);
  svg.querySelector("path").setAttribute("d", "M" + pts.map((p) => p.map((n) => n.toFixed(1)).join(" ")).join("L"));
  const [x, y] = pts[pts.length - 1];
  svg.querySelector("circle").setAttribute("cx", x); svg.querySelector("circle").setAttribute("cy", y);
}

function pintarGana(...textos) {
  $("calcGana").querySelectorAll("span").forEach((el, i) => { el.textContent = textos[i]; });
  $("calcGana").querySelector(".cifra").classList.toggle("larga", textos[1].length > 14);   // cifras enormes: más pequeñas para que quepan
}

let _calcSource = "usd";   // última casilla que editó el usuario
function renderCalc() {
  recalc(_calcSource);
  if ($("camara")?.open && typeof pintarPrecio === "function") pintarPrecio();   // llegaron tasas con la cámara abierta
}   // refresco al abrir la pestaña / cargar datos

function setupCalc() {
  const wire = (id, src) => {
    const el = $(id);
    // lo que había antes de cada cambio (la app también escribe en estas casillas)
    el.addEventListener("beforeinput", () => { el._previo = el.value; });
    el.addEventListener("input", (e) => { _calcSource = src; sanitizeField(el, src === "cop", e); recalc(src); });
    cursorAlFinal(el);
  };
  wire("calcUsd", "usd");
  wire("calcBs", "bs");
  montoEditable($("calcUsd"));
  montoEditable($("calcBs"));
  wire("calcCop", "cop");   // pesos: solo dígitos y punto de mil
}

// El lector de precios vive en camara.js y se descarga solo al usarlo.
let _camara = null;
function setupCamara() {
  const btn = $("camAbrir");
  if (!btn) return;
  btn.addEventListener("click", async (e) => {
    const conTeclado = e.detail === 0;
    _camara ||= new Promise((ok, mal) => {
      const s = document.createElement("script");
      s.src = "camara.js?v=69";
      s.onload = ok;
      s.onerror = () => { s.remove(); mal(); };
      document.head.appendChild(s);
    });
    try { await _camara; } catch { _camara = null; toast("No se pudo abrir la cámara. Revisa tu conexión."); return; }
    if (typeof abrirCamara === "function") abrirCamara(conTeclado);
    else toast("Tu navegador es muy antiguo para usar la cámara.");
  });
}

// "Limpiar": vuelve al estado inicial — 1 dólar de referencia
// y tasa automática. De paso refresca los datos (aunque ya se actualizan solos).
function clearCalc() {
  // tasa -> automática (la que escribió el usuario queda guardada en su casilla)
  guardarTasa({ modo: "auto" });
  mostrarModoTasa("auto");
  guardarMetodo("Todos");
  if ($("metodoSelect")) { $("metodoSelect").value = METODO; pintarSelector($("metodoSelect")); }
  // monto -> 1 dólar (lo inicial); las demás casillas se recalculan solas
  $("calcUsd").value = "1";
  $("calcBs").value = "";
  $("calcCop").value = "";
  _calcSource = "usd";
  if (DATA) { computeEffective(); renderNumbers(); renderCharts(); }
  recalc("usd");
  toast("1 dólar, tasa automática y todos los pagos");
}

// ============ NOTICIAS ============
function stripSource(title) {
  return String(title).replace(/\s+-\s+[^-]+$/, "").trim() || String(title);
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function timeAgo(ts) {
  if (!ts) return "";
  const diff = Date.now() - ts;
  const min = Math.round(diff / 60000);
  if (min < 60) return `hace ${Math.max(1, min)} min`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `hace ${hrs} h`;
  const dias = Math.round(hrs / 24);
  return `hace ${dias} d`;
}

async function loadNews() {
  const bust = `?t=${Math.floor(Date.now() / 300000)}`; // cache-bust cada 5 min
  const urls = [];
  if (REMOTE_NEWS_URL) urls.push(REMOTE_NEWS_URL + bust);
  urls.push(LOCAL_NEWS_URL + bust);
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const j = await res.json();
      if (j && Array.isArray(j.items)) { NEWS = j; break; }
    } catch (_) { /* siguiente */ }
  }
  renderNews();
}
const NOTICIAS_INICIO = 6;
let _todasNoticias = false;
function renderNews() {
  const list = $("newsList");
  const items = NEWS.items || [];
  if (!items.length) {
    list.innerHTML = '<p class="nota">No hay noticias por ahora. Vuelve más tarde.</p>';
    return;
  }
  list.innerHTML = "";
  // el mismo titular llega de varios medios: se deja el primero
  const vistos = new Set(), unicas = items.filter((n) => {
    const k = stripSource(n.title).toLowerCase().replace(/[^a-záéíóúñ0-9]+/g, " ").trim();
    return !vistos.has(k) && vistos.add(k);
  });
  $("newsMas").hidden = _todasNoticias || unicas.length <= NOTICIAS_INICIO;
  unicas.slice(0, _todasNoticias ? undefined : NOTICIAS_INICIO).forEach((n) => {
    const a = document.createElement("a");
    a.className = "news-item";
    a.href = n.link || "#";
    a.target = "_blank";
    a.rel = "noopener";
    a.innerHTML =
      `<div class="news-title">${escapeHtml(stripSource(n.title))}</div>` +
      `<div class="news-meta">${escapeHtml(n.source || "")}${n.source && n.ts ? ", " : ""}${timeAgo(n.ts)}</div>`;
    list.appendChild(a);
  });
}

// ============ CONTADOR DE PRÓXIMA ACTUALIZACIÓN ============
// cron-job.org dispara el workflow a los minutos 0, 15, 30 y 45 de cada hora
// (UTC). El contador apunta a la LLEGADA estimada del dato (corrida + ~3,5 min de
// commit y propagación). Desde que dispara el cron se sondea en silencio por
// detrás: apenas aterriza el dato nuevo, el reloj salta a la próxima corrida sin
// quedarse pegado en "actualizando".
const CRON_MINUTES = [0, 15, 30, 45];

function nextCronTime() {
  const now = Date.now();
  for (const m of CRON_MINUTES) {
    const next = new Date();
    next.setUTCMinutes(m, 0, 0);
    if (next.getTime() > now) return next.getTime();
  }
  // ya pasaron todas las de esta hora: la primera de la próxima
  const next = new Date();
  next.setUTCMinutes(CRON_MINUTES[0], 0, 0);
  next.setUTCHours(next.getUTCHours() + 1);
  return next.getTime();
}

let _lastAutoRefresh = 0;
let _esperando = false;   // hay una corrida reciente cuyo dato aún no llega

function tickCountdown() {
  const now = Date.now();
  const nextCron = nextCronTime();
  const lastCron = nextCron - 15 * 60000;   // la corrida más reciente
  const upTs = DATA ? new Date(DATA.updatedAt || 0).getTime() : 0;

  // ¿el dato de la última corrida ya llegó?
  const fresco = upTs >= lastCron;
  const enVentana = now - lastCron <= 6 * 60000;   // espera razonable por corrida

  if (!fresco && enVentana) {
    // corrida en curso: sondea en silencio cada 25 s hasta que aterrice el commit
    _esperando = true;
    if (now - _lastAutoRefresh > 25000) {
      _lastAutoRefresh = now;
      refresh(false);
    }
  } else {
    if (_esperando && fresco) toast("Tasas actualizadas");
    _esperando = false;
  }

  const hace = !_alDia ? "Actualizando…" : upTs ? timeAgo(upTs).replace("hace", "Hace") : "";
  if ($("fresco").textContent !== hace) $("fresco").textContent = hace;

  // Con corridas cada 15 min, si los datos llevan >50 min sin cambiar es que
  // se saltaron varias: avisa y reintenta la carga cada 3 min hasta ponerse al día.
  const stale = _alDia && upTs && now - upTs > 50 * 60000;
  const note = $("staleNote");
  if (note) {
    note.hidden = !stale;
    if (stale) {
      note.textContent = `Las tasas llevan ${timeAgo(upTs).replace("hace ", "")} sin actualizarse. Seguimos intentando.`;
      if (Date.now() - _lastAutoRefresh > 3 * 60000) {
        _lastAutoRefresh = Date.now();
        refresh(false);
      }
    }
  }
}

// ============ AVISO DE NUEVA VERSIÓN DE LA APP ============
// El sw.js nuevo se activa solo (skipWaiting); aquí solo avisamos para que el
// usuario recargue y cargue el app shell actualizado.
function showUpdateBanner() {
  if ($("updateBanner")) return;   // ya está visible
  const bar = document.createElement("div");
  bar.id = "updateBanner";
  bar.className = "update-banner";
  bar.innerHTML =
    '<span>Hay una versión nueva</span>' +
    '<button id="updateBtn">Actualizar</button>';
  document.body.appendChild(bar);
  $("updateBtn").addEventListener("click", () => location.reload());
}

// ============ LISTAS DESPLEGABLES ============
// El menú del teléfono tapa el recuadro y sale con otro ancho. Aquí la lista se abre dentro del mismo
// recuadro y empuja lo de abajo. El <select> sigue guardando el valor y avisando con "change".
function setupSelectores() {
  document.querySelectorAll(".field select").forEach((sel) => {
    const caja = document.createElement("div"), btn = document.createElement("button"), lista = document.createElement("ul");
    const nombre = sel.getAttribute("aria-labelledby");
    if (!nombre) return;   // página vieja en caché con este código nuevo
    caja.className = "selector";
    btn.type = "button"; btn.id = `${sel.id}Btn`;
    lista.id = `${sel.id}Lista`; lista.hidden = true;
    const poner = (el, attrs) => Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
    poner(btn, { role: "combobox", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-controls": lista.id, "aria-labelledby": nombre });
    poner(lista, { role: "listbox", "aria-labelledby": nombre });
    if (sel.hasAttribute("aria-describedby")) btn.setAttribute("aria-describedby", sel.getAttribute("aria-describedby"));
    [...sel.options].forEach((o, i) => {
      const li = document.createElement("li");
      li.id = `${lista.id}${i}`; li.setAttribute("role", "option");
      li.addEventListener("click", () => elegir(i));
      lista.append(li);
    });
    let marcada = 0;
    const marcar = (i) => {
      marcada = Math.max(0, Math.min(sel.options.length - 1, i));
      [...lista.children].forEach((li, k) => li.classList.toggle("marcada", k === marcada));
      btn.setAttribute("aria-activedescendant", lista.children[marcada].id);
      lista.children[marcada].scrollIntoView({ block: "nearest" });
    };
    const abrir = (si) => {
      lista.hidden = !si;
      btn.setAttribute("aria-expanded", String(si));
      if (si) { marcar(sel.selectedIndex); caja.scrollIntoView({ block: "nearest" }); } else btn.removeAttribute("aria-activedescendant");
    };
    const elegir = (i) => {
      const cambio = i !== sel.selectedIndex;
      sel.selectedIndex = i;
      sel._pintar(); abrir(false); btn.focus({ preventScroll: true });
      if (cambio) sel.dispatchEvent(new Event("change", { bubbles: true }));
    };
    sel._pintar = () => {
      btn.textContent = sel.selectedOptions[0]?.textContent ?? "";
      [...sel.options].forEach((o, i) => {
        lista.children[i].textContent = o.textContent;
        lista.children[i].setAttribute("aria-selected", String(o.selected));
      });
    };
    btn.addEventListener("click", () => abrir(lista.hidden));
    btn.addEventListener("keydown", (e) => {
      const abierta = !lista.hidden, paso = { ArrowDown: 1, ArrowUp: -1, Home: -99, End: 99 }[e.key];
      if (paso) { e.preventDefault(); if (abierta) marcar(marcada + paso); else abrir(true); }
      else if (abierta && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); elegir(marcada); }
      else if (abierta && (e.key === "Escape" || e.key === "Tab")) abrir(false);
    });
    // al soltar y no al tocar: si se cerrara antes, lo de abajo se correría bajo el dedo
    document.addEventListener("click", (e) => { if (!lista.hidden && !caja.contains(e.target)) abrir(false); });
    sel.hidden = true;
    sel.after(caja); caja.append(btn, lista);
    sel._pintar();
  });
}
// Tras cambiar por código el valor o el texto de una opción
const pintarSelector = (sel) => sel._pintar?.();

// ============ MÉTODO DE PAGO EN BINANCE ============
function guardarMetodo(m) {
  METODO = m;
  localStorage.setItem("divi-metodo", m);
}
function setupMetodo() {
  const sel = $("metodoSelect");
  if (!sel) return;   // página vieja en caché con este código nuevo
  if (![...sel.options].some((o) => o.value === METODO)) METODO = "Todos";
  sel.value = METODO;
  pintarSelector(sel);
  sel.addEventListener("change", () => {
    guardarMetodo(sel.value);
    if (DATA) { renderNumbers(); renderCalc(); }
  });
}

// ============ MODO FIN DE SEMANA / FERIADO ============
function setupFinde() {
  const sel = $("findeSelect");
  if (!sel) return;
  sel.value = MODO_FINDE;
  pintarSelector(sel);
  sel.addEventListener("change", () => {
    MODO_FINDE = sel.value;
    localStorage.setItem("divi-finde", MODO_FINDE);
    if (DATA) { computeEffective(); renderNumbers(); renderCharts(); renderCalc(); }
  });
}

// ============ TASA BCV: AUTOMÁTICA / SIGUIENTE / MANUAL ============
const fechaCorta = (iso) => new Date(iso).toLocaleDateString("es-VE", {
  weekday: "long", day: "numeric", month: "long", timeZone: "America/Caracas",
}).replace(",", "");
const fechaMini = (iso) => new Date(iso).toLocaleDateString("es-VE", {
  weekday: "short", day: "numeric", month: "short", timeZone: "America/Caracas",
}).replace(/[.,]/g, "");

// Lee una tasa escrita a mano: "950,77", "950.77", "1.014,42" o "1.014". Un solo
// separador seguido de 3 dígitos es ambiguo (¿miles o decimales?): gana la lectura
// más cercana a la tasa oficial. Devuelve null si no es una tasa usable.
function leerTasaEscrita(texto, oficial) {
  const s = String(texto).replace(/\s|bs\.?/gi, "");
  if (!/^\d+([.,]\d+)*$/.test(s)) return null;
  const sep = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
  const junto = Number(s.replace(/[.,]/g, ""));
  if (sep === -1) return tasaValida(junto) ? junto : null;
  const decimal = Number(s.slice(0, sep).replace(/[.,]/g, "") + "." + s.slice(sep + 1));
  const lejos = (n) => (n > 0 ? Math.abs(Math.log(n / oficial)) : Infinity);
  const puedeSerMiles = /^\d{1,3}([.,]\d{3})+$/.test(s);
  const n = puedeSerMiles && oficial && lejos(junto) < lejos(decimal) ? junto : decimal;
  return tasaValida(n) ? n : null;
}

// Pone en pantalla el modo (sin guardarlo): el selector y las filas que le tocan.
function mostrarModoTasa(modo) {
  if (!$("tasaSelect")) return;   // página vieja en caché con este código nuevo
  $("tasaSelect").value = modo;
  pintarSelector($("tasaSelect"));
  $("tasaForm").hidden = modo !== "manual";
  $("findeRow").hidden = modo !== "auto";
}

// Textos que dependen de la tasa en uso. `t` viene de tasaActual().
function renderTasa(t) {
  if (!$("tasaSelect")) return;
  const h = effHistory();
  const auto = h[h.length - 1];
  const sig = tasaSiguiente(auto);
  $("tasaOptAuto").textContent = `Automática: ${fmt(auto.bcv)} Bs`;
  $("tasaOptSig").textContent = sig
    ? `La del ${fechaCorta(sig.fecha)}: ${fmt(sig.bcv)} Bs`
    : "La siguiente, apenas el BCV la publique";
  pintarSelector($("tasaSelect"));

  renderBotonTasa(t, auto, sig);

  let nota, marca = "";
  if (t.tasaDe === "manual") {
    const dif = ((t.bcv - auto.bcv) / auto.bcv) * 100;
    marca = "tu tasa" + (TASA.fecha ? ` (${new Date(TASA.fecha).toLocaleDateString("es-VE", { day: "2-digit", month: "2-digit" })})` : "");
    nota = `Usando tu tasa: ${fmt(t.bcv)} Bs por dólar` +
      (auto.bcv ? ` (${dif >= 0 ? "+" : "−"}${fmt(Math.abs(dif))}% frente a la automática)` : "") +
      (TASA.eur ? ` y ${fmt(TASA.eur)} Bs por euro.` : ". El euro sigue automático.");
  } else if (t.tasaDe === "siguiente") {
    marca = fechaMini(sig.fecha);
    nota = `Usando la que el BCV ya publicó para el ${fechaCorta(sig.fecha)}. Avanzará sola con las próximas.`;
  } else if (TASA.modo === "siguiente") {
    nota = "El BCV aún no publica la siguiente; mientras tanto va la automática. Suele salir en la tarde.";
  } else {
    nota = sig ? `El BCV ya publicó la del ${fechaCorta(sig.fecha)}: puedes adelantarla aquí.` : "";
  }
  if ($("tasaSelect").value === "manual" && t.tasaDe !== "manual") {
    nota = `Aún sin aplicar: sigues con ${fmt(t.bcv)} Bs. Escribe la tuya y toca «Usar esta tasa».`;
  }
  $("tasaNote").textContent = nota;
  // el euro solo lleva marca si de verdad está usando la tasa elegida
  const marcaEur = t.tasaDe === "manual" && !TASA.eur ? "" : marca;
  ["bcvTag", "eurUsdTag", "calcTag"].forEach((id) => cambiarTexto($(id), marca && `, ${marca}`));
  cambiarTexto($("eurTag"), marcaEur && `, ${marcaEur}`);
}

// Cambia un texto con un fundido corto. La primera vez, o si el sistema pide menos
// movimiento, lo cambia directo. Si llega otro cambio a mitad, gana el último.
const FUNDIDO_MS = 180;   // igual que la transición de .tasa-fade en styles.css
function cambiarTexto(el, texto) {
  const actual = el._destino ?? el.textContent;
  if (texto === actual) { el._destino = texto; return; }
  const directo = el._destino === undefined || matchMedia("(prefers-reduced-motion: reduce)").matches;
  el._destino = texto;
  if (directo) { el.textContent = texto; return; }
  el.classList.add("sale");
  clearTimeout(el._fundido);
  el._fundido = setTimeout(() => {
    el.textContent = el._destino;
    el.classList.remove("sale");
  }, FUNDIDO_MS);
}

// Botón arriba de cada tasa: «Próxima tasa» pasa a la que el BCV ya publicó y
// «Tasa actual» regresa a la automática. Sin otra tasa a la cual pasar, no sale.
function renderBotonTasa(t, auto, sig) {
  let modo = "", texto, ayuda;
  if (t.tasaDe !== "auto") {
    modo = "auto"; texto = "Tasa actual";
    ayuda = `Tasa actual: volver a ${fmt(auto.bcv)} Bs`;
  } else if (sig && sig.bcv !== auto.bcv) {
    modo = "siguiente"; texto = "Próxima tasa";
    ayuda = `Próxima tasa: ${fmt(sig.bcv)} Bs, del ${fechaCorta(sig.fecha)}`;
  }
  document.querySelectorAll(".tasa-btn").forEach((btn) => {
    btn.hidden = !modo;
    btn.dataset.modo = modo;
    if (!modo) return;
    btn.setAttribute("aria-label", ayuda);
    cambiarTexto(btn, texto);
  });
}

function setupTasa() {
  if (!$("tasaSelect")) return;
  const sel = $("tasaSelect"), form = $("tasaForm");
  const usd = $("tasaUsd"), eur = $("tasaEur"), err = $("tasaError");
  const aplicar = () => { if (DATA) { renderNumbers(); renderCalc(); } };
  const marcarError = (campo, msg) => {
    [usd, eur].forEach((c) => c.setAttribute("aria-invalid", c === campo ? "true" : "false"));
    err.textContent = msg;
    if (!campo) return;
    campo.closest(".field").after(err);   // el mensaje va junto a la casilla que falla
    campo.focus();
  };
  // Un dedazo (95 o 9805 en vez de 950) se frena una vez; al insistir se acepta.
  let confirmada = "";
  const lejana = (n, oficial) => oficial && Math.abs(n / oficial - 1) > 0.15;

  if (TASA.usd) usd.value = toField(TASA.usd, 4);
  if (TASA.eur) eur.value = toField(TASA.eur, 4);
  mostrarModoTasa(TASA.modo);

  sel.addEventListener("change", () => {
    mostrarModoTasa(sel.value);
    if (sel.value === "manual") { aplicar(); usd.focus(); return; }   // se usa al guardar
    marcarError(null, "");
    guardarTasa({ modo: sel.value });
    aplicar();
  });
  [usd, eur].forEach((c) => c.addEventListener("input", () => marcarError(null, "")));

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const h = effHistory();
    const oficial = h[h.length - 1] || {};
    const nUsd = leerTasaEscrita(usd.value, oficial.bcv);
    if (nUsd == null) return marcarError(usd, "Escribe la tasa del dólar, por ejemplo 950,77");
    const nEur = eur.value.trim() ? leerTasaEscrita(eur.value, oficial.eur_bcv) : null;
    if (eur.value.trim() && nEur == null) return marcarError(eur, "Revisa la tasa del euro, o déjala vacía");
    const firma = `${nUsd}|${nEur}`;
    if (confirmada !== firma) {
      const rara = lejana(nUsd, oficial.bcv) ? [usd, nUsd, oficial.bcv]
        : nEur != null && lejana(nEur, oficial.eur_bcv) ? [eur, nEur, oficial.eur_bcv] : null;
      if (rara) {
        confirmada = firma;
        return marcarError(rara[0], `¿Seguro que es ${fmt(rara[1])}? La automática es ${fmt(rara[2])}. Si está bien, toca el botón otra vez.`);
      }
    }
    marcarError(null, "");
    guardarTasa({ modo: "manual", usd: nUsd, eur: nEur, fecha: Date.now() });
    aplicar();
    toast(`Usando tu tasa: ${fmt(nUsd)} Bs`);
  });

  document.querySelectorAll(".tasa-btn").forEach((b) => b.addEventListener("click", () => {
    const modo = b.dataset.modo;
    if (!modo || !DATA) return;
    marcarError(null, "");
    guardarTasa({ modo });
    mostrarModoTasa(modo);
    aplicar();
  }));
}

// ============ SELECTOR DE MONEDA ============
function setupMoneda() {
  document.querySelectorAll("#monedaBar .moneda-btn").forEach((b) => {
    if (b.dataset.moneda === MONEDA) marcarSegmento(b);
    b.addEventListener("click", () => {
      MONEDA = b.dataset.moneda;
      localStorage.setItem("divi-moneda", MONEDA);
      marcarSegmento(b);
      if (DATA) { renderNumbers(); renderCharts(); }
    });
  });
}

// ============ INIT ============
// Pre-cargar la calculadora desde la URL: ?usd=50 abre la pestaña Calculadora con ese
// monto en USD y calcula al instante (lo usa FlyVen para "ver este vuelo en Bs" sin que
// el usuario escriba nada). También acepta ?bs= y ?cop=.
function prefillCalcFromUrl() {
  try {
    const params = new URLSearchParams(location.search);
    const src = params.has("usd") ? "usd" : params.has("bs") ? "bs" : params.has("cop") ? "cop" : null;
    if (!src) return;
    const n = Number(String(params.get(src)).replace(",", "."));
    if (!Number.isFinite(n) || n <= 0) return;
    const calcBtn = document.querySelector('.tab[data-tab="calc"]');
    if (calcBtn) activateTab(calcBtn);
    const field = src === "usd" ? "calcUsd" : src === "bs" ? "calcBs" : "calcCop";
    const el = $(field);
    if (el) el.value = conMiles(toField(n, src === "cop" ? 0 : 2));
    _calcSource = src;
    recalc(src);
  } catch { /* parámetro inválido: ignorar */ }
}

// service worker + aviso de nueva versión. Se llama apenas hay tasas en pantalla y sin esperar lo
// demás: es lo que deja la app guardada para abrir al instante la próxima vez.
let _swCheckUpdate = null;
function registrarSW() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then((reg) => {
      // ¿quedó una versión nueva ya instalada esperando? (la app estuvo cerrada)
      if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner();
      // detecta cuando se descarga una versión nueva del app shell
      reg.addEventListener("updatefound", () => {
        const nuevo = reg.installing;
        if (!nuevo) return;
        nuevo.addEventListener("statechange", () => {
          if (nuevo.state === "installed" && navigator.serviceWorker.controller) showUpdateBanner();
        });
      });
      // la PWA abierta no revisa sola: chequea al volver a la app (handler de arriba) y cada 30 min
      _swCheckUpdate = () => reg.update().catch(() => {});
      setInterval(_swCheckUpdate, 30 * 60000);
    }).catch(() => {});
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  setupTabs();
  setupRanges();
  setupHoy();
  setupAlerts();
  setupCalc();
  setupCamara();
  setupCompra();
  setupSelectores();
  setupMoneda();
  setupMetodo();
  setupFinde();
  setupTasa();
  $("newsMas").addEventListener("click", () => { _todasNoticias = true; renderNews(); });
  $("newsRefresh").addEventListener("click", () => { loadNews(); toast("Noticias actualizadas"); });
  $("refreshBtn").addEventListener("click", clearCalc);   // Limpiar (los datos se refrescan solos)
  document.fonts?.ready.then(() => { if (DATA) renderCharts(); });   // las gráficas no se redibujan solas al llegar la letra
  $("cargaReintentar").addEventListener("click", () => refresh(false));
  addEventListener("online", () => { if (!DATA) refresh(false); });
  if (await loadGuardado()) {
    pintarDatos();
    terminarCarga();
    tickCountdown();   // dice «Actualizando…» hasta que lleguen las nuevas
    prefillCalcFromUrl();
    registrarSW();
    await refresh(false);
  } else {
    await refresh(false);
    registrarSW();
    renderCalc();
    prefillCalcFromUrl();
  }
  tickCountdown();
  await loadAlerts();

  // contador de próxima actualización (tic cada segundo)
  setInterval(tickCountdown, 1000);

  // un único handler al volver a la app: refresca datos y revisa nueva versión
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    refresh(false);
    if (_swCheckUpdate) _swCheckUpdate();
  });
});
