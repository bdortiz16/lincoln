// Fuentes de antecedentes sin las que una consulta de persona no se puede dar
// por buena (21 dic). Desde el 18 dic la Policía y la Procuraduría de Sarblock
// fallan a ratos: esas consultas llegaban sin el nombre verificado y salían
// "Riesgo bajo · se puede operar" sin haber revisado los antecedentes.
// La regla del 30 oct (una fuente caída sin coincidencias no sube el riesgo)
// sigue igual: esto no es un nivel de riesgo, es una consulta incompleta.
const CLAVE: Record<string, string> = {
  co_policia: 'Policía',
  co_procuraduria: 'Procuraduría',
  co_contraloria: 'Contraloría',
  co_rama_judicial: 'Rama Judicial',
};
const SIN_RESPUESTA = new Set(['UNAVAILABLE', 'ERROR']);

/** Las fuentes clave que no respondieron en esta ficha de Sarblock. */
export function fuentesClaveSinRespuesta(f: any): string[] {
  const catalogo: any[] = Array.isArray(f?.sarblock?.catalog) ? f.sarblock.catalog : [];
  return catalogo
    .filter(e => CLAVE[String(e?.code ?? '')] && SIN_RESPUESTA.has(String(e?.status ?? '')))
    .map(e => CLAVE[String(e.code)]);
}

export const listaFuentes = (l: string[]) =>
  l.length <= 1 ? (l[0] ?? '') : `${l.slice(0, -1).join(', ')} y ${l[l.length - 1]}`;
