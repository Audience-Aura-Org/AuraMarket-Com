'use client';
import { useCallback, useEffect, useState } from 'react';
import api from '@/services/api';

/**
 * Finance settings: who may withdraw platform money to Mobile Money.
 * Admins do everything else; only finance approvers withdraw.
 * Starts with withdrawing off so the payout form never flashes on.
 */
export const useFinanceSettings = () => {
  const [state, setState] = useState({ loading: true, approvers: [], admins: [], canWithdraw: false, canEdit: false });
  const apply = (d = {}) => setState({
    loading: false,
    approvers: d.approvers || [],
    admins: d.admins || [],
    canWithdraw: Boolean(d.can_withdraw),
    canEdit: Boolean(d.can_edit_approvers),
  });
  const load = useCallback(() => api.get('/admin/finance/settings', { skipClientCache: true })
    .then((res) => apply(res?.data?.data))
    .catch(() => setState((s) => ({ ...s, loading: false }))), []);
  useEffect(() => { load(); }, [load]);
  const saveApprovers = async (userIds) => {
    const res = await api.put('/admin/finance/approvers', { user_ids: userIds });
    apply(res?.data?.data);
  };
  return { ...state, reload: load, saveApprovers };
};

export const WITHDRAW_APPROVER_ONLY_TEXT = 'Only finance approvers can withdraw to Mobile Money. Choose them in Settings → Finance.';
