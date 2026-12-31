/* Divi - ¿buen día para comprar o para vender dólares?
 * La única regla: la usan la app (index.html) y el cron (scripts/update-rates.mjs).
 *
 * Mira la brecha entre el BCV y Binance (el mismo % de ahorro de la app) contra su promedio de 7 días:
 *   por encima -> buen día para vender dólares y comprar en bolívares, al BCV
 *   por debajo -> buen día para comprar dólares, y no para comprar al BCV
 * Es una recomendación según el movimiento de la semana, no una predicción.
 */
(function () {
  const DIA = 24 * 3600 * 1000;
  // Puntos de distancia al promedio para decirlo. Con 1 son unos 3 avisos al mes para vender y
  // 5 para comprar, y «día normal» dos de cada tres veces (historial de oct a dic de 2026).
  const UMBRAL = 1;

  // null si aún no hay 3 días de datos. `dif` son los puntos sobre (+) o bajo (-) el promedio.
  function evaluar(historia) {
    const pts = (historia || []).filter((r) => r.bcv > 0 && r.ves_compra > 0)
      .map((r) => ({ t: Date.parse(r.t), b: ((r.ves_compra - r.bcv) / r.ves_compra) * 100 }));
    if (pts.length < 20) return null;
    const ahora = pts[pts.length - 1].t, semana = pts.filter((p) => p.t >= ahora - 7 * DIA);
    if (semana.length < 20 || ahora - semana[0].t < 3 * DIA) return null;
    const promedio = semana.reduce((s, p) => s + p.b, 0) / semana.length;
    const brecha = semana[semana.length - 1].b, dif = brecha - promedio, previa = semana[semana.length - 2].b - promedio;
    // Dos lecturas seguidas: un solo dato raro no cambia la recomendación.
    const estado = Math.min(dif, previa) >= UMBRAL ? "vender" : Math.max(dif, previa) <= -UMBRAL ? "comprar" : "normal";
    return { estado, brecha, promedio, dif, umbral: UMBRAL };
  }

  // Decide si toca avisar de `cual` y anota en `memo` lo ya avisado. Un aviso por racha y máximo
  // uno al día; de noche espera a la mañana. Se rearma cuando la brecha vuelve hacia el promedio.
  function tocaAvisar(d, cual, memo, ahora) {
    if (!d) return false;
    if ((cual === "vender" ? d.dif : -d.dif) < d.umbral / 2) memo.avisado = false;
    const caracas = new Date(ahora - 4 * 3600 * 1000);
    const hora = caracas.getUTCHours(), dia = caracas.toISOString().slice(0, 10);
    if (d.estado !== cual || memo.avisado || memo.dia === dia || hora < 7 || hora >= 21) return false;
    memo.avisado = true;
    memo.dia = dia;
    return true;
  }

  globalThis.DiviDias = { evaluar, tocaAvisar };
})();
