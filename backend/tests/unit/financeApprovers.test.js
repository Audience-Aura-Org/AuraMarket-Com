import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const settings = { finance_approvers: [] };
const PlatformSettings = require('../../models/PlatformSettings.model');
vi.spyOn(PlatformSettings, 'getSettings').mockImplementation(async () => settings);

const { isApprover, canEditApprovers, requireFinanceApprover } = require('../../controllers/finance.controller');

const res = () => { const r = { status: vi.fn(() => r), json: vi.fn(() => r) }; return r; };

describe('finance approvers', () => {
  it('only approvers can withdraw', async () => {
    settings.finance_approvers = ['a1'];
    const next = vi.fn();
    let r = res();
    await requireFinanceApprover({ user: { _id: 'a1' } }, r, next);
    expect(next).toHaveBeenCalledTimes(1);

    r = res();
    await requireFinanceApprover({ user: { _id: 'other-admin' } }, r, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(r.status).toHaveBeenCalledWith(403);
    expect(r.json.mock.calls[0][0]).toMatchObject({ code: 'FINANCE_APPROVER_ONLY' });
  });

  it('first setup by any admin, then only approvers change the list', () => {
    expect(canEditApprovers({ finance_approvers: [] }, 'anyone')).toBe(true);
    expect(canEditApprovers({ finance_approvers: ['a1'] }, 'a2')).toBe(false);
    expect(canEditApprovers({ finance_approvers: ['a1'] }, 'a1')).toBe(true);
    expect(isApprover({ finance_approvers: [{ _id: 'a1' }] }, 'a1')).toBe(true);
  });
});
