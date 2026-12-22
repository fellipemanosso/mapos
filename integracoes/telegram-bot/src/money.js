// Dinheiro sempre em centavos inteiros dentro do bot; formatação pt-BR só na saída.

export function toCents(valor) {
  const n = typeof valor === 'number' ? valor : Number(String(valor).trim());
  if (!Number.isFinite(n)) throw new TypeError(`valor monetário inválido: ${valor}`);
  return Math.round(n * 100);
}

/** Valores em centavos escritos num texto ("R$63,45", "1.250,00", "300"), para conferir o que o modelo extraiu. */
export function valoresNoTexto(texto) {
  const achados = new Set();
  for (const [bruto] of String(texto ?? '').matchAll(/\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?/g)) {
    const limpo = bruto.includes(',') ? bruto.replace(/\./g, '').replace(',', '.') : /^\d{1,3}(\.\d{3})+$/.test(bruto) ? bruto.replace(/\./g, '') : bruto;
    achados.add(Math.round(Number(limpo) * 100));
  }
  return achados;
}

export function formatCents(cents) {
  const negativo = cents < 0;
  const abs = Math.abs(cents);
  const inteiro = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const decimais = String(abs % 100).padStart(2, '0');
  return `${negativo ? '-' : ''}R$ ${inteiro},${decimais}`;
}

export function formatBRL(valor) {
  return formatCents(toCents(valor));
}

// Formato esperado pela API: "300.00".
export function centsToApi(cents) {
  return (cents / 100).toFixed(2);
}
