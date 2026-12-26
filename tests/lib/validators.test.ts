import { describe, it, expect } from 'vitest';
import { validateFinancialDoc, validateChange } from '@/lib/validators';
import type { FinancialDoc } from '@/lib/types';

const makeValidDoc = (): FinancialDoc => ({
  data: Array.from({ length: 60 }, () => ({
    inc: 30000,
    baseSalary: 30000,
    prev: 0,
    prevManual: false,
    save: 5000,
    defSave: 5000,
    extraInc: 0,
    grocBonus: 0,
    entBonus: 0,
    grocExtra: 0,
    entExtra: 0,
    saveExtra: 0,
    rolloverProcessed: false
  })),
  fixed: [],
  varExp: {
    grocBudg: Array(60).fill(3000),
    grocSpent: Array(60).fill(0),
    entBudg: Array(60).fill(2000),
    entSpent: Array(60).fill(0)
  },
  transactions: null,
  autoRollover: false,
  updatedAt: undefined
});

describe('validators', () => {
  it('preserves rollover money, locks and savings draws when reading a saved document', () => {
    const doc = makeValidDoc();
    Object.assign(doc.data[0], {
      rolloverIncome: -250, salarySavingsDraw: 100, monthLocked: true, entBudgLocked: true
    });
    const result = validateFinancialDoc(doc);
    expect(result.valid).toBe(true);
    expect(result.value.data[0]).toMatchObject({
      rolloverIncome: -250, salarySavingsDraw: 100, monthLocked: true, entBudgLocked: true
    });
  });
  it.each([-1, 60, 1.5, '0', null])('reports an invalid savings cutover (%s)', savingsStartIndex => {
    const result = validateFinancialDoc({ ...makeValidDoc(), savingsStartIndex });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('FinancialDoc: savingsStartIndex must be an integer from 0 to 59');
  });
  it('accepts a valid financial document', () => {
    const doc = makeValidDoc();
    const result = validateFinancialDoc(doc);
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.value.data).toHaveLength(60);
    expect(result.value.varExp.grocBudg[0]).toBe(3000);
  });

  it('validates and retains all entries in an explicitly sized rolling plan', () => {
    const doc = makeValidDoc();
    doc.data.push(...Array.from({ length: 6 }, () => ({ ...doc.data[0], inc: 1234 })));
    doc.fixed = [{ id: 1, name: 'Rent', amts: Array(66).fill(100), spent: Array(66).fill(false) }];
    doc.varExp = {
      grocBudg: Array(66).fill(3000), grocSpent: Array(66).fill(0),
      entBudg: Array(66).fill(2000), entSpent: Array(66).fill(0),
    };
    doc.savingsStartIndex = 65;
    const result = validateFinancialDoc(doc, 66);
    expect(result.valid).toBe(true);
    expect(result.value.data).toHaveLength(66);
    expect(result.value.data[65].inc).toBe(1234);
    expect(result.value.fixed[0].amts).toHaveLength(66);
    expect(result.value.savingsStartIndex).toBe(65);
  });

  it('reports mismatched array lengths for an explicitly sized plan', () => {
    const doc = makeValidDoc();
    doc.data.push(...Array.from({ length: 6 }, () => ({ ...doc.data[0] })));
    doc.fixed = [{ id: 1, name: 'Rent', amts: Array(66).fill(100), spent: Array(65).fill(false) }];
    doc.varExp = {
      grocBudg: Array(66).fill(0), grocSpent: Array(65).fill(0),
      entBudg: Array(66).fill(0), entSpent: Array(66).fill(0),
    };
    const result = validateFinancialDoc(doc, 66);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('FixedExpense[0].spent length 65, expected 66');
    expect(result.errors).toContain('VarExp.grocSpent length 65, expected 66');
    doc.data.pop();
    expect(validateFinancialDoc(doc, 66).errors).toContain('FinancialDoc.data length 65, expected 66');
  });

  it('reports malformed expense values instead of accepting their sanitized replacements', () => {
    const doc = makeValidDoc();
    doc.fixed = [{ id: 1, name: 'Rent', amts: Array(60).fill(100), spent: Array(60).fill(false) }];
    doc.fixed[0].amts[59] = Number.NaN;
    doc.varExp.entSpent[59] = Number.NaN;
    const result = validateFinancialDoc(doc);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('FixedExpense[0].amts contains invalid values');
    expect(result.errors).toContain('VarExp.entSpent contains invalid values');
  });

  it('sanitizes and reports invalid financial document fields', () => {
    const doc: Partial<FinancialDoc> = {
      data: [{} as unknown as FinancialDoc['data'][number]],
      fixed: [{} as unknown as FinancialDoc['fixed'][number]],
      varExp: {} as unknown as FinancialDoc['varExp'],
      transactions: 5 as unknown as FinancialDoc['transactions'],
      autoRollover: 'no' as unknown as boolean
    };

    const result = validateFinancialDoc(doc as unknown as FinancialDoc);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.value.data[0].inc).toBe(0);
    expect(result.value.fixed[0]?.id ?? 1).toBe(1);
    expect(result.value.varExp.grocBudg).toHaveLength(60);
    expect(result.value.autoRollover).toBe(false);
  });

  it('validates changes and falls back to defaults', () => {
    const badChange = { idx: 'x', scope: 'now', split: { save: 1, groc: 2, ent: 3 } };
    const result = validateChange(badChange, 0);
    expect(result.valid).toBe(false);
    expect(result.value.idx).toBe(0);
    expect(result.value.scope).toBe('month');
    expect(result.errors.length).toBeGreaterThan(0);
  });
});
