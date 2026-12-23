export type StockUnit = 'g' | 'ml' | 'unit';

const number = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 3 });
const BIG_UNITS = { g: 'kg', ml: 'l' };

/** A quantity in thousandths of its unit as people write it: 1500000 g is 1,5 kg. */
export function quantityText(quantityMilli: number, unit: StockUnit): string {
  const quantity = quantityMilli / 1000;
  if (unit === 'unit') return `${number.format(quantity)} ud.`;
  return quantity >= 1000
    ? `${number.format(quantity / 1000)} ${BIG_UNITS[unit]}`
    : `${number.format(quantity)} ${unit}`;
}

export interface OrderText {
  number: number;
  lines: { name: string; quantity_milli: number; unit: StockUnit }[];
}

export const orderSubject = (orderNumber: number): string => `Pedido n.º ${String(orderNumber)} de Bar Praza`;

/** The message the supplier gets. */
export function orderText(order: OrderText): string {
  const lines = order.lines.map((line) => `- ${line.name}: ${quantityText(line.quantity_milli, line.unit)}`);
  return [orderSubject(order.number), '', ...lines, '', 'Gracias.'].join('\n');
}
