import { describe, expect, it } from 'vitest';
import {
  CalcDecimal,
  allocateLargestRemainder,
  calculateShipment,
  calculateUnitBoxCbmDecimal,
  roundCbmForCard,
  roundCbmForDetail,
  roundForDisplay,
} from '../calculator';

describe('Cargo Calculator Mathematical Core (PRD Section 12)', () => {
  it('точно воспроизводит контрольный пример из раздела 12 (2 490.00 USD / 30 378 000 UZS)', () => {
    const result = calculateShipment({
      cargoRatePerCbm: 120,
      cnyUsdRate: 7.25,
      usdUzsRate: 12200,
      expenses: [
        { id: 'exp-1', title: 'Упаковка', amount: 145, currency: 'CNY' },
        { id: 'exp-2', title: 'Страховка', amount: 15, currency: 'USD' },
        { id: 'exp-3', title: 'Разгрузка', amount: 183000, currency: 'UZS' },
      ],
      items: [
        {
          id: 'item-a',
          productName: 'Кроссовки',
          boxesCount: 10,
          unitsPerBox: 20,
          boxCbm: '0.08',
          unitPriceCny: '58.00',
        },
        {
          id: 'item-b',
          productName: 'Рюкзак',
          boxesCount: 5,
          unitsPerBox: 24,
          boxCbm: '0.24',
          unitPriceCny: '36.25',
        },
      ],
    });

    // Доп. расходы: 20 + 15 + 15 = 50.00 USD
    expect(result.expenses[0].amountUsd.toNumber()).toBe(20);
    expect(result.expenses[0].appliedRate.toNumber()).toBe(7.25);
    expect(result.expenses[1].amountUsd.toNumber()).toBe(15);
    expect(result.expenses[1].appliedRate.toNumber()).toBe(1);
    expect(result.expenses[2].amountUsd.toNumber()).toBe(15);
    expect(result.expenses[2].appliedRate.toNumber()).toBe(12200);
    expect(result.totalExtraExpensesUsd.toNumber()).toBe(50);

    // Общий CBM и доставка: 2.00 CBM * 120 = 240.00 USD
    expect(result.totalCbm.toNumber()).toBe(2);
    expect(result.totalBaseDeliveryUsd.toNumber()).toBe(240);
    expect(result.totalPurchaseUsd.toNumber()).toBe(2200);

    // Товар А («Кроссовки»)
    const itemA = result.items[0];
    expect(itemA.totalUnits.toNumber()).toBe(200);
    expect(itemA.totalCbm.toNumber()).toBe(0.8);
    expect(itemA.cbmShare.toNumber()).toBe(0.4);
    expect(itemA.purchaseTotalCny.toNumber()).toBe(11600);
    expect(itemA.purchaseTotalUsd.toNumber()).toBe(1600);
    expect(itemA.baseDeliveryUsd.toNumber()).toBe(96);
    expect(itemA.baseDeliveryPerUnitUsd?.toNumber()).toBe(0.48);
    expect(itemA.extraExpensesUsd.toNumber()).toBe(20);
    expect(itemA.extraExpensesPerUnitUsd?.toNumber()).toBe(0.1);
    expect(itemA.unitPrices.purchaseCny?.toFixed(2)).toBe('58.00');
    expect(itemA.unitPrices.purchaseUsd?.toFixed(2)).toBe('8.00');
    expect(itemA.unitPrices.landedUsd?.toFixed(2)).toBe('8.58');
    expect(itemA.unitPrices.landedUzs?.toFixed(0)).toBe('104676');
    expect(itemA.totalCostUsd.toFixed(2)).toBe('1716.00');
    expect(itemA.totalCostUzs.toFixed(0)).toBe('20935200');

    // Товар Б («Рюкзак»)
    const itemB = result.items[1];
    expect(itemB.totalUnits.toNumber()).toBe(120);
    expect(itemB.totalCbm.toNumber()).toBe(1.2);
    expect(itemB.cbmShare.toNumber()).toBe(0.6);
    expect(itemB.purchaseTotalCny.toNumber()).toBe(4350);
    expect(itemB.purchaseTotalUsd.toNumber()).toBe(600);
    expect(itemB.baseDeliveryUsd.toNumber()).toBe(144);
    expect(itemB.baseDeliveryPerUnitUsd?.toNumber()).toBe(1.2);
    expect(itemB.extraExpensesUsd.toNumber()).toBe(30);
    expect(itemB.extraExpensesPerUnitUsd?.toNumber()).toBe(0.25);
    expect(itemB.unitPrices.purchaseCny?.toFixed(2)).toBe('36.25');
    expect(itemB.unitPrices.purchaseUsd?.toFixed(2)).toBe('5.00');
    expect(itemB.unitPrices.landedUsd?.toFixed(2)).toBe('6.45');
    expect(itemB.unitPrices.landedUzs?.toFixed(0)).toBe('78690');
    expect(itemB.totalCostUsd.toFixed(2)).toBe('774.00');
    expect(itemB.totalCostUzs.toFixed(0)).toBe('9442800');

    // Контрольная сумма партии: 2 490.00 USD / 30 378 000 UZS
    expect(result.totalCostUsd.toFixed(2)).toBe('2490.00');
    expect(result.totalCostUzs.toFixed(0)).toBe('30378000');
    expect(itemA.totalCostUsd.plus(itemB.totalCostUsd).eq(result.totalCostUsd)).toBe(true);
    expect(itemA.totalCostUzs.plus(itemB.totalCostUzs).eq(result.totalCostUzs)).toBe(true);
  });

  it('сохраняет точность CBM до 6 знаков и корректно округляет для карточки (3) и детализации (6)', () => {
    const rawCbm = new CalcDecimal('0.081234');
    expect(roundCbmForCard(rawCbm).toFixed(3)).toBe('0.081');
    expect(roundCbmForDetail(rawCbm).toFixed(6)).toBe('0.081234');

    const computedBoxCbm = calculateUnitBoxCbmDecimal(43, 37, 51);
    // 43 * 37 * 51 / 1_000_000 = 0.081141
    expect(computedBoxCbm.toFixed(6)).toBe('0.081141');

    const result = calculateShipment({
      cargoRatePerCbm: 100,
      cnyUsdRate: 7.25,
      usdUzsRate: 12500,
      expenses: [],
      items: [
        {
          id: '11111111-1111-1111-1111-111111111111',
          productName: 'Точный объём',
          boxesCount: 3,
          unitsPerBox: 10,
          boxCbm: '0.081234',
          unitPriceCny: '10',
        },
      ],
    });

    // 3 * 0.081234 = 0.243702
    expect(result.items[0].boxCbm.toFixed(6)).toBe('0.081234');
    expect(result.items[0].totalCbm.toFixed(6)).toBe('0.243702');
    expect(roundCbmForCard(result.items[0].totalCbm).toFixed(3)).toBe('0.244');
  });

  it('корректно обрабатывает нулевое количество (Q_i = 0) и нулевой общий объём (V_total = 0) без Infinity и NaN', () => {
    const result = calculateShipment({
      cargoRatePerCbm: 120,
      cnyUsdRate: 7.25,
      usdUzsRate: 12200,
      expenses: [{ id: 'exp-1', title: 'Упаковка', amount: 100, currency: 'USD' }],
      items: [
        {
          id: 'item-zero-qty',
          productName: 'Нулевые штуки',
          boxesCount: 2,
          unitsPerBox: 0,
          boxCbm: '0.1',
          unitPriceCny: '50',
        },
        {
          id: 'item-zero-cbm',
          productName: 'Нулевой объём',
          boxesCount: 0,
          unitsPerBox: 10,
          boxCbm: '0',
          unitPriceCny: '20',
        },
      ],
    });

    // Первый товар имеет V_i = 0.2 > 0, но Q_i = 0 => цены за 1 шт = null
    expect(result.items[0].hasZeroQuantity).toBe(true);
    expect(result.items[0].unitPrices.purchaseCny).toBeNull();
    expect(result.items[0].unitPrices.purchaseUsd).toBeNull();
    expect(result.items[0].unitPrices.landedUsd).toBeNull();
    expect(result.items[0].unitPrices.landedUzs).toBeNull();
    expect(result.items[0].baseDeliveryPerUnitUsd).toBeNull();
    expect(result.items[0].extraExpensesPerUnitUsd).toBeNull();

    // Все позиции с нулевым V_total = 0 => D_extra,i = 0
    const allZeroCbm = calculateShipment({
      cargoRatePerCbm: 120,
      cnyUsdRate: 7.25,
      usdUzsRate: 12200,
      expenses: [{ id: 'exp-1', title: 'Упаковка', amount: 100, currency: 'USD' }],
      items: [
        {
          id: 'item-1',
          productName: 'Позиция без объёма',
          boxesCount: 0,
          unitsPerBox: 0,
          boxCbm: '0',
          unitPriceCny: '10',
        },
      ],
    });

    expect(allZeroCbm.totalCbm.toNumber()).toBe(0);
    expect(allZeroCbm.items[0].cbmShare.toNumber()).toBe(0);
    expect(allZeroCbm.items[0].extraExpensesUsd.toNumber()).toBe(0);
    expect(allZeroCbm.items[0].unitPrices.landedUsd).toBeNull();
  });

  it('разрешает нулевой тариф карго (0 USD/CBM), но отклоняет отрицательный тариф и курсы <= 0', () => {
    const zeroTariff = calculateShipment({
      cargoRatePerCbm: 0,
      cnyUsdRate: 7.25,
      usdUzsRate: 12200,
      expenses: [],
      items: [
        {
          id: 'item-1',
          productName: 'Самовывоз / 0 тариф',
          boxesCount: 1,
          unitsPerBox: 10,
          boxCbm: '0.1',
          unitPriceCny: '72.5',
        },
      ],
    });
    expect(zeroTariff.totalBaseDeliveryUsd.toNumber()).toBe(0);
    expect(zeroTariff.items[0].unitPrices.landedUsd?.toFixed(2)).toBe('10.00');

    expect(() =>
      calculateShipment({
        cargoRatePerCbm: -1,
        cnyUsdRate: 7.25,
        usdUzsRate: 12200,
        expenses: [],
        items: [],
      })
    ).toThrow();

    expect(() =>
      calculateShipment({
        cargoRatePerCbm: 100,
        cnyUsdRate: 0,
        usdUzsRate: 12200,
        expenses: [],
        items: [],
      })
    ).toThrow();

    expect(() =>
      calculateShipment({
        cargoRatePerCbm: 100,
        cnyUsdRate: 7.25,
        usdUzsRate: -100,
        expenses: [],
        items: [],
      })
    ).toThrow();
  });

  it('распределяет остатки округления методом Largest Remainder со стабильным tie-breaker по UUID', () => {
    // 10.00 USD / 3 равные доли = 3.3333... => сумма floor = 9.99, не хватает 0.01 (1 шаг)
    // Остатки равны (0.3333...), побеждает наименьший UUID по возрастанию
    const equalEntries = [
      { id: 'c0000000-0000-0000-0000-000000000003', exactValue: new CalcDecimal(10).div(3) },
      { id: 'a0000000-0000-0000-0000-000000000001', exactValue: new CalcDecimal(10).div(3) },
      { id: 'b0000000-0000-0000-0000-000000000002', exactValue: new CalcDecimal(10).div(3) },
    ];

    const allocatedUsd = allocateLargestRemainder(equalEntries, new CalcDecimal(10), 2);
    expect(allocatedUsd.get('a0000000-0000-0000-0000-000000000001')?.toFixed(2)).toBe('3.34');
    expect(allocatedUsd.get('b0000000-0000-0000-0000-000000000002')?.toFixed(2)).toBe('3.33');
    expect(allocatedUsd.get('c0000000-0000-0000-0000-000000000003')?.toFixed(2)).toBe('3.33');

    const sumUsd = Array.from(allocatedUsd.values()).reduce((s, v) => s.plus(v), new CalcDecimal(0));
    expect(sumUsd.toFixed(2)).toBe('10.00');

    // Проверка на дробных долях в реальном расчёте поставки и пересчёте в UZS
    const shipment = calculateShipment({
      cargoRatePerCbm: 115,
      cnyUsdRate: 7.23,
      usdUzsRate: 12845,
      expenses: [{ id: 'exp-1', title: 'Страховка', amount: 33.33, currency: 'USD' }],
      items: [
        {
          id: '00000000-0000-0000-0000-000000000001',
          productName: 'Товар 1',
          boxesCount: 3,
          unitsPerBox: 17,
          boxCbm: '0.071234',
          unitPriceCny: '41.55',
        },
        {
          id: '00000000-0000-0000-0000-000000000002',
          productName: 'Товар 2',
          boxesCount: 5,
          unitsPerBox: 13,
          boxCbm: '0.114321',
          unitPriceCny: '27.80',
        },
        {
          id: '00000000-0000-0000-0000-000000000003',
          productName: 'Товар 3',
          boxesCount: 2,
          unitsPerBox: 9,
          boxCbm: '0.053111',
          unitPriceCny: '88.10',
        },
      ],
    });

    const allocatedShipmentUsd = allocateLargestRemainder(
      shipment.items.map((item) => ({ id: item.id, exactValue: item.totalCostUsd })),
      shipment.totalCostUsd,
      2
    );
    const sumAllocatedUsd = Array.from(allocatedShipmentUsd.values()).reduce(
      (s, v) => s.plus(v),
      new CalcDecimal(0)
    );
    expect(sumAllocatedUsd.toFixed(2)).toBe(roundForDisplay(shipment.totalCostUsd, 'USD').toFixed(2));

    const allocatedShipmentUzs = allocateLargestRemainder(
      shipment.items.map((item) => ({ id: item.id, exactValue: item.totalCostUzs })),
      shipment.totalCostUzs,
      0
    );
    const sumAllocatedUzs = Array.from(allocatedShipmentUzs.values()).reduce(
      (s, v) => s.plus(v),
      new CalcDecimal(0)
    );
    expect(sumAllocatedUzs.toFixed(0)).toBe(roundForDisplay(shipment.totalCostUzs, 'UZS').toFixed(0));
  });

  it('рассчитывает партию из 100 позиций быстрее 50 мс (NFR Раздела 8)', () => {
    const items = Array.from({ length: 100 }, (_, idx) => ({
      id: `00000000-0000-0000-0000-${String(idx + 1).padStart(12, '0')}`,
      productName: `SKU-${idx + 1}`,
      boxesCount: (idx % 10) + 1,
      unitsPerBox: 12,
      boxCbm: '0.081234',
      unitPriceCny: '45.5',
    }));

    const payload = {
      cargoRatePerCbm: 125,
      cnyUsdRate: 7.25,
      usdUzsRate: 12800,
      expenses: [
        { id: 'exp-1', title: 'Упаковка', amount: 300, currency: 'CNY' as const },
        { id: 'exp-2', title: 'Разгрузка', amount: 250000, currency: 'UZS' as const },
      ],
      items,
    };

    // Прогрев JIT перед замером реального времени пересчёта в интерфейсе
    calculateShipment(payload);

    const start = performance.now();
    const result = calculateShipment(payload);
    const elapsedMs = performance.now() - start;

    expect(result.items).toHaveLength(100);
    expect(elapsedMs).toBeLessThan(50);
  });
});
