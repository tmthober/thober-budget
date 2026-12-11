// Contas (corrente, cartão, caixinhas) — Etapa 1A.
// Desde a Etapa 1B, o saldo das contas correntes alimenta o "Pronto para orçar"
// (ver computeToBeBudgeted em budget.js).
//
// Saldo = saldo inicial
//         + entradas (kind 'income') − gastos (kind 'expense'), da conta
//         + transferências recebidas − transferências enviadas
// Toda a aritmética é feita em centavos (inteiros) para evitar erro de float.

import { supabase } from '../supabaseClient'
import { todayDateString } from './installments'

export const ACCOUNT_TYPE_LABELS = {
  checking: 'Conta corrente',
  credit_card: 'Cartão de crédito',
  tracking: 'Caixinha',
}

const toCents = (v) => Math.round(Number(v ?? 0) * 100)

async function fetchAllTransactions() {
  const pageSize = 1000
  let from = 0
  let all = []
  for (;;) {
    const { data, error } = await supabase
      .from('transactions')
      .select('id, category_id, account_id, amount, kind, date, note, installment_group_id, installment_number, installment_total')
      .order('id')
      .range(from, from + pageSize - 1)
    if (error) throw error
    all = all.concat(data ?? [])
    if (!data || data.length < pageSize) break
    from += pageSize
  }
  return all
}

export async function loadAccountsData() {
  const [a, tr, c, transactions] = await Promise.all([
    supabase.from('accounts').select('*').order('sort_order').order('created_at'),
    supabase
      .from('account_transfers')
      .select('*')
      .order('date', { ascending: false })
      .order('created_at', { ascending: false }),
    supabase.from('categories').select('id, name, is_income'),
    fetchAllTransactions(),
  ])
  const err = a.error || tr.error || c.error
  if (err) throw err
  return {
    accounts: a.data ?? [],
    transfers: tr.data ?? [],
    categories: c.data ?? [],
    transactions,
  }
}

// Retorna { [accountId]: saldo } em reais.
export function computeBalances({ accounts, transactions, transfers }) {
  const cents = {}
  accounts.forEach((acc) => { cents[acc.id] = toCents(acc.starting_balance) })

  // Parcelas de meses futuros ainda não pesam no saldo (a fatura atual só traz
  // a parcela do mês). Elas passam a contar quando a data chega.
  const today = todayDateString()
  transactions.forEach((t) => {
    if (cents[t.account_id] === undefined) return
    if (t.installment_group_id && t.date > today) return
    const v = toCents(t.amount)
    cents[t.account_id] += t.kind === 'income' ? v : -v
  })
  transfers.forEach((t) => {
    const v = toCents(t.amount)
    if (cents[t.from_account_id] !== undefined) cents[t.from_account_id] -= v
    if (cents[t.to_account_id] !== undefined) cents[t.to_account_id] += v
  })

  const out = {}
  Object.keys(cents).forEach((id) => { out[id] = cents[id] / 100 })
  return out
}

// Novo saldo inicial para que o saldo atual passe a ser `desired`.
export function startingBalanceFor(account, currentBalance, desired) {
  const delta = toCents(desired) - toCents(currentBalance)
  return (toCents(account.starting_balance) + delta) / 100
}
