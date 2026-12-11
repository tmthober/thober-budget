// Parcelas no cartão de crédito.
//
// O usuário informa o valor TOTAL da compra e o número de parcelas; o app
// divide e cria uma transação real para cada parcela (uma por mês), todas
// ligadas por um installment_group_id. Cada parcela é um gasto normal na
// categoria escolhida, na data em que ela cai.
//
// Convenções do projeto:
//  - Aritmética em centavos (inteiros).
//  - Datas como STRING 'YYYY-MM-DD'; nada de new Date('YYYY-MM-DD')
//    (bug de fuso no Brasil). Aqui só se usa aritmética de inteiros.

export const MAX_INSTALLMENTS = 24

// Divide o total em n parcelas. A diferença de arredondamento vai na
// primeira parcela (ex: 1000 centavos em 3x => 334, 333, 333).
export function splitInstallments(totalCents, n) {
  const base = Math.floor(totalCents / n)
  const remainder = totalCents - base * n
  return Array.from({ length: n }, (_, i) => (i === 0 ? base + remainder : base))
}

function daysInMonth(year, month1to12) {
  // Dia 0 do mês seguinte = último dia do mês. Só usa números, sem string de data.
  return new Date(year, month1to12, 0).getDate()
}

const pad2 = (n) => String(n).padStart(2, '0')

// 'YYYY-MM-DD' + i meses, mantendo o dia. Se o dia não existir no mês
// (ex: 31 em abril), usa o último dia do mês.
export function addMonthsToDateString(dateStr, i) {
  const year = Number(dateStr.slice(0, 4))
  const month = Number(dateStr.slice(5, 7))
  const day = Number(dateStr.slice(8, 10))
  const index = year * 12 + (month - 1) + i
  const y = Math.floor(index / 12)
  const m = (index % 12) + 1
  const d = Math.min(day, daysInMonth(y, m))
  return `${y}-${pad2(m)}-${pad2(d)}`
}

// Data de hoje no fuso local, como 'YYYY-MM-DD' (sem toISOString, que usa UTC).
export function todayDateString() {
  const now = new Date()
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

// Gera um id de grupo (uuid v4). Usa crypto.randomUUID quando existe.
export function newGroupId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

// Monta as linhas a inserir em `transactions`.
// `base` traz os campos comuns (kind, category_id, account_id, note).
// `centsToAmount` converte centavos em reais (o mesmo do CurrencyInput).
export function buildInstallmentRows({ base, totalCents, n, dateStr, centsToAmount }) {
  const groupId = newGroupId()
  const parts = splitInstallments(totalCents, n)
  return parts.map((cents, i) => ({
    ...base,
    amount: centsToAmount(cents),
    date: addMonthsToDateString(dateStr, i),
    installment_group_id: groupId,
    installment_number: i + 1,
    installment_total: n,
  }))
}

// 'YYYY-MM-DD' -> 'MM/AAAA' (para mostrar quando termina o parcelamento).
export function monthYearLabel(dateStr) {
  return `${dateStr.slice(5, 7)}/${dateStr.slice(0, 4)}`
}

// Parcela é "futura" se a data é depois de hoje (comparação de string).
export function isFutureDate(dateStr) {
  return dateStr > todayDateString()
}

// Soma (em reais) das parcelas que caem em cada mês, a partir das transações.
// Devolve { 'YYYY-MM-01': total }. Só conta parcelas (installment_group_id).
export function installmentTotalsByMonth(transactions) {
  const totals = {}
  transactions.forEach((t) => {
    if (!t.installment_group_id) return
    const key = `${t.date.slice(0, 7)}-01`
    totals[key] = (totals[key] ?? 0) + Math.abs(Number(t.amount))
  })
  return totals
}
