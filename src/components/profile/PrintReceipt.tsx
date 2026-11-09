'use client';

export default function PrintReceipt() {
  return <button onClick={() => window.print()} className="rounded-lg bg-brand-navy px-5 py-3 text-sm font-bold text-white print:hidden">Imprimir o guardar PDF</button>;
}
