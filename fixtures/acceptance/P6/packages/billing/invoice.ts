export interface InvoiceItem {
  sku: string;
  cents: number;
  qty: number;
}

export function invoiceTotalCents(items: readonly InvoiceItem[]): number {
  return items.reduce((sum, item) => sum + item.cents * item.qty, 0);
}
