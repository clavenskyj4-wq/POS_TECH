export function generateEAN13(prefix = '300'): string {
  let code = prefix.replace(/\D/g, '').slice(0, 3).padEnd(3, '0');
  while (code.length < 12) {
    code += Math.floor(Math.random() * 10).toString();
  }
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = parseInt(code[i], 10);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  return `${code}${checkDigit}`;
}

export function generateSKU(name: string, index?: number): string {
  const clean = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 4)
    .padEnd(3, 'X');
  const suffix = index !== undefined ? String(index).padStart(3, '0') : String(Math.floor(100 + Math.random() * 900));
  return `${clean}-${suffix}`;
}
