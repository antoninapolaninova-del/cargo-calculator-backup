import { describe, expect, it } from 'vitest';
import { shipmentSchema } from '../validation';

describe('Zod Shipment Validation (draft vs saved)', () => {
  it('разрешает неполное заполнение для черновика draft', () => {
    const parsed = shipmentSchema.safeParse({
      id: 'draft-1',
      status: 'draft',
      title: '',
      cargoRatePerCbm: 0,
      cnyUsdRate: null,
      usdUzsRate: null,
      usdUzsSource: 'manual',
      items: [
        {
          id: 'item-1',
          productName: '',
          boxesCount: 0,
          unitsPerBox: 0,
          boxCbm: 0,
          unitPriceCny: 0,
        },
      ],
      expenses: [],
    });

    expect(parsed.success).toBe(true);
  });

  it('отклоняет некорректные значения даже в черновике draft (курс <= 0, отрицательный тариф, дробные коробки)', () => {
    const badDraft = shipmentSchema.safeParse({
      id: 'draft-2',
      status: 'draft',
      title: 'Тест',
      cargoRatePerCbm: -10,
      cnyUsdRate: 0,
      usdUzsRate: 12000,
      usdUzsSource: 'manual',
      items: [
        {
          id: 'item-1',
          productName: 'Товар',
          boxesCount: 1.5,
          unitsPerBox: 10,
          boxCbm: 0.1,
          unitPriceCny: 50,
        },
      ],
      expenses: [],
    });

    expect(badDraft.success).toBe(false);
  });

  it('блокирует сохранение saved при пустом названии, отсутствии позиций, курсах <= 0 или нулевом количестве/объёме', () => {
    const emptyTitle = shipmentSchema.safeParse({
      id: 'ship-1',
      status: 'saved',
      title: '   ',
      cargoRatePerCbm: 120,
      cnyUsdRate: 7.25,
      usdUzsRate: 12200,
      usdUzsSource: 'cbu',
      items: [
        {
          id: 'item-1',
          productName: 'Кроссовки',
          boxesCount: 10,
          unitsPerBox: 20,
          boxCbm: 0.08,
          unitPriceCny: 58,
        },
      ],
      expenses: [],
    });
    expect(emptyTitle.success).toBe(false);

    const noItems = shipmentSchema.safeParse({
      id: 'ship-2',
      status: 'saved',
      title: 'Поставка #1',
      cargoRatePerCbm: 120,
      cnyUsdRate: 7.25,
      usdUzsRate: 12200,
      usdUzsSource: 'cbu',
      items: [],
      expenses: [],
    });
    expect(noItems.success).toBe(false);

    const zeroQty = shipmentSchema.safeParse({
      id: 'ship-3',
      status: 'saved',
      title: 'Поставка #1',
      cargoRatePerCbm: 120,
      cnyUsdRate: 7.25,
      usdUzsRate: 12200,
      usdUzsSource: 'cbu',
      items: [
        {
          id: 'item-1',
          productName: 'Кроссовки',
          boxesCount: 10,
          unitsPerBox: 0,
          boxCbm: 0.08,
          unitPriceCny: 58,
        },
      ],
      expenses: [],
    });
    expect(zeroQty.success).toBe(false);

    const zeroCbm = shipmentSchema.safeParse({
      id: 'ship-4',
      status: 'saved',
      title: 'Поставка #1',
      cargoRatePerCbm: 120,
      cnyUsdRate: 7.25,
      usdUzsRate: 12200,
      usdUzsSource: 'cbu',
      items: [
        {
          id: 'item-1',
          productName: 'Кроссовки',
          boxesCount: 10,
          unitsPerBox: 20,
          boxCbm: 0,
          unitPriceCny: 58,
        },
      ],
      expenses: [],
    });
    expect(zeroCbm.success).toBe(false);
  });

  it('пропускает полностью валидную сохранённую поставку saved', () => {
    const validSaved = shipmentSchema.safeParse({
      id: 'ship-valid',
      status: 'saved',
      title: 'Поставка #1',
      shipmentDate: '2026-12-15',
      cargoRatePerCbm: 120,
      cnyUsdRate: 7.25,
      usdUzsRate: 12200,
      usdUzsSource: 'cbu',
      items: [
        {
          id: 'item-1',
          productName: 'Кроссовки',
          boxesCount: 10,
          unitsPerBox: 20,
          boxCbm: 0.081234,
          unitPriceCny: 58,
        },
      ],
      expenses: [
        {
          id: 'exp-1',
          title: 'Упаковка',
          amount: 145,
          currency: 'CNY',
        },
      ],
    });

    expect(validSaved.success).toBe(true);
  });
});
