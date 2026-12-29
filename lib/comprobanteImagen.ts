// ══════════════════════════════════════════════════════════════════
//  Comprobante Lincoin como imagen (PNG)
//
//  El dibujo del comprobante, en un canvas y sin librerías. Antes vivía
//  dentro del detalle de movimiento de la app del cliente; se sacó aquí el
//  17 dic para que el panel admin muestre EL MISMO comprobante (con el
//  estado de hoy) cuando un cliente reenvía uno viejo que dice "Procesando".
//  Quién arma los campos decide qué va; aquí solo se dibuja.
// ══════════════════════════════════════════════════════════════════

export type CampoComprobante = { label: string; value: string };

const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

const roundRect = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
};

export function dibujarComprobante(o: {
  campos: CampoComprobante[];
  estado: string;
  /** "-5.432.711,00 COP" */
  montoTexto: string;
  esEntrada: boolean;
  /** "ACH · Cuenta 2", debajo del monto. */
  riel?: string | null;
}): HTMLCanvasElement {
  const estado = String(o.estado ?? '');
  // PAD_TOP aparte del lateral: el comprobante se ve casi siempre dentro
  // de otra cosa —el visor de fotos del teléfono, WhatsApp— y ahí la barra
  // de estado o el encabezado de la app se come la franja de arriba. Con
  // el mismo margen que los lados, el logo quedaba pegado al borde y se
  // veía tapado. Se le da aire de sobra arriba y abajo.
  const scale = 3, W = 380, PAD = 26, PAD_TOP = 58, PAD_BOTTOM = 40, maxW = W - PAD * 2;
  const F_VALUE = `600 14px ${FONT}`, F_LABEL = `700 10px ${FONT}`;
  const mctx = document.createElement('canvas').getContext('2d')!;
  // Corta por PALABRAS. Cortaba por letras y partía cualquier palabra donde
  // se acabara la línea ("Lincoi" / "n."). Solo una palabra más ancha que
  // la línea entera —un TxID, una dirección— se corta por letras.
  const wrap = (text: string, font: string) => {
    mctx.font = font;
    const cabe = (s: string) => mctx.measureText(s).width <= maxW;
    const out: string[] = [];
    for (const parrafo of String(text ?? '').split('\n')) {
      let line = '';
      for (const palabra of parrafo.split(' ')) {
        const test = line ? `${line} ${palabra}` : palabra;
        if (cabe(test)) { line = test; continue; }
        if (line) out.push(line);
        let resto = palabra;
        while (resto.length > 1 && !cabe(resto)) {
          let i = 1;
          while (i < resto.length - 1 && cabe(resto.slice(0, i + 1))) i++;
          out.push(resto.slice(0, i));
          resto = resto.slice(i);
        }
        line = resto;
      }
      out.push(line);
    }
    return out;
  };
  const rows = o.campos.filter(f => f.label !== 'Estado').map(f => ({ f, lines: wrap(f.value, F_VALUE) }));
  // Pie informativo: soporte de la operación + sitio web.
  const F_FOOT = `500 9.5px ${FONT}`;
  // Un comprobante SIN CONFIRMAR se comparte igual que uno confirmado: el
  // cliente se lo manda al beneficiario y ahí se lee como prueba de pago.
  // Si la operación todavía no está confirmada, la imagen tiene que
  // decirlo con todas las letras — el chip de estado solo no alcanza
  // cuando alguien lo mira de reojo en WhatsApp.
  const sinConfirmar = estado !== 'Completado' && estado !== 'Rechazado' && estado !== 'Fallido';
  const footNote = (sinConfirmar
    ? 'ESTA OPERACIÓN TODAVÍA NO ESTÁ CONFIRMADA. Este soporte no acredita que el dinero haya llegado a destino: el estado final lo confirma el banco. '
    : '')
    + 'Este comprobante es un soporte de la operación realizada a través de Lincoin. No constituye una factura ni un extracto bancario. Lincoin no es un banco; la confianza opera sobre infraestructura de Circle, Fireblocks y SEPA/SWIFT.';
  const footLines = wrap(footNote, F_FOOT);
  // El riel va en su propia línea debajo del monto: pegado al monto
  // ("887.638,00 COP · Bre-B · Cuenta 2") no cabía y se salía de la caja.
  const rielTxt = o.riel || null;
  const extraRiel = rielTxt ? 20 : 0;
  // Medir alto
  let H = PAD_TOP + 30 + 22 + 16 + 84 + extraRiel + 20;
  for (const r of rows) H += 16 + r.lines.length * 18 + 14;
  // Pie: espacio + "Comprobante Lincoin" + nota + web + margen inferior
  H += 20 + 16 + 12 + footLines.length * 13 + 20 + PAD_BOTTOM;

  const canvas = document.createElement('canvas');
  canvas.width = W * scale; canvas.height = H * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  // Fondo oscuro Lincoin
  ctx.fillStyle = '#0C0E0D'; ctx.fillRect(0, 0, W, H);

  let y = PAD_TOP + 24;
  // Logo: wordmark tipográfico "Lincoin" + punto verde (NUNCA ícono/cubo
  // ni el nombre viejo — reglas de marca en CLAUDE.md).
  // La línea base se fija a mano: el valor por defecto varía entre
  // navegadores y de él depende cuánto aire queda por encima de la "L".
  ctx.textBaseline = 'alphabetic';
  ctx.font = `800 26px Archivo, ${FONT}`;
  const wWord = ctx.measureText('Lincoin').width, wDot = ctx.measureText('.').width;
  const gx = (W - (wWord + wDot)) / 2;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#F4F4F2'; ctx.fillText('Lincoin', gx, y);
  ctx.fillStyle = '#4ADE80'; ctx.fillText('.', gx + wWord, y);
  // Subtítulo
  y += 24;
  ctx.textAlign = 'center'; ctx.font = `700 14px Archivo, ${FONT}`; ctx.fillStyle = '#878E88';
  ctx.fillText(`Detalle de ${o.esEntrada ? 'depósito' : 'retiro'}`, W / 2, y);
  // Caja de monto
  y += 16;
  const boxH = 72 + extraRiel, boxY = y;
  roundRect(ctx, PAD, boxY, maxW, boxH, 14); ctx.fillStyle = '#121413'; ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.10)'; ctx.lineWidth = 1;
  roundRect(ctx, PAD, boxY, maxW, boxH, 14); ctx.stroke();
  // El monto se achica si no cabe en la caja (montos de miles de millones).
  const amtLabel = o.montoTexto;
  let amtPx = 25;
  ctx.font = `800 ${amtPx}px Archivo, ${FONT}`;
  const anchoCaja = maxW - 28, anchoAmt = ctx.measureText(amtLabel).width;
  if (anchoAmt > anchoCaja) { amtPx = Math.max(14, Math.floor(amtPx * anchoCaja / anchoAmt)); ctx.font = `800 ${amtPx}px Archivo, ${FONT}`; }
  ctx.fillStyle = o.esEntrada ? '#4ADE80' : '#F4F4F2';
  ctx.fillText(amtLabel, W / 2, boxY + 34);
  if (rielTxt) {
    ctx.font = `600 12px Archivo, ${FONT}`; ctx.fillStyle = '#878E88';
    ctx.fillText(rielTxt, W / 2, boxY + 54);
  }
  // Chip de estado: borde de color, sin fondos rojos/naranjas chillones.
  // 'Procesando'/'Pendiente' = ámbar (en curso), no rojo de error.
  const stCol = estado === 'Completado' ? '#4ADE80'
    : (estado === 'Pendiente' || estado === 'Procesando' || estado === 'En proceso') ? '#F59E0B'
    : '#F87171';
  ctx.font = `700 11px Archivo, ${FONT}`;
  const stW = ctx.measureText(estado).width + 26;
  ctx.strokeStyle = stCol; ctx.lineWidth = 1.2;
  const chipY = boxY + 46 + extraRiel;
  roundRect(ctx, (W - stW) / 2, chipY, stW, 22, 11); ctx.stroke();
  ctx.fillStyle = stCol; ctx.fillText(estado, W / 2, chipY + 15);
  // Campos
  ctx.textAlign = 'left';
  y = boxY + boxH + 20;
  for (const r of rows) {
    ctx.font = F_LABEL; ctx.fillStyle = '#878E88';
    ctx.fillText(r.f.label.toUpperCase(), PAD, y + 10);
    y += 16;
    ctx.font = F_VALUE; ctx.fillStyle = '#F4F4F2';
    for (const ln of r.lines) { ctx.fillText(ln, PAD, y + 13); y += 18; }
    y += 6;
    ctx.strokeStyle = 'rgba(255,255,255,0.08)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(PAD, y); ctx.lineTo(W - PAD, y); ctx.stroke();
    y += 8;
  }
  // Pie
  y += 20;
  ctx.textAlign = 'center';
  ctx.font = `700 11px Archivo, ${FONT}`; ctx.fillStyle = 'rgba(244,244,242,0.55)';
  ctx.fillText('Comprobante Lincoin', W / 2, y);
  // Nota informativa (varias líneas, tenue)
  y += 12;
  ctx.font = F_FOOT; ctx.fillStyle = 'rgba(244,244,242,0.40)';
  for (const ln of footLines) { y += 13; ctx.fillText(ln, W / 2, y); }
  // Sitio web, en verde de marca
  y += 20;
  ctx.font = `700 11px Archivo, ${FONT}`; ctx.fillStyle = '#4ADE80';
  ctx.fillText('www.lincoin.me', W / 2, y);
  return canvas;
}

/** Monto como lo escribe el comprobante: "-5.432.711,00 COP". */
export const montoComprobante = (monto: number, moneda: string, esEntrada: boolean) =>
  `${esEntrada ? '+' : '-'}${new Intl.NumberFormat('es-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(Number(monto) || 0))} ${String(moneda || '').split('_')[0]}`;
