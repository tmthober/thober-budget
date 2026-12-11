import { useEffect, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { supabase } from '../supabaseClient'
import CategoryPicker from './CategoryPicker'
import CategoryStatus from './CategoryStatus'
import CurrencyInput, { amountToCents, centsToAmount } from './CurrencyInput'
import OverspendWarning from './OverspendWarning'
import { IconChevronLeft } from './icons'
import { monthKeyFromDateString } from '../lib/budget'
import { checkOverspend } from '../lib/overspend'
import { useToast } from '../lib/ToastContext'
import { addMonthsToDateString } from '../lib/installments'

export default function EditTransactionForm({ transaction, onBack, onSaved, onDeleted }) {
  const showToast = useToast()
  const [groups, setGroups] = useState([])
  const [categories, setCategories] = useState([])
  const [categoryId, setCategoryId] = useState(transaction.category_id ?? '')
  const [accounts, setAccounts] = useState([])
  const [members, setMembers] = useState([])
  const [accountId, setAccountId] = useState(transaction.account_id ?? '')
  const [amountCents, setAmountCents] = useState(amountToCents(Math.abs(transaction.amount)))
  const [date, setDate] = useState(transaction.date)
  const [note, setNote] = useState(transaction.note ?? '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [overspendInfo, setOverspendInfo] = useState(null)
  // Parcelas: 'this' (só esta), 'following' (esta e as próximas) ou 'all' (todas).
  const isInstallment = transaction.installment_total > 1 && !!transaction.installment_group_id
  const [scope, setScope] = useState('this')
  const [siblings, setSiblings] = useState(null) // null = carregando/indisponível

  useEffect(() => {
    async function load() {
      const [g, c, a, m] = await Promise.all([
        supabase.from('category_groups').select('*').order('sort_order'),
        supabase.from('categories').select('*').order('sort_order'),
        supabase.from('accounts').select('*').order('sort_order'),
        supabase.from('family_members').select('*'),
      ])
      setGroups(g.data ?? [])
      setCategories(c.data ?? [])
      setAccounts(a.data ?? [])
      // Quem registrou é só informativo: se falhar, o formulário segue normal.
      setMembers(m?.data ?? [])
    }
    load()
  }, [])

  // Busca as outras parcelas da mesma compra (para contar e para editar em grupo).
  useEffect(() => {
    if (!isInstallment) return
    async function loadSiblings() {
      const { data, error: sibError } = await supabase
        .from('transactions')
        .select('*')
        .eq('installment_group_id', transaction.installment_group_id)
        .order('installment_number')
      setSiblings(sibError ? null : data ?? [])
    }
    loadSiblings()
  }, [isInstallment, transaction.installment_group_id])

  const targetsFor = (sc) => {
    if (!siblings || sc === 'this') return [transaction]
    return siblings.filter((t) => sc === 'all' || t.installment_number >= transaction.installment_number)
  }
  const scopeTargets = targetsFor(scope)

  const kind = transaction.kind ?? 'expense'
  const author = members.find((m) => m.user_id === transaction.created_by)
  const createdLabel = transaction.created_at
    ? new Date(transaction.created_at).toLocaleString('pt-BR', {
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
      })
    : ''
  const accountOptions = accounts.filter((a) => kind === 'expense' || a.type !== 'credit_card')
  const selectedAccount = accounts.find((a) => a.id === accountId)
  const needsCategory = kind === 'expense' && selectedAccount?.type !== 'tracking'
  const pickableCategories = categories.filter((c) => !c.is_income && !c.is_card_payment)

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    if (needsCategory && !categoryId) {
      setError('Escolha uma categoria.')
      return
    }
    if (!amountCents || amountCents <= 0) {
      setError('Informe um valor maior que zero.')
      return
    }
    setSaving(true)
    let updateError = null
    if (isInstallment && scope !== 'this') {
      // Em grupo, só vai o que o usuário de fato mudou (assim o centavo de
      // arredondamento da 1ª parcela não é sobrescrito sem querer).
      const patch = {}
      const newCategory = needsCategory ? categoryId : null
      if (newCategory !== (transaction.category_id ?? null)) patch.category_id = newCategory
      if (amountCents !== amountToCents(Math.abs(transaction.amount))) patch.amount = centsToAmount(amountCents)
      if ((note || null) !== (transaction.note ?? null)) patch.note = note || null
      if (accountId && accountId !== transaction.account_id) patch.account_id = accountId
      const dateChanged = date !== transaction.date
      if (Object.keys(patch).length === 0 && !dateChanged) {
        setSaving(false)
        setError('Nada foi alterado.')
        return
      }
      const results = await Promise.all(
        scopeTargets.map((t) => {
          const rowPatch = { ...patch }
          if (dateChanged) {
            // Cada parcela mantém a distância em meses em relação a esta.
            rowPatch.date = addMonthsToDateString(date, t.installment_number - transaction.installment_number)
          }
          return supabase.from('transactions').update(rowPatch).eq('id', t.id)
        })
      )
      updateError = results.find((r) => r.error)?.error ?? null
      if (updateError) {
        setSaving(false)
        setError('Algumas parcelas podem não ter sido alteradas. Confira em Transações e tente de novo.')
        return
      }
    } else {
      const res = await supabase
        .from('transactions')
        .update({
          category_id: needsCategory ? categoryId : null,
          amount: centsToAmount(amountCents),
          date,
          note: note || null,
          ...(accountId ? { account_id: accountId } : {}),
        })
        .eq('id', transaction.id)
      updateError = res.error
    }
    setSaving(false)
    if (updateError) {
      setError('Não foi possível salvar. Tente novamente.')
      return
    }

    const monthKey = monthKeyFromDateString(date)
    let overspend = null
    if (needsCategory) {
      try {
        overspend = await checkOverspend(categoryId, monthKey)
      } catch {
        overspend = null
      }
    }
    if (overspend) {
      setOverspendInfo(overspend)
    } else {
      showToast('Alterações salvas')
      onSaved()
    }
  }

  async function handleDelete() {
    setDeleting(true)
    const ids = scopeTargets.map((t) => t.id)
    const { error: deleteError } = await supabase
      .from('transactions')
      .delete()
      .in('id', ids)
    setDeleting(false)
    if (deleteError) {
      setError('Não foi possível excluir. Tente novamente.')
      return
    }
    showToast(ids.length > 1 ? `${ids.length} parcelas excluídas` : 'Lançamento excluído')
    onDeleted()
  }

  if (overspendInfo) {
    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2, ease: 'easeOut' }}
      >
        <OverspendWarning
          overspendInfo={overspendInfo}
          categories={categories}
          onResolve={() => { setOverspendInfo(null); showToast('Alterações salvas'); onSaved() }}
        />
      </motion.div>
    )
  }

  return (
    <div>
      <div className="edit-header">
        <button className="icon-btn" onClick={onBack} aria-label="Voltar">
          <IconChevronLeft />
        </button>
        <span>{kind === 'income' ? 'Editar entrada' : 'Editar lançamento'}</span>
        <span style={{ width: 44 }} />
      </div>

      {author && (
        <div className="who-line">
          <span className="who-badge" aria-hidden="true">{author.initials}</span>
          <span>
            Registrado por {author.name}
            {createdLabel && ` · ${createdLabel}`}
          </span>
        </div>
      )}

      <form className="form-screen" onSubmit={handleSubmit}>
        {isInstallment && (
          <div className="scope-box">
            <p>
              Parcela <strong>{transaction.installment_number}/{transaction.installment_total}</strong> de uma
              compra parcelada. Aplicar a:
            </p>
            <div className="scope-options">
              <label>
                <input type="radio" name="scope" checked={scope === 'this'} onChange={() => setScope('this')} />
                Só esta parcela
              </label>
              <label>
                <input
                  type="radio" name="scope" checked={scope === 'following'}
                  disabled={!siblings} onChange={() => setScope('following')}
                />
                Esta e as próximas{siblings ? ` (${targetsFor('following').length})` : ''}
              </label>
              <label>
                <input
                  type="radio" name="scope" checked={scope === 'all'}
                  disabled={!siblings} onChange={() => setScope('all')}
                />
                Todas{siblings ? ` (${targetsFor('all').length})` : ''}
              </label>
            </div>
            {scope !== 'this' && (
              <p className="category-status neutral" style={{ marginTop: 8 }}>
                O valor é o de cada parcela. Se mudar a data, as outras parcelas acompanham mês a mês.
                Só o que você alterar é aplicado.
              </p>
            )}
          </div>
        )}

        {accounts.length > 0 && (
          <div className="form-field">
            <label htmlFor="edit-account">Conta</label>
            <select id="edit-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {accountOptions.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
            {selectedAccount?.type === 'tracking' && (
              <p className="category-status neutral">
                Caixinha fica fora do orçamento: este lançamento não usa categoria.
              </p>
            )}
          </div>
        )}

        {needsCategory && (
          <div className="form-field">
            <label htmlFor="edit-category">Categoria</label>
            <CategoryPicker
              groups={groups}
              categories={pickableCategories}
              value={categoryId}
              onChange={setCategoryId}
            />
            <CategoryStatus categoryId={categoryId} monthKey={monthKeyFromDateString(date)} />
          </div>
        )}

        <div className="form-field">
          <label htmlFor="edit-amount">Valor</label>
          <CurrencyInput id="edit-amount" cents={amountCents} onChange={setAmountCents} />
        </div>

        <div className="form-field">
          <label htmlFor="edit-date">Data</label>
          <input id="edit-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>

        <div className="form-field">
          <label htmlFor="edit-note">Observação (opcional)</label>
          <input id="edit-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex: almoço com Duds" />
        </div>

        {error && <p className="error-text">{error}</p>}

        <motion.button
          className="primary-btn"
          type="submit"
          disabled={saving || deleting}
          whileTap={{ scale: 0.97 }}
          transition={{ duration: 0.1 }}
        >
          {saving ? 'Salvando...' : 'Salvar alterações'}
        </motion.button>

        <AnimatePresence mode="wait">
          {!confirmingDelete ? (
            <motion.button
              key="ask"
              type="button"
              className="danger-link-btn"
              onClick={() => setConfirmingDelete(true)}
              disabled={saving || deleting}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.12 }}
            >
              {scopeTargets.length > 1 ? `Excluir ${scopeTargets.length} parcelas` : 'Excluir lançamento'}
            </motion.button>
          ) : (
            <motion.div
              key="confirm"
              className="confirm-delete"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
            >
              <p>
                {scopeTargets.length > 1
                  ? `Excluir ${scopeTargets.length} parcelas? Não dá pra desfazer.`
                  : 'Excluir este lançamento? Não dá pra desfazer.'}
              </p>
              <div className="confirm-delete-actions">
                <button type="button" className="secondary-btn" onClick={() => setConfirmingDelete(false)}>
                  Cancelar
                </button>
                <button type="button" className="danger-btn" onClick={handleDelete} disabled={deleting}>
                  {deleting ? 'Excluindo...' : scopeTargets.length > 1 ? `Sim, excluir ${scopeTargets.length}` : 'Sim, excluir'}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </form>
    </div>
  )
}
